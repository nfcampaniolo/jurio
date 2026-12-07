import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  annotateAnswers, computeConversationSignals, type ReportMessage, type ReportSource,
} from "@functions/schedules/_conversationSignals";

/**
 * Task 9 – i quattro casi di novembre 2026 che il rilevatore non vedeva, applicati ai messaggi nella forma del report.
 * Domande e finali delle risposte: frasi reali citate nei task 1, 2, 3 e 8; i finali indicati come "sintetico"
 * sono inventati e chiusi normalmente; tipi di fonte e punteggi sono quelli del report di novembre.
 */
const q = (testo: string): ReportMessage => ({ id: "u", ora: null, ruolo: "utente", testo });
const a = (testo: string, fonti: ReportSource[]): ReportMessage => ({ id: "a", ora: null, ruolo: "assistente", testo, fonti });
const semantic = (...scores: number[]): ReportSource[] => scores.map((s) => ({ tipo: "giurisprudenza_semantica", match_percentage: s }));
const chunks = (...scores: number[]): ReportSource[] => scores.map((s) => ({ tipo: "document_chunk", match_percentage: s }));
const web = (n: number): ReportSource[] => Array.from({ length: n }, () => ({ tipo: "web_search", match_percentage: 85 }));
const SYNTHETIC_END = "Testo sintetico concluso.";

const anomaliesOf = (messages: ReportMessage[]) => annotateAnswers(messages).filter((m) => m.ruolo === "assistente").map((m) => m.anomalie);

describe("November 2026 cases → non-empty signals", () => {
  it("1. placeholder answers (653c, c651, e9a1, e294)", () => {
    for (const fonti of [semantic(68, 68, 67), web(3), semantic(59, 58, 58), semantic(58, 58, 57)]) {
      expect(anomaliesOf([q("domanda"), a("Nessuna risposta generata.", fonti)])).toEqual([["risposta_segnaposto"]]);
    }
  });

  it("2. answers cut mid-sentence (653c ×3, fc56, ca0c)", () => {
    const endings: Array<[string, ReportSource[]]> = [
      ["Il fulcro è il custode non proprietario di beni pubblici.\n\n### Analisi", chunks(47, 47)],
      ["ove insistevano i due gradini irregolari e", chunks(49, 47)],
      ["rappresentato e difeso dall’Avv. M. S", chunks(40, 40)],
      ["*   Tuttavia, nella formula di introduzione dei beni", chunks(46)],
      ["Non trova applicazione la deroga del \"nucleo ristretto\" (composto", web(3)],
    ];
    for (const [testo, fonti] of endings) {
      expect(anomaliesOf([q("elabora la nuova comparsa"), a(testo, fonti)])[0]).toContain("risposta_interrotta");
    }
  });

  it("regression: the placeholder list added by the system is not taken for an interrupted ending", () => {
    const list = "\n\n---\n**Informazioni da fornire per completare il testo:**\n- Foro\n- Luogo, Data";
    expect(anomaliesOf([q("redigi l'istanza"), a(`Con osservanza.${list}`, [])])).toEqual([[]]);
    expect(anomaliesOf([q("elabora la nuova comparsa"), a(`rappresentato e difeso dall’Avv. M. S${list}`, [])])[0]).toContain("risposta_interrotta");
  });

  it("3. web requested without web sources (a002, 8ebc, e294, 84ec); 8ebc 'ti ho detto sul web' with web sources is fine", () => {
    for (const request of [
      "puoi verificare la presenza di altre fonti su internet?",
      "Verifica anche se siano presenti fonti sul web",
      "Cerca le fonti sul web",
      "Cerca sia nelle banche dati a tua disposizione sia sul web",
    ]) {
      expect(anomaliesOf([q(request), a(SYNTHETIC_END, semantic(65, 64))])[0]).toContain("web_richiesto_senza_web");
    }
    expect(anomaliesOf([q("ti ho detto sul web"), a(SYNTHETIC_END, web(2))])).toEqual([[]]);
    // Ricerca web vuota ma dichiarata (task 3): nessuna anomalia.
    expect(anomaliesOf([q("Cerca le fonti sul web"), a(`La ricerca web non ha restituito fonti pertinenti.\n\n${SYNTHETIC_END}`, semantic(65))])).toEqual([[]]);
  });

  it("4. attachment cited but absent (F6id / 653c request; generic requests of 43ba and e372)", () => {
    for (const request of [
      "dammi un parere sull'allegato comparsa di costituzione e risposta finale indicando punti positivi e negativi.",
      "Mi cerchi provvedimenti analoghi a quello allegato",
      "Ciao mi cerchi provvedimenti relativi al documento allegato",
    ]) {
      expect(anomaliesOf([q(request), a(SYNTHETIC_END, semantic(66, 64))])[0]).toContain("allegato_citato_senza_allegato");
    }
    // fc56: l'atto allegato c'era (fonti dal documento).
    expect(anomaliesOf([q("analizza l'atto allegato e dimmi se vi sono errori"), a(SYNTHETIC_END, chunks(46))])).toEqual([[]]);
  });

  it("max internal score under the threshold (5cb6: 54; a002: 58), not for 61+", () => {
    expect(anomaliesOf([q("dammi 20 sentenze importanti in ambito bancario ante 2021"), a(SYNTHETIC_END, semantic(54, 53, 52))]))
      .toEqual([["punteggio_massimo_sotto_soglia"]]);
    expect(anomaliesOf([q("trovami sentenze e massime che si applicano al caso concreto"), a(SYNTHETIC_END, semantic(61, 61, 60))]))
      .toEqual([[]]);
  });

  it("cited decision missing from the sources: marker, telemetry, or numbers compared when the sources have them (synthetic)", () => {
    expect(anomaliesOf([q("domanda"), a(`Cass. n. 1/2020 [non verificata nelle fonti]. ${SYNTHETIC_END}`, [])])[0]).toContain("sentenza_citata_non_in_fonti");
    const numbered: ReportSource[] = [{ tipo: "giurisprudenza_semantica", numero_sentenza: "1/2020", match_percentage: 70 }];
    expect(anomaliesOf([q("domanda"), a("Secondo Cass. n. 1/2020 e Cass. n. 2/2021 il principio vale.", numbered)])[0])
      .toContain("sentenza_citata_non_in_fonti");
    expect(anomaliesOf([q("domanda"), a("Secondo Cass. n. 1/2020 il principio vale.", numbered)])).toEqual([[]]);
    // Fonti senza numero (come a novembre): non valutabile, nessun falso positivo.
    expect(anomaliesOf([q("domanda"), a("Secondo Cass. n. 2/2021 il principio vale.", semantic(70))])).toEqual([[]]);
  });

  it("telemetry wins over text heuristics for new messages (synthetic)", () => {
    const answer = { ...a(SYNTHETIC_END, []), telemetria: { web_richiesto: true, allegati: 1, citazioni_non_verificate: 0, punteggio_massimo_interno: 0.52, soglia_pertinenza: 0.6 } };
    expect(anomaliesOf([q("analizza il documento allegato"), answer])).toEqual([["web_richiesto_senza_web", "punteggio_massimo_sotto_soglia"]]);
  });

  it("counts each anomaly in the conversation signals", () => {
    const signals = computeConversationSignals([
      q("Cerca le fonti sul web"), a("Nessuna risposta generata.", semantic(58)),
      q("Cerca le fonti sul web"), a("ove insistevano i due gradini irregolari e", semantic(61)),
    ]);
    expect(signals.per_anomalia).toMatchObject({ risposta_segnaposto: 1, risposta_interrotta: 1, web_richiesto_senza_web: 1 });
    expect(signals.risposte_vuote).toBe(1);
  });
});

/**
 * Replay sull'intero report di novembre (file locale, non nel repository):
 *   JURIO_REPORT_CONVERSAZIONI=/percorso/report_conversations_2026_11.json npx vitest run tests/functions/schedules/conversationSignals.november.test.ts
 */
const replayPath = process.env.JURIO_REPORT_CONVERSAZIONI;
describe.skipIf(!replayPath)("replay on the full November report", () => {
  it("the four November cases produce non-empty signals", () => {
    const report = JSON.parse(readFileSync(replayPath!, "utf8")) as {
      utenti: Array<{ chat: Array<{ messaggi: ReportMessage[] }>; fascicoli: Array<{ thread: Array<{ messaggi: ReportMessage[] }> }> }>;
    };
    const conversations = report.utenti.flatMap((u) => [...u.chat, ...u.fascicoli.flatMap((f) => f.thread)]);
    const totals: Record<string, number> = {};
    for (const c of conversations) {
      for (const [name, count] of Object.entries(computeConversationSignals(c.messaggi).per_anomalia)) totals[name] = (totals[name] ?? 0) + count;
    }
    console.log("[replay novembre] per_anomalia", JSON.stringify(totals));
    for (const name of ["risposta_segnaposto", "risposta_interrotta", "web_richiesto_senza_web", "allegato_citato_senza_allegato"]) {
      expect(totals[name]).toBeGreaterThan(0);
    }
  });
});
