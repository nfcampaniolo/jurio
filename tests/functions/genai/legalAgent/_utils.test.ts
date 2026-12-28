import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: { batch: vi.fn(), collection: vi.fn(), getAll: vi.fn() },
  batch: { set: vi.fn(), update: vi.fn(), delete: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) },
  docRef: { id: "doc-1" },
  chunkDoc: { ref: { id: "chunk-1" } },
}));
vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db, sanitize: (value: unknown) => value }));

import {
  migrateChatToFascicolo, persistLegalAgentConversation, processFascicoloDocs, sendLegalAgentSse, sendLegalAgentSseRaw,
  setupLegalAgentSse,
} from "@functions/genai/legalAgent/_utils";

describe("legal-agent response helpers", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.db.batch.mockReturnValue(mocks.batch);
    mocks.batch.commit.mockResolvedValue(undefined);
  });

  it("sets SSE headers and writes JSON or raw event payloads only while open", () => {
    const res = { setHeader: vi.fn(), flushHeaders: vi.fn(), writableEnded: false, write: vi.fn() };
    setupLegalAgentSse(res as never);
    sendLegalAgentSse(res as never, { message: "ok" });
    sendLegalAgentSseRaw(res as never, "[DONE]");
    expect(res.setHeader).toHaveBeenCalledWith("Content-Type", "text/event-stream");
    expect(res.flushHeaders).toHaveBeenCalledOnce();
    expect(res.write).toHaveBeenNthCalledWith(1, 'data: {"message":"ok"}\n\n');
    res.writableEnded = true;
    sendLegalAgentSse(res as never, "ignored");
    sendLegalAgentSseRaw(res as never, "ignored");
    expect(res.write).toHaveBeenCalledTimes(2);
  });

  it("persists user and assistant messages plus the parent timestamp in one batch", async () => {
    const messages = { doc: vi.fn(() => ({ id: "message" })) };
    const chatRef = { set: vi.fn(), get: vi.fn(async () => ({ exists: true })) };
    const collection = {
      doc: vi.fn(() => ({
        collection: vi.fn(() => ({ doc: vi.fn(() => ({ id: "message" })) })),
        ...chatRef,
      })),
    };
    mocks.db.collection.mockReturnValue(collection);
    await persistLegalAgentConversation({
      uid: "u1", prompt: "Question", result: { risposta: "Answer", fonti: [{ id: "s1" }] },
      messagesRef: messages as never, parentId: "chat-1", isFascicolo: false,
      threadId: null, isFirstMessage: false,
    });
    expect(mocks.batch.set).toHaveBeenCalledTimes(3);
    expect(mocks.batch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      role: "model", content: "Answer", finishReason: null, incomplete: false,
    }));
    expect(mocks.batch.commit).toHaveBeenCalledOnce();
  });

  it("stores the finish reason and the incomplete flag with the model answer", async () => {
    const messages = { doc: vi.fn(() => ({ id: "message" })) };
    mocks.db.collection.mockReturnValue({ doc: vi.fn(() => ({ collection: vi.fn(), get: vi.fn(async () => ({ exists: true })) })) });
    await persistLegalAgentConversation({
      uid: "u1", prompt: "Question", result: { risposta: "Testo interrotto", fonti: [], motivoFine: "length", incompleta: true },
      messagesRef: messages as never, parentId: "chat-1", isFascicolo: false,
      threadId: null, isFirstMessage: false,
    });
    expect(mocks.batch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      role: "model", content: "Testo interrotto", finishReason: "length", incomplete: true,
    }));
  });

  it("persists generated titles on new fascicolo threads and retains a caller's parent title", async () => {
    const threadRef = { id: "thread-1", get: vi.fn(async () => ({ exists: true })) };
    const fascicoloRef = {
      collection: vi.fn(() => ({ doc: vi.fn(() => threadRef) })),
      get: vi.fn(async () => ({ exists: true })),
    };
    mocks.db.collection.mockReturnValue({ doc: vi.fn(() => fascicoloRef) });
    await persistLegalAgentConversation({
      uid: "u1", prompt: "Question", result: { risposta: "Answer", titoloGenerato: "Generated title" },
      messagesRef: { doc: vi.fn(() => ({ id: "message" })) } as never,
      parentId: "case-1", isFascicolo: true, threadId: "thread-1", isFirstMessage: true,
      contextTitle: "  Existing case title ",
    });
    expect(mocks.batch.set).toHaveBeenCalledWith(threadRef, expect.objectContaining({ title: "Generated title" }), { merge: true });
    expect(mocks.batch.set).toHaveBeenCalledWith(fascicoloRef, expect.objectContaining({ title: "Existing case title" }), { merge: true });
    expect(mocks.batch.commit).toHaveBeenCalledOnce();
  });

  it("task 9: timestamps the question at arrival, saves telemetry and the announced id, sets createdAt only on creation", async () => {
    const messages = { doc: vi.fn((id?: string) => ({ id: id ?? "auto" })) };
    const threadRef = { id: "thread-1", get: vi.fn(async () => ({ exists: false })) };
    const fascicoloRef = { id: "case-1", collection: vi.fn(() => ({ doc: vi.fn(() => threadRef) })), get: vi.fn(async () => ({ exists: true })) };
    mocks.db.collection.mockReturnValue({ doc: vi.fn(() => fascicoloRef) });
    const requestedAt = new Date(Date.now() - 30_000);
    const telemetria = { durata_ms: 29_000, modelli: ["vertexai/gemini-3.5-flash"] };

    await persistLegalAgentConversation({
      uid: "u1", prompt: "Domanda", result: { risposta: "Risposta.", fonti: [] },
      messagesRef: messages as never, parentId: "case-1", isFascicolo: true, threadId: "thread-1", isFirstMessage: true,
      requestedAt, telemetria, modelMessageId: "msg-42",
    });

    const sets = mocks.batch.set.mock.calls;
    const user = sets.find(([, data]) => data.role === "user")!;
    const model = sets.find(([, data]) => data.role === "model")!;
    expect(user[1].timestamp.toMillis()).toBe(requestedAt.getTime());
    expect(model[1].timestamp.toMillis() - requestedAt.getTime()).toBeGreaterThanOrEqual(30_000);
    expect(model[0]).toEqual({ id: "msg-42" });
    expect(model[1].telemetry).toEqual(telemetria);
    // Thread nuovo: createdAt; fascicolo già esistente: nessun createdAt.
    expect(sets.some(([ref, data]) => ref === threadRef && "createdAt" in data)).toBe(true);
    expect(sets.some(([ref, data]) => ref === fascicoloRef && "createdAt" in data)).toBe(false);
  });

  it("task 9: a new chat receives createdAt", async () => {
    const chatRef = { id: "chat-1", get: vi.fn(async () => ({ exists: false })) };
    mocks.db.collection.mockReturnValue({ doc: vi.fn(() => chatRef) });
    await persistLegalAgentConversation({
      uid: "u1", prompt: "Domanda", result: { risposta: "Risposta.", fonti: [] },
      messagesRef: { doc: vi.fn(() => ({ id: "m" })) } as never, parentId: "chat-1", isFascicolo: false, threadId: null, isFirstMessage: true,
    });
    expect(mocks.batch.set).toHaveBeenCalledWith(chatRef, expect.objectContaining({ createdAt: expect.anything() }), { merge: true });
  });

  it("Rigenera: deletes the replaced messages in the same batch that saves the new ones", async () => {
    mocks.db.collection.mockReturnValue({ doc: vi.fn(() => ({ get: vi.fn(async () => ({ exists: true })) })) });
    const replaced = [{ id: "old-answer" }, { id: "old-question" }];
    await persistLegalAgentConversation({
      uid: "u1", prompt: "Domanda", result: { risposta: "Nuova", fonti: [] }, messagesRef: { doc: vi.fn(() => ({ id: "m" })) } as never,
      parentId: "chat-1", isFascicolo: false, threadId: null, isFirstMessage: false, replacedRefs: replaced as never,
    });
    expect(mocks.batch.delete.mock.calls.map(([ref]) => ref)).toEqual(replaced);
    expect(mocks.batch.commit).toHaveBeenCalledOnce();
  });

  it("skips missing fascicoli, non-array docs, and empty document lists", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await processFascicoloDocs("", ["doc-1"]);
    await processFascicoloDocs("f1", []);
    await processFascicoloDocs("f1", null as unknown as string[]);

    expect(mocks.db.batch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(3);
  });

  it("associates the fascicolo with each document and its chunks", async () => {
    const documentRefs = [{ id: "doc-1" }, { id: "doc-2" }];
    const documents = { doc: vi.fn((id: string) => documentRefs[id === "doc-1" ? 0 : 1]) };
    const chunks = {
      where: vi.fn().mockReturnThis(),
      get: vi.fn().mockResolvedValue({
        forEach: (callback: (doc: typeof mocks.chunkDoc) => void) => callback(mocks.chunkDoc),
      }),
    };
    mocks.db.collection.mockImplementation((name: string) => name === "documents" ? documents : chunks);
    mocks.db.getAll.mockResolvedValue([
      { id: "doc-1", exists: true, get: () => ["other"] },
      { id: "doc-2", exists: true, get: () => undefined },
    ]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await processFascicoloDocs("f1", ["doc-1", "doc-2"]);

    expect(documents.doc).toHaveBeenNthCalledWith(1, "doc-1");
    expect(documents.doc).toHaveBeenNthCalledWith(2, "doc-2");
    expect(chunks.where).toHaveBeenNthCalledWith(1, "parentId", "==", "doc-1");
    expect(chunks.where).toHaveBeenNthCalledWith(2, "parentId", "==", "doc-2");
    expect(mocks.batch.update).toHaveBeenCalledTimes(4);
    expect(mocks.batch.commit).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledOnce();
  });

  it("skips documents already linked to the fascicolo", async () => {
    mocks.db.collection.mockReturnValue({ doc: vi.fn((id: string) => ({ id })) });
    mocks.db.getAll.mockResolvedValue([{ id: "doc-1", exists: true, get: () => ["f1"] }]);
    await processFascicoloDocs("f1", ["doc-1", "doc-1"]);
    expect(mocks.db.batch).not.toHaveBeenCalled();
  });

  it("rejects attempts to migrate a chat owned by another user", async () => {
    const oldChat = { get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ user: "other-user" }) }) };
    const fascicolo = { get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ user: "u1" }) }) };
    mocks.db.collection.mockImplementation((name: string) => ({ doc: () => name === "chats" ? oldChat : fascicolo }));
    await expect(migrateChatToFascicolo({
      uid: "u1", oldChatId: "chat-1", newFascicoloId: "case-1",
    })).rejects.toThrow("Accesso alla chat sorgente negato.");
    expect(mocks.db.batch).not.toHaveBeenCalled();
  });

  it("rejects missing migration chats and destination fascicoli owned by someone else", async () => {
    const absentChat = { get: vi.fn().mockResolvedValue({ exists: false }) };
    const ownedChat = { get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ user: "u1", title: "Chat" }) }) };
    const foreignFascicolo = { get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ user: "u2" }) }) };
    mocks.db.collection.mockImplementation((name: string) => ({ doc: () => name === "chats" ? absentChat : foreignFascicolo }));
    await expect(migrateChatToFascicolo({ uid: "u1", oldChatId: "absent", newFascicoloId: "case" }))
      .rejects.toThrow("Chat sorgente non trovata.");
    mocks.db.collection.mockImplementation((name: string) => ({ doc: () => name === "chats" ? ownedChat : foreignFascicolo }));
    await expect(migrateChatToFascicolo({ uid: "u1", oldChatId: "chat", newFascicoloId: "case" }))
      .rejects.toThrow("Accesso al fascicolo destinazione negato.");
  });

  it("propagates failures while associating fascicolo document chunks", async () => {
    const documents = { doc: vi.fn(() => ({ id: "document" })) };
    const chunks = { where: vi.fn().mockReturnThis(), get: vi.fn().mockRejectedValue(new Error("query failed")) };
    mocks.db.collection.mockImplementation((name: string) => name === "documents" ? documents : chunks);
    mocks.db.getAll.mockResolvedValue([{ id: "document", exists: true, get: () => [] }]);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(processFascicoloDocs("case-1", ["document"])).rejects.toThrow("query failed");
    expect(error).toHaveBeenCalledOnce();
  });
});
