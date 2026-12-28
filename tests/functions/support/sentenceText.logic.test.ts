import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const mocks = vi.hoisted(() => {
  const sentenceGet = vi.fn();
  const cacheGet = vi.fn();
  const cacheSet = vi.fn();
  const collection = vi.fn((name: string) => ({
    doc: vi.fn(() => (name === "sentences" ? { get: sentenceGet } : { get: cacheGet, set: cacheSet })),
  }));
  return {
    sentenceGet,
    cacheGet,
    cacheSet,
    collection,
    getDb: vi.fn(() => ({ collection })),
    secureEndpoint: vi.fn(async (_req: unknown, _res: unknown, handler: (uid: string) => Promise<void>) => {
      try {
        await handler("user-1");
      } catch (err) {
        mocks.handledError = err;
      }
    }),
    handledError: undefined as unknown,
    validate: vi.fn(),
    extractRaw: vi.fn(),
    logSafeError: vi.fn(),
  };
});

vi.mock("@functions/_deps", () => ({ getDb: mocks.getDb }));
vi.mock("@functions/_utils", () => ({
  withSecureApiEndpoint: mocks.secureEndpoint,
  validateUserPlanAndLimits: mocks.validate,
}));
vi.mock("@functions/_logging", () => ({ logSafeError: mocks.logSafeError }));
vi.mock("@functions/support/pdfText", () => ({
  extractRawPdfTextFromStorage: mocks.extractRaw,
  MAX_PDF_SIZE_BYTES: 30 * 1024 * 1024,
}));
vi.mock("firebase-admin/firestore", () => ({ FieldValue: { serverTimestamp: () => "ts" } }));

const { executeGetSentenceText, SENTENCE_TEXT_CACHE } = await import("@functions/support/sentenceText.logic");
const { SENTENCE_TEXT_FORMAT_VERSION } = await import("@functions/support/sentenceText");

function response() {
  const res = {
    status: vi.fn(() => res),
    json: vi.fn(() => res),
  };
  return res;
}

const call = async (body: unknown) => {
  const res = response();
  await executeGetSentenceText({ body } as Request, res as unknown as Response);
  return res;
};

const RAW = [
  "SENTENZA",
  "sul ricorso proposto da Rossi Mario, nato a Roma il 01/01/1980;",
  "Corte di Cassazione - copia non ufficiale",
  "RITENUTO IN FATTO",
  "Il ricorso è infondato.",
].join("\n");

describe("executeGetSentenceText", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handledError = undefined;
    mocks.sentenceGet.mockResolvedValue({ exists: true });
    mocks.cacheGet.mockResolvedValue({ data: () => undefined });
    mocks.cacheSet.mockResolvedValue(undefined);
    mocks.extractRaw.mockResolvedValue({ text: RAW, pages: 2 });
  });

  it("rifiuta un identificativo non valido senza consumare quota", async () => {
    const res = await call({ id: "../sentences/x" });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(mocks.validate).not.toHaveBeenCalled();
    expect(mocks.extractRaw).not.toHaveBeenCalled();
  });

  it("applica i limiti della feature sentence_text", async () => {
    await call({ id: "abc-123" });

    expect(mocks.validate).toHaveBeenCalledWith("user-1", "sentence_text");
  });

  it("segnala NOT_FOUND se il provvedimento non esiste", async () => {
    mocks.sentenceGet.mockResolvedValue({ exists: false });

    await call({ id: "abc-123" });

    expect((mocks.handledError as Error).message).toBe("NOT_FOUND");
    expect(mocks.extractRaw).not.toHaveBeenCalled();
  });

  it("estrae, ripulisce, anonimizza e salva in cache il testo", async () => {
    const res = await call({ id: "abc-123" });

    expect(mocks.extractRaw).toHaveBeenCalledWith("sentences/abc-123.pdf", 30 * 1024 * 1024);
    expect(res.status).toHaveBeenCalledWith(200);
    const payload = (res.json.mock.calls[0] as unknown[])[0] as { id: string; pages: number; blocks: { type: string; text: string }[] };
    // I cognomi delle parti restano nella cache lato server: mai nella risposta al browser.
    expect(Object.keys(payload).sort()).toEqual(["blocks", "id", "pages"]);
    expect(payload.id).toBe("abc-123");
    expect(payload.pages).toBe(2);
    const all = payload.blocks.map((b) => b.text).join("\n");
    expect(all).not.toMatch(/Rossi|copia non ufficiale/);
    expect(payload.blocks).toContainEqual({ type: "heading", text: "RITENUTO IN FATTO" });
    expect(mocks.collection).toHaveBeenCalledWith(SENTENCE_TEXT_CACHE);
    expect(mocks.cacheSet).toHaveBeenCalledWith(
      expect.objectContaining({ version: SENTENCE_TEXT_FORMAT_VERSION, pages: 2, blocks: payload.blocks, partySurnames: ["Rossi"] })
    );
  });

  it("usa la cache quando la versione dell'algoritmo coincide", async () => {
    const blocks = [{ type: "paragraph", text: "dal cache" }];
    mocks.cacheGet.mockResolvedValue({
      data: () => ({ version: SENTENCE_TEXT_FORMAT_VERSION, pages: 3, blocks, partySurnames: ["Rossi"] }),
    });

    const res = await call({ id: "abc-123" });

    expect(mocks.extractRaw).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ id: "abc-123", pages: 3, blocks });
  });

  it("ricalcola una voce di cache senza i cognomi delle parti", async () => {
    mocks.cacheGet.mockResolvedValue({ data: () => ({ version: SENTENCE_TEXT_FORMAT_VERSION, pages: 3, blocks: [] }) });

    await call({ id: "abc-123" });

    expect(mocks.extractRaw).toHaveBeenCalled();
  });

  it("ignora la cache di una versione precedente", async () => {
    mocks.cacheGet.mockResolvedValue({
      data: () => ({ version: SENTENCE_TEXT_FORMAT_VERSION - 1, pages: 3, blocks: [] }),
    });

    await call({ id: "abc-123" });

    expect(mocks.extractRaw).toHaveBeenCalled();
  });

  it("risponde comunque se la scrittura in cache fallisce", async () => {
    mocks.cacheSet.mockRejectedValue(new Error("boom"));

    const res = await call({ id: "abc-123" });

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mocks.logSafeError).toHaveBeenCalledWith("SENTENCE_TEXT_CACHE_WRITE", expect.any(Error));
  });

  it.each([
    ["FILE_NOT_FOUND", 404],
    ["FILE_TOO_LARGE", 413],
  ])("mappa %s su HTTP %i", async (code, status) => {
    mocks.extractRaw.mockRejectedValue(new Error(code));

    const res = await call({ id: "abc-123" });

    expect(res.status).toHaveBeenCalledWith(status);
    expect(mocks.cacheSet).not.toHaveBeenCalled();
  });
});
