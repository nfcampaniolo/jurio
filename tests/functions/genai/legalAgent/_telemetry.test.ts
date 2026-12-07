import { describe, expect, it } from "vitest";
import { classifyToolOutput, countSourcesByType, TurnTelemetry } from "@functions/genai/legalAgent/_telemetry";

describe("tool outcome", () => {
  it.each([
    // Uscite nella forma reale degli strumenti (contenuti sintetici).
    [[{ id: "a" }, { id: "b" }], { esito: "risultati", risultati: 2 }],
    [{ topMatches: [{ id: "a" }] }, { esito: "risultati", risultati: 1 }],
    [[{ message: "Nessun documento dottrinale semanticamente rilevante trovato." }], { esito: "nessun_risultato", risultati: 0 }],
    [[{ error: "Servizio di ricerca web non raggiungibile." }], { esito: "errore", risultati: 0 }],
    [{ error: "Errore temporaneo durante l'esecuzione del tool." }, { esito: "errore", risultati: 0 }],
    [[], { esito: "nessun_risultato", risultati: 0 }],
  ])("%j → %j", (output, expected) => {
    expect(classifyToolOutput(output)).toEqual(expected);
  });
});

describe("TurnTelemetry", () => {
  it("records generations and tools, failures included, with a fake clock", async () => {
    let now = 1_000;
    const telemetry = new TurnTelemetry(() => now);
    await telemetry.generation("turno_1", "modello-a", async () => {
      now += 200;
      return { finishReason: "stop", usage: { inputTokens: 10, outputTokens: 5 } };
    });
    await expect(telemetry.tool("webSearch", "sistema", async () => { now += 50; throw new Error("down"); })).rejects.toThrow("down");
    await expect(telemetry.generation("sintesi", "modello-b", async () => { now += 30; throw new Error("quota"); })).rejects.toThrow("quota");

    const result = telemetry.finish({
      finishReason: "stop", fonti: [{ _type: "web_search" }, { _type: "web_search" }, {}], maxInternalScore: null,
      threshold: 0.6, webRequested: true, attachments: 1, unverifiedCitations: 2, continuation: false, planId: "",
    });

    expect(result).toMatchObject({
      inizio: new Date(1_000).toISOString(), fine: new Date(1_280).toISOString(), durata_ms: 280,
      modelli: ["modello-a", "modello-b"], token_ingresso: 10, token_uscita: 5, token_ragionamento: 0,
      motivo_fine: "stop", web_richiesto: true, allegati: 1, citazioni_non_verificate: 2, piano: null,
    });
    expect(result.generazioni).toEqual([
      { fase: "turno_1", modello: "modello-a", durata_ms: 200, token_ingresso: 10, token_uscita: 5, token_ragionamento: null, motivo_fine: "stop" },
      { fase: "sintesi", modello: "modello-b", durata_ms: 30, token_ingresso: null, token_uscita: null, token_ragionamento: null, motivo_fine: "errore" },
    ]);
    expect(result.strumenti).toEqual([{ nome: "webSearch", origine: "sistema", esito: "errore", risultati: 0, durata_ms: 50 }]);
    expect(countSourcesByType([{ _type: "web_search" }, {}])).toEqual({ totale: 2, per_tipo: { web_search: 1, sconosciuto: 1 } });
  });
});
