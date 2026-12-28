import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const tool = (name: string) => Object.assign(vi.fn(), { __action: { name } });
  return {
    generate: vi.fn(), database: tool("internalDatabaseSearch"), web: tool("webSearch"), read: tool("readFullText"), norma: tool("testoNorma"), file: tool("userFileSearch"),
  };
});
vi.mock("@functions/genai/_config", () => ({
  ai: { defineFlow: (_c: unknown, h: unknown) => h, generate: m.generate },
  CFG: { limits: { historyWindow: 6, maxDbLimit: 5, maxSources: 10 }, maxChars: { fullText: 60000 }, relevance: { confidentScore: 0.6, minScore: 0.55, minWebScore: 0.5 } },
  getWebDomains: () => ["normattiva.it"],
}));
vi.mock("@functions/genai/tools/index", () => ({
  userFileSearch: m.file, internalDatabaseSearch: m.database, webSearch: m.web, doctrineSearch: vi.fn(),
  dynamicTools: [], freeTools: [m.database, m.web, m.read, m.norma, m.file], readAttachedDocumentsInOrder: vi.fn(),
}));

import { legalAgentFlow, LOW_CONFIDENCE_NOTICE, WEB_NO_RESULTS_NOTICE } from "@functions/genai/legalAgent/flow";

interface FlowResult {
  risposta: string;
  fonti: Array<Record<string, unknown>>;
  telemetria: { strumenti: Array<{ nome: string }> };
}
const run = (prompt: string, extra = {}) =>
  (legalAgentFlow as unknown as (input: unknown, context: unknown) => Promise<FlowResult>)({ prompt, userId: "u1", ...extra }, { sendChunk: vi.fn() });
const asks = (name: string, input: unknown) => {
  const content = [{ toolRequest: { name, ref: "1", input } }];
  return { text: "", toolRequests: content, message: { content }, finishReason: "stop" };
};
const history = [{ role: "user", content: "Spiegami l'usucapione" }, { role: "model", content: "L'usucapione è un modo di acquisto..." }];

describe("legal-agent flow: free mode", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("LEGAL_AGENT_FREE", "true");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(["Rendi più breve la risposta precedente", "Traduci in inglese la tua ultima risposta", "Ciao, cosa sai fare?", "Grazie mille, molto utile!"])(
    "keeps the direct answer to '%s': no forced search, no notice", async (prompt) => {
      m.generate.mockResolvedValueOnce({ text: "Risposta diretta", finishReason: "stop" });
      const result = await run(prompt, { history });
      expect(result.risposta).toBe("Risposta diretta");
      expect(m.generate).toHaveBeenCalledOnce();
      expect(m.database).not.toHaveBeenCalled();
      expect(m.web).not.toHaveBeenCalled();
    });

  it("sends one prompt that allows general knowledge, without the old orchestration rules", async () => {
    m.generate.mockResolvedValueOnce({ text: "Ok", finishReason: "stop" });
    await run("Che differenza c'è tra dolo e colpa?");
    const sent = JSON.stringify(m.generate.mock.calls[0][0].messages);
    expect(sent).toContain("Conoscenza generale: puoi usarla");
    expect(sent).not.toMatch(/ESCLUSIVAMENTE|ISTRUZIONE IMPERATIVA|aggiornaMetadatiFascicolo/);
  });

  it("marks a decision cited from memory, not those found or quoted in a decision read in full", async () => {
    m.database.mockResolvedValue([{ id: "s1", caseNumber: "100/2020", court: "Cassazione", _score: 0.7, _type: "giurisprudenza_semantica", sourceType: "case_law" }]);
    m.read.mockResolvedValue({
      id: "s1", caseNumber: "100/2020", court: "Cassazione", fullText: "Come affermato da Cass. n. 55/2015, il custode risponde.",
      lettura: "integrale", _score: 1, _type: "giurisprudenza_puntuale", sourceType: "case_law",
    });
    m.generate
      .mockResolvedValueOnce(asks("internalDatabaseSearch", { searchType: "semantic", query: "buca" }))
      .mockResolvedValueOnce(asks("readFullText", { identifier: "s1" }))
      .mockResolvedValueOnce({ text: "Cass. n. 100/2020 richiama Cass. n. 55/2015.\nVedi anche Cass. n. 99999/2023.", finishReason: "stop" });
    const result = await run("Trova sentenze sulla buca stradale e leggi la migliore");
    expect(result.risposta).toBe("Cass. n. 100/2020 richiama Cass. n. 55/2015.\nVedi anche Cass. n. 99999/2023 [non verificata nelle fonti].");
    expect(result.fonti).toHaveLength(1);
    expect(result.fonti[0].lettura).toBe("integrale");
    expect(result.telemetria).toMatchObject({ citazioni_non_verificate: 1, punteggio_massimo_interno: 0.7 });
    expect(result.telemetria.strumenti.map((s) => s.nome)).toEqual(["internalDatabaseSearch", "readFullText"]);
  });

  it("does not trust decisions cited only in a user document", async () => {
    m.file.mockResolvedValue([{ id: "c1", documentId: "d1", fileName: "memoria.pdf", paragraphText: "Si veda Cass. n. 77/2019.", _type: "document_chunk", _score: 0.8 }]);
    m.generate.mockResolvedValueOnce({ text: "La memoria cita Cass. n. 77/2019.", finishReason: "stop" });
    const result = await run("Su quali precedenti si basa la controparte?", { docs: ["d1"] });
    expect(result.risposta).toContain("[non verificata nelle fonti]");
  });

  it("does not add the low-relevance notice: the model judges the scores", async () => {
    m.database.mockResolvedValue([{ message: "Nessun precedente semanticamente rilevante trovato." }]);
    m.generate.mockResolvedValueOnce(asks("internalDatabaseSearch", { searchType: "semantic", query: "x" })).mockResolvedValueOnce({ text: "Non ho trovato pronunce.", finishReason: "stop" });
    const result = await run("Ci sono sentenze sul punto?");
    expect(result.risposta).toBe("Non ho trovato pronunce.");
    expect(result.risposta).not.toContain(LOW_CONFIDENCE_NOTICE);
    expect(m.web).not.toHaveBeenCalled();
  });

  it("keeps a quotation of a provision read on Normattiva and lists it among the sources", async () => {
    const text = "Ciascuno è responsabile del danno cagionato dalle cose che ha in custodia, salvo che provi il caso fortuito.";
    m.norma.mockResolvedValue({
      id: "urn", titolo: "art. 2051 c.c. (Normattiva)", fullText: text, link: "https://www.normattiva.it/x", url: "https://www.normattiva.it/x",
      source: "art. 2051 c.c. – Normattiva", score: 1, _type: "web_search", sourceType: "legislation", lettura: "integrale",
    });
    m.generate.mockResolvedValueOnce(asks("testoNorma", { riferimento: "art. 2051 c.c." })).mockResolvedValueOnce({ text: `Il principio di diritto è: "${text}"`, finishReason: "stop" });
    const result = await run("Cosa dice l'art. 2051 c.c.? Cita fonti primarie");
    expect(result.risposta).toBe(`Il principio di diritto è: "${text}"`);
    expect(result.fonti[0]).toMatchObject({ fonte_web: "art. 2051 c.c. – Normattiva", url_riferimento: "https://www.normattiva.it/x" });
  });

  it("declares an empty web search requested by the user, and a doctrine archive never consulted", async () => {
    m.web.mockResolvedValue([{ message: "Nessun risultato" }]);
    m.generate.mockResolvedValueOnce(asks("webSearch", { query: "x" })).mockResolvedValueOnce({ text: "Ecco.", finishReason: "stop" });
    const result = await run("Cerca sul web la dottrina recente");
    expect(result.risposta).toContain(WEB_NO_RESULTS_NOTICE);
    expect(result.risposta).toContain("on ho consultato la banca dati di dottrina");
  });

  it("completes a text cut at the token limit without offering tools again", async () => {
    m.generate.mockResolvedValueOnce({ text: "Prima par", finishReason: "length" }).mockResolvedValueOnce({ text: "te.", finishReason: "stop" });
    expect((await run("Scrivi una lettera")).risposta).toBe("Prima parte.");
    expect(m.generate.mock.calls[1][0].toolChoice).toBe("none");
  });

  it("rejects with the explicit error when no text comes even on the second attempt", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.generate.mockResolvedValue({ text: "", finishReason: "stop" });
    await expect(run("Domanda")).rejects.toThrow("Non è stato possibile generare la risposta");
    expect(m.generate).toHaveBeenCalledTimes(2);
  });
});
