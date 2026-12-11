import { describe, expect, it } from "vitest";
import { ANONYMIZED_SENTENCE_FIELDS, anonymizeSentenceFields } from "@functions/privacy/sentenceAnonymization";

describe("anonymizeSentenceFields", () => {
  it("returns only the fields that change", () => {
    const data = {
      massima: "In tema di responsabilità del custode, il danneggiato deve provare il nesso causale.",
      summary: "La Corte rigetta il ricorso proposto da Mario Rossi avverso la sentenza della Corte d'Appello di Napoli.",
      organo_giudicante: "CORTE DI CASSAZIONE",
    };

    expect(anonymizeSentenceFields(data)).toEqual({
      summary: "La Corte rigetta il ricorso proposto da [omissis] avverso la sentenza della Corte d'Appello di Napoli.",
    });
  });

  it("propagates a surname found in one field to the other fields", () => {
    const changes = anonymizeSentenceFields({
      summary: "Ricorso proposto da Mario Pontrelli.",
      fattispecie_rilevante: "Il Pontrelli era stato condannato per truffa.",
      ratio_decidendi: "Secondo il Pontrelli la pena era eccessiva.",
    });

    expect(changes).toEqual({
      summary: "Ricorso proposto da [omissis].",
      fattispecie_rilevante: "Il [omissis] era stato condannato per truffa.",
      ratio_decidendi: "Secondo il [omissis] la pena era eccessiva.",
    });
  });

  it("does not add up capitalized words after an article across fields", () => {
    expect(anonymizeSentenceFields({
      massima: "È sufficiente l'iscrizione nel Registro nazionale dei debiti.",
      summary: "La Corte ritiene sufficiente l'iscrizione nel Registro nazionale.",
      ratio_decidendi: "Si applica l'art. 40 dello Statuto regionale.",
      fattispecie_rilevante: "La Regione ha modificato lo Statuto speciale.",
    })).toEqual({});
  });

  it("propagates only party surnames, not nouns caught inside a name sequence", () => {
    const changes = anonymizeSentenceFields({
      summary: "Ricorso proposto da Mario Rossi Convenzione.",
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

  it("anonymizes string arrays element by element, keeping the other elements", () => {
    const precedenti = [
      "Cass. pen., Sez. 1, n. 12232/2012, Di Giacomo, Rv. 252923",
      "Ricorso di Mario Rossi, respinto",
      "Cass. civ., Sez. 3, n. 100/2020",
    ];
    const changes = anonymizeSentenceFields({ precedenti_richiamati: precedenti });

    expect(changes).toEqual({
      precedenti_richiamati: [precedenti[0], "Ricorso di [omissis], respinto", precedenti[2]],
    });
    expect(precedenti[1]).toBe("Ricorso di Mario Rossi, respinto");
  });

  it("ignores judges, metadata and missing or non-text fields", () => {
    expect(anonymizeSentenceFields({
      presidente: "Mario Rossi",
      relatore: "Anna Bianchi",
      massima: null,
      summary: 42,
      precedenti_richiamati: [null, 3],
    })).toEqual({});
    expect(anonymizeSentenceFields({})).toEqual({});
  });

  it("is idempotent", () => {
    const data = { summary: "Ricorso proposto da Mario Rossi; il Rossi insiste." };
    const once = { ...data, ...anonymizeSentenceFields(data) };
    expect(anonymizeSentenceFields(once)).toEqual({});
  });

  it("covers the text fields shown by the web app", () => {
    expect(ANONYMIZED_SENTENCE_FIELDS).toEqual(expect.arrayContaining(["massima", "fattispecie_rilevante", "summary", "fatti", "sintesi"]));
    expect(ANONYMIZED_SENTENCE_FIELDS).not.toContain("presidente");
  });
});
