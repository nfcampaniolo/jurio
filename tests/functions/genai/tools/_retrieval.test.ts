import { describe, expect, it } from "vitest";
import {
  describeRequestFilters, extractConversationFilters, extractRequestFilters, passesRequestFilters, romeDayStart,
  stripExclusionClauses,
} from "@functions/genai/tools/_retrieval";
import { AREE } from "@functions/_constants";

/** Quesito reale delle chat a002 e 8ebc (e della Deep Analysis che ha trovato Cass. 13192/2022). */
const A002 =
  "La questione riguarda la qualificazione di una condotta omissiva illecita ai sensi dell'art. 2043 c.c. quale illecito istantaneo, permanente, o istantaneo con effetti permanenti. La condotta, in particolare, è consistita nel rifiuto di trascrizione di un passaggio di proprietà di un bene mobile in un certo registro. Trova precedenti sia in materia di beni mobili registrati, per i quali la trascrizione nel registro ha un valore dichiarativo, rende il passaggio di proprietà opponibile ai terzi, sia relativi a beni mobili non registrati, per i quali si tratta di un registro rilevante ad altri fini. Non considerare la giurisprudenza in materia di famiglia, sanitaria, o di danno da reato.";
/** Timestamp Firestore sintetico alla mezzanotte italiana (23:00 UTC del giorno prima). */
const romeMidnight = (iso: string) => ({ toDate: () => romeDayStart(iso) });

describe("extractRequestFilters on real requests", () => {
  it("5cb6: 'ante 2021' becomes a date filter", () => {
    const filters = extractRequestFilters("dammi 20 sentenze importanti in ambito bancario ante 2021");
    expect(filters).toEqual({ dateBefore: "2021-01-01", excludedAreas: [] });
    expect(describeRequestFilters(filters)).toBe("anteriori al 2021");
  });

  it("a002: the exclusions become areas to discard and leave the vector query", () => {
    const filters = extractRequestFilters(A002);
    expect(filters.excludedAreas).toEqual([AREE[5], AREE[24], AREE[2], AREE[3], AREE[4]]);
    expect(filters.jurisdiction).toBeUndefined(); // "art. 2043 c.c." da solo non basta a escludere il Consiglio di Stato
    const query = stripExclusionClauses(A002);
    expect(query).not.toMatch(/famiglia|sanitaria|danno da reato/);
    expect(query).toContain("rifiuto di trascrizione");
  });

  it("5924: custody of a minor is a civil matter", () => {
    expect(extractRequestFilters(
      "Avvia  una ricerca approfondita sull'affidamento esclusivo al padre di un minore di 14 anni quando la madre collocataria  che soffre di una patologia psichiatrica ha avuto una ricaduta"
    ).jurisdiction).toBe("civile");
  });

  it("653c: a follow-up without legal cues inherits the civil context of the earlier messages", () => {
    const filters = extractConversationFilters("nel caso l'erede non si costituisce", [
      "elabora la nuova comparsa",
      "trovami sentenze e massime che si applicano al caso concreto",
    ]);
    expect(filters.jurisdiction).toBe("civile");
  });

  it("does not carry an old date range into a new request", () => {
    expect(extractConversationFilters("e in ambito assicurativo?", ["dammi sentenze ante 2021"]).dateBefore).toBeUndefined();
  });

  it.each([
    ["sentenze dal 2015 al 2020", { dateFrom: "2015-01-01", dateBefore: "2021-01-01" }],
    ["pronunce successive al 2018", { dateFrom: "2019-01-01" }],
    ["giurisprudenza fino al 2019", { dateBefore: "2020-01-01" }],
  ])("reads the date range in %j (synthetic)", (text, expected) => {
    expect(extractRequestFilters(text)).toMatchObject(expected);
  });

  it("leaves the jurisdiction open when the request names more than one", () => {
    expect(extractRequestFilters("confronta giurisprudenza civile e giurisprudenza penale").jurisdiction).toBeUndefined();
  });
});

describe("passesRequestFilters", () => {
  it("keeps only decisions with a known date before 2021, counting the Italian day", () => {
    const filters = extractRequestFilters("ante 2021");
    expect(passesRequestFilters({ dataSentenza: romeMidnight("2020-12-31") }, filters)).toBe(true);
    expect(passesRequestFilters({ dataSentenza: romeMidnight("2021-01-01") }, filters)).toBe(false);
    expect(passesRequestFilters({}, filters)).toBe(false);
  });

  it("drops decisions in excluded areas (a002) and Consiglio di Stato for civil matters (653c, 5924)", () => {
    expect(passesRequestFilters({ area: AREE[4] }, extractRequestFilters(A002))).toBe(false);
    expect(passesRequestFilters({ area: AREE[8] }, extractRequestFilters(A002))).toBe(true);
    const civil = { excludedAreas: [], jurisdiction: "civile" as const };
    expect(passesRequestFilters({ organo_giudicante: "CONSIGLIO DI STATO", materia: "Amministrativo" }, civil)).toBe(false);
    expect(passesRequestFilters({ organo_giudicante: "CORTE DI CASSAZIONE", materia: "Penale" }, civil)).toBe(false);
    expect(passesRequestFilters({ organo_giudicante: "CORTE DI CASSAZIONE", materia: "Civile" }, civil)).toBe(true);
  });
});
