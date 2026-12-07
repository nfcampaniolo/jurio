import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  generate: vi.fn(),
  file: vi.fn(),
  database: vi.fn(),
  web: vi.fn(),
  doctrine: vi.fn(),
  readDocs: vi.fn(),
  tools: [] as Array<{ name: string }>,
  cfg: {
    limits: { historyWindow: 6 }, maxChars: { fullText: 60000 },
    relevance: undefined as undefined | { confidentScore: number; minScore: number; minWebScore: number },
  },
}));
vi.mock("@functions/genai/_config", () => ({
  ai: { defineFlow: (_config: unknown, handler: unknown) => handler, generate: mocks.generate },
  CFG: mocks.cfg,
  getWebDomains: () => ["normattiva.it", "gazzettaufficiale.it", "eur-lex.europa.eu", "inps.it"],
}));
vi.mock("@functions/genai/tools/index", () => ({
  userFileSearch: mocks.file,
  internalDatabaseSearch: mocks.database,
  webSearch: mocks.web,
  doctrineSearch: mocks.doctrine,
  dynamicTools: mocks.tools,
  readAttachedDocumentsInOrder: mocks.readDocs,
}));

import type { AnswerTelemetry } from "@functions/genai/legalAgent/_telemetry";
import chat653c from "./fixtures/chat653c_massime.json";
import chat5924 from "./fixtures/chat5924_istanza.json";
import { appendPlaceholderList, PLACEHOLDER_SECTION_TITLE } from "@functions/genai/legalAgent/_instructions";
import {
  CONTINUATION_INSTRUCTION, EMPTY_GENERATION_MESSAGE, LOW_CONFIDENCE_INTERNAL_NOTICE, LOW_CONFIDENCE_NOTICE, legalAgentFlow, WEB_ERROR_NOTICE, WEB_NO_RESULTS_NOTICE,
} from "@functions/genai/legalAgent/flow";

describe("legal-agent flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generate.mockReset();
    mocks.tools.length = 0;
  });

  it("does not trigger a source search for conversational turns", async () => {
    mocks.generate.mockResolvedValueOnce({ text: "Legal response", messages: [] });
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<unknown>;
    const result = await handler({ prompt: "grazie", userId: "u1" }, { sendChunk: vi.fn() });
    expect(result).toEqual({
      risposta: "Legal response", fonti: [], titoloGenerato: undefined, motivoFine: undefined, incompleta: false,
      telemetria: expect.objectContaining({ strumenti: [], generazioni: [expect.objectContaining({ fase: "turno_1" })] }),
    });
    expect(mocks.generate).toHaveBeenCalledOnce();
    expect(mocks.database).not.toHaveBeenCalled();
  });

  it("regression Continua × placeholders: no list on an interrupted draft, full list when the continuation completes it", async () => {
    // Bozza reale 5924 (con segnaposto) troncata a metà; seguito sintetico.
    const half = chat5924.risposta.slice(0, Math.floor(chat5924.risposta.length / 2));
    mocks.generate.mockResolvedValue({ text: half, finishReason: "length", messages: [] });
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<{ risposta: string; incompleta: boolean }>;

    const cut = await handler({ prompt: "grazie", userId: "u1" }, { sendChunk: vi.fn() });
    expect(cut.incompleta).toBe(true);
    // Fallimento: l'elenco in coda farebbe riprendere il "Continua" dopo l'elenco, non dall'ultima parola.
    expect(cut.risposta).not.toContain(PLACEHOLDER_SECTION_TITLE);

    mocks.generate.mockReset();
    mocks.generate.mockResolvedValueOnce({ text: chat5924.risposta.slice(half.length), finishReason: "stop", messages: [] });
    const done = await handler({
      prompt: "Continua la risposta precedente dal punto in cui si è interrotta.", continuation: true, userId: "u1",
      history: [{ role: "user", content: chat5924.richiesta }, { role: "model", content: half }],
    }, { sendChunk: vi.fn() });
    expect(done.risposta.endsWith(appendPlaceholderList(chat5924.risposta).slice(chat5924.risposta.trimEnd().length))).toBe(true);
  });

  it("continues automatically when the model stops at the token limit", async () => {
    // Testi sintetici: la prima generazione si ferma a metà parola per limite di token.
    mocks.generate
      .mockResolvedValueOnce({ text: "Prima parte dell'at", finishReason: "length", messages: [] })
      .mockResolvedValueOnce({ text: "to, fino alla firma.", finishReason: "stop", messages: [] });
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<unknown>;

    const result = await handler({ prompt: "grazie", userId: "u1" }, { sendChunk: vi.fn() });

    expect(result).toMatchObject({ risposta: "Prima parte dell'atto, fino alla firma.", motivoFine: "stop", incompleta: false });
    const continuation = mocks.generate.mock.calls[1][0];
    expect(continuation.tools).toBeUndefined();
    expect(continuation.config.thinkingConfig).toEqual({ thinkingLevel: "LOW" });
    expect(continuation.messages.at(-2)).toEqual({ role: "model", content: [{ text: "Prima parte dell'at" }] });
    expect(continuation.messages.at(-1).content[0].text).toBe(CONTINUATION_INSTRUCTION);
  });

  it("marks the answer as incomplete when the automatic continuations are exhausted", async () => {
    mocks.generate
      .mockResolvedValueOnce({ text: "Parte 1 ", finishReason: "length", messages: [] })
      .mockResolvedValueOnce({ text: "parte 2 ", finishReason: "length", messages: [] })
      .mockResolvedValueOnce({ text: "parte 3", finishReason: "length", messages: [] });
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<unknown>;

    const result = await handler({ prompt: "grazie", userId: "u1" }, { sendChunk: vi.fn() });

    expect(mocks.generate).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({ risposta: "Parte 1 parte 2 parte 3", motivoFine: "length", incompleta: true });
  });

  it("continues a stored interrupted answer without tools, using the original request for profile and documents", async () => {
    // Richiesta reale della chat 653c; testo della risposta sintetico.
    mocks.tools.push({ name: "userFileSearch" }, { name: "internalDatabaseSearch" });
    mocks.file.mockResolvedValueOnce([{ id: "chunk-1", fileName: "comparsa.docx", paragraphText: "estratto", _type: "document_chunk", _distance: 0.1 }]);
    mocks.generate.mockResolvedValueOnce({ text: "...seguito dell'atto. Con osservanza.", finishReason: "stop", messages: [] });
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<unknown>;

    const result = await handler({
      prompt: "Continua la risposta precedente dal punto in cui si è interrotta.",
      continuation: true,
      userId: "u1",
      docs: ["doc-1"],
      history: [
        { role: "user", content: "elabora la nuova comparsa" },
        { role: "model", content: "Ecc.ma Corte di Appello ... rappresentato e difeso dall'Avv. M. S" },
      ],
    }, { sendChunk: vi.fn() });

    expect(mocks.file).toHaveBeenCalledWith({ query: "elabora la nuova comparsa" }, expect.anything());
    expect(mocks.generate).toHaveBeenCalledOnce();
    const call = mocks.generate.mock.calls[0][0];
    expect(call.tools).toBeUndefined();
    expect(call.model).toBe("vertexai/gemini-3.5-flash");
    expect(call.config.maxOutputTokens).toBe(16_384);
    expect(call.messages.at(-1).content.map((part: { text: string }) => part.text).join("\n")).toContain(CONTINUATION_INSTRUCTION);
    expect(call.messages.at(-1).content.map((part: { text: string }) => part.text).join("\n")).not.toContain("internalDatabaseSearch");
    expect(mocks.database).not.toHaveBeenCalled();
    expect(mocks.web).not.toHaveBeenCalled();
    expect(result).toMatchObject({ risposta: "...seguito dell'atto. Con osservanza.", incompleta: false });
  });

  describe("explicit web search requests", () => {
    // Messaggio reale (chat e294); argomento della domanda precedente sintetico.
    const history = [
      { role: "user", content: "Domanda sintetica di prova su un appalto privato con raggruppamento temporaneo di imprese" },
      { role: "model", content: "Risposta precedente basata sugli archivi." },
    ];
    // Stessa forma dell'output reale di webSearch (link e url), con dati sintetici.
    const webResult = {
      title: "Pagina di prova", link: "https://example.org/pagina", url: "https://example.org/pagina",
      content: "Contenuto sintetico", source: "example.org", _type: "web_search", sourceType: "web",
    };
    type FlowResult = { risposta: string; fonti: Array<{ _type: string }> };
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<FlowResult>;

    it("runs the web search in the same turn of a follow-up, with the topic of the previous request", async () => {
      mocks.tools.push({ name: "internalDatabaseSearch" }, { name: "webSearch" });
      mocks.web.mockResolvedValueOnce([webResult]);
      mocks.generate
        .mockResolvedValueOnce({ text: "Risposta senza strumenti", messages: [] })
        .mockResolvedValueOnce({ text: "Sul web risulta la pagina di prova.", finishReason: "stop", messages: [] });

      const result = await handler({ prompt: "Cerca le fonti sul web", userId: "u1", history }, { sendChunk: vi.fn() });

      expect(mocks.generate.mock.calls[0][0].tools).toEqual([{ name: "internalDatabaseSearch" }]);
      expect(mocks.web).toHaveBeenCalledWith(
        { query: `${history[0].content} Cerca le fonti sul web`, focus: "all" },
        { context: expect.objectContaining({ userId: "u1" }) },
      );
      expect(mocks.database).not.toHaveBeenCalled();
      const synthesis: string = mocks.generate.mock.calls[1][0].messages.at(-1).content[0].text;
      expect(synthesis).toContain("--- DATI REPERITI DA [webSearch] ---");
      expect(synthesis).toContain("[RICERCA WEB RICHIESTA DALL'UTENTE]");
      expect(synthesis).toContain("nei sistemi interni");
      expect(result.fonti).toHaveLength(1);
      expect(result.fonti[0]).toMatchObject({ _type: "web_search" });
      expect(JSON.stringify(result.fonti[0])).toContain("https://example.org/pagina");
      expect(result.risposta).toBe("Sul web risulta la pagina di prova.");
    });

    it("states explicitly that the web search returned nothing, even if the model omits it", async () => {
      mocks.web.mockResolvedValueOnce([{ message: "Nessun risultato trovato nelle fonti web configurate." }]);
      mocks.generate
        .mockResolvedValueOnce({ text: "", messages: [] })
        .mockResolvedValueOnce({ text: "Testo che ripete la risposta precedente.", finishReason: "stop", messages: [] });

      const result = await handler({ prompt: "ti ho detto sul web", userId: "u1", history }, { sendChunk: vi.fn() });

      expect(mocks.generate.mock.calls[1][0].messages.at(-1).content[0].text).toContain(WEB_NO_RESULTS_NOTICE);
      expect(result.risposta.startsWith(WEB_NO_RESULTS_NOTICE)).toBe(true);
      expect(result.fonti).toEqual([]);
    });

    it("does not duplicate the notice when the model already wrote it", async () => {
      mocks.web.mockResolvedValueOnce([{ message: "Nessun risultato trovato nelle fonti web configurate." }]);
      mocks.generate
        .mockResolvedValueOnce({ text: "", messages: [] })
        .mockResolvedValueOnce({ text: `${WEB_NO_RESULTS_NOTICE} Nessun'altra fonte.`, finishReason: "stop", messages: [] });

      const result = await handler({ prompt: "Cerca le fonti sul web", userId: "u1", history }, { sendChunk: vi.fn() });

      expect(result.risposta).toBe(`${WEB_NO_RESULTS_NOTICE} Nessun'altra fonte.`);
    });

    it("reports a failed web search with its own notice", async () => {
      mocks.web.mockResolvedValueOnce([{ error: "Servizio di ricerca web non raggiungibile." }]);
      mocks.generate
        .mockResolvedValueOnce({ text: "", messages: [] })
        .mockResolvedValueOnce({ text: "Risposta.", finishReason: "stop", messages: [] });

      const result = await handler({ prompt: "Cerca le fonti sul web", userId: "u1", history }, { sendChunk: vi.fn() });

      expect(result.risposta.startsWith(WEB_ERROR_NOTICE)).toBe(true);
    });

    it("searches both the internal database and the web when the user names both", async () => {
      mocks.database.mockResolvedValueOnce([{ id: "case-1", caseNumber: "1/2099", court: "Organo di prova", summary: "Sintesi", _type: "giurisprudenza_semantica" }]);
      mocks.web.mockResolvedValueOnce([webResult]);
      mocks.generate
        .mockResolvedValueOnce({ text: "", messages: [] })
        .mockResolvedValueOnce({ text: "Risposta con entrambe le fonti.", finishReason: "stop", messages: [] });

      // Frase finale reale della chat 84ec, con una domanda sintetica.
      const prompt = "Domanda sintetica sulla responsabilità solidale nei raggruppamenti di imprese. Cerca sia nelle banche dati a tua disposizione sia sul web.";
      const result = await handler({ prompt, userId: "u1" }, { sendChunk: vi.fn() });

      expect(mocks.database).toHaveBeenCalledOnce();
      expect(mocks.web).toHaveBeenCalledOnce();
      expect(result.fonti.map((f) => f._type).sort()).toEqual(["giurisprudenza_semantica", "web_search"]);
    });

    it("does not call the web tool for an ordinary legal question", async () => {
      mocks.database.mockResolvedValueOnce([]);
      mocks.generate
        .mockResolvedValueOnce({ text: "", messages: [] })
        .mockResolvedValueOnce({ text: "Risposta.", finishReason: "stop", messages: [] });

      await handler({ prompt: "Quali precedenti sulla diffamazione a mezzo internet?", userId: "u1" }, { sendChunk: vi.fn() });

      expect(mocks.web).not.toHaveBeenCalled();
    });
  });

  it("turns a blank direct response into an explicit error instead of a placeholder answer", async () => {
    mocks.generate.mockResolvedValueOnce({ text: "  ", messages: [] });
    const sendChunk = vi.fn();
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<unknown>;
    await expect(handler({ prompt: "grazie", userId: "u1" }, { sendChunk }))
      .rejects.toThrow(EMPTY_GENERATION_MESSAGE);
    expect(sendChunk).toHaveBeenCalledWith({ error: { message: EMPTY_GENERATION_MESSAGE } });
  });

  // Dati sintetici: cinque risultati fittizi della banca dati, ordinati per pertinenza.
  const syntheticCases = Array.from({ length: 5 }, (_, i) => ({
    id: `case-${i + 1}`, caseNumber: `${i + 1}/2099`, court: "Organo di prova", summary: `Massima sintetica ${i + 1}`,
    _type: "giurisprudenza_semantica",
  }));

  it("retries an empty synthesis once with lower thinking and only the most relevant sources", async () => {
    mocks.database.mockResolvedValueOnce(syntheticCases);
    mocks.generate
      .mockResolvedValueOnce({ text: "", messages: [] })
      .mockResolvedValueOnce({ text: "", finishReason: "length", usage: { inputTokens: 9000, outputTokens: 5200, thoughtsTokens: 5200 }, messages: [] })
      .mockResolvedValueOnce({ text: "Grounded answer", messages: [] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<unknown>;

    const result = await handler({ prompt: "Responsabilità contrattuale", userId: "u1" }, { sendChunk: vi.fn() });

    expect(result).toMatchObject({ risposta: "Grounded answer" });
    expect(mocks.generate).toHaveBeenCalledTimes(3);
    const retry = mocks.generate.mock.calls[2][0];
    expect(retry.config.thinkingConfig).toEqual({ thinkingLevel: "LOW" });
    const retryText: string = retry.messages.at(-1).content[0].text;
    expect(retryText).toContain("3/2099");
    expect(retryText).not.toContain("4/2099");
    const log = warn.mock.calls.find(([label]) => label === "[legalAgentFlow] Empty generation");
    expect(JSON.parse(log?.[1] as string)).toMatchObject({
      stage: "synthesis", attempt: 1, finishReason: "length", inputTokens: 9000, outputTokens: 5200, thoughtsTokens: 5200, sourcesCount: 5,
    });
    expect(log?.[1]).not.toContain("Responsabilità");
    warn.mockRestore();
  });

  it("reports an explicit error when the synthesis is still empty after the retry", async () => {
    mocks.database.mockResolvedValueOnce(syntheticCases);
    mocks.generate
      .mockResolvedValueOnce({ text: "", messages: [] })
      .mockResolvedValueOnce({ text: "", finishReason: "length", messages: [] })
      .mockResolvedValueOnce({ text: " ", finishReason: "length", messages: [] });
    const sendChunk = vi.fn();
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<unknown>;

    await expect(handler({ prompt: "Responsabilità contrattuale", userId: "u1" }, { sendChunk }))
      .rejects.toThrow(EMPTY_GENERATION_MESSAGE);
    expect(mocks.generate).toHaveBeenCalledTimes(3);
    expect(sendChunk).toHaveBeenCalledWith({ error: { message: EMPTY_GENERATION_MESSAGE } });
    expect(sendChunk).not.toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining("Nessuna risposta") }));
  });

  it("retrieves and cites a source if the model does not request a tool", async () => {
    mocks.database.mockResolvedValueOnce([{
      id: "case-1",
      caseNumber: "123/2026",
      court: "Cassazione",
      summary: "Principio giuridico verificabile.",
      _type: "giurisprudenza_puntuale",
    }]);
    mocks.generate
      .mockResolvedValueOnce({ text: "Unverified draft", messages: [] })
      .mockResolvedValueOnce({ text: "Grounded answer", messages: [] });
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<unknown>;
    const result = await handler({ prompt: "Responsabilità contrattuale", userId: "u1" }, { sendChunk: vi.fn() });

    expect(mocks.database).toHaveBeenCalledWith(
      { searchType: "semantic", query: "Responsabilità contrattuale" },
      { context: expect.objectContaining({ userId: "u1" }) },
    );
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      risposta: "Grounded answer",
      fonti: [expect.objectContaining({ identificativo: "123/2026", organo_giudicante: "Cassazione" })],
    });
  });

  it("preloads attached documents and returns their retrieval outputs as citations", async () => {
    mocks.tools.push({ name: "userFileSearch" }, { name: "internalDatabaseSearch" });
    mocks.file.mockResolvedValueOnce([{
      id: "chunk-1", fileName: "contratto.pdf", paragraphText: "clausola", _type: "document_chunk", _distance: 0.1,
    }]);
    mocks.generate.mockResolvedValueOnce({ text: "Document answer", messages: [] });
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<unknown>;
    const result = await handler({ prompt: "document question", userId: "u1", docs: ["doc-1"] }, { sendChunk: vi.fn() });
    expect(mocks.file).toHaveBeenCalledWith(
      { query: "document question" },
      { context: expect.objectContaining({ userId: "u1", docs: ["doc-1"] }) },
    );
    expect(mocks.generate.mock.calls[0][0].tools).toEqual([{ name: "internalDatabaseSearch" }]);
    expect(result).toMatchObject({
      risposta: "Document answer",
      fonti: [expect.objectContaining({ identificativo: "contratto.pdf", _type: "document_chunk" })],
    });
  });

  it("executes requested tool calls and asks the model to synthesize their results", async () => {
    mocks.generate
      .mockResolvedValueOnce({ toolRequests: [{ toolRequest: { name: "unknownTool", input: {} } }], messages: [] })
      .mockResolvedValueOnce({ text: "Synthesized answer", messages: [] });
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<unknown>;
    const result = await handler({ prompt: "question", userId: "u1" }, { sendChunk: vi.fn() });
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    expect(mocks.generate.mock.calls[1][0].messages.at(-1).content[0].text)
      .toContain("Errore temporaneo durante l'esecuzione del tool.");
    expect(result).toMatchObject({ risposta: "Synthesized answer" });
  });

  it("emits a safe streaming error and rejects when model generation fails", async () => {
    mocks.generate.mockRejectedValueOnce(new Error("private provider detail"));
    const sendChunk = vi.fn();
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<unknown>;
    await expect(handler({ prompt: "question", userId: "u1" }, { sendChunk }))
      .rejects.toThrow("Il motore neurale ha incontrato un errore imprevisto durante l'elaborazione.");
    expect(sendChunk).toHaveBeenCalledWith({
      error: { message: "Il motore neurale ha incontrato un errore imprevisto durante l'elaborazione." },
    });
  });
});

describe("legal-agent flow: document review (chats 42c7 / fc56)", () => {
  // Passaggi dell'atto citati testualmente nelle risposte reali; il resto dell'atto non è nei report.
  const documentText = [
    "=== DOCUMENTO: Pignoramento Immobiliare d'ambrosio chiavazzo.pdf ===",
    "Per il sig. Alfonso D’Ambrosio, rapp.to e difeso per procura in calce al presente atto, dall'avv. Senatore Matteo.",
    "1. Il Sig. Alfonso D'Ambrosio è creditore nei confronti della Sig.ra Sonia Chiavazzo; cambiali scadute il 31.07.2026.",
    "beni di proprietà della sig. ra Chiavazzo Sonia siti nel Comune di Cava de' Tirreni (SA):",
    "1) immobile nel Comune di Angri (SA);",
    "Avv. Matteo Senatore",
  ].join("\n");
  const chunk = { id: "doc-1_chunk_0", documentId: "doc-1", fileName: "Pignoramento Immobiliare d'ambrosio chiavazzo.pdf", paragraphText: "…", _type: "document_chunk", _distance: 0 };
  const rilievi = [
    { livello: "errore", titolo: "Difensore", descrizione: "Nome invertito.", citazioneA: "dall'avv. Senatore Matteo", citazioneB: "Avv. Matteo Senatore", conseguenza: "Difetto di ius postulandi." },
    { livello: "errore", titolo: "Ubicazione", descrizione: "Comuni diversi.", citazioneA: "siti nel Comune di Cava de' Tirreni (SA)", citazioneB: "Comune di Angri (SA)" },
    { livello: "errore", titolo: "Date", descrizione: "Cambiali scadute il 31.07.2026: date future." },
  ];
  const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<{ risposta: string; fonti: unknown[]; incompleta: boolean }>;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generate.mockReset();
    mocks.tools.length = 0;
    mocks.tools.push({ name: "userFileSearch" }, { name: "internalDatabaseSearch" });
  });

  it("reads the whole document, asks for structured findings and renders only verified errors", async () => {
    mocks.readDocs.mockResolvedValueOnce({ text: documentText, chunks: [chunk], truncated: false });
    mocks.generate.mockResolvedValueOnce({ output: { rilievi }, text: "", finishReason: "stop", messages: [] });

    const result = await handler({
      prompt: "analizza il documento e dimmi se vi sono errori", userId: "u1", docs: ["doc-1"],
    }, { sendChunk: vi.fn() });

    expect(mocks.readDocs).toHaveBeenCalledWith(["doc-1"], "u1", 60000);
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.generate).toHaveBeenCalledOnce();
    const call = mocks.generate.mock.calls[0][0];
    expect(call.tools).toBeUndefined();
    expect(call.output.schema).toBeDefined();
    expect(call.config.thinkingConfig).toEqual({ thinkingLevel: "MEDIUM" });
    const allText = JSON.stringify(call.messages);
    expect(allText).toContain("Data odierna:");
    expect(allText).toContain("[REVISIONE DELL'ATTO]");
    expect(allText).not.toContain("internalDatabaseSearch' passandogli");

    expect(result.risposta).toContain("### Errori certi\n1. **Ubicazione**");
    expect(result.risposta).toContain("«Comune di Angri (SA)»");
    expect(result.risposta).not.toMatch(/ius postulandi|date future/i);
    expect(result.incompleta).toBe(false);
    expect(result.fonti).toHaveLength(1);
  });

  it("retries once with LOW thinking when the findings cannot be parsed, then reports the explicit error", async () => {
    mocks.readDocs.mockResolvedValueOnce({ text: documentText, chunks: [chunk], truncated: false });
    mocks.generate
      .mockResolvedValueOnce({ text: "{\"rilievi\": [", finishReason: "length", messages: [] })
      .mockResolvedValueOnce({ text: "", finishReason: "stop", messages: [] });

    await expect(handler({
      prompt: "analizza l'atto allegato e dimmi se vi sono errori", userId: "u1", docs: ["doc-1"],
    }, { sendChunk: vi.fn() })).rejects.toThrow(EMPTY_GENERATION_MESSAGE);
    expect(mocks.generate.mock.calls[1][0].config.thinkingConfig).toEqual({ thinkingLevel: "LOW" });
  });

  it("falls back to the ordinary path when the document has no readable chunks yet", async () => {
    mocks.readDocs.mockResolvedValueOnce({ text: "", chunks: [], truncated: false });
    mocks.file.mockResolvedValueOnce([{ message: "Il documento allegato: il documento è ancora in fase di elaborazione. Riprova tra qualche istante." }]);
    mocks.generate.mockResolvedValueOnce({ text: "Il documento è ancora in elaborazione.", finishReason: "stop", messages: [] });

    const result = await handler({
      prompt: "analizza il documento e dimmi se vi sono errori", userId: "u1", docs: ["doc-1"],
    }, { sendChunk: vi.fn() });

    expect(mocks.file).toHaveBeenCalledOnce();
    expect(mocks.generate.mock.calls[0][0].output).toBeUndefined();
    expect(result.risposta).toBe("Il documento è ancora in elaborazione.");
  });
});

describe("legal-agent flow: citations anchored to the sources of the turn (chat 653c)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generate.mockReset();
    mocks.tools.length = 0;
  });

  it("marks decisions not found among the sources and de-quotes maxims of decisions not read in full", async () => {
    // Fonti del turno reale: quattro numeri, nessun testo integrale (solo sintesi). ID e sintesi sintetici.
    mocks.database.mockResolvedValueOnce(["3574/2026", "23556/2024", "17307/2024", "35990/2026"].map((caseNumber, i) => ({
      id: `id-${i}`, caseNumber, court: "CORTE DI CASSAZIONE", summary: "sintesi", lettura: "snippet",
      _distance: 0.35, _type: "giurisprudenza_semantica",
    })));
    mocks.generate
      .mockResolvedValueOnce({ text: "", messages: [] })
      .mockResolvedValueOnce({ text: chat653c.risposta, finishReason: "stop", messages: [] });
    const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<{ risposta: string; fonti: Array<{ identificativo: string }> }>;

    const result = await handler({ prompt: chat653c.prompt, userId: "u1" }, { sendChunk: vi.fn() });

    const synthesisPrompt = JSON.stringify(mocks.generate.mock.calls[1][0].messages);
    expect(synthesisPrompt).toContain("[REGOLE DI CITAZIONE - VINCOLANTI]");
    expect(synthesisPrompt).toContain("CORTE DI CASSAZIONE n. 3574/2026: SOLO SNIPPET (sintesi)");

    // Fallimento: la massima tra virgolette attribuita a 17543/2024 resta com'era.
    expect(result.risposta).toContain("n. 17543 del 12 marzo 2024 [non verificata nelle fonti]");
    expect(result.risposta).not.toContain('*"La responsabilità del custode');
    expect(result.risposta).not.toContain("Massima / Principio di diritto");
    expect(result.fonti.map((f) => f.identificativo)).toEqual(["3574/2026", "23556/2024", "17307/2024", "35990/2026"]);
  });
});

describe("legal-agent flow: confidence threshold on the internal search (chats a002 / 8ebc)", () => {
  // Estratto reale del quesito a002, senza "art. 2043 c.c." (un riferimento normativo porterebbe la ricerca di
  // ripiego sul web istituzionale); punteggi reali del primo turno di a002 (0,57-0,58); ID e sintesi sintetici.
  const prompt = "La condotta, in particolare, è consistita nel rifiuto di trascrizione di un passaggio di proprietà di un bene mobile in un certo registro. Non considerare la giurisprudenza in materia di famiglia, sanitaria, o di danno da reato.";
  const internal = (scores: number[]) => scores.map((score, i) => ({
    id: `id-${i}`, caseNumber: `${29693 + i}/2025`, court: "CORTE DI CASSAZIONE", summary: "sintesi", lettura: "snippet",
    _distance: 1 - score, _score: score, _type: "giurisprudenza_semantica",
  }));
  const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<{ risposta: string }>;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generate.mockReset();
    mocks.tools.length = 0;
    mocks.cfg.relevance = { confidentScore: 0.6, minScore: 0.55, minWebScore: 0.5 };
  });
  afterEach(() => {
    mocks.cfg.relevance = undefined;
  });

  it("passes the user's exclusions to the search and, with low scores, also searches the web", async () => {
    mocks.database.mockResolvedValueOnce(internal([0.58, 0.57]));
    mocks.web.mockResolvedValueOnce([{ message: "Nessun risultato web pertinente: i risultati trovati sono sotto la soglia di pertinenza." }]);
    mocks.generate
      .mockResolvedValueOnce({ text: "", messages: [] })
      .mockResolvedValueOnce({ text: "Risposta sintetica.", finishReason: "stop", messages: [] });

    const result = await handler({ prompt, userId: "u1" }, { sendChunk: vi.fn() });

    const context = mocks.database.mock.calls[0][1].context;
    expect(context.requestFilters.excludedAreas).toHaveLength(5);
    expect(mocks.web).toHaveBeenCalledOnce();
    expect(mocks.web.mock.calls[0][0].query).not.toMatch(/famiglia|danno da reato/);
    expect(mocks.web.mock.calls[0][1].context.minWebScore).toBe(0.5);
    expect(JSON.stringify(mocks.generate.mock.calls[1][0].messages)).toContain("[PERTINENZA BASSA]");
    // Fallimento: risposta senza la dichiarazione in apertura.
    expect(result.risposta.startsWith(LOW_CONFIDENCE_NOTICE)).toBe(true);
  });

  it("task 9: records models, tokens, tools with origin, outcome and duration, sources by type and the max score", async () => {
    // Token sintetici; punteggi reali del primo turno di a002.
    mocks.database.mockResolvedValueOnce(internal([0.58, 0.57]));
    mocks.web.mockResolvedValueOnce([{ message: "Nessun risultato web pertinente: i risultati trovati sono sotto la soglia di pertinenza." }]);
    mocks.generate
      .mockResolvedValueOnce({ text: "", messages: [], finishReason: "stop", usage: { inputTokens: 1000, outputTokens: 10, thoughtsTokens: 5 } })
      .mockResolvedValueOnce({ text: "Risposta sintetica.", finishReason: "stop", messages: [], usage: { inputTokens: 3000, outputTokens: 400, thoughtsTokens: 50 } });

    const result = await handler({ prompt, userId: "u1", planId: "business" }, { sendChunk: vi.fn() }) as unknown as {
      telemetria: AnswerTelemetry;
    };

    const t = result.telemetria;
    expect(t.generazioni.map((g) => g.fase)).toEqual(["turno_1", "sintesi"]);
    expect(t.modelli.length).toBeGreaterThan(0);
    expect([t.token_ingresso, t.token_uscita, t.token_ragionamento]).toEqual([4000, 410, 55]);
    expect(t.strumenti.map((x) => [x.nome, x.origine, x.esito, x.risultati])).toEqual([
      ["internalDatabaseSearch", "sistema", "risultati", 2],
      ["webSearch", "sistema", "nessun_risultato", 0],
    ]);
    expect(t.strumenti.every((x) => x.durata_ms >= 0)).toBe(true);
    expect(t).toMatchObject({
      motivo_fine: "stop", punteggio_massimo_interno: 0.58, soglia_pertinenza: 0.6, web_richiesto: false, allegati: 0,
      continuazione: false, piano: "business", fonti: { totale: 2, per_tipo: { giurisprudenza_semantica: 2 } },
    });
    expect(Date.parse(t.fine) - Date.parse(t.inizio)).toBe(t.durata_ms);
  });

  it("adds pertinent web results to the synthesis and does not add the notice", async () => {
    mocks.database.mockResolvedValueOnce(internal([0.58]));
    mocks.web.mockResolvedValueOnce([{ title: "Pagina sintetica", link: "https://example.org/p", url: "https://example.org/p", content: "c", score: 0.8, _type: "web_search" }]);
    mocks.generate
      .mockResolvedValueOnce({ text: "", messages: [] })
      .mockResolvedValueOnce({ text: "Risposta con fonte web.", finishReason: "stop", messages: [] });

    const result = await handler({ prompt, userId: "u1" }, { sendChunk: vi.fn() });

    expect(JSON.stringify(mocks.generate.mock.calls[1][0].messages)).toContain("Pagina sintetica");
    expect(result.risposta).toBe("Risposta con fonte web.");
  });

  it("states only the internal result when the web search is not available (e.g. no web quota)", async () => {
    mocks.database.mockResolvedValueOnce(internal([0.53]));
    mocks.web.mockResolvedValueOnce([{ error: "Servizio di ricerca web non raggiungibile." }]);
    mocks.generate
      .mockResolvedValueOnce({ text: "", messages: [] })
      .mockResolvedValueOnce({ text: "Risposta.", finishReason: "stop", messages: [] });

    const result = await handler({ prompt, userId: "u1" }, { sendChunk: vi.fn() });
    expect(result.risposta).toBe(`${LOW_CONFIDENCE_INTERNAL_NOTICE}\n\nRisposta.`);
  });

  it("does not search the web when the internal results are above the threshold", async () => {
    mocks.database.mockResolvedValueOnce(internal([0.69, 0.61]));
    mocks.generate
      .mockResolvedValueOnce({ text: "", messages: [] })
      .mockResolvedValueOnce({ text: "Risposta.", finishReason: "stop", messages: [] });

    const result = await handler({ prompt, userId: "u1" }, { sendChunk: vi.fn() });
    expect(mocks.web).not.toHaveBeenCalled();
    expect(result.risposta).toBe("Risposta.");
  });
});

describe("legal-agent flow: explicit user instructions (chats 5924, ca0c)", () => {
  const handler = legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<{ risposta: string; titoloGenerato?: string }>;
  const DOCTRINE_EMPTY = [{ message: "Nessun documento dottrinale semanticamente rilevante trovato." }];
  // Ultima frase reale del quesito ca0c.
  const CA0C = "Per ISEE 2027, distinguere nuove regole familiari da quelle ordinarie; come evitare perdita di mensilita e duplicazioni? Citare fonti primarie e controindicazioni verificabili, non inventare norme.";

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generate.mockReset();
    mocks.tools.length = 0;
  });

  it("5924 without Drive: first line declares Drive, deep research, merit and doctrine; placeholders listed; title fixed", async () => {
    // La richiesta cita "normativa": la ricerca di ripiego va sul web istituzionale (qui senza risultati).
    mocks.web.mockResolvedValueOnce([{ message: "Nessun risultato trovato nelle fonti web configurate." }]);
    mocks.doctrine.mockResolvedValueOnce(DOCTRINE_EMPTY);
    mocks.generate
      .mockResolvedValueOnce({ text: "", messages: [] })
      .mockResolvedValueOnce({ text: chat5924.risposta, finishReason: "stop", messages: [] });

    const result = await handler({ prompt: chat5924.richiesta, userId: "u1", planId: "business" }, { sendChunk: vi.fn() });

    expect(mocks.doctrine).toHaveBeenCalledOnce();
    const synthesisPrompt = JSON.stringify(mocks.generate.mock.calls[1][0].messages);
    expect(synthesisPrompt).toContain("[ISTRUZIONI ESPLICITE DELL'UTENTE - DA RISPETTARE TUTTE]");
    const [firstLine] = result.risposta.split("\n");
    // Fallimento: la prima riga non dichiara Drive, giurisprudenza di merito e dottrina.
    expect(firstLine).toMatch(/^\*\*Limiti di questa risposta:\*\* Non posso accedere al Drive/);
    expect(firstLine).toContain("giurisprudenza di merito");
    expect(firstLine).toContain("la risposta non contiene dottrina");
    expect(result.risposta).toContain("### Bozza di Istanza Motivata");
    expect(result.risposta).toMatch(/Informazioni da fornire per completare il testo:\*\*\n- Foro\n- Codice Fiscale \(2 occorrenze\)/);
  });

  it("ca0c: searches the official texts when primary sources are requested and adds them to the synthesis", async () => {
    mocks.database.mockResolvedValueOnce([{ message: "Nessun precedente pertinente trovato." }]);
    // Risultato web sintetico su un dominio di fonti primarie.
    mocks.web.mockResolvedValueOnce([{ title: "Testo sintetico", link: "https://www.normattiva.it/sintetico", url: "https://www.normattiva.it/sintetico", content: "c", score: 0.7, _type: "web_search" }]);
    mocks.generate
      .mockResolvedValueOnce({ text: "", messages: [] })
      .mockResolvedValueOnce({ text: "Risposta.", finishReason: "stop", messages: [] });

    const result = await handler({ prompt: CA0C, userId: "u1" }, { sendChunk: vi.fn() });

    expect(mocks.web.mock.calls[0][0].focus).toBe("primary");
    expect(JSON.stringify(mocks.generate.mock.calls[1][0].messages)).toContain("https://www.normattiva.it/sintetico");
    expect(result.risposta).toBe("Risposta.");
  });

  it("ca0c: without any official text the answer opens by saying the references are not verified", async () => {
    mocks.database.mockResolvedValueOnce([{ message: "Nessun precedente pertinente trovato." }]);
    mocks.web.mockResolvedValueOnce([{ message: "Nessun risultato trovato nelle fonti web configurate." }]);
    mocks.generate
      .mockResolvedValueOnce({ text: "", messages: [] })
      .mockResolvedValueOnce({ text: "Risposta.", finishReason: "stop", messages: [] });

    const result = await handler({ prompt: CA0C, userId: "u1" }, { sendChunk: vi.fn() });

    expect(result.risposta).toMatch(/^\*\*Limiti di questa risposta:\*\* Non ho reperito il testo ufficiale delle norme/);
    expect(result.risposta.endsWith("\n\nRisposta.")).toBe(true);
  });

  it("adds nothing to a request without explicit instructions", async () => {
    mocks.database.mockResolvedValueOnce([{ message: "Nessun precedente pertinente trovato." }]);
    mocks.generate
      .mockResolvedValueOnce({ text: "", messages: [] })
      .mockResolvedValueOnce({ text: "Risposta.", finishReason: "stop", messages: [] });

    // Richiesta reale (653c).
    const result = await handler({ prompt: "trovami sentenze e massime che si applicano al caso concreto", userId: "u1" }, { sendChunk: vi.fn() });

    expect(mocks.doctrine).not.toHaveBeenCalled();
    expect(mocks.web).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.generate.mock.calls[0][0].messages)).not.toContain("ISTRUZIONI ESPLICITE");
    expect(result.risposta).toBe("Risposta.");
  });
});
