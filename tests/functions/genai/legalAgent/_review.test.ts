import { describe, expect, it } from "vitest";
import {
  buildReviewInstruction, checkReviewFindings, detectDocumentReviewRequest, parseReviewOutput, renderReview,
  type ReviewFinding,
} from "@functions/genai/legalAgent/_review";
import { PseudonymizationVault } from "@functions/privacy/pseudonymization";

/**
 * Testo SINTETICO composto solo con i passaggi dell'atto citati testualmente nelle risposte delle chat
 * 42c7 e fc56 ("Pignoramento Immobiliare d'ambrosio chiavazzo.pdf"); il resto dell'atto non è nei report.
 */
const SOURCE = [
  "Per il sig. Alfonso D’Ambrosio, rapp.to e difeso per procura in calce al presente atto, dall'avv. Senatore Matteo.",
  "1. Il Sig. Alfonso D'Ambrosio è creditore nei confronti della Sig.ra Sonia Chiavazzo in forza di cambiali emesse e scadute il 31.07.2026, protestate il 04.08.2026; precetto notificato il 29.09.2026.",
  "sottopone a pignoramento i seguenti beni immobili e diritti immobiliari di proprietà della sig. ra Chiavazzo Sonia siti nel Comune di Cava de' Tirreni (SA):",
  "1) immobile nel Comune di Angri (SA);",
  "Avv. Matteo Senatore",
  "E per l'effetto, a richiesta dell'Avv. Matteo Senatore, ho notificato",
].join("\n");

/** Data reale delle due chat: 26/11/2026, 18:45 ora italiana. */
const NOW = new Date("2026-11-26T17:45:49Z");

/** Rilievi come li ha formulati il modello nella risposta reale della chat 42c7 (testo ridotto). */
const FINDINGS_42C7: ReviewFinding[] = [
  {
    livello: "errore", titolo: "Discordanza sull'identità del Creditore Procedente",
    descrizione: "Il creditore è indicato in due forme diverse.",
    citazioneA: "sig. Alfonso D’Ambrosio", citazioneB: "Il Sig. Alfonso D'Ambrosio",
    conseguenza: "Grave incertezza sul soggetto attivo del credito.",
  },
  {
    livello: "errore", titolo: "Contraddizione sulla Proprietà dei Beni Immobili Staggiti",
    descrizione: "Proprietaria indicata come soggetto terzo.",
    citazioneA: "Sig.ra Sonia Chiavazzo", citazioneB: "sig. ra Chiavazzo Sonia",
    conseguenza: "Vizio di identificazione del soggetto passivo.",
  },
  {
    livello: "errore", titolo: "Discordanza sulla Sottoscrizione e Difensore",
    descrizione: "Difensore indicato con nome e cognome invertiti.",
    citazioneA: "dall'avv. Senatore Matteo", citazioneB: "Avv. Matteo Senatore",
    conseguenza: "Difetto di rappresentanza tecnica (ius postulandi).",
  },
  {
    livello: "errore", titolo: "Contraddizione sull'Ubicazione dei Beni Immobili",
    descrizione: "Il comune dei beni non coincide con quello dei singoli cespiti.",
    citazioneA: "siti nel Comune di Cava de' Tirreni (SA)", citazioneB: "Comune di Angri (SA)",
  },
  {
    livello: "errore", titolo: "Anomalia Temporale nelle Date (Anacronismo)",
    descrizione: "Cambiali scadute il 31.07.2026, protestate il 04.08.2026 e precetto del 29.09.2026: trattandosi di date future, è un errore di battitura.",
  },
];

describe("detectDocumentReviewRequest", () => {
  it.each([
    "analizza il documento e dimmi se vi sono errori", // chat 42c7
    "analizza l'atto allegato e dimmi se vi sono errori", // chat fc56
  ])("recognises the real review request %j", (text) => {
    expect(detectDocumentReviewRequest(text)).toBe(true);
  });

  it.each([
    "elabora la nuova comparsa", // chat 653c (redazione, non revisione)
    "riassumi il documento allegato", // sintetico
    "trova sentenze analoghe al documento allegato", // sintetico
  ])("does not treat %j as a review", (text) => {
    expect(detectDocumentReviewRequest(text)).toBe(false);
  });
});

describe("checkReviewFindings on the 42c7 findings", () => {
  const check = checkReviewFindings(FINDINGS_42C7, { sourceText: SOURCE, now: NOW });

  it("reports no certain error about creditor, debtor or lawyer", () => {
    // Fallimento: un errore certo che riguarda le forme dello stesso nome.
    expect(check.errori.map((item) => item.titolo)).toEqual(["Contraddizione sull'Ubicazione dei Beni Immobili"]);
    expect(check.declassati).toBe(3);
    expect(check.formali.map((item) => item.titolo)).toEqual([
      "Discordanza sull'identità del Creditore Procedente",
      "Contraddizione sulla Proprietà dei Beni Immobili Staggiti",
      "Discordanza sulla Sottoscrizione e Difensore",
    ]);
    // Le osservazioni formali non portano conseguenze giuridiche.
    expect(check.formali.every((item) => item.conseguenza === undefined)).toBe(true);
  });

  it("drops the 'future dates' claim: all dates precede 26/11/2026", () => {
    expect(check.scartati).toEqual([
      { titolo: "Anomalia Temporale nelle Date (Anacronismo)", livello: "errore", motivo: "data_non_futura" },
    ]);
  });

  it("keeps Cava de' Tirreni / Angri as an error with two distinct quotes found in the text", () => {
    const [error] = check.errori;
    expect(error.citazioneA).toBe("siti nel Comune di Cava de' Tirreni (SA)");
    expect(error.citazioneB).toBe("Comune di Angri (SA)");
    expect(error.citazioneA).not.toBe(error.citazioneB);
  });

  it("renders three levels with a deterministic summary and no 'date future'", () => {
    const text = renderReview(check, { truncated: false, maxChars: 60_000 });
    expect(text).toContain("### Errori certi");
    expect(text).toContain("### Sospetti da verificare");
    expect(text).toContain("### Osservazioni formali");
    expect(text).toContain("- Passaggio A: «siti nel Comune di Cava de' Tirreni (SA)»");
    expect(text).toContain("- Passaggio B: «Comune di Angri (SA)»");
    expect(text).toContain("1 errore certo, 0 punti da verificare, 3 osservazioni formali");
    expect(text).not.toMatch(/date future|ius postulandi|soggetto passivo/i);
  });
});

describe("checkReviewFindings rules", () => {
  it("discards an error whose quote is not in the extracted text", () => {
    const check = checkReviewFindings([{
      livello: "errore", titolo: "Citazione inventata", descrizione: "x",
      citazioneA: "Comune di Angri (SA)", citazioneB: "Comune di Salerno (SA)", // seconda citazione sintetica, assente
    }], { sourceText: SOURCE, now: NOW });
    expect(check.errori).toHaveLength(0);
    expect(check.scartati[0].motivo).toBe("citazione_non_trovata");
  });

  it("discards an error with a single quote or two identical quotes", () => {
    const check = checkReviewFindings([
      { livello: "errore", titolo: "Una citazione", descrizione: "x", citazioneA: "Comune di Angri (SA)" },
      { livello: "errore", titolo: "Uguali", descrizione: "x", citazioneA: "Avv. Matteo Senatore", citazioneB: "avv. matteo senatore" },
    ], { sourceText: SOURCE, now: NOW });
    expect(check.scartati.map((item) => item.motivo)).toEqual(["citazioni_mancanti", "citazioni_identiche"]);
  });

  it("accepts quotes with an ellipsis when every fragment is in the text", () => {
    const check = checkReviewFindings([{
      livello: "errore", titolo: "Comune", descrizione: "x",
      citazioneA: "di proprietà della sig. ra Chiavazzo Sonia [...] Cava de' Tirreni (SA)", citazioneB: "Comune di Angri (SA)",
    }], { sourceText: SOURCE, now: NOW });
    expect(check.errori).toHaveLength(1);
  });

  it("keeps a real future date: a date after today is not discarded", () => {
    // Data sintetica successiva al 26/11/2026.
    const check = checkReviewFindings([{
      livello: "sospetto", titolo: "Data futura", descrizione: "Udienza indicata al 15.01.2027, data futura.",
    }], { sourceText: SOURCE, now: NOW });
    expect(check.sospetti).toHaveLength(1);
  });

  it("strips legal consequences from suspicions and unverifiable quotes", () => {
    const check = checkReviewFindings([{
      livello: "sospetto", titolo: "Numero civico", descrizione: "Da verificare sull'originale.",
      citazioneA: "Via inesistente n. 1", // sintetica, assente dal testo
      conseguenza: "Nullità della notifica.",
    }], { sourceText: SOURCE, now: NOW });
    expect(check.sospetti[0]).toEqual({ titolo: "Numero civico", descrizione: "Da verificare sull'originale." });
  });

  it("matches a quote whose name was restored in another order, comparing through the vault", () => {
    const vault = new PseudonymizationVault();
    vault.pseudonymize(SOURCE);
    // Il segnaposto della debitrice può tornare come "Sonia Chiavazzo" anche dove l'atto scrive "Chiavazzo Sonia".
    const finding: ReviewFinding = {
      livello: "sospetto", titolo: "Proprietà", descrizione: "x", citazioneA: "di proprietà della sig. ra Sonia Chiavazzo",
    };
    expect(checkReviewFindings([finding], { sourceText: SOURCE, now: NOW }).sospetti[0].citazioneA).toBeUndefined();
    expect(checkReviewFindings([finding], {
      sourceText: SOURCE, now: NOW, canonical: (text) => vault.pseudonymize(text),
    }).sospetti[0].citazioneA).toBe("di proprietà della sig. ra Sonia Chiavazzo");
  });
});

describe("review instruction and parsing", () => {
  it("states the name and date rules and the partial-text warning", () => {
    expect(buildReviewInstruction(false)).toContain("indica la stessa persona");
    expect(buildReviewInstruction(false)).toContain("Una data è futura solo se successiva a oggi");
    expect(buildReviewInstruction(true)).toContain("Il testo fornito è parziale");
  });

  it("reads structured output or JSON text, and rejects anything else", () => {
    const rilievi = [{ livello: "formale", titolo: "t", descrizione: "d" }];
    expect(parseReviewOutput({ output: { rilievi } })?.rilievi).toHaveLength(1);
    expect(parseReviewOutput({ text: "```json\n" + JSON.stringify({ rilievi }) + "\n```" })?.rilievi).toHaveLength(1);
    expect(parseReviewOutput({ text: "Ecco i rilievi: ..." })).toBeNull();
  });
});
