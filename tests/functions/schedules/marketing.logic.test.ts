import { beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

const mocks = vi.hoisted(() => ({
  registers: {} as Record<string, Record<string, unknown>>,
  users: {} as Record<string, Record<string, unknown>>,
  wordUsage: {} as Record<string, number>,
  usageReads: [] as string[],
  txSet: vi.fn(),
  update: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock("@functions/_deps", () => {
  const registerRef = (uid: string) => ({
    id: uid,
    get: async () => ({ data: () => mocks.registers[uid] }),
    update: (...args: unknown[]) => mocks.update(uid, ...args),
  });
  return {
    getAdminAuth: () => ({}),
    getDb: () => ({
      collection: (name: string) => {
        if (name === "register") {
          const clauses: unknown[][] = [];
          const query = {
            where: (...args: unknown[]) => { clauses.push(args); return query; },
            get: async () => {
              const docs = Object.entries(mocks.registers)
                .filter(([, data]) => {
                  if (clauses[0][0] === "planId") return (clauses[0][2] as string[]).includes(data.planId as string);
                  const ms = (data.expire as Timestamp | undefined)?.toMillis() ?? -1;
                  return ms >= (clauses[0][2] as Timestamp).toMillis() && ms <= (clauses[1][2] as Timestamp).toMillis();
                })
                .map(([id, data]) => ({ id, ref: registerRef(id), data: () => data }));
              return { docs };
            },
          };
          return query;
        }
        if (name === "users") {
          return { doc: (uid: string) => ({ get: async () => ({ data: () => mocks.users[uid] }) }) };
        }
        if (name === "usage") {
          return {
            doc: (uid: string) => ({
              collection: () => ({
                doc: (key: string) => ({
                  get: async () => {
                    mocks.usageReads.push(`${uid}/${key}`);
                    return uid in mocks.wordUsage
                      ? { exists: true, data: () => ({ count: mocks.wordUsage[uid] }) }
                      : { exists: false, data: () => undefined };
                  },
                }),
              }),
            }),
          };
        }
        throw new Error(`unexpected collection ${name}`);
      },
      runTransaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          get: (ref: { get: () => Promise<unknown> }) => ref.get(),
          set: (ref: { id: string }, data: unknown, opts: unknown) => {
            mocks.txSet(ref.id, data, opts);
            mocks.registers[ref.id] = { ...mocks.registers[ref.id], __claimed: true };
          },
        }),
    }),
  };
});
vi.mock("@functions/email/marketing/logic", () => ({ enqueueMarketingEmail: mocks.enqueue }));

const {
  isMarketingThrottled,
  marketingEmailKey,
  pickWinbackStep,
  sendMarketingEmails,
  shouldSendWordUpsell,
} = await import("@functions/schedules/marketing.logic");

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-10T10:00:00Z");
const NOW_MS = NOW.getTime();
const ts = (ms: number) => Timestamp.fromMillis(ms);

const base = { lastMarketingEmailMs: null, lastLifecycleEmailMs: null };

describe("schedules/marketing.logic", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.registers = {};
    mocks.users = {};
    mocks.wordUsage = {};
    mocks.usageReads = [];
    mocks.enqueue.mockResolvedValue(true);
    mocks.update.mockResolvedValue(undefined);
  });

  describe("regole pure", () => {
    it("rispetta 30 giorni tra email promozionali e 20 ore da qualsiasi email automatica", () => {
      expect(isMarketingThrottled(base, NOW_MS)).toBe(false);
      expect(isMarketingThrottled({ ...base, lastMarketingEmailMs: NOW_MS - 29 * DAY }, NOW_MS)).toBe(true);
      expect(isMarketingThrottled({ ...base, lastMarketingEmailMs: NOW_MS - 30 * DAY }, NOW_MS)).toBe(false);
      expect(isMarketingThrottled({ ...base, lastLifecycleEmailMs: NOW_MS - 19 * 60 * 60 * 1000 }, NOW_MS)).toBe(true);
      expect(isMarketingThrottled({ ...base, lastLifecycleEmailMs: NOW_MS - 21 * 60 * 60 * 1000 }, NOW_MS)).toBe(false);
    });

    it("lega il recupero clienti alla scadenza, gli altri step all'utente", () => {
      expect(marketingEmailKey("winback_customer", 1_700_000_000_999)).toBe("winback_customer_1700000000");
      expect(marketingEmailKey("winback_trial", 1)).toBe("winback_trial");
      expect(marketingEmailKey("word_upsell", 1)).toBe("word_upsell");
    });

    it.each([
      ["ex cliente a 45 giorni", { provider: "stripe", downgradedFromPlan: "personale" }, 45, "winback_customer"],
      ["ex cliente a 75 giorni", { provider: "paypal", downgradedFromPlan: "word_m" }, 75, "winback_customer"],
      ["ex cliente troppo presto", { provider: "stripe", downgradedFromPlan: "personale" }, 44, null],
      ["ex cliente troppo tardi", { provider: "stripe", downgradedFromPlan: "personale" }, 76, null],
      ["piano pagato senza provider di pagamento", { provider: "team_invite", downgradedFromPlan: "business" }, 50, null],
      ["prova a 30 giorni", { downgradedFromPlan: "prova" }, 30, "winback_trial"],
      ["prova a 60 giorni", { provider: "google", downgradedFromPlan: "prova" }, 60, "winback_trial"],
      ["prova troppo tardi", { downgradedFromPlan: "prova" }, 61, null],
      ["prova di un membro di team", { provider: "team_invite", downgradedFromPlan: "prova" }, 40, null],
      ["downgrade senza piano di origine (dati vecchi)", { provider: "stripe" }, 50, null],
    ])("pickWinbackStep: %s", (_label, extra, daysSince, expected) => {
      const c = { ...base, planId: "nessuno", provider: undefined, ...extra, expireMs: NOW_MS - daysSince * DAY };
      expect(pickWinbackStep(c, NOW_MS)).toBe(expected);
    });

    it("pickWinbackStep: solo senza piano attivo, una volta per chiave e rispettando le distanze", () => {
      const c = { ...base, planId: "nessuno", provider: "stripe", downgradedFromPlan: "personale", expireMs: NOW_MS - 50 * DAY };

      expect(pickWinbackStep({ ...c, planId: "personale" }, NOW_MS)).toBeNull();
      expect(pickWinbackStep({ ...c, marketingEmails: { [marketingEmailKey("winback_customer", c.expireMs)]: true } }, NOW_MS)).toBeNull();
      expect(pickWinbackStep({ ...c, marketingEmails: { winback_customer_1: true } }, NOW_MS)).toBe("winback_customer");
      expect(pickWinbackStep({ ...c, lastMarketingEmailMs: NOW_MS - DAY }, NOW_MS)).toBeNull();
    });

    it("shouldSendWordUpsell: Essential attivi con almeno 8 richieste AI, al più ogni 90 giorni", () => {
      const c = { ...base, planId: "personale", expireMs: NOW_MS + 100 * DAY };

      expect(shouldSendWordUpsell(c, 8, NOW_MS)).toBe(true);
      expect(shouldSendWordUpsell({ ...c, planId: "personale_m" }, 10, NOW_MS)).toBe(true);
      expect(shouldSendWordUpsell(c, 7, NOW_MS)).toBe(false);
      expect(shouldSendWordUpsell({ ...c, planId: "word" }, 10, NOW_MS)).toBe(false);
      expect(shouldSendWordUpsell({ ...c, planId: 3 }, 10, NOW_MS)).toBe(false);
      expect(shouldSendWordUpsell({ ...c, expireMs: NOW_MS - 1 }, 10, NOW_MS)).toBe(false);
      expect(shouldSendWordUpsell({ ...c, marketingEmails: { word_upsell: ts(NOW_MS - 89 * DAY) } }, 10, NOW_MS)).toBe(false);
      expect(shouldSendWordUpsell({ ...c, marketingEmails: { word_upsell: ts(NOW_MS - 90 * DAY) } }, 10, NOW_MS)).toBe(true);
      expect(shouldSendWordUpsell({ ...c, lastLifecycleEmailMs: NOW_MS - 60 * 60 * 1000 }, 10, NOW_MS)).toBe(false);
    });
  });

  describe("sendMarketingEmails", () => {
    it("invia solo con consenso marketing esplicito, in ordine di priorità, e registra lo stato", async () => {
      // Arrange
      const customerExpire = NOW_MS - 50 * DAY;
      mocks.registers = {
        trial: { planId: "nessuno", downgradedFromPlan: "prova", expire: ts(NOW_MS - 40 * DAY) },
        customer: { planId: "nessuno", provider: "stripe", downgradedFromPlan: "business_m", expire: ts(customerExpire) },
        essential: { planId: "personale", expireSec: Math.floor((NOW_MS + 200 * DAY) / 1000) },
        quiet: { planId: "personale", expire: ts(NOW_MS + 200 * DAY) },
        noConsent: { planId: "nessuno", downgradedFromPlan: "prova", expire: ts(NOW_MS - 35 * DAY) },
        noExpire: { planId: "personale_m" },
      };
      mocks.users = {
        trial: { consents: { marketing: true } },
        customer: { consents: { marketing: true } },
        essential: { consents: { marketing: true } },
        quiet: { consents: { marketing: true } },
        noConsent: { consents: { comms: true } },
      };
      mocks.wordUsage = { essential: 9, quiet: 2 };

      // Act
      const summary = await sendMarketingEmails(NOW);

      // Assert
      expect(mocks.enqueue.mock.calls.map(([args]) => args)).toEqual([
        { uid: "essential", step: "word_upsell", used: 9, limit: 10 },
        { uid: "customer", step: "winback_customer", previousPlanId: "business_m" },
        { uid: "trial", step: "winback_trial" },
      ]);
      expect(mocks.usageReads).toEqual(["essential/2026-12_word_ai", "quiet/2026-12_word_ai"]);
      expect(mocks.txSet).toHaveBeenCalledWith("customer", {
        marketingEmails: { [`winback_customer_${Math.floor(customerExpire / 1000)}`]: expect.anything() },
        lastMarketingEmailAt: expect.anything(),
        lastLifecycleEmailAt: expect.anything(),
      }, { merge: true });
      expect(summary).toEqual({
        candidates: 4,
        sent: { word_upsell: 1, winback_customer: 1, winback_trial: 1 },
        skippedNoConsent: 1,
        deferredByCap: 0,
        failed: 0,
      });
    });

    it("si ferma al tetto giornaliero e rimanda gli altri", async () => {
      // Arrange
      for (const uid of ["a", "b", "c"]) {
        mocks.registers[uid] = { planId: "nessuno", downgradedFromPlan: "prova", expire: ts(NOW_MS - 40 * DAY) };
        mocks.users[uid] = { consents: { marketing: true } };
      }

      // Act
      const summary = await sendMarketingEmails(NOW, 2);

      // Assert
      expect(mocks.enqueue).toHaveBeenCalledTimes(2);
      expect(summary.deferredByCap).toBe(1);
    });

    it("non invia se nel frattempo l'utente ha riattivato un piano o ha già ricevuto l'email", async () => {
      // Arrange
      mocks.registers = { a: { planId: "nessuno", downgradedFromPlan: "prova", expire: ts(NOW_MS - 40 * DAY) } };
      mocks.users = { a: { consents: { marketing: true } } };
      const original = mocks.registers.a;
      // Il documento letto nella transazione è diverso da quello della query
      let reads = 0;
      Object.defineProperty(mocks.registers, "a", {
        get: () => (reads++ === 0 ? original : { ...original, planId: "personale" }),
        configurable: true,
        enumerable: true,
      });

      // Act
      const summary = await sendMarketingEmails(NOW);

      // Assert
      expect(mocks.enqueue).not.toHaveBeenCalled();
      expect(summary.sent.winback_trial).toBe(0);
    });

    it("se l'accodamento fallisce ripristina lo stato precedente per ritentare", async () => {
      // Arrange
      const previous = ts(NOW_MS - 40 * DAY);
      mocks.registers = {
        a: { planId: "nessuno", downgradedFromPlan: "prova", expire: ts(NOW_MS - 40 * DAY), lastLifecycleEmailAt: previous },
      };
      mocks.users = { a: { consents: { marketing: true } } };
      mocks.enqueue.mockRejectedValueOnce(new Error("smtp down"));

      // Act
      const summary = await sendMarketingEmails(NOW);

      // Assert
      expect(summary.failed).toBe(1);
      expect(mocks.update).toHaveBeenCalledWith("a", {
        "marketingEmails.winback_trial": expect.anything(),
        lastMarketingEmailAt: expect.anything(),
        lastLifecycleEmailAt: previous,
      });
      expect(console.error).toHaveBeenCalledWith("MARKETING_EMAIL_FAILED", { errorType: "Error" });
    });

    it("non conta come inviata l'email di un utente senza indirizzo", async () => {
      // Arrange
      mocks.registers = { a: { planId: "nessuno", downgradedFromPlan: "prova", expire: ts(NOW_MS - 40 * DAY) } };
      mocks.users = { a: { consents: { marketing: true } } };
      mocks.enqueue.mockResolvedValueOnce(false);

      // Act
      const summary = await sendMarketingEmails(NOW);

      // Assert
      expect(summary.sent.winback_trial).toBe(0);
      expect(summary.failed).toBe(0);
    });
  });
});
