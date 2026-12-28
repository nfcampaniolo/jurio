import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  generate: vi.fn(),
  internalSearch: vi.fn(),
  doctrineSearch: vi.fn(),
  webSearch: vi.fn(),
  userFileSearch: vi.fn(),
  readDocs: vi.fn(),
  fullText: vi.fn(),
  norma: vi.fn(),
}));
vi.mock("@functions/support/maskedSentenceText", () => ({ getMaskedSentenceText: mocks.fullText }));
vi.mock("@functions/mpc/normattiva", async (importOriginal) => ({
  ...(await importOriginal<object>()), articoloNormattiva: mocks.norma,
}));
vi.mock("@functions/_deps", () => ({
  getDb: () => ({
    collection: () => ({ doc: (id: string) => ({ id }) }),
    getAll: async (...refs: Array<{ id: string }>) => refs.map((ref) => ({
      id: ref.id,
      data: () => ({ user: "u1", nome_file: "atto.pdf", summary: "riassunto allegato", extract_legal_issues: "questioni" }),
    })),
  }),
}));
vi.mock("@functions/genai/_config", () => ({
  ai: { defineFlow: (_config: unknown, handler: unknown) => handler, generate: mocks.generate },
  CFG: { relevance: { confidentScore: 0.6, minScore: 0.55, minWebScore: 0.5 } },
}));
vi.mock("@functions/genai/tools/index", () => ({
  internalDatabaseSearch: mocks.internalSearch, doctrineSearch: mocks.doctrineSearch,
  webSearch: mocks.webSearch, userFileSearch: mocks.userFileSearch, readAttachedDocumentsInOrder: mocks.readDocs,
}));

import {
  describeCoverage, generateSynthesisReportFlow, refineResearchFlow, researchAnalysisFlow,
} from "@functions/genai/deepAnalysisAgent/flow";

describe("deep-analysis flows", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generate.mockReset();
    mocks.internalSearch.mockReset();
    mocks.doctrineSearch.mockReset();
    mocks.webSearch.mockReset();
    mocks.userFileSearch.mockReset();
    mocks.readDocs.mockReset();
    mocks.readDocs.mockResolvedValue({ text: "", chunks: [], truncated: false });
    mocks.fullText.mockReset().mockRejectedValue(new Error("FILE_NOT_FOUND"));
    mocks.norma.mockReset().mockResolvedValue({ ok: false, motivo: "non_disponibile" });
  });

  it("builds a concept map from search results and validated mapping output", async () => {
    mocks.generate.mockResolvedValueOnce({ output: {
        inquadramento: { qualificazioneGiuridica: "Q", fattispecieEstratta: "F", normeRiferimento: [] },
        mappaDialettica: { orientamentoFavorevole: null, orientamentoContrario: null, puntiAperti: [] },
      } });
    const handler = researchAnalysisFlow as unknown as (input: unknown) => Promise<unknown>;
    const result = await handler({
      prompt: "Q", docs: [], userId: "u1",
      config: { confidenceLevel: 80, sourceWeb: false, sourceInternalDB: false, sourceDoctrine: false, webLimit: 5 },
    }) as { mappaConcettuale: { quesito: string } };
    expect(result.mappaConcettuale.quesito).toBe("Q");
    expect(mocks.generate).toHaveBeenCalledTimes(1);
  });

  it("searches attached files by their IDs and in parallel with selected sources", async () => {
    mocks.generate
      .mockResolvedValueOnce({
        output: {
          internalDatabaseSearch: { searchType: "semantic", query: "quesito giuridico" },
          doctrineSearch: null,
          webSearch: null,
        },
      })
      .mockResolvedValueOnce({ output: {
        inquadramento: { qualificazioneGiuridica: "Q", fattispecieEstratta: "F", normeRiferimento: [] },
        mappaDialettica: { orientamentoFavorevole: null, orientamentoContrario: null, puntiAperti: [] },
      } });
    mocks.internalSearch.mockResolvedValue([]);
    mocks.userFileSearch.mockResolvedValue([]);
    const handler = researchAnalysisFlow as unknown as (input: unknown) => Promise<unknown>;

    await handler({
      prompt: "Quesito giuridico",
      docs: ["doc-1", "doc-2"],
      userId: "u1",
      config: { confidenceLevel: 80, sourceWeb: false, sourceInternalDB: true, sourceDoctrine: false, webLimit: 5 },
    });

    expect(mocks.internalSearch).toHaveBeenCalledWith(
      { searchType: "semantic", query: "quesito giuridico" },
      expect.objectContaining({ context: expect.objectContaining({ docs: ["doc-1", "doc-2"] }) })
    );
    expect(mocks.userFileSearch).toHaveBeenCalledWith(
      { query: expect.stringContaining("Quesito giuridico") },
      expect.objectContaining({ context: expect.objectContaining({ docs: ["doc-1", "doc-2"] }) })
    );
  });

  it("retries the mapping with the full model when no found source is linked to the theses", async () => {
    const inq = { qualificazioneGiuridica: "Q", fattispecieEstratta: "F", normeRiferimento: [] };
    mocks.generate
      .mockResolvedValueOnce({ output: {
        internalDatabaseSearch: { searchType: "semantic", query: "penale art 1384" },
        doctrineSearch: null, webSearch: null,
      } })
      .mockResolvedValueOnce({ output: {
        inquadramento: inq,
        mappaDialettica: {
          orientamentoFavorevole: { titoloTesi: "T", argomentazioneLogica: "A", fonti: [{ id: "inventato", fonte: "interna", gradoPertinenza: 80 }] },
          orientamentoContrario: null, puntiAperti: [],
        },
      } })
      .mockResolvedValueOnce({ output: {
        inquadramento: inq,
        mappaDialettica: {
          orientamentoFavorevole: { titoloTesi: "T", argomentazioneLogica: "A", fonti: [{ id: "sent-1", fonte: "interna", gradoPertinenza: 85 }] },
          orientamentoContrario: null, puntiAperti: [],
        },
      } });
    mocks.internalSearch.mockResolvedValue([{ _type: "giurisprudenza_semantica", id: "sent-1", caseNumber: "1/2024", summary: "massima" }]);
    const handler = researchAnalysisFlow as unknown as (input: unknown) => Promise<unknown>;
    const result = await handler({
      prompt: "Q", docs: [], userId: "u1",
      config: { confidenceLevel: 80, sourceWeb: false, sourceInternalDB: true, sourceDoctrine: false, webLimit: 5 },
    }) as { mappaDialettica: { orientamentoFavorevole: { fonti: Array<{ id: string }> } | null } };
    expect(mocks.generate).toHaveBeenCalledTimes(3);
    expect(mocks.generate.mock.calls[2][0].model).toBe("vertexai/gemini-3.5-flash");
    expect(result.mappaDialettica.orientamentoFavorevole?.fonti.map((f) => f.id)).toEqual(["sent-1"]);
  });

  it("queries every enabled source, doctrine included (task 8: doctrine was always dropped by the two-search limit)", async () => {
    mocks.generate
      .mockResolvedValueOnce({ output: {
        internalDatabaseSearch: { searchType: "semantic", query: "precedenti giuridici" },
        doctrineSearch: { query: "dottrina giuridica" },
        webSearch: { query: "normativa aggiornata", focus: "institutional" },
      } })
      .mockResolvedValueOnce({ output: {
        inquadramento: { qualificazioneGiuridica: "Q", fattispecieEstratta: "F", normeRiferimento: [] },
        mappaDialettica: { orientamentoFavorevole: null, orientamentoContrario: null, puntiAperti: [] },
      } });
    mocks.internalSearch.mockResolvedValue([]);
    mocks.doctrineSearch.mockResolvedValue([]);
    mocks.webSearch.mockResolvedValue([]);
    const handler = researchAnalysisFlow as unknown as (input: unknown) => Promise<unknown>;

    await handler({
      prompt: "Quesito giuridico",
      docs: [],
      userId: "u1",
      config: { confidenceLevel: 80, sourceWeb: true, sourceInternalDB: true, sourceDoctrine: true, webLimit: 5 },
    });

    expect(mocks.internalSearch).toHaveBeenCalledTimes(1);
    expect(mocks.doctrineSearch).toHaveBeenCalledWith({ query: "dottrina giuridica" }, expect.anything());
    expect(mocks.webSearch).toHaveBeenCalledTimes(1);
  });

  it("uses the agent's retrieval criteria: exclusions of the request and a web relevance threshold (a002)", async () => {
    // Quesito reale della Deep Analysis sul rifiuto di trascrizione (stesso testo delle chat a002 e 8ebc).
    const prompt = "La questione riguarda la qualificazione di una condotta omissiva illecita ai sensi dell'art. 2043 c.c. quale illecito istantaneo, permanente, o istantaneo con effetti permanenti. La condotta, in particolare, è consistita nel rifiuto di trascrizione di un passaggio di proprietà di un bene mobile in un certo registro. Trova precedenti sia in materia di beni mobili registrati, per i quali la trascrizione nel registro ha un valore dichiarativo, rende il passaggio di proprietà opponibile ai terzi, sia relativi a beni mobili non registrati, per i quali si tratta di un registro rilevante ad altri fini. Non considerare la giurisprudenza in materia di famiglia, sanitaria, o di danno da reato.";
    mocks.generate
      .mockResolvedValueOnce({ output: {
        internalDatabaseSearch: { searchType: "semantic", query: "rifiuto di trascrizione illecito permanente" },
        doctrineSearch: null,
        webSearch: null,
      } })
      .mockResolvedValueOnce({ output: {
        inquadramento: { qualificazioneGiuridica: "Q", fattispecieEstratta: "F", normeRiferimento: [] },
        mappaDialettica: { orientamentoFavorevole: null, orientamentoContrario: null, puntiAperti: [] },
      } });
    mocks.internalSearch.mockResolvedValue([]);
    mocks.webSearch.mockResolvedValue([]);
    const handler = researchAnalysisFlow as unknown as (input: unknown) => Promise<unknown>;

    await handler({
      prompt, docs: [], userId: "u1",
      config: { confidenceLevel: 80, sourceWeb: true, sourceInternalDB: true, sourceDoctrine: false, webLimit: 5 },
    });

    const internalContext = mocks.internalSearch.mock.calls[0][1].context;
    expect(internalContext.requestFilters.excludedAreas).toHaveLength(5);
    expect(internalContext.dbLimit).toBeUndefined(); // il numero di provvedimenti lo decide la soglia di pertinenza
    expect(mocks.webSearch.mock.calls[0][1].context.minWebScore).toBe(0.5);
  });

  it("runs every enabled source with the request as query when the planner omits it", async () => {
    mocks.generate
      .mockResolvedValueOnce({ output: {
        internalDatabaseSearch: { searchType: "semantic", query: "articolo 1384 codice civile" },
        doctrineSearch: null,
        webSearch: null,
      } })
      .mockResolvedValueOnce({ output: {
        inquadramento: { qualificazioneGiuridica: "Q", fattispecieEstratta: "F", normeRiferimento: [] },
        mappaDialettica: { orientamentoFavorevole: null, orientamentoContrario: null, puntiAperti: [] },
      } });
    mocks.internalSearch.mockResolvedValue([]);
    mocks.webSearch.mockResolvedValue([]);
    const handler = researchAnalysisFlow as unknown as (input: unknown) => Promise<unknown>;

    await handler({
      prompt: "Riduzione della penale ex art. 1384 c.c.", docs: [], userId: "u1",
      config: { confidenceLevel: 80, sourceWeb: true, sourceInternalDB: true, sourceDoctrine: true, webLimit: 5 },
    });

    expect(mocks.webSearch).toHaveBeenCalledWith(
      { query: "Riduzione della penale ex art. 1384 c.c.", focus: "all" },
      expect.anything()
    );
    expect(mocks.internalSearch).toHaveBeenCalledTimes(1);
    expect(mocks.doctrineSearch).toHaveBeenCalledWith({ query: "Riduzione della penale ex art. 1384 c.c." }, expect.anything());
  });

  it("rejects report generation when the model provides no structured output", async () => {
    mocks.generate.mockResolvedValueOnce({ output: null });
    const handler = generateSynthesisReportFlow as unknown as (input: unknown) => Promise<unknown>;
    await expect(handler({
      quesitoOriginale: "Q",
      inquadramento: { qualificazioneGiuridica: "", fattispecieEstratta: "", normeRiferimento: [] },
      mappaDialettica: { orientamentoFavorevole: null, orientamentoContrario: null, puntiAperti: [] },
      mappaConcettuale: null, userId: "u1",
    })).rejects.toThrow("Errore nella stesura del report: Generazione del report fallita: output vuoto.");
  });

  it("refines evidence while preserving existing sources and filtering unsupported citations", async () => {
    mocks.generate
      .mockResolvedValueOnce({ output: {
        internalDatabaseSearch: { searchType: "semantic", query: "nuovi precedenti" },
        doctrineSearch: null,
        webSearch: null,
      } })
      .mockResolvedValueOnce({ output: {
        inquadramento: { qualificazioneGiuridica: "", fattispecieEstratta: "", normeRiferimento: [] },
        mappaDialettica: {
          orientamentoFavorevole: {
            titoloTesi: "Favorevole", argomentazioneLogica: "arg", fonti: [
              { id: "new-source", fonte: "interna", gradoPertinenza: 90 },
              { id: "untrusted", fonte: "interna", gradoPertinenza: 50 },
            ],
          },
          orientamentoContrario: null, puntiAperti: ["nuovo"],
        },
      } });
    mocks.internalSearch.mockResolvedValue([{
      _type: "giurisprudenza_semantica", id: "new-source", numero_sentenza: "12/2024",
    }]);
    const handler = refineResearchFlow as unknown as (input: unknown) => Promise<unknown>;
    const result = await handler({
      originalPrompt: "Q", direttivaHitl: "approfondisci",
      currentInquadramento: { qualificazioneGiuridica: "già", fattispecieEstratta: "", normeRiferimento: [] },
      currentMappaDialettica: { orientamentoFavorevole: null, orientamentoContrario: null, puntiAperti: ["aperto"] },
      currentMappaConcettuale: null, docs: [], userId: "u1",
      config: { confidenceLevel: 80, sourceWeb: false, sourceInternalDB: true, sourceDoctrine: false, webLimit: 5 },
    }) as { inquadramento: { qualificazioneGiuridica: string }; mappaDialettica: { orientamentoFavorevole: { fonti: Array<{ id: string; nuova?: boolean }> }; puntiAperti: string[] } };
    expect(result.inquadramento.qualificazioneGiuridica).toBe("già");
    expect(result.mappaDialettica.orientamentoFavorevole.fonti).toEqual([
      {
        id: "new-source", fonte: "interna", tipoFonte: "provvedimento", titolo: "Sentenza 12/2024", url: null,
        gradoPertinenza: 90, punteggioRicerca: null, escluso: false, nuova: true,
        numeroProvvedimento: "12/2024", anno: 2024,
      },
    ]);
    expect(result.mappaDialettica.puntiAperti).toEqual([
      "aperto", "nuovo", expect.stringContaining("Orientamento contrario: nessuno risulta"),
    ]);
  });

  it("converts mapping failures into a descriptive research error", async () => {
    mocks.generate.mockRejectedValue(new Error("provider down"));
    const handler = researchAnalysisFlow as unknown as (input: unknown) => Promise<unknown>;
    await expect(handler({
      prompt: "Q", docs: [], userId: "u1",
      config: { confidenceLevel: 80, sourceWeb: false, sourceInternalDB: false, sourceDoctrine: false, webLimit: 5 },
    })).rejects.toThrow("Errore durante la generazione della mappa dialettica: provider down");
  });
});

describe("deep-analysis F6id: attachment, doctrine and coverage (task 8)", () => {
  // Quesito reale F6id (estratto). Il testo dell'atto non è nei report: quello qui sotto è SINTETICO, composto con
  // i passaggi con cui le risposte reali della chat 653c descrivono la stessa comparsa.
  const PROMPT = "dammi un parere sull'allegato comparsa di costituzione e risposta finale indicando punti positivi e negativi.";
  const ATTO = [
    "Comparsa di costituzione e risposta nel giudizio di rinvio dinanzi alla Corte d'Appello di Salerno.",
    "Si esclude l'assunzione della signoria di fatto o della custodia ex art. 2051 c.c.",
    "Si eccepisce l'inesistenza della notificazione dell'atto di riassunzione e l'estinzione ex art. 305 c.p.c.; in subordine non vi è spazio per la rinnovazione ai sensi dell'articolo 291 del codice di procedura civile.",
  ].join("\n");
  const MAPPING = {
    inquadramento: { qualificazioneGiuridica: "Q", fattispecieEstratta: "F", normeRiferimento: ["art. 2051 c.c.", "art. 1227 c.c."] },
    mappaDialettica: {
      orientamentoFavorevole: { titoloTesi: "T", argomentazioneLogica: "A", fonti: [{ id: "sent-1", fonte: "interna", gradoPertinenza: 80 }] },
      orientamentoContrario: null, puntiAperti: [],
    },
  };
  const handler = researchAnalysisFlow as unknown as (input: unknown) => Promise<{
    mappaDialettica: { puntiAperti: string[]; orientamentoFavorevole: { fonti: Array<Record<string, unknown>> } };
    mappaConcettuale: { nodes: Array<{ kind: string; label: string; resolved: boolean }>; edges: Array<{ type: string }>; stats: { norme: number; dottrina: number } };
    copertura: { dottrina: string; orientamentoContrario: string; allegati: number };
  }>;
  const config = { confidenceLevel: 80, sourceWeb: false, sourceInternalDB: true, sourceDoctrine: true, webLimit: 5 };

  beforeEach(() => {
    for (const mock of [mocks.generate, mocks.internalSearch, mocks.doctrineSearch, mocks.webSearch, mocks.userFileSearch, mocks.readDocs]) {
      mock.mockReset();
    }
    mocks.readDocs.mockResolvedValue({ text: "", chunks: [], truncated: false });
    mocks.userFileSearch.mockResolvedValue([]);
    mocks.fullText.mockReset().mockRejectedValue(new Error("FILE_NOT_FOUND"));
    mocks.norma.mockReset().mockResolvedValue({ ok: false, motivo: "non_disponibile" });
  });

  it("with the attachment: the act text reaches the mapping and its norms become map nodes", async () => {
    mocks.readDocs.mockResolvedValue({ text: ATTO, chunks: [], truncated: false });
    mocks.generate
      .mockResolvedValueOnce({ output: { internalDatabaseSearch: { searchType: "semantic", query: "custodia 2051" }, doctrineSearch: null, webSearch: null } })
      .mockResolvedValueOnce({ output: MAPPING });
    mocks.internalSearch.mockResolvedValue([{
      _type: "giurisprudenza_semantica", id: "sent-1", caseNumber: "17543/2024", court: "CORTE DI CASSAZIONE",
      summary: "massima", _score: 0.66, riferimenti_normativi: ["art. 2051 c.c."],
    }]);
    mocks.doctrineSearch.mockResolvedValue([{ message: "Nessun documento dottrinale semanticamente rilevante trovato." }]);
    mocks.userFileSearch.mockResolvedValue([]);

    const result = await handler({ prompt: PROMPT, docs: ["doc-1"], userId: "u1", config });

    expect(mocks.readDocs).toHaveBeenCalledWith(["doc-1"], "u1", 30_000);
    const mappingPrompt = mocks.generate.mock.calls[1][0].messages[0].content[0].text as string;
    // Fallimento: l'inquadramento è costruito senza il testo dell'atto.
    expect(mappingPrompt).toContain("TESTO DEGLI ALLEGATI DELL'UTENTE");
    expect(mappingPrompt).toContain("giudizio di rinvio");
    const norme = result.mappaConcettuale.nodes.filter((node) => node.kind === "norma");
    expect(norme.map((node) => node.label)).toEqual(expect.arrayContaining(["art. 2051 c.c.", "art. 305 c.p.c.", "art. 291 c.p.c."]));
    // Norma citata solo dall'inquadramento: nodo non verificato su una fonte.
    expect(norme.find((node) => node.label === "art. 1227 c.c.")?.resolved).toBe(false);
    expect(result.mappaConcettuale.stats.norme).toBe(4);
    expect(result.copertura).toEqual({ dottrina: "nessun_risultato", orientamentoContrario: "non_trovato", allegati: 1, motivazioniLette: 0, normeLette: 0 });
    expect(result.mappaDialettica.puntiAperti).toEqual(expect.arrayContaining([
      expect.stringContaining("Dottrina: nella banca dati di dottrina non risultano contributi"),
      expect.stringContaining("Orientamento contrario: nessuno risulta dalle"),
    ]));
    expect(result.mappaDialettica.orientamentoFavorevole.fonti[0]).toMatchObject({
      titolo: "Sentenza 17543/2024", punteggioRicerca: 66, escluso: false, nuova: false,
    });
  });

  it("puts doctrine sources in the map when the doctrine search finds them", async () => {
    mocks.generate
      .mockResolvedValueOnce({ output: { internalDatabaseSearch: null, doctrineSearch: { query: "custodia" }, webSearch: null } })
      .mockResolvedValueOnce({ output: MAPPING });
    mocks.internalSearch.mockResolvedValue([{ _type: "giurisprudenza_semantica", id: "sent-1", caseNumber: "1/2024", summary: "m" }]);
    mocks.doctrineSearch.mockResolvedValue([{ _type: "web_search", sourceType: "doctrine", id: "d1", title: "Tema sintetico", content: "c", _score: 0.4 }]);

    const result = await handler({ prompt: "Responsabilità del custode", docs: [], userId: "u1", config });

    expect(result.mappaConcettuale.stats.dottrina).toBe(1);
    expect(result.copertura.dottrina).toBe("trovata");
  });
});

describe("describeCoverage", () => {
  const source = { nodeId: "n", sourceId: "s", source: "internal" as const, kind: "provvedimento" as const, label: "l", url: null, metadata: {}, normeCitate: [], precedentiCitati: [] };
  it("tells 'not found among the sources' apart from 'no sources' and 'discarded'", () => {
    const base = { doctrine: "disattivata" as const, contrario: null, allegati: 0 };
    expect(describeCoverage({ ...base, sources: [source], contrarioProposto: false }).stato.orientamentoContrario).toBe("non_trovato");
    expect(describeCoverage({ ...base, sources: [], contrarioProposto: false }).stato.orientamentoContrario).toBe("nessuna_fonte");
    expect(describeCoverage({ ...base, sources: [source], contrarioProposto: true }).stato.orientamentoContrario).toBe("scartato_senza_fonti");
    expect(describeCoverage({ ...base, sources: [source], contrarioProposto: true, contrario: { fonti: [] } }).avvisi).toEqual([]);
  });

  it("states a doctrine search error differently from no results", () => {
    const base = { sources: [source], contrarioProposto: false, contrario: { fonti: [] }, allegati: 0 };
    expect(describeCoverage({ ...base, doctrine: "errore" }).avvisi[0]).toContain("non è riuscita");
    expect(describeCoverage({ ...base, doctrine: "nessun_risultato" }).avvisi[0]).toContain("non risultano contributi");
    expect(describeCoverage({ ...base, doctrine: "disattivata" }).avvisi).toEqual([]);
  });
});

describe("deep-analysis: affidabilità e ricerca in contraddittorio", () => {
  const config = { sourceWeb: false, sourceInternalDB: true, sourceDoctrine: false, webLimit: 5 };
  const INQ = { qualificazioneGiuridica: "Q", fattispecieEstratta: "F", normeRiferimento: [] };
  const decision = (id: string, extra: Record<string, unknown> = {}) => ({
    _type: "giurisprudenza_semantica", id, caseNumber: "1/2024", court: "CORTE DI CASSAZIONE", sezione: "TERZA SEZIONE CIVILE",
    dataSentenza: "10/01/2024", summary: "sintesi con nomi", massima: `massima ${id}`, _score: 0.6, ...extra,
  });
  const thesis = (ids: string[], extra: Record<string, unknown> = {}) => ({
    titoloTesi: "T", argomentazioneLogica: "A",
    fonti: ids.map((id) => ({ id, fonte: "interna", gradoPertinenza: 80 })), ...extra,
  });
  const fonte = (id: string, extra: Record<string, unknown> = {}) => ({ id, fonte: "interna", gradoPertinenza: 80, titolo: `Sentenza ${id}`, ...extra });
  const node = (id: string, metadata: Record<string, unknown> = {}) => ({
    id: `prov_${id}`, kind: "provvedimento", source: "internal", sourceId: id, label: `Sentenza ${id}`, url: null, resolved: true, used: true, metadata,
  });
  const conceptMap = (nodes: unknown[], ids: string[]) => ({
    version: 1, quesito: "Q", rootId: "root", nodes, edges: [], sourceIds: ids,
    stats: { provvedimenti: 0, dottrina: 0, web: 0, documenti: 0, norme: 0, tesi: 0, relazioni: 0 },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Handler = (input: unknown) => Promise<any>;
  const research = researchAnalysisFlow as unknown as Handler;
  const refine = refineResearchFlow as unknown as Handler;
  const synthesize = generateSynthesisReportFlow as unknown as Handler;
  const lane = (call: unknown[]) => (call[1] as { context: Record<string, unknown> }).context;

  beforeEach(() => {
    for (const mock of [mocks.generate, mocks.internalSearch]) mock.mockReset();
    mocks.fullText.mockReset().mockRejectedValue(new Error("FILE_NOT_FOUND"));
    mocks.norma.mockReset().mockResolvedValue({ ok: false, motivo: "non_disponibile" });
  });

  const plan = {
    internalDatabaseSearch: { searchType: "semantic", query: "fideiussione schema ABI" }, doctrineSearch: null, webSearch: null,
    ricercaFavorevole: "è nulla la clausola", ricercaContraria: "è valida la clausola", giurisdizione: "civile", norme: ["art. 1957 c.c."],
  };

  it("cerca in parallelo quesito, tesi favorevole, tesi contraria e Sezioni Unite, con una sola quota", async () => {
    mocks.generate.mockResolvedValueOnce({ output: plan }).mockResolvedValueOnce({
      output: { inquadramento: INQ, mappaDialettica: { orientamentoFavorevole: thesis(["a"]), orientamentoContrario: null, puntiAperti: [] } },
    });
    mocks.internalSearch.mockResolvedValue([decision("a")]);
    const result = await research({ prompt: "Fideiussione ABI", docs: [], userId: "u1", config });

    expect(mocks.internalSearch.mock.calls.map((call) => call[0].query)).toEqual([
      "fideiussione schema ABI", "è nulla la clausola", "è valida la clausola", "fideiussione schema ABI",
    ]);
    expect(mocks.internalSearch.mock.calls.map((call) => lane(call).researchQuotaCovered)).toEqual([undefined, true, true, true]);
    expect(lane(mocks.internalSearch.mock.calls[3]).uiFilters).toEqual([{ field: "sezione", operator: "==", value: "SEZIONI UNITE CIVILI" }]);
    // Una decisione trovata quattro volte resta una fonte sola.
    expect(result.mappaConcettuale.sourceIds).toEqual(["a"]);
    expect(result.mappaDialettica.puntiAperti.join(" ")).toContain("ricerca dedicata alle tesi contrarie");
    expect(mocks.generate.mock.calls[1][0].model).toBe("vertexai/gemini-3.5-flash");
  });

  it("passa al modello sezione, data, tipo di massima, ratio e la massima anonimizzata", async () => {
    mocks.generate.mockResolvedValueOnce({ output: { ...plan, norme: [] } }).mockResolvedValueOnce({
      output: { inquadramento: INQ, mappaDialettica: { orientamentoFavorevole: thesis(["a"]), orientamentoContrario: null, puntiAperti: [] } },
    });
    mocks.internalSearch.mockResolvedValue([decision("a", { sezione: "SEZIONI UNITE CIVILI", tipoMassima: "difforme", ratio: "la ratio" })]);
    const result = await research({ prompt: "Fideiussione ABI", docs: [], userId: "u1", config });
    const prompt = mocks.generate.mock.calls[1][0].messages[0].content[0].text as string;
    for (const text of ["SEZIONI UNITE CIVILI", "10/01/2024", "difforme", "la ratio", '"nomofilattica":true', "massima a"]) expect(prompt).toContain(text);
    expect(prompt).not.toContain("sintesi con nomi");
    expect(result.mappaDialettica.orientamentoFavorevole.fonti[0]).toMatchObject({
      organo: "CORTE DI CASSAZIONE", numeroProvvedimento: "1/2024", anno: 2024, massimaUfficiale: "massima a",
    });
  });

  it("legge motivazione e norma, e tiene solo i passaggi citati alla lettera", async () => {
    const passaggio = "Va affermato il principio di diritto secondo cui la fideiussione conforme allo schema ABI è nulla solo in parte.";
    mocks.fullText.mockResolvedValue({ blocks: [{ type: "heading", text: "RAGIONI DELLA DECISIONE" }, { type: "paragraph", text: passaggio }] });
    mocks.norma.mockResolvedValue({ ok: true, articolo: { testo: "Il fideiussore rimane obbligato", titolo: "", sottotitolo: "" } });
    mocks.generate.mockResolvedValueOnce({ output: plan }).mockResolvedValueOnce({ output: {
      inquadramento: INQ,
      mappaDialettica: {
        orientamentoFavorevole: thesis(["a"], { passaggiChiave: [
          { fonteId: "a", testo: "la fideiussione conforme allo schema ABI è nulla solo in parte" },
          { fonteId: "a", testo: "la fideiussione conforme allo schema ABI è sempre valida per intero" },
        ] }),
        orientamentoContrario: null, puntiAperti: [],
      },
    } });
    mocks.internalSearch.mockResolvedValue([decision("a")]);
    const result = await research({ prompt: "La fideiussione schema ABI è nulla?", docs: [], userId: "u1", config });

    expect(mocks.generate.mock.calls[1][0].messages[0].content[0].text).toContain("Il fideiussore rimane obbligato");
    expect(result.mappaDialettica.orientamentoFavorevole.passaggiChiave).toEqual([
      { fonteId: "a", testo: "la fideiussione conforme allo schema ABI è nulla solo in parte" },
    ]);
    expect(result.copertura).toMatchObject({ motivazioniLette: 1, normeLette: 1 });
    expect(result.mappaConcettuale.nodes.find((item: { label: string }) => item.label === "art. 1957 c.c.").metadata.testo).toContain("fideiussore");
  });

  it("riprova una ricerca fallita e, se resta senza fonti, segnala l'errore invece di una mappa vuota", async () => {
    mocks.generate.mockResolvedValueOnce({ output: { internalDatabaseSearch: plan.internalDatabaseSearch, doctrineSearch: null, webSearch: null } });
    mocks.internalSearch.mockResolvedValue([{ error: "Errore temporaneo" }]);
    await expect(research({ prompt: "Q", docs: [], userId: "u1", config })).rejects.toThrow("banca dati non è riuscita");
    expect(mocks.internalSearch).toHaveBeenCalledTimes(2);
  });

  it("dichiara le ricerche non riuscite quando le altre hanno trovato fonti", async () => {
    mocks.generate.mockResolvedValueOnce({ output: plan }).mockResolvedValueOnce({
      output: { inquadramento: INQ, mappaDialettica: { orientamentoFavorevole: thesis(["a"]), orientamentoContrario: null, puntiAperti: [] } },
    });
    mocks.internalSearch.mockImplementation(async (input: { query: string }) =>
      input.query === "è valida la clausola" ? [{ error: "x" }] : [decision("a")]);
    const result = await research({ prompt: "Q", docs: [], userId: "u1", config });
    expect(result.copertura.ricercheNonRiuscite).toEqual(["banca dati, tesi contraria"]);
    expect(result.mappaDialettica.puntiAperti.join(" ")).toContain("Ricerche non riuscite: banca dati, tesi contraria");
    expect(result.mappaDialettica.puntiAperti.join(" ")).not.toContain("È stata eseguita anche una ricerca dedicata");
  });

  const refineInput = (mappa: Record<string, unknown>, map: unknown) => ({
    originalPrompt: "Q", direttivaHitl: "cerca contrarie", currentInquadramento: INQ, currentMappaDialettica: mappa,
    currentMappaConcettuale: map, docs: [], userId: "u1", config,
  });
  const NO_CONTRARY = "Orientamento contrario: nessuno risulta dalle 1 fonti reperite.";
  const smallPlan = { internalDatabaseSearch: plan.internalDatabaseSearch, doctrineSearch: null, webSearch: null };

  it("approfondimento: rifiuta una tesi con sole fonti inventate", async () => {
    mocks.generate.mockResolvedValueOnce({ output: smallPlan }).mockResolvedValueOnce({
      output: { inquadramento: INQ, mappaDialettica: { orientamentoFavorevole: null, orientamentoContrario: thesis(["inventata"]), puntiAperti: [] } },
    });
    mocks.internalSearch.mockResolvedValue([decision("b")]);
    const result = await refine(refineInput(
      { orientamentoFavorevole: { ...thesis([]), fonti: [fonte("a")] }, orientamentoContrario: null, puntiAperti: [] },
      conceptMap([node("a")], ["a"])));
    expect(result.mappaDialettica.orientamentoContrario).toBeNull();
    // Senza ritiro dichiarato la tesi esistente resta.
    expect(result.mappaDialettica.orientamentoFavorevole.fonti).toHaveLength(1);
    expect(result.copertura.orientamentoContrario).toBe("scartato_senza_fonti");
  });

  it("approfondimento: passa le massime note, toglie l'avviso superato e aggiorna la copertura", async () => {
    mocks.generate.mockResolvedValueOnce({ output: smallPlan }).mockResolvedValueOnce({
      output: { inquadramento: INQ, mappaDialettica: { orientamentoFavorevole: null, orientamentoContrario: thesis(["b"]), puntiAperti: [] } },
    });
    mocks.internalSearch.mockResolvedValue([decision("b")]);
    const result = await refine(refineInput(
      { orientamentoFavorevole: { ...thesis([]), fonti: [fonte("a"), fonte("x", { escluso: true })] }, orientamentoContrario: null, puntiAperti: [NO_CONTRARY, "quesito dell'utente"] },
      conceptMap([node("a", { massima: "massima nota" }), node("x", { massima: "massima esclusa" })], ["a", "x"])));
    const sent = mocks.generate.mock.calls[1][0].messages[1].content[0].text as string;
    expect(sent).toContain("massima nota");
    expect(sent).not.toContain("massima esclusa");
    expect(result.mappaDialettica.orientamentoContrario.fonti).toEqual([expect.objectContaining({ id: "b", nuova: true })]);
    expect(result.mappaDialettica.puntiAperti).toEqual(["quesito dell'utente"]);
    expect(result.copertura.orientamentoContrario).toBe("trovato");
  });

  it("approfondimento: ritira una tesi solo se il modello lo dichiara, e lo dice all'utente", async () => {
    mocks.generate.mockResolvedValueOnce({ output: smallPlan }).mockResolvedValueOnce({ output: {
      inquadramento: INQ, mappaDialettica: { orientamentoFavorevole: null, orientamentoContrario: thesis(["b"]), puntiAperti: [] },
      tesiRitirate: [{ orientamento: "favorevole", motivo: "Superata dalle Sezioni Unite." }],
    } });
    mocks.internalSearch.mockResolvedValue([decision("b")]);
    const result = await refine(refineInput(
      { orientamentoFavorevole: { ...thesis([]), fonti: [fonte("a")] }, orientamentoContrario: null, puntiAperti: [] },
      conceptMap([node("a")], ["a"])));
    expect(result.mappaDialettica.orientamentoFavorevole).toBeNull();
    expect(result.mappaDialettica.puntiAperti[0]).toContain("Superata dalle Sezioni Unite.");
  });

  it("sintesi: le fonti escluse non arrivano al modello e le citazioni inventate non restano nel report", async () => {
    const GHOST = "11111111-2222-4333-8444-555555555555";
    mocks.generate.mockResolvedValueOnce({ output: {
      titoloReport: "T", executiveSummary: "Pene sostitutive (art. 545-bis c.p.p.) applicabili [a].", contestoENorme: "C",
      argomentazioniAzione: [`Tesi senza base [${GHOST}].`], rischiEEccezioni: ["Come deciso da Cass. n. 9999/2021 [a]."], conclusioniStrategiche: "Fine.",
    } });
    const report = await synthesize({
      quesitoOriginale: "Q", inquadramento: INQ, userId: "u1",
      mappaDialettica: { orientamentoFavorevole: { ...thesis([]), fonti: [fonte("a"), fonte("x", { escluso: true })] }, orientamentoContrario: { ...thesis([]), titoloTesi: "solo esclusa", fonti: [fonte("x", { escluso: true })] }, puntiAperti: [] },
      mappaConcettuale: conceptMap([node("a", { massima: "massima buona" }), node("x", { massima: "massima esclusa" })], ["a", "x"]),
    });
    const sent = mocks.generate.mock.calls[0][0].messages[1].content[0].text as string;
    expect(sent).toContain("massima buona");
    expect(sent).not.toContain("massima esclusa");
    expect(sent).not.toContain("solo esclusa");
    expect(report.executiveSummary).toBe("Pene sostitutive (art. 545-bis c.p.p.) applicabili [a].");
    expect(report.argomentazioniAzione[0]).not.toContain(GHOST);
    expect(report.argomentazioniAzione[0]).toContain("affermazione senza fonte verificata");
    expect(report.citazioniNonVerificate).toEqual(["9999/2021"]);
  });
});
