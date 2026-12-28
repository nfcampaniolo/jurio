import { describe, expect, it } from "vitest";
import { ANONYMIZED_SENTENCE_FIELDS, SENTENCE_FIELDS_TO_READ, anonymizeSentenceFields } from "@functions/privacy/sentenceAnonymization";

describe("anonymizeSentenceFields", () => {
  it("returns only the fields that change", () => {
    const data = {
      massima: "In tema di responsabilità del custode, il danneggiato deve provare il nesso causale.",
      fattispecie_rilevante: "La Corte rigetta il ricorso proposto da Mario Rossi avverso la sentenza della Corte d'Appello di Napoli.",
      organo_giudicante: "CORTE DI CASSAZIONE",
    };

    expect(anonymizeSentenceFields(data)).toEqual({
      fattispecie_rilevante: "La Corte rigetta il ricorso proposto da [omissis] avverso la sentenza della Corte d'Appello di Napoli.",
    });
  });

  it("propagates a surname found in one field to the other fields", () => {
    const changes = anonymizeSentenceFields({
      fattispecie_rilevante: "Ricorso proposto da Ugo Brambillotti.",
      ratio_decidendi: "Secondo il Brambillotti la pena era eccessiva.",
    });

    expect(changes).toEqual({
      fattispecie_rilevante: "Ricorso proposto da [omissis].",
      ratio_decidendi: "Secondo il [omissis] la pena era eccessiva.",
    });
  });

  it("uses the summary to find surnames but never changes it, since the web app does not show it", () => {
    const changes = anonymizeSentenceFields({
      summary: "La Cassazione rigetta il ricorso proposto da Ugo Brambillotti.",
      fattispecie_rilevante: "Il Brambillotti era stato condannato per truffa.",
    });

    expect(changes).toEqual({ fattispecie_rilevante: "Il [omissis] era stato condannato per truffa." });
  });

  it("does not add up capitalized words after an article across fields", () => {
    expect(anonymizeSentenceFields({
      massima: "È sufficiente l'iscrizione nel Registro nazionale dei debiti.",
      questione_di_diritto: "La Corte ritiene sufficiente l'iscrizione nel Registro nazionale.",
      ratio_decidendi: "Si applica l'art. 40 dello Statuto regionale.",
      fattispecie_rilevante: "La Regione ha modificato lo Statuto speciale.",
    })).toEqual({});
  });

  it("propagates only party surnames, not nouns caught inside a name sequence", () => {
    const changes = anonymizeSentenceFields({
      fattispecie_rilevante: "Ricorso proposto da Mario Rossi Convenzione.",
      massima: "Si applicano le norme di cui alla Convenzione di Montreal del 1999.",
    });

    expect(changes.massima).toBeUndefined();
  });

  it("does not join a name at the end of a field with the start of the next one", () => {
    const changes = anonymizeSentenceFields({
      massima: "Il principio vale anche per Mario",
      fattispecie_rilevante: "Rossi Costruzioni s.r.l. ha agito in giudizio.",
    });

    expect(changes).toEqual({});
  });

  it("leaves the precedents list untouched: names in citations stay visible", () => {
    expect(anonymizeSentenceFields({
      precedenti_richiamati: ["Cass. pen., Sez. 4, n. 1234/2020, Mario Rossi", "Ricorso di Mario Rossi"],
    })).toEqual({});
  });

  it("ignores judges, metadata and missing or non-text fields", () => {
    expect(anonymizeSentenceFields({
      presidente: "Mario Rossi",
      relatore: "Anna Bianchi",
      massima: null,
      fattispecie_rilevante: 42,
      fatti: ["non è una stringa"],
    })).toEqual({});
    expect(anonymizeSentenceFields({})).toEqual({});
  });

  it("is idempotent", () => {
    const data = { fattispecie_rilevante: "Ricorso proposto da Mario Rossi; il Rossi insiste." };
    const once = { ...data, ...anonymizeSentenceFields(data) };
    expect(anonymizeSentenceFields(once)).toEqual({});
  });

  it("covers the text fields shown by the web app", () => {
    expect(ANONYMIZED_SENTENCE_FIELDS).toEqual(expect.arrayContaining(["massima", "fattispecie_rilevante", "fatti", "sintesi"]));
    expect(ANONYMIZED_SENTENCE_FIELDS).not.toContain("presidente");
    expect(ANONYMIZED_SENTENCE_FIELDS).not.toContain("summary");
    expect(ANONYMIZED_SENTENCE_FIELDS).not.toContain("precedenti_richiamati");
    expect(SENTENCE_FIELDS_TO_READ).toContain("summary");
  });
});
