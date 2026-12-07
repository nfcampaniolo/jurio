import { describe, expect, it } from "vitest";
import {
  appendPlaceholderList, assessInstructions, buildInstructionChecklist, buildLimitsLine, collectTurnEvidence,
  extractUserInstructions, fixHeadingAgreement, fixTitleAgreement, isPrimarySourceUrl, listPlaceholders,
  PLACEHOLDER_SECTION_TITLE, planIncludesDeepAnalysis,
} from "@functions/genai/legalAgent/_instructions";
import chat5924 from "./fixtures/chat5924_istanza.json";

/** Richiesta reale della chat 653c (primo messaggio, estratto). */
const REQUEST_653C =
  "dammi un parere sull'allegato comparsa di costituzione e risposta finale indicando punti positivi e negativi. voglio ottenere il risultato che voglio ottenere fammi tutte le domande necessarie per raccogliere le informazioni di cui ha bisogno e crea il prompt migliore possibile per questo compito. Se non sei sicuro o mancano informazioni dillo e fammi una o più domande di chiarimento.";
/** Ultima frase reale dei quesiti delle chat ca0c e 7175. */
const REQUEST_CA0C = "Per ISEE 2027, distinguere nuove regole familiari da quelle ordinarie; come evitare perdita di mensilita e duplicazioni? Citare fonti primarie e controindicazioni verificabili, non inventare norme.";
const REQUEST_7175 = "Quali requisiti e limiti, quali documenti chiedere senza diagnosi, quali errori evitare nel calcolo e nella pianificazione previdenziale? Citare fonti primarie e disposizioni vigenti.";

/** Domini come in CFG.domains.primary + practices (estratto). */
const PRIMARY = ["normattiva.it", "gazzettaufficiale.it", "eur-lex.europa.eu", "inps.it", "lavoro.gov.it"];

/** Fonti reali della risposta 5924 (forma dell'output di internalDatabaseSearch). */
const SOURCES_5924 = [
  { id: "5ff2f9ef-1483-4d84-8593-fda14651926d", court: "CORTE DI CASSAZIONE", caseNumber: "16280/2025", _type: "giurisprudenza_semantica" },
  { id: "bba387e5-2d9e-4833-ba82-0676e604bdbe", court: "CORTE DI CASSAZIONE", caseNumber: "35001/2026", _type: "giurisprudenza_semantica" },
  { id: "b54e0809-0335-4041-81c7-ff502d66dde3", court: "CONSIGLIO DI STATO", caseNumber: "04619/2025", _type: "giurisprudenza_semantica" },
  { id: "48bab0ac-bb7a-4712-8c68-bd0e063dae42", court: "CORTE COSTITUZIONALE", caseNumber: "134/2026", _type: "giurisprudenza_semantica" },
];
/** Fonti web reali delle risposte ca0c (dossier parlamentari) e 7175 (Brocardi). */
const WEB_CA0C = [
  { url: "https://documenti.camera.it/leg19/dossier/pdf/VQ0643BIS.pdf", _type: "web_search" },
  { url: "https://www.senato.it/service/PDF/PDFServer/BGT/01363883.pdf", _type: "web_search" },
];
const WEB_7175 = [{ url: "https://www.brocardi.it/legge-104/art33.html", _type: "web_search" }];

describe("extractUserInstructions on real requests", () => {
  it("5924: Drive, deep research, merit case law and doctrine", () => {
    expect(extractUserInstructions(chat5924.richiesta)).toEqual(["drive", "ricerca_approfondita", "dottrina", "merito"]);
  });

  it("653c: questions to ask and the prompt to create (and the deep research)", () => {
    expect(extractUserInstructions(
      "avvia una ricerca approfondita (deep research) per reperire sul web su banche giuridiche giuridiche on line e sui plug in di claude"
    )).toEqual(["ricerca_approfondita"]);
    expect(extractUserInstructions(REQUEST_653C)).toEqual(["domande", "prompt"]);
  });

  it("ca0c and 7175: primary sources", () => {
    expect(extractUserInstructions(REQUEST_CA0C)).toEqual(["fonti_primarie"]);
    expect(extractUserInstructions(REQUEST_7175)).toEqual(["fonti_primarie"]);
  });

  it.each([
    "elabora la nuova comparsa", // 653c
    "trovami sentenze e massime che si applicano al caso concreto", // 653c
    "nel caso l'erede non si costituisce", // 653c
    "dammi 20 sentenze importanti in ambito bancario ante 2021", // 5cb6
  ])("finds no instruction in %j", (text) => {
    expect(extractUserInstructions(text)).toEqual([]);
  });

  it("ignores doctrine named in an exclusion clause (synthetic)", () => {
    expect(extractUserInstructions("Trova sentenze sulla trascrizione. Non considerare la dottrina.")).toEqual([]);
  });
});

describe("assessInstructions (second check after the draft)", () => {
  it("5924 without Drive: one opening line for Drive, merit case law and doctrine", () => {
    const kinds = extractUserInstructions(chat5924.richiesta);
    const assessment = assessInstructions(kinds, {
      evidence: collectTurnEvidence([SOURCES_5924, [{ message: "Nessun documento dottrinale semanticamente rilevante trovato." }]], PRIMARY),
      answer: chat5924.risposta,
      planId: "business",
    });
    const line = buildLimitsLine(assessment.limits);
    expect(line).toMatch(/^\*\*Limiti di questa risposta:\*\* Non posso accedere al Drive/);
    expect(line).toContain("scaricali e allegali a questa conversazione");
    expect(line).toContain("«Approfondimento Giurisprudenziale»");
    expect(line).toContain("non c'è giurisprudenza di merito");
    expect(line).toContain("non ho trovato contributi pertinenti: la risposta non contiene dottrina");
    expect(line.split("\n")).toHaveLength(1);
    expect(assessment.outcome).toEqual({
      drive: "non_eseguibile", ricerca_approfondita: "non_eseguibile", dottrina: "non_trovata", merito: "non_trovata",
    });
  });

  it("does not declare doctrine or merit missing when the sources contain them (synthetic sources)", () => {
    const assessment = assessInstructions(["dottrina", "merito"], {
      evidence: collectTurnEvidence([[
        { id: "d1", sourceType: "doctrine" },
        { id: "s1", court: "CORTE D'APPELLO DI SALERNO" },
      ]], PRIMARY),
      answer: "Testo sintetico.",
    });
    expect(assessment.limits).toEqual([]);
  });

  it("tells a plan without Deep Analysis that it is not included", () => {
    expect(planIncludesDeepAnalysis("business")).toBe(true);
    expect(planIncludesDeepAnalysis("personale")).toBe(false);
    const [line] = assessInstructions(["ricerca_approfondita"], {
      evidence: { doctrine: false, merit: false, primary: false }, answer: "", planId: "personale",
    }).limits;
    expect(line).toContain("non è inclusa nel tuo piano");
  });

  it("ca0c and 7175: parliamentary dossiers and Brocardi are not primary sources", () => {
    for (const sources of [WEB_CA0C, WEB_7175]) {
      const assessment = assessInstructions(["fonti_primarie"], {
        evidence: collectTurnEvidence([sources], PRIMARY), answer: "Testo",
      });
      expect(assessment.outcome.fonti_primarie).toBe("non_trovata");
      expect(assessment.limits[0]).toContain("non sono verificati su quelle fonti");
    }
  });

  it("recognises an official text by its domain, subdomains included (synthetic paths)", () => {
    expect(isPrimarySourceUrl("https://www.normattiva.it/percorso-sintetico", PRIMARY)).toBe(true);
    expect(isPrimarySourceUrl("https://servizi.inps.it/percorso-sintetico", PRIMARY)).toBe(true);
    expect(isPrimarySourceUrl("https://www.brocardi.it/legge-104/art33.html", PRIMARY)).toBe(false);
    expect(isPrimarySourceUrl("https://normattiva.it.example.com/", PRIMARY)).toBe(false);
  });

  it("653c: an answer without questions or prompt section declares both", () => {
    // Inizio reale della risposta 653c: nessuna domanda e nessun prompt.
    const answer = "Esaminando attentamente la comparsa di costituzione e risposta per il giudizio di rinvio dinanzi alla Corte d'Appello di Salerno, iscritta al n. R.G. 900/2024, in qualità di autorevole avvocato civilista, ritengo che l'atto presenti una struttura difensiva di notevole spessore tecnico.";
    const assessment = assessInstructions(["domande", "prompt"], { evidence: { doctrine: false, merit: false, primary: false }, answer });
    expect(assessment.limits).toEqual(["non ho formulato le domande di chiarimento richieste", "non ho redatto il prompt richiesto"]);
  });

  it("accepts questions and a titled prompt section (synthetic answer)", () => {
    const answer = "Parere...\n\n### Prompt proposto\nAgisci come...\n\n### Domande per completare le informazioni\n1. **Il testamento è stato pubblicato?**";
    expect(assessInstructions(["domande", "prompt"], { evidence: { doctrine: false, merit: false, primary: false }, answer }).limits).toEqual([]);
  });

  it("a sentence that only names the prompt does not count", () => {
    const answer = "Non è possibile creare il prompt senza ulteriori informazioni.";
    expect(assessInstructions(["prompt"], { evidence: { doctrine: false, merit: false, primary: false }, answer }).outcome.prompt).toBe("non_eseguita");
  });
});

describe("checklist for the model", () => {
  it("names every instruction and forbids claiming what was not done", () => {
    const checklist = buildInstructionChecklist(extractUserInstructions(chat5924.richiesta));
    expect(checklist).toContain("[ISTRUZIONI ESPLICITE DELL'UTENTE - DA RISPETTARE TUTTE]");
    expect(checklist).toContain("Non affermare di averli consultati");
    expect(checklist).toContain("non presentare la Cassazione come giurisprudenza di merito");
    expect(buildInstructionChecklist([])).toBe("");
  });
});

describe("placeholders and title agreement on the real 5924 draft", () => {
  it("lists the information to provide, with repetitions", () => {
    expect(listPlaceholders(chat5924.risposta)).toEqual([
      { label: "Foro", count: 1 },
      { label: "Codice Fiscale", count: 2 },
      { label: "Nome Avvocato", count: 1 },
      { label: "Indirizzo", count: 2 },
      { label: "Numero", count: 1 },
      { label: "Luogo, Data", count: 1 },
    ]);
    const text = appendPlaceholderList(chat5924.risposta);
    expect(text.endsWith(`${PLACEHOLDER_SECTION_TITLE}\n- Foro\n- Codice Fiscale (2 occorrenze)\n- Nome Avvocato\n- Indirizzo (2 occorrenze)\n- Numero\n- Luogo, Data`)).toBe(true);
    expect(appendPlaceholderList(text)).toBe(text);
  });

  it("ignores links and the citation mark of task 5", () => {
    expect(listPlaceholders("Vedi [Normattiva](https://www.normattiva.it/) e Cass. 1/2020 [non verificata nelle fonti].")).toEqual([]);
    expect(appendPlaceholderList("Testo senza segnaposto.")).toBe("Testo senza segnaposto.");
  });

  it("fixes 'Bozza di Istanza Motivate' in the heading only", () => {
    const fixed = fixHeadingAgreement(chat5924.risposta);
    expect(fixed).toContain("### Bozza di Istanza Motivata");
    expect(fixed).not.toContain("Istanza Motivate");
    expect(fixHeadingAgreement("Istanza motivate nel corpo del testo")).toBe("Istanza motivate nel corpo del testo");
    expect(fixTitleAgreement("Istanza Motivate Affidamento")).toBe("Istanza Motivata Affidamento");
  });

  it("leaves correct or plural agreements alone (synthetic headings)", () => {
    for (const heading of [
      "### Istanza Urgente di Modifica", "### Istanza e Memoria Depositate", "### Istanze Motivate",
      "### Istanza inaudita altera parte", "### Analisi Giuridica e Giurisprudenziale",
    ]) {
      expect(fixHeadingAgreement(heading)).toBe(heading);
    }
    expect(fixHeadingAgreement("**RICORSO MOTIVATI**")).toBe("**RICORSO MOTIVATO**");
  });
});
