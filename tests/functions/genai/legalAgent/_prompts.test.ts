import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildChatTitlePrompt, buildLegalAgentSystemPrompt, formatRetrievalContextBlock, formatTodayForPrompt, SYSTEM_ORCHESTRATION_RULES } from "@functions/genai/legalAgent/_prompts";

describe("legal-agent prompts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does not let a request for other sources be answered as a follow-up without tools", () => {
    const prompt = buildLegalAgentSystemPrompt({ uiFiltersString: "", docs: [], alreadySeenIds: [] });
    expect(prompt).toContain("Fa eccezione la richiesta di cercare altre fonti");
    expect(SYSTEM_ORCHESTRATION_RULES).toContain("la ricerca web la esegue il sistema");
    expect(SYSTEM_ORCHESTRATION_RULES).toContain('non dire mai di aver cercato solo negli archivi o "nei sistemi interni"');
  });

  it("states today's date in the Italian time zone with the rule on future dates", () => {
    // Data reale delle chat 42c7 / fc56 (26/11/2026, 18:45 ora italiana).
    const prompt = buildLegalAgentSystemPrompt({
      uiFiltersString: "", docs: [], alreadySeenIds: [], now: new Date("2026-11-26T17:45:49Z"),
    });
    expect(prompt).toContain("Data odierna: giovedì 26 novembre 2026 (26/11/2026, fuso orario Europe/Rome)");
    expect(prompt).toContain('Una data è "futura" solo se è successiva a questa');
  });

  it("uses the Italian date, not the UTC one, just after midnight", () => {
    // 00:30 del 1° dicembre 2026 in Italia = 23:30 UTC del 30 novembre.
    expect(formatTodayForPrompt(new Date("2026-11-30T23:30:00Z")).short).toBe("01/12/2026");
  });

  it("renders active filters, attached documents and fascicolo metadata", () => {
    const prompt = buildLegalAgentSystemPrompt({
      uiFiltersString: "court=Cassazione", docs: ["atto.pdf"], alreadySeenIds: ["case-1"],
      fascicoloId: "f1", metadatiFascicolo: { Cliente: "Ada" },
    });
    expect(prompt).toContain("court=Cassazione");
    expect(prompt).toContain("atto.pdf");
    expect(prompt).toContain("case-1");
    expect(prompt).toContain("Cliente: Ada");
    expect(buildLegalAgentSystemPrompt({ uiFiltersString: "none", docs: [], alreadySeenIds: [] }))
      .toContain("Nessuno");
  });

  it("formats title and retrieval context prompts", () => {
    expect(buildChatTitlePrompt("Quesito")).toContain("Quesito");
    expect(formatRetrievalContextBlock("manuale", "testo")).toContain("Origine: manuale");
    expect(formatRetrievalContextBlock("manuale", "testo")).toContain("FINE CONTESTO RECUPERATO");
  });
});
