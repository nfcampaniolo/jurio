import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: { collection: vi.fn() },
  secure: vi.fn((_req: unknown, _res: unknown, handler: (uid: string) => unknown) => handler("u1")),
  flowStream: { stream: vi.fn() },
  validate: vi.fn(),
  refund: vi.fn().mockResolvedValue(undefined),
  persist: vi.fn().mockResolvedValue(undefined),
  migrate: vi.fn().mockResolvedValue(undefined),
  processDocs: vi.fn().mockResolvedValue(undefined),
  extractMetadata: vi.fn().mockResolvedValue(0),
  setupSse: vi.fn(),
  sendSse: vi.fn(),
  sendRaw: vi.fn(),
}));
vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db, sanitize: (value: unknown) => value }));
vi.mock("@functions/_utils", () => ({
  validateUserPlanAndLimits: mocks.validate, refundDailyFeature: mocks.refund, withSecureApiEndpoint: mocks.secure,
}));
vi.mock("@functions/genai/legalAgent/flow", () => ({ legalAgentFlow: { stream: vi.fn() } }));
vi.mock("@functions/genai/supportAgent/_metadata", () => ({ extractMetadataFromThread: mocks.extractMetadata }));
vi.mock("@functions/genai/legalAgent/_utils", () => ({
  setupLegalAgentSse: mocks.setupSse, sendLegalAgentSse: mocks.sendSse, sendLegalAgentSseRaw: mocks.sendRaw,
  persistLegalAgentConversation: mocks.persist, migrateChatToFascicolo: mocks.migrate, processFascicoloDocs: mocks.processDocs,
}));

import { executeLegalAgent } from "@functions/genai/legalAgent/logic";
import { legalAgentFlow } from "@functions/genai/legalAgent/flow";

describe("legal-agent endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.validate.mockResolvedValue(undefined);
    mocks.refund.mockResolvedValue(undefined);
    mocks.persist.mockResolvedValue(undefined);
    mocks.migrate.mockResolvedValue(undefined);
    mocks.processDocs.mockResolvedValue(undefined);
  });

  it("rejects missing prompts before database operations", async () => {
    const req = { body: {}, on: vi.fn() };
    const res = { on: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    await executeLegalAgent(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "Bad Request", details: "Parametro 'prompt' mancante." });
    expect(mocks.db.collection).not.toHaveBeenCalled();
  });

  it("validates migration inputs and delegates a complete migration", async () => {
    const req = { body: { action: "migrate", old_chat_uuid: "chat-1", new_fascicolo_uuid: "case-1", title: "Case" }, on: vi.fn() };
    const res = { on: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    await executeLegalAgent(req as never, res as never);
    expect(mocks.migrate).toHaveBeenCalledWith({
      uid: "u1", oldChatId: "chat-1", newFascicoloId: "case-1", title: "Case",
    });
    expect(mocks.extractMetadata).toHaveBeenCalledWith("case-1", "chat-1");
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });

  it("completes the migration even if metadata extraction fails", async () => {
    mocks.extractMetadata.mockRejectedValueOnce(new Error("llm down"));
    const req = { body: { action: "migrate", old_chat_uuid: "chat-1", new_fascicolo_uuid: "case-1" }, on: vi.fn() };
    const res = { on: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    vi.spyOn(console, "error").mockImplementation(() => {});
    await executeLegalAgent(req as never, res as never);
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });

  it("loads history, streams a response and persists the completed chat", async () => {
    const historyMessages = {
      orderBy: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), get: vi.fn().mockResolvedValue({ empty: true, docs: [] }),
      doc: vi.fn(() => ({ id: "msg-1" })),
    };
    const chatRef = { collection: vi.fn(() => historyMessages) };
    mocks.db.collection.mockImplementation((name: string) => name === "register"
      ? { doc: () => ({ get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ planId: "business" }) }) }) }
      : { doc: () => chatRef });
    const telemetria = { durata_ms: 1200, modelli: ["vertexai/gemini-3.5-flash"] };
    vi.mocked(legalAgentFlow.stream).mockReturnValue({
      stream: (async function* () { yield { status: "working" }; })(),
      output: Promise.resolve({ risposta: "answer", fonti: [], telemetria }),
    } as never);
    const req = {
      body: { prompt: "  question ", context: { chat_uuid: "chat-1" }, docs: [" d1 ", "", 3], filters: "not-array" },
      on: vi.fn(),
    };
    const res = { on: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), writableEnded: false, end: vi.fn(), headersSent: true };
    await executeLegalAgent(req as never, res as never);
    expect(mocks.validate).toHaveBeenCalledWith("u1", "legal_agent", expect.objectContaining({ exists: true }));
    expect(legalAgentFlow.stream).toHaveBeenCalledWith(expect.objectContaining({
      prompt: "question", docs: [" d1 "], filters: [], history: [], isFirstMessage: true,
      userId: "u1", fascicoloId: null, continuation: false, planId: "business",
    }));
    expect(mocks.persist).toHaveBeenCalledWith(expect.objectContaining({
      uid: "u1", prompt: "question", parentId: "chat-1", isFirstMessage: true,
      requestedAt: expect.any(Date), telemetria, modelMessageId: "msg-1",
    }));
    // Task 9: il browser riceve l'id della risposta salvata (per il feedback), non la telemetria.
    expect(mocks.sendSse).toHaveBeenCalledWith(res, { result: { risposta: "answer", fonti: [], messaggioId: "msg-1" } });
    expect(mocks.persist.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.sendSse.mock.invocationCallOrder[mocks.sendSse.mock.calls.findIndex(([, payload]) => "result" in payload)]
    );
    expect(res.end).toHaveBeenCalledOnce();
    expect(mocks.refund).not.toHaveBeenCalled();
  });

  it("task 9: refunds the usage when the browser disconnects before the answer", async () => {
    const historyMessages = {
      orderBy: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), get: vi.fn().mockResolvedValue({ empty: true, docs: [] }),
      doc: vi.fn(() => ({ id: "msg-1" })),
    };
    mocks.db.collection.mockImplementation((name: string) => name === "register"
      ? { doc: () => ({ get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ planId: "business" }) }) }) }
      : { doc: () => ({ collection: vi.fn(() => historyMessages) }) });
    let close: () => void = () => undefined;
    vi.mocked(legalAgentFlow.stream).mockReturnValue({
      stream: (async function* () { close(); yield { status: "working" }; })(),
      output: new Promise(() => undefined),
    } as never);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const req = { body: { prompt: "question", context: { chat_uuid: "chat-1" } }, on: vi.fn() };
    const res = {
      on: vi.fn((event: string, handler: () => void) => { if (event === "close") close = handler; }),
      status: vi.fn().mockReturnThis(), json: vi.fn(), writableEnded: false, end: vi.fn(), headersSent: true,
    };

    await executeLegalAgent(req as never, res as never);

    expect(mocks.persist).not.toHaveBeenCalled();
    expect(mocks.refund).toHaveBeenCalledWith("u1", "legal_agent", expect.any(Date));
    warn.mockRestore();
  });

  it("task 9: without a saved message the result carries no message id", async () => {
    const historyMessages = {
      orderBy: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), get: vi.fn().mockResolvedValue({ empty: true, docs: [] }),
      doc: vi.fn(() => ({ id: "msg-1" })),
    };
    mocks.db.collection.mockImplementation((name: string) => name === "register"
      ? { doc: () => ({ get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ planId: "business" }) }) }) }
      : { doc: () => ({ collection: vi.fn(() => historyMessages) }) });
    vi.mocked(legalAgentFlow.stream).mockReturnValue({
      stream: (async function* () { yield { status: "working" }; })(),
      output: Promise.resolve({ risposta: "answer", fonti: [] }),
    } as never);
    mocks.persist.mockRejectedValueOnce(new Error("write failed"));
    const req = { body: { prompt: "question", context: { chat_uuid: "chat-1" } }, on: vi.fn() };
    const res = { on: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), writableEnded: false, end: vi.fn(), headersSent: true };

    await executeLegalAgent(req as never, res as never);

    expect(mocks.sendSse).toHaveBeenCalledWith(res, { result: { risposta: "answer", fonti: [] } });
    expect(mocks.refund).not.toHaveBeenCalled();
  });

  it("sends an explicit error and refunds the usage when the flow produces no answer", async () => {
    const historyMessages = { orderBy: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), get: vi.fn().mockResolvedValue({ empty: true, docs: [] }) };
    const chatRef = { collection: vi.fn(() => historyMessages) };
    mocks.db.collection.mockImplementation((name: string) => name === "register"
      ? { doc: () => ({ get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ planId: "business" }) }) }) }
      : { doc: () => chatRef });
    const failure = new Error("Non è stato possibile generare la risposta a questa richiesta.");
    const output = Promise.reject(failure);
    output.catch(() => undefined);
    vi.mocked(legalAgentFlow.stream).mockReturnValue({
      stream: (async function* () { yield { status: "working" }; })(),
      output,
    } as never);
    const req = { body: { prompt: "question", context: { chat_uuid: "chat-1" } }, on: vi.fn() };
    const res = { on: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), writableEnded: false, end: vi.fn(), headersSent: true };

    await executeLegalAgent(req as never, res as never);

    expect(mocks.sendSse).toHaveBeenCalledWith(res, { error: { message: failure.message } });
    expect(mocks.sendSse).not.toHaveBeenCalledWith(res, expect.objectContaining({ result: expect.anything() }));
    expect(mocks.persist).not.toHaveBeenCalled();
    expect(mocks.refund).toHaveBeenCalledWith("u1", "legal_agent", expect.any(Date));
  });
  it("passes the decision numbers of the saved sources with the history (Continua × citations)", async () => {
    const docs = [
      { data: () => ({ role: "model", content: "Risposta precedente.", sources: [{ numero_sentenza: "3131/2024" }, { identificativo: "comparsa.docx" }, {}] }) },
      { data: () => ({ role: "user", content: "Domanda" }) },
    ];
    const historyMessages = {
      orderBy: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), get: vi.fn().mockResolvedValue({ empty: false, docs }),
      doc: vi.fn(() => ({ id: "msg-1" })),
    };
    mocks.db.collection.mockImplementation((name: string) => name === "register"
      ? { doc: () => ({ get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ planId: "business" }) }) }) }
      : { doc: () => ({ collection: vi.fn(() => historyMessages) }) });
    vi.mocked(legalAgentFlow.stream).mockReturnValue({
      stream: (async function* () { yield { status: "working" }; })(),
      output: Promise.resolve({ risposta: "answer", fonti: [] }),
    } as never);
    const res = { on: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), writableEnded: false, end: vi.fn(), headersSent: true };

    await executeLegalAgent({ body: { prompt: "Continua", context: { chat_uuid: "chat-1" }, continuation: true }, on: vi.fn() } as never, res as never);

    expect(historyMessages.limit).toHaveBeenCalledWith(6);
    expect(legalAgentFlow.stream).toHaveBeenCalledWith(expect.objectContaining({
      history: [
        { role: "user", content: "Domanda" },
        { role: "model", content: "Risposta precedente.", decisioni: ["3131/2024", "comparsa.docx"] },
      ],
    }));
  });

  it("reads a longer history when the free mode is on", async () => {
    vi.stubEnv("LEGAL_AGENT_FREE", "true");
    const historyMessages = {
      orderBy: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), get: vi.fn().mockResolvedValue({ empty: true, docs: [] }),
      doc: vi.fn(() => ({ id: "msg-1" })),
    };
    mocks.db.collection.mockImplementation((name: string) => name === "register"
      ? { doc: () => ({ get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ planId: "business" }) }) }) }
      : { doc: () => ({ collection: vi.fn(() => historyMessages) }) });
    vi.mocked(legalAgentFlow.stream).mockReturnValue({
      stream: (async function* () { yield { status: "working" }; })(),
      output: Promise.resolve({ risposta: "answer", fonti: [] }),
    } as never);
    const res = { on: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), writableEnded: false, end: vi.fn(), headersSent: true };
    await executeLegalAgent({ body: { prompt: "Domanda", context: { chat_uuid: "chat-1" } }, on: vi.fn() } as never, res as never);
    vi.unstubAllEnvs();
    expect(historyMessages.limit).toHaveBeenCalledWith(30);
  });
});
