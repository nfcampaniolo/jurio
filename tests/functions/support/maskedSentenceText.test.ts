import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const cacheGet = vi.fn();
  const cacheSet = vi.fn();
  const collection = vi.fn(() => ({ doc: vi.fn(() => ({ get: cacheGet, set: cacheSet })) }));
  return { cacheGet, cacheSet, collection, extractRaw: vi.fn(), logSafeError: vi.fn() };
});

vi.mock("@functions/_deps", () => ({ getDb: () => ({ collection: mocks.collection }) }));
vi.mock("@functions/_logging", () => ({ logSafeError: mocks.logSafeError }));
vi.mock("@functions/support/pdfText", () => ({
  extractRawPdfTextFromStorage: mocks.extractRaw,
  MAX_PDF_SIZE_BYTES: 30 * 1024 * 1024,
}));
vi.mock("firebase-admin/firestore", () => ({ FieldValue: { serverTimestamp: () => "ts" } }));

const { getMaskedSentenceText, maskedSentencePlainText, SENTENCE_TEXT_CACHE } = await import(
  "@functions/support/maskedSentenceText"
);
const { SENTENCE_TEXT_FORMAT_VERSION } = await import("@functions/support/sentenceText");

const RAW = ["SENTENZA", "sul ricorso proposto da ROSSI MARIO, nato a Roma il 01/01/1980;", "RITENUTO IN FATTO", "Il Rossi ricorre."].join("\n");

describe("getMaskedSentenceText", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cacheGet.mockResolvedValue({ data: () => undefined });
    mocks.cacheSet.mockResolvedValue(undefined);
    mocks.extractRaw.mockResolvedValue({ text: RAW, pages: 2 });
  });

  it("estrae, anonimizza e salva testo e cognomi delle parti in sentence_texts", async () => {
    const result = await getMaskedSentenceText("abc");

    expect(mocks.collection).toHaveBeenCalledWith(SENTENCE_TEXT_CACHE);
    expect(result.partySurnames).toEqual(["ROSSI"]);
    expect(maskedSentencePlainText(result)).not.toMatch(/ROSSI|MARIO|Rossi/);
    expect(mocks.cacheSet).toHaveBeenCalledWith({
      version: SENTENCE_TEXT_FORMAT_VERSION,
      pages: 2,
      blocks: result.blocks,
      partySurnames: ["ROSSI"],
      updatedAt: "ts",
    });
  });

  it("passa il limite di dimensione del PDF e non scrive la cache se richiesto", async () => {
    await getMaskedSentenceText("abc", { maxPdfBytes: 1000, writeCache: false });

    expect(mocks.extractRaw).toHaveBeenCalledWith("sentences/abc.pdf", 1000);
    expect(mocks.cacheSet).not.toHaveBeenCalled();
  });

  it("non salva in cache un testo oltre il limite del documento Firestore", async () => {
    mocks.extractRaw.mockResolvedValue({ text: "Il ricorso è infondato. ".repeat(40_000), pages: 300 });

    await getMaskedSentenceText("abc");

    expect(mocks.cacheSet).not.toHaveBeenCalled();
  });

  it("restituisce la cache valida senza leggere il PDF, scartando valori non testuali", async () => {
    mocks.cacheGet.mockResolvedValue({
      data: () => ({ version: SENTENCE_TEXT_FORMAT_VERSION, pages: 4, blocks: [{ type: "paragraph", text: "x" }], partySurnames: ["Rossi", 3] }),
    });

    const result = await getMaskedSentenceText("abc");

    expect(mocks.extractRaw).not.toHaveBeenCalled();
    expect(result).toEqual({ id: "abc", pages: 4, blocks: [{ type: "paragraph", text: "x" }], partySurnames: ["Rossi"] });
  });

  it("propaga FILE_NOT_FOUND senza scrivere nulla", async () => {
    mocks.extractRaw.mockRejectedValue(new Error("FILE_NOT_FOUND"));

    await expect(getMaskedSentenceText("abc")).rejects.toThrow("FILE_NOT_FOUND");
    expect(mocks.cacheSet).not.toHaveBeenCalled();
  });
});
