import { describe, expect, it, vi } from "vitest";

vi.mock("@functions/genai/_config", () => ({
  ai: { generate: vi.fn() },
  CFG: { limits: { historyWindow: 6, maxDbLimit: 5, maxSources: 10 } },
}));
vi.mock("@functions/genai/tools/index", () => ({
  userFileSearch: vi.fn(), internalDatabaseSearch: vi.fn(), webSearch: vi.fn(),
}));

import { extractAndFormatSources } from "@functions/genai/legalAgent/_helper";

type Fonte = { identificativo: string; numero_sentenza: string | null; data_pubblicazione: string | null; lettura: string; documento_id: string | null };
const tool = (name: string, output: unknown) => ({ toolResponse: { name, output } });
/** Risultato della ricerca semantica con numeri reali del turno 653c; ID sintetici. */
const semantic = (caseNumber: string, extra: Record<string, unknown> = {}) => ({
  id: `id-${caseNumber || "senza-numero"}`, caseNumber, court: "CORTE DI CASSAZIONE", sezione: "", summary: "sintesi",
  _distance: 0.35, _type: "giurisprudenza_semantica", lettura: "snippet", ...extra,
});

describe("extractAndFormatSources: identifiable and anchored sources", () => {
  it("hides a decision identified only by the court, as in 8 of the 100 November sources", () => {
    const fonti = extractAndFormatSources([], [], "database_interno", [
      tool("internalDatabaseSearch", [semantic("3574/2026"), semantic("")]),
    ]) as Fonte[];
    expect(fonti.map((f) => f.identificativo)).toEqual(["3574/2026"]);
  });

  it("shows court and date when the number is missing but the date is known", () => {
    // Data sintetica, già formattata dallo strumento di ricerca.
    const fonti = extractAndFormatSources([], [], "database_interno", [
      tool("internalDatabaseSearch", [semantic("", { dataSentenza: "12/03/2024" })]),
    ]) as Fonte[];
    expect(fonti[0]).toMatchObject({ identificativo: "CORTE DI CASSAZIONE del 12/03/2024", data_pubblicazione: "12/03/2024" });
    expect(fonti[0].documento_id).toBe("id-senza-numero");
  });

  it("marks a decision as read in full when readFullText ran on it in the same turn", () => {
    const fonti = extractAndFormatSources([], [], "database_interno", [
      tool("internalDatabaseSearch", [semantic("23556/2024")]),
      tool("readFullText", { id: "id-23556/2024", caseNumber: "23556/2024", court: "CORTE DI CASSAZIONE", fullText: "testo sintetico", _type: "giurisprudenza_puntuale", lettura: "integrale" }),
    ]) as Fonte[];
    expect(fonti).toHaveLength(1);
    expect(fonti[0].lettura).toBe("integrale");
  });

  it("keeps the decisions cited in the answer even beyond the usual limit of 5 sources", () => {
    const numbers = ["3574/2026", "23556/2024", "17307/2024", "35990/2026", "03131/2024", "28736/2025", "27393/2022"];
    const results = numbers.map((n, i) => semantic(n, { _distance: 0.1 + i * 0.01 }));
    const fonti = extractAndFormatSources([], [], "database_interno", [tool("internalDatabaseSearch", results)], {
      citedDecisions: new Set(["27393/2022", "3131/2024"]),
    }) as Fonte[];
    expect(fonti).toHaveLength(5);
    expect(fonti.slice(0, 2).map((f) => f.numero_sentenza)).toEqual(["03131/2024", "27393/2022"]);
  });

  it("uses the Tavily relevance score for web sources and no fixed 85 when it is missing", () => {
    // Risultati web sintetici.
    const fonti = extractAndFormatSources([], [], "database_interno", [tool("webSearch", [
      { title: "Con punteggio", link: "https://example.org/a", source: "example.org", score: 0.73, _type: "web_search" },
      { title: "Senza punteggio", link: "https://example.org/b", source: "example.org", _type: "web_search" },
    ])]) as Array<{ url_riferimento: string; match_percentage: number | null }>;
    expect(fonti.map((f) => [f.url_riferimento, f.match_percentage])).toEqual([
      ["https://example.org/a", 73],
      ["https://example.org/b", null],
    ]);
  });
});
