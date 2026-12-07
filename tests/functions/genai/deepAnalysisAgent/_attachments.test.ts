import { describe, expect, it } from "vitest";
import { extractNormReferences, mentionsAttachment } from "@functions/genai/deepAnalysisAgent/_attachments";
import { mentionsAttachment as mentionsAttachmentFrontend } from "@/features/analisi/utils/attachmentMention";

/** Quesito reale della sessione F6id (22/11), identico al primo messaggio della chat 653c. */
const F6ID =
  "agisci come un autorevole avvocato civilista italiano a seguito di una profonda elaborazione degli allegati, avvia una ricerca approfondita (deep research) per reperire sul web su banche giuridiche giuridiche on line e sui plug in di claude,   le sentenze, la normativa  più recenti nella materia trattata in comparsa. dammi un parere sull'allegato comparsa di costituzione e risposta finale indicando punti positivi e negativi.";

const CASES: Array<[string, boolean]> = [
  [F6ID, true],
  // Quesiti reali delle altre sessioni di novembre: nessun allegato citato.
  ["La rinunciabilità dell'effetto risolutorio della diffida ad adempiere", false],
  ["Nell'ambito di un appalto privato in cui: appaltatore è un raggruppamento temporaneo di imprese, le imprese raggruppate sono solidalmente responsabili", false],
  ["La questione riguarda la qualificazione di una condotta omissiva illecita ai sensi dell'art. 2043 c.c. quale illecito istantaneo, permanente, o istantaneo con effetti permanenti.", false],
  // Sintetici.
  ["Esamina il contratto caricato e indica le clausole vessatorie", true],
  ["Requisiti di cui all'Allegato A del bando e all'allegato IV del decreto", false],
  ["analizza l'atto allegato", true],
];

describe("mentionsAttachment", () => {
  it.each(CASES)("%j → %s", (prompt, expected) => {
    expect(mentionsAttachment(prompt)).toBe(expected);
  });

  it("frontend and backend apply the same rule", () => {
    for (const [prompt] of CASES) expect(mentionsAttachmentFrontend(prompt)).toBe(mentionsAttachment(prompt));
  });
});

describe("extractNormReferences", () => {
  it("reads both forms used in the real 653c answers on the same comparsa, without duplicates", () => {
    // Estratti reali delle risposte 653c (che hanno letto la comparsa allegata).
    const text = [
      "signoria di fatto o di una custodia giuridica ai sensi dell'articolo 2051 del codice civile.",
      "rinnovazione della nottifica ai sensi dell'articolo 291 del codice di procedura civile",
      "custodia ex art. 2051 c.c., né trasferiscono automaticamente",
      "Ai sensi dell'art. 75, comma 2, c.p.c., le persone che non hanno il libero esercizio",
      "estinzione ex art. 305 c.p.c.",
      "nesso causale (art. 2051 c.c. e art. 40, comma 2, c.p.)",
    ].join("\n");
    expect(extractNormReferences(text)).toEqual([
      "art. 2051 c.c.", "art. 291 c.p.c.", "art. 75 c.p.c.", "art. 305 c.p.c.", "art. 40 c.p.",
    ]);
  });

  it("reads articles of laws with number and year (synthetic text)", () => {
    expect(extractNormReferences("annullamento d'ufficio ex art. 21-nonies L. 241/1990")).toEqual(["art. 21-nonies L. 241/1990"]);
  });
});
