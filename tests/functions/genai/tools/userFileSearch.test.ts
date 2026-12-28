import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: { collection: vi.fn(), getAll: vi.fn() },
  embed: vi.fn(),
  increment: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@functions/genai/_config", () => ({
  ai: { defineTool: (_config: unknown, handler: unknown) => handler },
  CFG: { limits: { maxDbLimit: 5, maxDocsPerInQuery: 30 }, ragDistance: { document: 0.6 } },
}));
vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db }));
vi.mock("@functions/genai/tools/_helper", () => ({
  createResearchEmbedding: mocks.embed, safeIncrementRagCounter: mocks.increment,
}));

import { readAttachedDocumentsInOrder, userFileSearch, withoutOverlap } from "@functions/genai/tools/userFileSearch";

describe("userFileSearch tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.embed.mockResolvedValue([1, 0]);
    mocks.increment.mockResolvedValue(undefined);
  });

  it("requires an authenticated user before embedding or database access", async () => {
    const handler = userFileSearch as unknown as (input: { query: string }, options?: unknown) => Promise<unknown>;
    await expect(handler({ query: "documento" }, { context: { docs: ["a"] } }))
      .resolves.toEqual([{ error: "Autenticazione mancante." }]);
    expect(mocks.embed).not.toHaveBeenCalled();
    expect(mocks.db.collection).not.toHaveBeenCalled();
  });

  it("returns ranked unique owner/shared chunks and increments only returned IDs", async () => {
    const docs = [
      { id: "chunk-2", distance: 0.2, data: () => ({ parentId: "file", text: "second", index: 2, user: "u1" }) },
      { id: "chunk-1", distance: 0.1, data: () => ({ parentId: "file", text: "first", index: 1, user: "u1" }) },
    ];
    const vectorQuery = { get: vi.fn().mockResolvedValue({ docs }) };
    const base = {
      where: vi.fn().mockReturnThis(),
      findNearest: vi.fn(() => vectorQuery),
    };
    mocks.db.collection.mockReturnValue(base);
    const handler = userFileSearch as unknown as (input: { query: string }, options?: unknown) => Promise<unknown>;
    const result = await handler(
      { query: "  contratto   locazione " },
      { context: { userId: "u1", docs: ["file", "", 3], dbLimit: 1 } },
    );
    expect(mocks.embed).toHaveBeenCalledWith("u1", "contratto locazione");
    expect(base.where).toHaveBeenCalledWith("user", "==", "u1");
    expect(base.where).toHaveBeenCalledWith("parentId", "in", ["file"]);
    expect(base.where).toHaveBeenCalledWith("visibleTo", "array-contains", "u1");
    expect(result).toEqual([{
      id: "chunk-1", documentId: "file", fileName: "Documento utente", paragraphText: "first",
      originalPosition: 1, _distance: 0.1, _score: 0.9, _type: "document_chunk", sourceType: "document",
    }]);
    expect(mocks.increment).toHaveBeenCalledWith("document_chunks", ["chunk-1"]);
  });

  it("returns an empty-results message and maps database failures to a safe error", async () => {
    const query = { get: vi.fn().mockResolvedValue({ docs: [] }) };
    const base = { where: vi.fn().mockReturnThis(), findNearest: vi.fn(() => query) };
    mocks.db.collection.mockReturnValue(base);
    const handler = userFileSearch as unknown as (input: { query: string }, options?: unknown) => Promise<unknown>;
    await expect(handler({ query: "contratto" }, { context: { userId: "u1" } }))
      .resolves.toEqual([{ message: "Nessun paragrafo rilevante trovato nei documenti accessibili." }]);

    mocks.db.collection.mockImplementationOnce(() => { throw new Error("database unavailable"); });
    await expect(handler({ query: "contratto" }, { context: { userId: "u1" } }))
      .resolves.toEqual([{ error: "Errore temporaneo durante la consultazione dell'archivio utente." }]);
  });

  it("falls back to the leading chunks of attached documents when the query is generic", async () => {
    const vectorQuery = { get: vi.fn().mockResolvedValue({ docs: [] }) };
    const base = {
      where: vi.fn().mockReturnThis(),
      findNearest: vi.fn(() => vectorQuery),
      doc: vi.fn((id: string) => ({ id })),
    };
    mocks.db.collection.mockReturnValue(base);
    mocks.db.getAll.mockResolvedValueOnce([
      { id: "file_chunk_0", exists: true, data: () => ({ parentId: "file", text: "inizio", index: 0, user: "u1", nome_file: "atto.pdf" }) },
      { id: "file_chunk_1", exists: true, data: () => ({ parentId: "file", text: "altro", index: 1, user: "other" }) },
      { id: "file_chunk_2", exists: false, data: () => undefined },
    ]);
    const handler = userFileSearch as unknown as (input: { query: string }, options?: unknown) => Promise<unknown>;
    const result = await handler({ query: "riesci a leggere l'allegato?" }, { context: { userId: "u1", docs: ["file"] } });

    expect(base.doc).toHaveBeenCalledWith("file_chunk_0");
    expect(base.doc).toHaveBeenCalledWith("file_chunk_2");
    expect(result).toEqual([expect.objectContaining({
      id: "file_chunk_0", documentId: "file", fileName: "atto.pdf", paragraphText: "inizio", _type: "document_chunk",
    })]);
    expect(mocks.increment).toHaveBeenCalledWith("document_chunks", ["file_chunk_0"]);
  });

  it("reports the processing state of attached documents without chunks", async () => {
    const vectorQuery = { get: vi.fn().mockResolvedValue({ docs: [] }) };
    const base = { where: vi.fn().mockReturnThis(), findNearest: vi.fn(() => vectorQuery), doc: vi.fn((id: string) => ({ id })) };
    mocks.db.collection.mockReturnValue(base);
    mocks.db.getAll
      .mockResolvedValueOnce([{ exists: false, data: () => undefined }])
      .mockResolvedValueOnce([
        { exists: true, data: () => ({ user: "u1", nome_file: "a.pdf", isEmbeddingFinished: false }) },
        { exists: true, data: () => ({ user: "u1", nome_file: "b.pdf", isEmbeddingFailed: true }) },
        { exists: true, data: () => ({ visibleTo: ["u1"], nome_file: "c.pdf", isEmbeddingFinished: true }) },
        { exists: true, data: () => ({ user: "intruder", nome_file: "d.pdf" }) },
      ]);
    const handler = userFileSearch as unknown as (input: { query: string }, options?: unknown) => Promise<unknown>;
    const result = await handler({ query: "leggi" }, { context: { userId: "u1", docs: ["a", "b", "c", "d"] } });

    expect(result).toEqual([
      { message: expect.stringContaining("a.pdf: il documento è ancora in fase di elaborazione") },
      { message: expect.stringContaining("b.pdf: l'elaborazione del documento non è andata a buon fine") },
      { message: expect.stringContaining("c.pdf: il documento non contiene testo leggibile") },
    ]);
  });

  it("con un fascicolo: un solo array-contains per query, chunk condivisi filtrati in memoria", async () => {
    const chunk = (id: string, fascicoloIds: string[], distance = 0.1) => ({
      id, distance, data: () => ({ parentId: id, text: id, index: 0, fascicoloIds }),
    });
    const queries: { filters: unknown[][]; limit?: number }[] = [];
    const makeQuery = (filters: unknown[][]) => ({
      where: (...args: unknown[]) => makeQuery([...filters, args]),
      findNearest: (opts: { limit: number }) => {
        queries.push({ filters, limit: opts.limit });
        const shared = filters.some((f) => f[0] === "visibleTo");
        return {
          get: async () => ({
            docs: shared ? [chunk("condiviso-ok", ["f1"]), chunk("condiviso-altro", ["f2"])] : [chunk("mio", ["f1"], 0.2)],
          }),
        };
      },
    });
    mocks.db.collection.mockReturnValue(makeQuery([]));
    const handler = userFileSearch as unknown as (input: { query: string }, options?: unknown) => Promise<unknown>;
    const result = (await handler({ query: "canone" }, { context: { userId: "u1", fascicoloId: "f1", dbLimit: 5 } })) as {
      id: string;
    }[];
    for (const q of queries) {
      expect(q.filters.filter((f) => f[1] === "array-contains")).toHaveLength(1);
    }
    expect(queries.find((q) => q.filters.some((f) => f[0] === "visibleTo"))?.limit).toBe(30);
    expect(result.map((r) => r.id)).toEqual(["condiviso-ok", "mio"]);
  });

  it("una query fallita non annulla i risultati delle altre", async () => {
    const ok = { get: vi.fn().mockResolvedValue({ docs: [
      { id: "c1", distance: 0.1, data: () => ({ parentId: "d", text: "t", index: 0 }) },
    ] }) };
    const ko = { get: vi.fn().mockRejectedValue(new Error("FAILED_PRECONDITION")) };
    let call = 0;
    const base = { where: vi.fn().mockReturnThis(), findNearest: vi.fn(() => (call++ === 0 ? ok : ko)) };
    mocks.db.collection.mockReturnValue(base);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = userFileSearch as unknown as (input: { query: string }, options?: unknown) => Promise<unknown>;
    const result = (await handler({ query: "canone" }, { context: { userId: "u1" } })) as { id: string }[];
    expect(result.map((r) => r.id)).toEqual(["c1"]);
    expect(console.error).toHaveBeenCalledWith("USER_FILE_SEARCH_QUERY_FAILED", { errorType: "Error" });
  });
});

describe("readAttachedDocumentsInOrder (document review)", () => {
  const chunkSnap = (id: string, data: Record<string, unknown> | null) =>
    ({ id, exists: data !== null, data: () => data ?? undefined });
  const batch = (start: number, count: number, text: (i: number) => string, user = "u1") =>
    Array.from({ length: 10 }, (_, k) => {
      const i = start + k;
      return chunkSnap(`file_chunk_${i}`, i < count ? { parentId: "file", text: text(i), index: i, user, nome_file: "atto.pdf" } : null);
    });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.db.collection.mockReturnValue({ doc: vi.fn((id: string) => ({ id })) });
  });

  it("reads every chunk in order until the first missing one", async () => {
    // Testi sintetici.
    mocks.db.getAll
      .mockResolvedValueOnce(batch(0, 12, (i) => `parte ${i}`))
      .mockResolvedValueOnce(batch(10, 12, (i) => `parte ${i}`));
    const read = await readAttachedDocumentsInOrder(["file"], "u1", 60000);
    expect(read.truncated).toBe(false);
    expect(read.chunks).toHaveLength(12);
    expect(read.text.startsWith("=== DOCUMENTO: atto.pdf ===\nparte 0\nparte 1\n")).toBe(true);
    expect(read.text.endsWith("parte 11")).toBe(true);
  });

  it("joins overlapping chunks without repeating the shared part", async () => {
    const shared = "La presente clausola resta in comune tra i due frammenti.";
    const texts = [`Art. 1. ${shared}`, `${shared} Art. 2. Fine del contratto.`, "Fine del contratto."];
    mocks.db.getAll.mockResolvedValueOnce(batch(0, 3, (i) => texts[i]));
    const read = await readAttachedDocumentsInOrder(["file"], "u1", 60000, { joinOverlaps: true });
    expect(read.text).toBe(`=== DOCUMENTO: atto.pdf ===\nArt. 1. ${shared} Art. 2. Fine del contratto.`);
    expect(read.chunks).toHaveLength(3);
  });

  it("keeps the text of chunks without a real overlap", () => {
    expect(withoutOverlap("fine del primo", "o secondo inizio")).toBe("o secondo inizio");
    expect(withoutOverlap("testo comune abbastanza lungo", "\uFFFDtesto comune abbastanza lungo e seguito")).toBe(" e seguito");
  });

  it("stops at the character limit and marks the text as truncated", async () => {
    mocks.db.getAll.mockResolvedValueOnce(batch(0, 10, () => "x".repeat(40)));
    const read = await readAttachedDocumentsInOrder(["file"], "u1", 100);
    expect(read.truncated).toBe(true);
    expect(read.text.replace(/^=== .* ===\n/, "").replace(/\n/g, "")).toHaveLength(100);
  });

  it("does not read chunks the user cannot access", async () => {
    mocks.db.getAll.mockResolvedValueOnce(batch(0, 3, () => "riservato", "other"));
    const read = await readAttachedDocumentsInOrder(["file"], "u1", 60000);
    expect(read.text).toBe("");
    expect(read.chunks).toHaveLength(0);
  });
});
