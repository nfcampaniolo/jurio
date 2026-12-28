import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("@functions/genai/_config", () => ({ ai: { generate: mocks.generate } }));
vi.mock("@functions/support/maskedSentenceText", () => ({ getMaskedSentenceText: vi.fn() }));

import { cleanCitations, findUnverifiedDecisions, looksLikeSourceId } from "@functions/genai/deepAnalysisAgent/_citations";
import { decisionsToRead, matchCited, mostCited, parseCitedDecision, selectPassages } from "@functions/genai/deepAnalysisAgent/_deepReading";
import { MAX_DECISIONS, rankSources } from "@functions/genai/deepAnalysisAgent/_rerank";
import { logDeepAnalysisEvent } from "@functions/genai/deepAnalysisAgent/_observability";
import type { ResearchSource } from "@functions/genai/deepAnalysisAgent/_schema";

const source = (id: string, metadata: Record<string, unknown> = {}, extra: Partial<ResearchSource> = {}): ResearchSource => ({
  nodeId: `prov_${id}`, sourceId: id, source: "internal", kind: "provvedimento", label: id, url: null, metadata, normeCitate: [], precedentiCitati: [], ...extra,
});
const UUID = "4a64e444-e172-4716-93c9-d84b87f2129c";

describe("citazioni", () => {
  it("riconosce gli identificativi senza confonderli con le norme", () => {
    expect(looksLikeSourceId(UUID)).toBe(true);
    for (const text of ["art. 545-bis c.p.p.", "545-bis", "ex-post", "responsabilità-contrattuale", "anti-riciclaggio-bancario"]) {
      expect(looksLikeSourceId(text)).toBe(false);
    }
  });

  it("tiene gli ID noti, traduce i nodi e lascia intatto il resto della parentesi", () => {
    const sources = { ids: new Set([UUID]), nodeToSource: new Map([["prov_abc", UUID]]) };
    expect(cleanCitations(`Tesi (art. 1957 c.c., ${UUID}).`, sources).text).toBe(`Tesi (art. 1957 c.c.) [${UUID}].`);
    expect(cleanCitations("Tesi [prov_abc].", sources)).toMatchObject({ text: `Tesi [${UUID}].`, valid: 1, removed: 0 });
    expect(cleanCitations("Tesi (pre-contrattuale e non-contrattuale).", sources).text).toBe("Tesi (pre-contrattuale e non-contrattuale).");
  });

  it("non spezza gli URL di Normattiva, che contengono il punto e virgola", () => {
    const url = "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1942-03-16;262:2~art1957!vig=2026-12-28";
    expect(cleanCitations(`Il termine è di sei mesi [${url}; ${UUID}].`, { ids: new Set([url, UUID]) }))
      .toEqual({ text: `Il termine è di sei mesi [${url}, ${UUID}].`, valid: 2, removed: 0 });
  });

  it("segnala le decisioni assenti dai dati, non le leggi", () => {
    const texts = ["Cass. civ., sez. III, n. 749/2023 e Sezioni Unite n. 41994/2021; d.lgs. 150/2022; Cass. applica il d.lgs. n. 81/2015."];
    expect(findUnverifiedDecisions(texts, "0749/2023")).toEqual(["41994/2021"]);
    expect(findUnverifiedDecisions(texts, "749/2023; Cass. civ., Sez. Un., 30 dicembre 2021, n. 41994")).toEqual([]);
  });
});

describe("lettura della motivazione", () => {
  it("prende i passaggi pertinenti dopo l'intestazione, non gli argomenti di parte, e senza cambiare il testo", () => {
    const court = "Va affermato che il lavoratore non ha alcun onere di indicare i posti disponibili per il repechage nel licenziamento economico.";
    const passages = selectPassages([
      { type: "paragraph", text: "Fatti: il lavoratore impugna il licenziamento e deduce il repechage omesso con posti disponibili in azienda da indicare." },
      { type: "heading", text: "RAGIONI DELLA DECISIONE" },
      { type: "paragraph", text: "1. Con il primo motivo il ricorrente sostiene che il lavoratore deve indicare i posti disponibili per il repechage nel licenziamento." },
      { type: "paragraph", text: court },
      { type: "paragraph", text: "Le spese seguono la soccombenza e si liquidano come in dispositivo, con distrazione in favore del procuratore antistatario." },
    ], "Licenziamento: il lavoratore deve indicare i posti disponibili per il repechage?");
    expect(passages[0] === court || passages[1] === court).toBe(true);
    expect(passages.join()).not.toContain("Fatti:");
    expect(passages.join()).not.toContain("spese seguono");
  });

  it("legge almeno una decisione trovata dalla ricerca contraria", () => {
    const list = ["a", "b", "c", "d"].map((id) => source(id)).concat(source("z", { ricerche: ["contraria"] }));
    expect(decisionsToRead(list).map((item) => item.sourceId)).toEqual(["a", "b", "c", "z"]);
  });
});

describe("precedenti richiamati", () => {
  it("legge i formati usati in banca dati", () => {
    expect(parseCitedDecision("Cass. civ., Sez. Un., 15 marzo 2022, n. 8500"))
      .toEqual({ numero: "8500", anno: 2022, organo: "CORTE DI CASSAZIONE", sezioniUnite: true, penale: false });
    expect(parseCitedDecision("Cass. Pen. 4321/2024")).toMatchObject({ numero: "4321", anno: 2024, penale: true, sezioniUnite: false });
    expect(parseCitedDecision("Trib. Milano 12/2020")).toBeNull();
  });

  it("sceglie Sezioni Unite e decisioni richiamate più volte, escluse quelle già presenti", () => {
    const cite = (id: string, refs: string[]) => source(id, { numero_sentenza: `${id}/2024`, sezione: "TERZA SEZIONE CIVILE" }, { precedentiRichiamati: refs });
    const result = mostCited([
      cite("1", ["Cass. n. 10/2020", "Cass. n. 99/2019", "Cass. Sez. Un. n. 7/2018", "Cass. n. 2/2024"]),
      cite("2", ["Cass. n. 10/2020", "Cass. n. 2/2024"]),
    ], 3);
    expect(result.map((item) => item.numero)).toEqual(["7", "10"]);
  });

  it("scarta gli omonimi: stesso numero, ramo o sezione diversi", () => {
    const decision = parseCitedDecision("Cass. civ., Sez. Un., n. 41994/2021")!;
    const penale = { id: "p", court: "CORTE DI CASSAZIONE", sezione: "SECONDA SEZIONE PENALE" };
    const civile = { id: "c", court: "CORTE DI CASSAZIONE", sezione: "SEZIONI UNITE CIVILI" };
    expect(matchCited(decision, [penale, civile])).toBe(civile);
    expect(matchCited(decision, [penale])).toBeNull();
    expect(matchCited(decision, [civile, { ...civile }])).toBeNull();
  });
});

describe("riordino", () => {
  beforeEach(() => mocks.generate.mockReset());
  const list = Array.from({ length: 20 }, (_, i) => source(`s${i}`, { punteggio: 90 - i, ...(i === 5 ? { nomofilattica: true } : {}) }));

  it("scarta i fuori tema e, a pari utilità, mette prima le Sezioni Unite", async () => {
    mocks.generate.mockResolvedValue({ output: { valutazioni: list.map((_, i) => ({ n: i + 1, punteggio: i < 2 ? 0 : i < 8 ? 3 : 1 })) } });
    const result = await rankSources("Q", list);
    expect(result.status).toBe("applied");
    expect(result.sources[0].sourceId).toBe("s5");
    expect(result.sources.map((item) => item.sourceId)).not.toContain("s0");
    expect(result.sources.length).toBeLessThanOrEqual(MAX_DECISIONS);
  });

  it("se il modello non risponde o risponde a metà resta l'ordine della ricerca", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.generate.mockResolvedValue({ output: { valutazioni: [{ n: 1, punteggio: 0 }] } });
    const result = await rankSources("Q", list);
    expect(result.status).toBe("failed");
    expect(result.sources[0].sourceId).toBe("s0");
    expect(result.sources).toHaveLength(MAX_DECISIONS);
  });
});

describe("log", () => {
  it("scrive la copertura, che prima andava persa", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    logDeepAnalysisEvent("phase_finished", {
      correlationId: "x", phase: "coverage", status: "completed",
      coverage: { dottrina: "trovata", orientamentoContrario: "non_trovato", allegati: 0 }, sessionsInReview: 2,
    });
    expect(JSON.parse(info.mock.calls[0][0] as string)).toMatchObject({
      coverageDottrina: "trovata", coverageContrario: "non_trovato", coverageAllegati: 0, sessionsInReview: 2,
    });
  });
});
