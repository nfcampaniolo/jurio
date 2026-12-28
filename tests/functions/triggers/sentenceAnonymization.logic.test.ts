import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ logError: vi.fn(), masked: vi.fn() }));
vi.mock("@functions/_logging", () => ({ logSafeError: mocks.logError }));
vi.mock("@functions/support/maskedSentenceText", () => ({ getMaskedSentenceText: mocks.masked }));

import { handleSentenceAnonymization } from "@functions/triggers/sentenceAnonymization.logic";

const eventFor = (data: Record<string, unknown> | undefined, update = vi.fn().mockResolvedValue(undefined)) => ({
  event: { data: data ? { exists: true, data: () => data, ref: { update } } : undefined, params: { docId: "s1" } } as never,
  update,
});

describe("handleSentenceAnonymization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.masked.mockRejectedValue(new Error("FILE_NOT_FOUND"));
  });

  it("updates only the fields that contain personal names", async () => {
    const { event, update } = eventFor({
      massima: "Il custode risponde del danno.",
      fattispecie_rilevante: "Ricorso proposto da Mario Rossi.",
    });

    await handleSentenceAnonymization(event);

    expect(update).toHaveBeenCalledWith({ fattispecie_rilevante: "Ricorso proposto da [omissis]." });
  });

  it("does not write when the document is already clean or missing", async () => {
    const clean = eventFor({ massima: "Il custode risponde del danno." });
    await handleSentenceAnonymization(clean.event);
    await handleSentenceAnonymization(eventFor(undefined).event);

    expect(clean.update).not.toHaveBeenCalled();
  });

  it("logs and swallows write errors so the embedding still runs", async () => {
    const { event } = eventFor({ fattispecie_rilevante: "Ricorso proposto da Mario Rossi." }, vi.fn().mockRejectedValue(new Error("boom")));

    await expect(handleSentenceAnonymization(event)).resolves.toBeUndefined();
    expect(mocks.logError).toHaveBeenCalledWith("SENTENCE_ANONYMIZATION_FAILED", expect.any(Error));
  });

  it("covers the surnames found in the full text, reading PDFs only up to 5MB", async () => {
    mocks.masked.mockResolvedValue({ id: "s1", pages: 3, blocks: [], partySurnames: ["CUTRUPI"] });
    const { event, update } = eventFor({ massima: "Il Cutrupi non ha provato il danno." });

    await handleSentenceAnonymization(event);

    expect(mocks.masked).toHaveBeenCalledWith("s1", { maxPdfBytes: 5 * 1024 * 1024 });
    expect(update).toHaveBeenCalledWith({ massima: "Il [omissis] non ha provato il danno." });
  });

  it("goes on with the fields alone when the full text cannot be read", async () => {
    mocks.masked.mockRejectedValue(new Error("storage down"));
    const { event, update } = eventFor({ fattispecie_rilevante: "Ricorso proposto da Mario Rossi." });

    await handleSentenceAnonymization(event);

    expect(update).toHaveBeenCalledWith({ fattispecie_rilevante: "Ricorso proposto da [omissis]." });
    expect(mocks.logError).toHaveBeenCalledWith("SENTENCE_FULL_TEXT_FAILED", expect.any(Error));
  });

  it("does not log a missing or oversized PDF", async () => {
    for (const code of ["FILE_NOT_FOUND", "FILE_TOO_LARGE"]) {
      mocks.masked.mockRejectedValueOnce(new Error(code));
      await handleSentenceAnonymization(eventFor({ massima: "Il custode risponde del danno." }).event);
    }

    expect(mocks.logError).not.toHaveBeenCalled();
  });
});
