import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildQuoteSystemPrompt, buildReviewSystemPrompt } from "@functions/genai/wordAgent/_prompts";

describe("Word-agent system prompts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("describes source-backed quote and review behavior", () => {
    expect(buildQuoteSystemPrompt()).toContain("[SENZA_FONTI]");
    expect(buildQuoteSystemPrompt()).toContain("NON citare alcuna sentenza");
    expect(buildQuoteSystemPrompt()).toContain("[●]");
    expect(buildQuoteSystemPrompt()).toContain("Non porre domande");
    expect(buildQuoteSystemPrompt()).toContain("<DOCUMENTI_UTENTE>");
    expect(buildQuoteSystemPrompt()).toContain("<ISTRUZIONI_DI_SCRITTURA>");
    expect(buildReviewSystemPrompt()).toContain("webSearch");
    expect(buildReviewSystemPrompt()).toContain("testoOriginale");
  });
});
