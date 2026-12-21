import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  registerQueries: [] as Array<{ clauses: unknown[][]; docs: Array<{ id: string; data: Record<string, unknown> }> }>,
  registers: {} as Record<string, Record<string, unknown>>,
  tokens: {} as Record<string, number>,
  mcpCalls: {} as Record<string, number>,
  web: {} as Record<string, number>,
  emails: {} as Record<string, { email: string; name: string } | null>,
  users: {} as Record<string, Record<string, unknown> | "error">,
  claimCreate: vi.fn(),
  claimDelete: vi.fn(),
  claimDoc: vi.fn(),
  dispatch: vi.fn(),
  webWhere: vi.fn(),
}));

vi.mock("@functions/_deps", () => ({
  getDb: () => ({
    collection: (name: string) => {
      if (name === "register") {
        const clauses: unknown[][] = [];
        const query = {
          where: (...args: unknown[]) => { clauses.push(args); return query; },
          get: async () => {
            const field = clauses[0][0];
            const docs = Object.entries(mocks.registers)
              .filter(([, data]) => {
                if (field === "planId") return data.planId === clauses[0][2];
                if (field === "mcpDeniedLastAt") return Boolean(data.mcpDeniedLastAt);
                if (field === "expire") {
                  const ms = (data.expire as { toMillis(): number } | undefined)?.toMillis() ?? -1;
                  return ms >= (clauses[0][2] as { toMillis(): number }).toMillis()
                    && ms <= (clauses[1][2] as { toMillis(): number }).toMillis();
                }
                return false;
              })
              .map(([id, data]) => ({ id, data: () => data }));
            mocks.registerQueries.push({ clauses, docs: docs.map((d) => ({ id: d.id, data: d.data() })) });
            return { docs };
          },
        };
        return query;
      }
      if (name === "oauth_tokens") {
        return { where: (_f: string, _o: string, uid: string) => ({ limit: () => ({ get: async () => ({ size: mocks.tokens[uid] ?? 0 }) }) }) };
      }
      if (name === "usage") {
        return {
          doc: (uid: string) => ({
            collection: () => ({
              where: (...args: unknown[]) => {
                mocks.webWhere(uid, ...args);
                return {
                  get: async () => {
                    if (mocks.web[uid] === -1) throw new Error("denied");
                    return { forEach: (cb: (d: unknown) => void) => [{ data: () => ({ count: mocks.web[uid] ?? 0 }) }, { data: () => ({ count: "x" }) }].forEach(cb) };
                  },
                };
              },
            }),
          }),
        };
      }
      if (name === "users") {
        return {
          doc: (uid: string) => ({
            get: async () => {
              const user = mocks.users[uid];
              if (user === "error") throw new Error("unavailable");
              return { data: () => user };
            },
          }),
        };
      }
      if (name === "internal_digests") {
        return { doc: mocks.claimDoc };
      }
      throw new Error(`unexpected collection ${name}`);
    },
  }),
}));
vi.mock("@functions/schedules/_lifecycle", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@functions/schedules/_lifecycle")>()),
  countMcpCalls30d: async (uid: string) => mocks.mcpCalls[uid] ?? 0,
  countMcpTokens: async (uid: string) => mocks.tokens[uid] ?? 0,
}));
vi.mock("@functions/email/_helper", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@functions/email/_helper")>()),
  getAuthEmailAndName: async (uid: string) => (uid in mocks.emails ? mocks.emails[uid] : { email: `${uid}@example.com`, name: uid.toUpperCase() }),
  dispatchMailAndNotification: mocks.dispatch,
}));

const { buildLeadsDigest, sendLeadsDigest } = await import("@functions/schedules/leadsDigest.logic");

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 11, 7, 30);
const ts = (ms: number) => ({ toMillis: () => ms });

describe("buildLeadsDigest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.registerQueries = [];
    mocks.tokens = {};
    mocks.mcpCalls = {};
    mocks.web = {};
    mocks.emails = {};
    mocks.users = {};
  });

  it("esclude chi si è opposto, chi si è disiscritto e, per prudenza, chi non si riesce a leggere", async () => {
    // Arrange
    mocks.registers = {
      optedOut: { planId: "prova", start: ts(NOW - 6 * DAY), expire: ts(NOW + DAY) },
      unsubscribed: { planId: "prova", start: ts(NOW - 6 * DAY), expire: ts(NOW + DAY) },
      unreadable: { planId: "prova", start: ts(NOW - 6 * DAY), expire: ts(NOW + DAY) },
      marketingOff: { planId: "prova", start: ts(NOW - 6 * DAY), expire: ts(NOW + DAY) },
    };
    mocks.users = {
      optedOut: { leadsDigestOptOut: true },
      unsubscribed: { marketingUnsubscribedAt: ts(NOW - DAY) },
      unreadable: "error",
      marketingOff: { consents: { marketing: false } },
    };

    // Act
    const digest = await buildLeadsDigest(new Date(NOW));

    // Assert: il solo consenso marketing non dato non è un'opposizione
    expect(digest.trialsEnding.map((l) => l.email)).toEqual(["marketingOff@example.com"]);
  });

  it("classifica i contatti nelle quattro sezioni, in ordine di attività", async () => {
    // Arrange
    mocks.registers = {
      exPaid: { planId: "nessuno", downgradedFromPlan: "business", expire: ts(NOW - 10 * DAY), mcpDeniedLastAt: ts(NOW - 3_600_000), mcpDeniedCount: 4 },
      exTrial: { planId: "nessuno", downgradedFromPlan: "prova", mcpDeniedLastAt: ts(NOW - 3_600_000) },
      boughtSince: { planId: "personale", provider: "stripe", mcpDeniedLastAt: ts(NOW - 3_600_000), expire: ts(NOW + 300 * DAY) },
      endingQuiet: { planId: "prova", start: ts(NOW - 6 * DAY), expire: ts(NOW + DAY) },
      endingBusy: { planId: "prova", start: ts(NOW - 6 * DAY), expire: ts(NOW + 1.5 * DAY), mcpConnectedAt: ts(NOW - 4 * DAY), mcpFirstClient: "claude" },
      connected: { planId: "prova", start: ts(NOW - 2 * DAY), expire: ts(NOW + 5 * DAY) },
      idle: { planId: "prova", start: ts(NOW - 2 * DAY), expire: ts(NOW + 5 * DAY) },
      expiredTrial: { planId: "prova", start: ts(NOW - 8 * DAY), expire: ts(NOW - DAY) },
      renewing: { planId: "word", provider: "stripe", expire: ts(NOW + 2 * DAY) },
      teamMember: { planId: "business", provider: "team_invite", expire: ts(NOW + 2 * DAY) },
    };
    mocks.tokens = { connected: 1 };
    mocks.mcpCalls = { endingBusy: 40, connected: 3, renewing: 120 };
    mocks.web = { endingQuiet: 2, endingBusy: 5, connected: 1 };

    // Act
    const digest = await buildLeadsDigest(new Date(NOW));

    // Assert
    expect(digest.dateLabel).toBe("11 dicembre 2026");
    expect(digest.deniedNoPlan.map((l) => [l.name, l.status])).toEqual([
      ["EXPAID", "Senza piano (era Business annuale)"],
      ["EXTRIAL", "Senza piano (era prova)"],
    ]);
    expect(digest.deniedNoPlan[0].details).toEqual([
      "Ultima richiesta rifiutata il 11 dicembre 2026",
      "4 richieste rifiutate in totale",
      "Scaduto il 1 dicembre 2026",
    ]);
    expect(digest.trialsEnding.map((l) => l.name)).toEqual(["ENDINGBUSY", "ENDINGQUIET"]);
    expect(digest.trialsEnding[0].details).toEqual([
      "Collegato a Claude: 40 richieste MCP",
      "5 attività sulla piattaforma",
      "Prova fino al 12 dicembre 2026 (tra 2 giorni)",
    ]);
    expect(digest.trialsEnding[1].details[0]).toBe("MCP non collegato");
    expect(digest.trialsEnding[1].details[2]).toContain("(ultimo giorno)");
    expect(digest.trialsConnected.map((l) => l.name)).toEqual(["CONNECTED"]);
    expect(digest.trialsConnected[0].details[0]).toBe("Collegato: 3 richieste MCP");
    expect(digest.trialsNotConnected).toBe(1);
    expect(digest.paidExpiring).toEqual([{
      email: "renewing@example.com",
      name: "RENEWING",
      status: "Legal Integration annuale",
      details: ["Scade il 13 dicembre 2026", "120 richieste MCP negli ultimi 30 giorni"],
    }]);
  });

  it("salta gli utenti senza email e regge un errore sui contatori web", async () => {
    // Arrange
    mocks.registers = {
      ghost: { planId: "nessuno", mcpDeniedLastAt: ts(NOW) },
      ending: { planId: "prova", start: ts(NOW - 6 * DAY), expire: ts(NOW + DAY) },
    };
    mocks.emails = { ghost: null };
    mocks.web = { ending: -1 };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    // Act
    const digest = await buildLeadsDigest(new Date(NOW));

    // Assert
    expect(digest.deniedNoPlan).toEqual([]);
    expect(digest.trialsEnding).toHaveLength(1);
    expect(digest.trialsEnding[0].details[1]).toBe("0 attività sulla piattaforma");
    expect(warn).toHaveBeenCalledWith("LEADS_DIGEST_WEB_USAGE_READ_FAILED", { errorType: "Error" });
    warn.mockRestore();
  });

  it("usa il singolare e i dati mancanti senza inventare dettagli", async () => {
    mocks.registers = {
      once: { mcpDeniedLastAt: ts(NOW), mcpDeniedCount: 1 },
      connectedOnce: { planId: "prova", start: ts(NOW - DAY), expire: ts(NOW + 6 * DAY), mcpConnectedAt: ts(NOW), mcpFirstClient: "unknown" },
    };
    mocks.mcpCalls = { connectedOnce: 1 };
    mocks.web = { connectedOnce: 1 };

    const digest = await buildLeadsDigest(new Date(NOW));

    expect(digest.deniedNoPlan[0]).toMatchObject({ status: "Senza piano", details: ["Ultima richiesta rifiutata il 11 dicembre 2026", "1 richiesta rifiutata in totale"] });
    expect(digest.trialsConnected[0].details.slice(0, 2)).toEqual(["Collegato: 1 richiesta MCP", "1 attività sulla piattaforma"]);
  });
});

describe("sendLeadsDigest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tokens = {};
    mocks.mcpCalls = {};
    mocks.web = {};
    mocks.emails = {};
    mocks.claimCreate.mockResolvedValue(undefined);
    mocks.claimDelete.mockResolvedValue(undefined);
    mocks.claimDoc.mockReturnValue({ create: mocks.claimCreate, delete: mocks.claimDelete });
    mocks.dispatch.mockResolvedValue(undefined);
  });

  it("non invia nulla nei giorni senza contatti", async () => {
    mocks.registers = { idle: { planId: "prova", start: ts(NOW), expire: ts(NOW + 7 * DAY) } };

    await expect(sendLeadsDigest(new Date(NOW))).resolves.toEqual({ sent: false, reason: "no_leads", leads: 0 });
    expect(mocks.claimCreate).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it("invia un solo riepilogo al giorno al team", async () => {
    // Arrange
    mocks.registers = { exPaid: { planId: "nessuno", mcpDeniedLastAt: ts(NOW) } };

    // Act
    const first = await sendLeadsDigest(new Date(NOW));
    mocks.claimCreate.mockRejectedValueOnce(new Error("ALREADY_EXISTS"));
    const second = await sendLeadsDigest(new Date(NOW));

    // Assert
    expect(mocks.claimDoc).toHaveBeenCalledWith("leads_2026-12-11");
    expect(first).toEqual({ sent: true, leads: 1 });
    expect(second).toEqual({ sent: false, reason: "already_sent", leads: 1 });
    expect(mocks.dispatch).toHaveBeenCalledOnce();
    expect(mocks.dispatch).toHaveBeenCalledWith({
      to: "contatti@jurio.it",
      subject: "Contatti Jurio del 11 dicembre 2026: 1 senza piano su MCP",
      html: expect.stringContaining("exPaid@example.com"),
    });
  });

  it("libera il claim se l'invio fallisce, così il retry può ripartire", async () => {
    mocks.registers = { exPaid: { planId: "nessuno", mcpDeniedLastAt: ts(NOW) } };
    mocks.dispatch.mockRejectedValueOnce(new Error("queue down"));

    await expect(sendLeadsDigest(new Date(NOW))).rejects.toThrow("queue down");
    expect(mocks.claimDelete).toHaveBeenCalledOnce();
  });
});
