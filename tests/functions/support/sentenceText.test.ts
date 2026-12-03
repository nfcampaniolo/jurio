import { describe, expect, it } from "vitest";
import {
  anonymizeBlocks,
  buildReadableSentenceText,
  formatSentenceText,
  type SentenceTextBlock,
} from "@functions/support/sentenceText";

/** Riga giustificata come nei PDF: spazi in più tra le parole fino alla larghezza piena. */
function pad(text: string, width = 78): string {
  const words = text.split(" ");
  const gaps = words.length - 1;
  if (gaps === 0) return text;
  const spaces: string[] = Array.from({ length: gaps }, () => " ");
  for (let extra = width - text.length, i = 0; extra > 0; extra--, i = (i + 1) % gaps) spaces[i] += " ";
  return words.map((word, i) => word + (spaces[i] ?? "")).join("");
}

/** Estratto modellato su un PDF di Italgiure: timbro su ogni pagina, riquadro e numeri di pagina. */
const CASSAZIONE = [
  "",
  " ",
  "ORDINANZA ",
  "sul ricorso iscritto al n. 1234/2020 R.G. proposto da: ",
  pad("ROSSI  MARIO,  elettivamente  domiciliato  in  Roma,  presso  lo  studio"),
  "dell’avvocato  BIANCHI  LUCA  (RSSMRA80A01H501U) che lo difende ",
  " ",
  "                                                -ricorrente- ",
  "                       contro ",
  "AGENZIA DELLE ENTRATE ",
  "                                                -controricorrente- ",
  "Oggetto: TRIBUTI ",
  "Corte di Cassazione - copia non ufficiale",
  "Civile Ord. Sez. 5   Num. 6074  Anno 2026",
  "Presidente: VERDI ANNA",
  "Relatore: NERI PAOLO",
  "Data pubblicazione: 17/03/2026",
  "",
  "2 ",
  "avverso la sentenza della Corte d'appello di Roma depositata il 1/2/2019 ",
  "FATTI DI CAUSA ",
  pad("1. La controversia ha ad oggetto l’impugnazione di un avviso di"),
  pad("accertamento ai fini IVA emesso nei confronti del Rossi, che ricorre ai sensi"),
  pad("dell’art. 14, comma 4-"),
  "bis, della legge n. 537 del 1993. ",
  pad("2. Con la sentenza in epigrafe la CTR rigettava l’appello della società"),
  "Corte di Cassazione - copia non ufficiale",
  "",
  "3 ",
  "contribuente. ",
  " P.Q.M. ",
  "rigetta il ricorso. ",
  "Così deciso in Roma, il 16/02/2026. ",
  "t ",
  "Corte di Cassazione - copia non ufficiale",
].join("\n");

/** Coda tipica di un provvedimento del Consiglio di Stato. */
const CONSIGLIO_DI_STATO = [
  "R E P U B B L I C A   I T A L I A N A",
  "IN NOME DEL POPOLO ITALIANO",
  "SENTENZA",
  pad("proposto da -OMISSIS-e dalla Impresa -"),
  "OMISSIS-, rappresentata e difesa;",
  "Ordina che la presente sentenza sia eseguita dall'autorità amministrativa.",
  "Così deciso in Roma nella camera di consiglio del giorno 18 settembre 2025",
  "con l'intervento dei magistrati:",
  "Vincenzo Esempio, Presidente",
  "Rosario Prova, Consigliere, Estensore",
  " ",
  "L'ESTENSOREIL PRESIDENTE",
  "Rosario ProvaVincenzo Esempio",
  " ",
  "IL SEGRETARIO",
].join("\n");

const texts = (blocks: SentenceTextBlock[]) => blocks.map((b) => b.text);

describe("formatSentenceText", () => {
  it("rimuove timbri, riquadro di Italgiure, numeri di pagina e note a margine", () => {
    const all = texts(formatSentenceText(CASSAZIONE)).join("\n");

    expect(all).not.toMatch(/copia non ufficiale/i);
    expect(all).not.toMatch(/Num\. 6074/);
    expect(all).not.toMatch(/Presidente:|Relatore:|Data pubblicazione/);
    expect(all).not.toMatch(/Oggetto:/);
    expect(all).not.toMatch(/^(?:2|3|t)$/m);
  });

  it("ricompone i paragrafi spezzati da righe e cambi pagina", () => {
    const blocks = formatSentenceText(CASSAZIONE);

    expect(texts(blocks)).toContain(
      "2. Con la sentenza in epigrafe la CTR rigettava l’appello della società contribuente."
    );
    expect(texts(blocks).find((t) => t.startsWith("1. "))).toContain("comma 4-bis, della legge");
  });

  it("riconosce titoli di sezione e righe delle parti", () => {
    const blocks = formatSentenceText(CASSAZIONE);

    expect(blocks).toContainEqual({ type: "heading", text: "ORDINANZA" });
    expect(blocks).toContainEqual({ type: "heading", text: "FATTI DI CAUSA" });
    expect(blocks).toContainEqual({ type: "heading", text: "P.Q.M." });
    expect(blocks).toContainEqual({ type: "paragraph", text: "-ricorrente-" });
    expect(blocks).toContainEqual({ type: "paragraph", text: "contro" });
    expect(texts(blocks)).toContain("Così deciso in Roma, il 16/02/2026.");
  });

  it("separa l'intestazione dalla riga successiva quando la riga è molto corta", () => {
    const blocks = texts(formatSentenceText(CASSAZIONE));

    expect(blocks).toContain("avverso la sentenza della Corte d'appello di Roma depositata il 1/2/2019");
  });

  it("gestisce intestazione spaziata, -OMISSIS-, collegio e firme del Consiglio di Stato", () => {
    const blocks = formatSentenceText(CONSIGLIO_DI_STATO);
    const all = texts(blocks);

    expect(blocks[0]).toEqual({ type: "heading", text: "REPUBBLICA ITALIANA" });
    expect(all).toContain("proposto da -OMISSIS- e dalla Impresa -OMISSIS-, rappresentata e difesa;");
    expect(all).toContain("Vincenzo Esempio, Presidente");
    expect(all).toContain("Rosario Prova, Consigliere, Estensore");
    expect(all.some((t) => t.startsWith("Così deciso"))).toBe(true);
    expect(all.join("\n")).not.toMatch(/ESTENSORE ?IL PRESIDENTE|IL SEGRETARIO|ProvaVincenzo/);
  });

  it("restituisce un array vuoto per testo vuoto", () => {
    expect(formatSentenceText("")).toEqual([]);
    expect(formatSentenceText(" \n \n")).toEqual([]);
  });
});

describe("anonymizeBlocks / buildReadableSentenceText", () => {
  it("maschera parti, difensori e codici fiscali ma non i magistrati né le sigle", () => {
    const all = texts(buildReadableSentenceText(CASSAZIONE)).join("\n");

    expect(all).not.toMatch(/ROSSI|Rossi|BIANCHI|RSSMRA80A01H501U/);
    expect(all).toContain("[omissis]");
    expect(all).toContain("la CTR rigettava");
  });

  it("propaga il cognome individuato nell'intestazione agli altri paragrafi", () => {
    const blocks = anonymizeBlocks([
      { type: "paragraph", text: "sul ricorso proposto da Rossi Mario, nato a Roma il 01/01/1980" },
      { type: "heading", text: "RITENUTO IN FATTO" },
      { type: "paragraph", text: "La Corte ha condannato il Rossi." },
    ]);

    expect(blocks).toHaveLength(3);
    expect(blocks[1]).toEqual({ type: "heading", text: "RITENUTO IN FATTO" });
    expect(blocks[2].text).not.toContain("Rossi");
  });
});
