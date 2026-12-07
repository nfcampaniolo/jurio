import { describe, expect, it } from "vitest";
import {
  buildWebSearchQuery, classifyWebSearchOutput, detectWebSearchRequest, WEB_QUERY_MAX_CHARS,
} from "@functions/genai/legalAgent/_helper";

// Messaggi reali delle chat di novembre 2026 in cui l'utente chiedeva il web (report conversazioni).
const REAL_WEB_REQUESTS = {
  a002: "puoi verificare la presenza di altre fonti su internet?",
  "8ebc-1": "Verifica anche se siano presenti fonti sul web",
  "8ebc-2": "ti ho detto sul web",
  e294: "Cerca le fonti sul web",
  "84ec": "Trova precedenti nella giurisprudenza civile, possibilmente di cassazione, in cui si affermi che, in caso di responsabilità solidale dei componenti di un RTI (Raggruppamento temporaneo di imprese) o di un ATI (Associazione temporanea di imprese), non occorre specificare quali inadempimenti siano imputabili a quali componenti dell'RTI/ATI. Cerca sia nelle banche dati a tua disposizione sia sul web.",
  "653c": "agisci come un autorevole avvocato civilista italiano a seguito di una profonda elaborazione degli allegati, avvia una ricerca approfondita (deep research) per reperire sul web su banche giuridiche giuridiche on line e sui plug in di claude,   le sentenze, la normativa  più recenti nella materia trattata in comparsa.",
};

describe("explicit web search requests", () => {
  it.each(Object.entries(REAL_WEB_REQUESTS))("recognises the real request of chat %s", (_chat, text) => {
    expect(detectWebSearchRequest(text)).toBe(true);
  });

  it.each([
    // Sintetici: il web è il tema giuridico, non il luogo della ricerca.
    "Quali precedenti sulla diffamazione a mezzo internet?",
    "Responsabilità del gestore di un sito web per i commenti degli utenti: quali principi ha affermato la Cassazione in materia? Indica le pronunce più recenti e gli orientamenti contrari.",
    "Clausole vessatorie nei contratti conclusi online con consumatori: quali sono i principali orientamenti della giurisprudenza di legittimità e quali norme del codice del consumo rilevano?",
    // Reale (chat 42c7): nessun riferimento al web.
    "analizza il documento e dimmi se vi sono errori",
  ])("does not treat a web topic as a web search request: %s", (text) => {
    expect(detectWebSearchRequest(text)).toBe(false);
  });

  it("builds a short follow-up query from the last substantive request in the chat", () => {
    const history = [
      { role: "user", content: "Questione sintetica di prova sul rifiuto di trascrizione di un bene mobile" },
      { role: "model", content: "risposta" },
      { role: "user", content: "Verifica anche se siano presenti fonti sul web" },
      { role: "model", content: "risposta" },
    ];
    expect(buildWebSearchQuery("ti ho detto sul web", history))
      .toBe("Questione sintetica di prova sul rifiuto di trascrizione di un bene mobile ti ho detto sul web");
  });

  it("uses a long request as it is, within the length limit", () => {
    const query = buildWebSearchQuery(REAL_WEB_REQUESTS["84ec"], [{ role: "user", content: "altro tema" }]);
    expect(query.startsWith("Trova precedenti nella giurisprudenza civile")).toBe(true);
    expect(query.length).toBeLessThanOrEqual(WEB_QUERY_MAX_CHARS);
  });

  it("classifies the outputs of the web tool", () => {
    expect(classifyWebSearchOutput([{ title: "t", url: "https://example.org/a", _type: "web_search" }])).toBe("results");
    expect(classifyWebSearchOutput([{ message: "Nessun risultato trovato nelle fonti web configurate." }])).toBe("empty");
    expect(classifyWebSearchOutput([{ error: "Servizio di ricerca web non raggiungibile." }])).toBe("error");
    expect(classifyWebSearchOutput(undefined)).toBe("empty");
  });
});
