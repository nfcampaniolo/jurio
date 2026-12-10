import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  trialConnect: vi.fn(),
  trialEnding: vi.fn(),
  mcpConnected: vi.fn(),
  registerWhere: vi.fn(),
  tokensWhere: vi.fn(),
  tokensSize: { value: 0 },
  mcpGet: vi.fn(),
  users: {} as Record<string, Record<string, unknown> | undefined>,
  registers: {} as Record<string, { data: Record<string, unknown> | undefined; set: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> }>,
  txSet: vi.fn(),
  runTransaction: vi.fn(),
  collection: vi.fn(),
}));

vi.mock("@functions/_deps", () => ({
  getDb: () => ({ collection: mocks.collection, runTransaction: mocks.runTransaction }),
}));
vi.mock("@functions/email/onboarding/logic", () => ({
  enqueueTrialConnectEmail: mocks.trialConnect,
  enqueueTrialEndingEmail: mocks.trialEnding,
  enqueueMcpConnectedEmail: mocks.mcpConnected,
}));

const { pickTrialStep, recordFirstMcpConnection, sendTrialJourneyEmails } = await import("@functions/schedules/trialJourney.logic");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 10, 9);
const ts = (ms: number) => ({ toMillis: () => ms });

function registerRef(uid: string) {
  return { id: uid, set: mocks.registers[uid].set, update: mocks.registers[uid].update };
}

function setup(registers: Record<string, Record<string, unknown> | undefined>) {
  mocks.registers = Object.fromEntries(Object.entries(registers).map(([uid, data]) => [uid, {
    data,
    set: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(undefined),
  }]));
  mocks.registerWhere.mockImplementation(() => ({
    get: async () => ({
      docs: Object.entries(mocks.registers)
        .filter(([, r]) => r.data?.planId === "prova")
        .map(([uid, r]) => ({ id: uid, data: () => r.data, ref: registerRef(uid) })),
    }),
  }));
  mocks.tokensWhere.mockImplementation(() => ({ limit: () => ({ get: async () => ({ size: mocks.tokensSize.value }) }) }));
  mocks.mcpGet.mockResolvedValue({ forEach: (cb: (d: unknown) => void) => [{ data: () => ({ calls: 11 }) }].forEach(cb) });
  mocks.collection.mockImplementation((name: string) => {
    if (name === "register") return { where: mocks.registerWhere, doc: (uid: string) => registerRef(uid) };
    if (name === "users") return { doc: (uid: string) => ({ get: async () => ({ data: () => mocks.users[uid] }) }) };
    if (name === "oauth_tokens") return { where: mocks.tokensWhere };
    if (name === "mcp_usage") return { doc: () => ({ collection: () => ({ where: () => ({ get: mocks.mcpGet }) }) }) };
    throw new Error(`unexpected collection ${name}`);
  });
  mocks.runTransaction.mockImplementation(async (cb: (tx: unknown) => unknown) => cb({
    get: async (ref: { id: string }) => ({
      exists: mocks.registers[ref.id]?.data !== undefined,
      data: () => mocks.registers[ref.id]?.data,
    }),
    set: mocks.txSet,
  }));
}

const trial = (startDaysAgo: number, extra: Record<string, unknown> = {}) => ({
  planId: "prova",
  start: ts(NOW - startDaysAgo * DAY),
  expire: ts(NOW - startDaysAgo * DAY + 7 * DAY),
  ...extra,
});

describe("pickTrialStep", () => {
  const candidate = (startDaysAgo: number, extra: Partial<Parameters<typeof pickTrialStep>[0]> = {}) => ({
    startMs: NOW - startDaysAgo * DAY,
    expireMs: NOW - startDaysAgo * DAY + 7 * DAY,
    lastLifecycleEmailMs: null,
    mcpConnected: false,
    ...extra,
  });

  it.each([
    ["appena registrato", candidate(0.5), null],
    ["giorno 1, non collegato", candidate(1), "trial_connect"],
    ["giorno 4, non collegato", candidate(4), "trial_connect"],
    ["giorno 4,2, non collegato", candidate(4.2), null],
    ["giorno 4,5: ultimi 2,5 giorni", candidate(4.5), "trial_ending"],
    ["giorno 1, già collegato", candidate(1, { mcpConnected: true }), null],
    ["giorno 1, invito già inviato", candidate(1, { lifecycleEmails: { trial_connect: true } }), null],
    ["giorno 5, collegato", candidate(5, { mcpConnected: true }), "trial_ending"],
    ["giorno 5, non collegato", candidate(5), "trial_ending"],
    ["giorno 6,5", candidate(6.5), "trial_ending"],
    ["giorno 5, avviso già inviato", candidate(5, { lifecycleEmails: { trial_ending: true } }), null],
    ["prova scaduta", candidate(7.1), null],
    ["email ricevuta 10 ore fa", candidate(5, { lastLifecycleEmailMs: NOW - 10 * HOUR }), null],
    ["email ricevuta 21 ore fa", candidate(5, { lastLifecycleEmailMs: NOW - 21 * HOUR }), "trial_ending"],
  ])("%s", (_case, c, expected) => {
    expect(pickTrialStep(c, NOW)).toBe(expected);
  });
});

describe("sendTrialJourneyEmails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.users = {};
    mocks.tokensSize.value = 0;
    mocks.trialConnect.mockResolvedValue(true);
    mocks.trialEnding.mockResolvedValue(true);
  });

  it("invia l'invito a chi non è collegato e l'avviso di fine prova con l'uso MCP", async () => {
    // Arrange
    setup({
      newbie: trial(1),
      ending: trial(5, { mcpConnectedAt: ts(NOW - 3 * DAY) }),
      quiet: trial(2.5, { lifecycleEmails: { trial_connect: ts(NOW - DAY) } }),
      broken: { planId: "prova" },
      paid: { planId: "personale" },
    });

    // Act
    const summary = await sendTrialJourneyEmails(new Date(NOW));

    // Assert
    expect(mocks.registerWhere).toHaveBeenCalledWith("planId", "==", "prova");
    expect(summary).toEqual({ trials: 3, sent: { trial_connect: 1, trial_ending: 1 }, skippedConnected: 0, skippedOptOut: 0, failed: 0 });
    expect(mocks.trialConnect).toHaveBeenCalledWith({ uid: "newbie" });
    expect(mocks.trialEnding).toHaveBeenCalledWith(
      { uid: "ending", expireMs: NOW + 2 * DAY, mcpCalls: 11, mcpConnected: true }, NOW);
    expect(mocks.txSet).toHaveBeenCalledWith(
      expect.objectContaining({ id: "newbie" }),
      { lifecycleEmails: { trial_connect: expect.anything() }, lastLifecycleEmailAt: expect.anything() },
      { merge: true },
    );
  });

  it("riconosce dai token chi si era collegato prima del tracciamento, senza invitarlo", async () => {
    // Arrange
    setup({ legacy: trial(1) });
    mocks.tokensSize.value = 1;

    // Act
    const summary = await sendTrialJourneyEmails(new Date(NOW));

    // Assert
    expect(summary.skippedConnected).toBe(1);
    expect(mocks.registers.legacy.set).toHaveBeenCalledWith({ mcpConnectedAt: expect.anything() }, { merge: true });
    expect(mocks.trialConnect).not.toHaveBeenCalled();
  });

  it("a fine prova usa i token per il testo e non conta l'uso MCP di chi non è collegato", async () => {
    // Arrange
    setup({ ending: trial(5) });

    // Act
    await sendTrialJourneyEmails(new Date(NOW));

    // Assert
    expect(mocks.trialEnding).toHaveBeenCalledWith(expect.objectContaining({ mcpCalls: 0, mcpConnected: false }), NOW);
    expect(mocks.mcpGet).not.toHaveBeenCalled();
  });

  it("rispetta la disattivazione delle comunicazioni", async () => {
    // Arrange
    setup({ newbie: trial(1) });
    mocks.users.newbie = { consents: { comms: false } };

    // Act
    const summary = await sendTrialJourneyEmails(new Date(NOW));

    // Assert
    expect(summary.skippedOptOut).toBe(1);
    expect(mocks.runTransaction).not.toHaveBeenCalled();
  });

  it("non invia se nel frattempo l'utente ha comprato", async () => {
    // Arrange: la query vede la prova, la transazione vede il piano acquistato
    setup({ newbie: trial(1) });
    mocks.runTransaction.mockImplementationOnce(async (cb: (tx: unknown) => unknown) => cb({
      get: async () => ({ exists: true, data: () => ({ planId: "personale" }) }),
      set: mocks.txSet,
    }));

    // Act
    await sendTrialJourneyEmails(new Date(NOW));

    // Assert
    expect(mocks.txSet).not.toHaveBeenCalled();
    expect(mocks.trialConnect).not.toHaveBeenCalled();
  });

  it("libera il claim e prosegue se un invio fallisce; non conta chi non ha email", async () => {
    // Arrange
    setup({ first: trial(1), second: trial(5) });
    mocks.trialConnect.mockRejectedValueOnce(new Error("queue down"));
    mocks.trialEnding.mockResolvedValueOnce(false);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    // Act
    const summary = await sendTrialJourneyEmails(new Date(NOW));

    // Assert
    expect(mocks.registers.first.update).toHaveBeenCalledWith({ "lifecycleEmails.trial_connect": expect.anything() });
    expect(summary.failed).toBe(1);
    expect(summary.sent).toEqual({ trial_connect: 0, trial_ending: 0 });
    expect(error).toHaveBeenCalledWith("TRIAL_JOURNEY_EMAIL_FAILED", { errorType: "Error" });
    error.mockRestore();
  });
});

describe("recordFirstMcpConnection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.users = {};
    mocks.tokensSize.value = 1;
    mocks.mcpConnected.mockResolvedValue(true);
  });

  it("al primo collegamento registra la data e invia l'email con la fine prova", async () => {
    // Arrange
    setup({ u1: trial(1) });

    // Act
    const outcome = await recordFirstMcpConnection("u1", "claude");

    // Assert
    expect(outcome).toBe("sent");
    expect(mocks.txSet).toHaveBeenCalledWith(expect.objectContaining({ id: "u1" }), {
      mcpConnectedAt: expect.anything(),
      mcpFirstClient: "claude",
      lifecycleEmails: { mcp_connected: expect.anything() },
      lastLifecycleEmailAt: expect.anything(),
    }, { merge: true });
    expect(mocks.mcpConnected).toHaveBeenCalledWith({ uid: "u1", client: "claude", trialExpireMs: NOW + 6 * DAY });
  });

  it("per chi ha già un piano non indica una fine prova", async () => {
    setup({ u1: { planId: "business", expire: ts(NOW + 100 * DAY) } });

    await recordFirstMcpConnection("u1", "chatgpt");

    expect(mocks.mcpConnected).toHaveBeenCalledWith({ uid: "u1", client: "chatgpt", trialExpireMs: null });
  });

  it("se l'utente aveva già altri token registra il collegamento senza email", async () => {
    // Arrange
    setup({ u1: trial(1) });
    mocks.tokensSize.value = 2;

    // Act
    const outcome = await recordFirstMcpConnection("u1", "claude");

    // Assert
    expect(outcome).toBe("not_first");
    expect(mocks.txSet).toHaveBeenCalledWith(expect.anything(), { mcpConnectedAt: expect.anything(), mcpFirstClient: "claude" }, { merge: true });
    expect(mocks.mcpConnected).not.toHaveBeenCalled();
  });

  it.each([
    ["collegamento già registrato", { u1: trial(1, { mcpConnectedAt: ts(NOW - DAY) }) }, "already_recorded"],
    ["register assente", { u1: undefined }, "no_register"],
  ])("non fa nulla se: %s", async (_case, registers, expected) => {
    setup(registers);

    await expect(recordFirstMcpConnection("u1", "claude")).resolves.toBe(expected);
    expect(mocks.txSet).not.toHaveBeenCalled();
    expect(mocks.mcpConnected).not.toHaveBeenCalled();
  });

  it("rispetta la disattivazione delle comunicazioni ma registra il collegamento", async () => {
    setup({ u1: trial(1) });
    mocks.users.u1 = { consents: { comms: false } };

    await expect(recordFirstMcpConnection("u1", "claude")).resolves.toBe("opted_out");
    expect(mocks.txSet).toHaveBeenCalledWith(expect.anything(), { mcpConnectedAt: expect.anything(), mcpFirstClient: "claude" }, { merge: true });
    expect(mocks.mcpConnected).not.toHaveBeenCalled();
  });

  it("segnala gli utenti senza email e non lancia mai", async () => {
    setup({ u1: trial(1) });
    mocks.mcpConnected.mockResolvedValueOnce(false);
    await expect(recordFirstMcpConnection("u1", "claude")).resolves.toBe("no_email");

    setup({ u2: trial(1) });
    mocks.mcpConnected.mockRejectedValueOnce(new Error("queue down"));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(recordFirstMcpConnection("u2", "claude")).resolves.toBe("error");
    expect(error).toHaveBeenCalledWith("MCP_FIRST_CONNECTION_FAILED", { errorType: "Error" });
    error.mockRestore();
  });
});
