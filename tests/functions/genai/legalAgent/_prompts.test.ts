import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildChatTitlePrompt, buildLegalAgentSystemPrompt, formatRetrievalContextBlock, SYSTEM_ORCHESTRATION_RULES } from "@functions/genai/legalAgent/_prompts";

describe("legal-agent prompts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does not let a request for other sources be answered as a follow-up without tools", () => {
    const prompt = buildLegalAgentSystemPrompt({ uiFiltersString: "", docs: [], alreadySeenIds: [] });
    expect(prompt).toContain("Fa eccezione la richiesta di cercare altre fonti");
    expect(SYSTEM_ORCHESTRATION_RULES).toContain("la ricerca web la esegue il sistema");
    expect(SYSTEM_ORCHESTRATION_RULES).toContain('non dire mai di aver cercato solo negli archivi o "nei sistemi interni"');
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
