import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ logError: vi.fn() }));
vi.mock("@functions/_logging", () => ({ logSafeError: mocks.logError }));

import { handleSentenceAnonymization } from "@functions/triggers/sentenceAnonymization.logic";

const eventFor = (data: Record<string, unknown> | undefined, update = vi.fn().mockResolvedValue(undefined)) => ({
  event: { data: data ? { exists: true, data: () => data, ref: { update } } : undefined, params: { docId: "s1" } } as never,
  update,
});

describe("handleSentenceAnonymization", () => {
  beforeEach(() => vi.clearAllMocks());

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
});
