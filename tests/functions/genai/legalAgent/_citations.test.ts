import { describe, expect, it } from "vitest";
import {
  anchorCitations, buildCitationRules, collectTurnCitationSources, decisionsFromHistory, findDecisionReferences,
  NON_LITERAL_LABEL, UNVERIFIED_CITATION_MARK,
} from "@functions/genai/legalAgent/_citations";
import chat653c from "./fixtures/chat653c_massime.json";

/** Fonti del turno 653c come le restituisce la ricerca semantica (numeri reali; nessun testo integrale). */
const SOURCES_653C = ["3574/2026", "23556/2024", "17307/2024", "35990/2026"].map((caseNumber) => ({
  caseNumber, court: "CORTE DI CASSAZIONE", summary: "sintesi", lettura: "snippet", _type: "giurisprudenza_semantica",
}));

describe("findDecisionReferences", () => {
  it("finds the decisions cited in the real 653c answer, including 'n. 17543 del 12 marzo 2024'", () => {
    const refs = findDecisionReferences(chat653c.risposta);
    expect(refs.map((ref) => ref.keys[0])).toEqual(["17543/2024"]);
    // Il deposito può cadere nell'anno successivo alla data della decisione.
    expect(refs[0].keys).toEqual(["17543/2024", "17543/2025"]);
  });

  it("recognises number/year references with leading zeros and the 'n. X del YYYY' form", () => {
    expect(findDecisionReferences("Cass. pen., Sez. V, sentenza n. 33796/2023").map((r) => r.keys[0])).toEqual(["33796/2023"]);
    expect(findDecisionReferences("Cons. Stato, sentenza 03131/2024").map((r) => r.keys[0])).toEqual(["3131/2024"]);
    expect(findDecisionReferences("Cassazione, ordinanza n. 3574 del 2026").map((r) => r.keys[0])).toEqual(["3574/2026"]);
  });

  it.each([
    "come previsto dalla legge n. 241/1990",
    "ai sensi del D.Lgs. n. 50/2016",
    "trattamento conforme al Reg. (UE) 2016/679",
    "responsabilità ex art. 2051 c.c.",
    "procedimento R.G. 1234/2020", // numero di ruolo sintetico
    "udienza fissata il 12/03/2024", // data sintetica
  ])("ignores norms, case numbers and dates: %j", (text) => {
    expect(findDecisionReferences(text)).toEqual([]);
  });

  it("ignores number/year pairs without a decision context", () => {
    expect(findDecisionReferences("pagina 12/2024 del fascicolo")).toEqual([]); // sintetico
  });
});

describe("anchorCitations on the real 653c answer", () => {
  const sources = collectTurnCitationSources([SOURCES_653C]);
  const check = anchorCitations(chat653c.risposta, {
    knownDecisions: new Set(sources.decisions.keys()), literalTexts: sources.literalTexts,
  });

  it("marks 17543/2024, which is not among the sources of the turn", () => {
    expect(check.unverified).toEqual(["17543/2024"]);
    expect(check.text).toContain(`Sentenza n. 17543 del 12 marzo 2024 ${UNVERIFIED_CITATION_MARK}`);
  });

  it("removes the quotation marks from both 'massime': no source was read in full", () => {
    expect(check.dequoted).toBe(2);
    expect(check.text).not.toMatch(/"La responsabilità del custode/);
    expect(check.text).not.toMatch(/"L'applicazione della responsabilità/);
    expect(check.text).not.toContain("Massima / Principio di diritto");
    // Conteggio letterale, senza costruire una regex dall'etichetta (CodeQL: escape incompleto).
    expect(check.text.split(NON_LITERAL_LABEL).length - 1).toBe(2);
  });
});

describe("anchorCitations rules", () => {
  it("leaves a decision found among the sources untouched (33796/2023, chats 43ba and a4df)", () => {
    const sources = collectTurnCitationSources([[{ caseNumber: "33796/2023", court: "CORTE DI CASSAZIONE", lettura: "snippet" }]]);
    const text = "1. **Corte di Cassazione, Sezione Quinta Penale, sentenza n. 33796/2023**";
    const check = anchorCitations(text, { knownDecisions: new Set(sources.decisions.keys()), literalTexts: [] });
    expect(check.text).toBe(text);
    expect(check.verified).toEqual(["33796/2023"]);
  });

  it("keeps a quoted maxim copied from a decision read in full", () => {
    // Testo integrale e citazione sintetici.
    const fullText = "Omissis. La Corte afferma che il principio sintetico di prova vale per tutte le parti del giudizio di merito e di legittimità. Omissis.";
    const sources = collectTurnCitationSources([{ caseNumber: "3574/2026", court: "CORTE DI CASSAZIONE", lettura: "integrale", fullText }]);
    const text = 'Cass. n. 3574/2026 — **Massima:** *"il principio sintetico di prova vale per tutte le parti del giudizio di merito e di legittimità"*';
    const check = anchorCitations(text, { knownDecisions: new Set(sources.decisions.keys()), literalTexts: sources.literalTexts });
    expect(check.text).toBe(text);
    expect(check.dequoted).toBe(0);
    expect(sources.decisions.get("3574/2026")?.status).toBe("integrale");
  });

  it("does not touch short quotes or quotes outside a case-law context", () => {
    const text = 'Il termine "signoria di fatto" è centrale.\nL\'atto recita "il presente atto è redatto in tre copie conformi all\'originale per le parti e per l\'ufficio".'; // sintetico
    expect(anchorCitations(text, { knownDecisions: new Set(), literalTexts: [] }).text).toBe(text);
  });

  it("accepts decisions already cited (and not marked) in earlier answers of the chat", () => {
    const history = [
      { role: "model", content: "Cass. pen., Sez. V, sentenza n. 33796/2023: dallo snippet reperito risulta che..." },
      { role: "model", content: `Cass. n. 17543/2024 ${UNVERIFIED_CITATION_MARK}` },
    ];
    expect(Array.from(decisionsFromHistory(history))).toEqual(["33796/2023"]);
  });

  it("regression Continua × citations: decisions among the saved sources of earlier answers stay verified", () => {
    // Il "Continua" cita un provvedimento del turno precedente non ancora citato nel testo già consegnato.
    const history = [{ role: "model", content: "Testo interrotto prima delle citazioni", decisioni: ["03131/2024", "CORTE DI CASSAZIONE"] }];
    const known = decisionsFromHistory(history);
    expect(Array.from(known)).toEqual(["3131/2024"]);
    expect(anchorCitations("Come chiarito da Cass. n. 3131/2024, il principio vale.", { knownDecisions: known, literalTexts: [] }).unverified).toEqual([]);
  });

  it("does not add the mark twice", () => {
    const text = `Cass. n. 17543/2024 ${UNVERIFIED_CITATION_MARK}`;
    expect(anchorCitations(text, { knownDecisions: new Set(), literalTexts: [] }).text).toBe(text);
  });
});

describe("buildCitationRules", () => {
  it("lists each decision of the turn with its reading status", () => {
    const rules = buildCitationRules(collectTurnCitationSources([
      SOURCES_653C.slice(0, 1),
      { caseNumber: "23556/2024", court: "CORTE DI CASSAZIONE", lettura: "integrale", fullText: "testo sintetico" },
    ]));
    expect(rules).toContain("- CORTE DI CASSAZIONE n. 3574/2026: SOLO SNIPPET (sintesi)");
    expect(rules).toContain("- CORTE DI CASSAZIONE n. 23556/2024: LETTA PER INTERO");
    expect(rules).toContain('"Dallo snippet reperito risulta che..."');
  });
});
