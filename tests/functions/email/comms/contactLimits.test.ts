import { beforeEach, describe, expect, it, vi } from "vitest";

// Firestore simulato: documenti in memoria e transazioni che leggono e scrivono su quella mappa.
const store = new Map<string, Record<string, unknown>>();
const mocks = vi.hoisted(() => ({ db: {} as Record<string, unknown> }));

vi.mock("../../../../functions/src/_deps", () => ({ getDb: () => mocks.db }));

const ref = (id: string) => ({ id });
mocks.db.collection = (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) });
mocks.db.runTransaction = async <T>(fn: (tx: unknown) => Promise<T>) => {
  const tx = {
    get: async (r: { id: string }) => {
      const data = store.get(r.id);
      return { exists: data !== undefined, data: () => data };
    },
    set: (r: { id: string }, data: Record<string, unknown>, options?: { merge?: boolean }) => {
      store.set(r.id, options?.merge ? { ...(store.get(r.id) ?? {}), ...data } : data);
    },
  };
  return fn(tx);
};

const { claimContactEmails, CONTACT_LIMITS } = await import("../../../../functions/src/email/comms/contactLimits");

const at = (iso: string) => new Date(iso);

describe("claimContactEmails", () => {
  beforeEach(() => store.clear());

  it("concede notifica e conferma al primo messaggio e salva l'indirizzo solo come impronta", async () => {
    const claim = await claimContactEmails("Ada@Example.com", at("2026-12-18T10:00:00Z"));

    expect(claim).toEqual({ notification: true, confirmation: true });
    const keys = [...store.keys()];
    expect(keys).toContain("contact_limits/day_2026-12-18");
    expect(keys.some((k) => /^contact_limits\/to_[0-9a-f]{64}$/.test(k))).toBe(true);
    expect(keys.join(" ")).not.toContain("ada");
    expect(store.get("contact_limits/day_2026-12-18")).toMatchObject({ notifications: 1, confirmations: 1 });
  });

  it("una sola conferma ogni 24 ore per indirizzo, maiuscole comprese; la notifica interna continua", async () => {
    await claimContactEmails("ada@example.com", at("2026-12-18T10:00:00Z"));
    const second = await claimContactEmails("ADA@example.com ", at("2026-12-18T20:00:00Z"));
    const nextDay = await claimContactEmails("ada@example.com", at("2026-12-19T10:00:01Z"));

    expect(second).toEqual({ notification: true, confirmation: false });
    expect(nextDay).toEqual({ notification: true, confirmation: true });
  });

  it("rispetta il tetto giornaliero di conferme, che si azzera a mezzanotte ora di Roma", async () => {
    const day = "2026-12-18T10:00:00Z";
    for (let i = 0; i < CONTACT_LIMITS.confirmationsPerDay; i++) {
      expect((await claimContactEmails(`u${i}@example.com`, at(day))).confirmation).toBe(true);
    }
    expect((await claimContactEmails("altro@example.com", at(day))).confirmation).toBe(false);
    // 23:30 UTC del 18 dicembre è già il 19 a Roma: nuovo giorno, nuovo tetto.
    expect((await claimContactEmails("altro@example.com", at("2026-12-18T23:30:00Z"))).confirmation).toBe(true);
  });

  it("rispetta il tetto giornaliero di notifiche interne", async () => {
    store.set("contact_limits/day_2026-12-18", {
      notifications: CONTACT_LIMITS.notificationsPerDay,
      confirmations: 0,
    });
    const claim = await claimContactEmails("ada@example.com", at("2026-12-18T10:00:00Z"));
    expect(claim).toEqual({ notification: false, confirmation: true });
  });

  it("i contatori scadono da soli dopo due giorni", async () => {
    const now = at("2026-12-18T10:00:00Z");
    await claimContactEmails("ada@example.com", now);
    const expireAt = store.get("contact_limits/day_2026-12-18")?.expireAt as { toMillis: () => number };
    expect(expireAt.toMillis()).toBe(now.getTime() + 2 * 24 * 60 * 60 * 1000);
  });
});
