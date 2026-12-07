import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  generate: vi.fn(),
  file: vi.fn(),
  database: vi.fn(),
  web: vi.fn(),
  tools: [] as Array<{ name: string }>,
}));
vi.mock("@functions/genai/_config", () => ({
  ai: { defineFlow: (_config: unknown, handler: unknown) => handler, generate: mocks.generate },
  CFG: { limits: { historyWindow: 6 } },
}));
vi.mock("@functions/genai/tools/index", () => ({
  userFileSearch: mocks.file,
  internalDatabaseSearch: mocks.database,
  webSearch: mocks.web,
  dynamicTools: mocks.tools,
}));

import {
  CONTINUATION_INSTRUCTION, EMPTY_GENERATION_MESSAGE, legalAgentFlow, WEB_ERROR_NOTICE, WEB_NO_RESULTS_NOTICE,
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
    expect(result).toEqual({ risposta: "Legal response", fonti: [], titoloGenerato: undefined, motivoFine: undefined, incompleta: false });
    expect(mocks.generate).toHaveBeenCalledOnce();
    expect(mocks.database).not.toHaveBeenCalled();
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
