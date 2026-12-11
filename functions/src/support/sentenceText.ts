/**
 * Ricostruzione leggibile del testo integrale di un provvedimento estratto dal PDF.
 *
 * Si usa quando il PDF originale non può essere mostrato (fonte non ammessa): il testo
 * grezzo di pdf-extraction contiene timbri e intestazioni ripetute a ogni pagina, numeri
 * di pagina e righe spezzate dall'impaginazione. Qui si rimuove il superfluo e si
 * ricompongono paragrafi e titoli di sezione. L'anonimizzazione è applicata dopo, sul
 * testo ricomposto, così le sequenze nome+cognome non risultano spezzate a fine riga.
 */

import { anonimizzaTesto } from "../mpc/anonimizza";

/** Da incrementare quando cambia l'algoritmo: invalida il testo già salvato in cache. */
export const SENTENCE_TEXT_FORMAT_VERSION = 2;

export type SentenceTextBlock =
  | { type: "heading"; text: string }
  | { type: "paragraph"; text: string };

/** Righe da eliminare ovunque compaiano (timbri e intestazioni di pagina). */
const NOISE_LINE_PATTERNS: RegExp[] = [
  // Timbro di Italgiure ripetuto su ogni pagina
  /^corte di cassazione\s*-\s*copia non ufficiale$/i,
  // Riquadro di Italgiure: "Civile Ord. Sez. 5 Num. 6074 Anno 2026" (già nei metadati)
  /^(?:civile|penale)\s+\S+\.?\s+sez\.?\s*\S*\s+num\.\s*\d+\s+anno\s+\d{4}$/i,
  /^(?:presidente|relatore):.*$/i,
  /^data\s+(?:pubblicazione|udienza|deposito):.*$/i,
  // Nota a margine della prima pagina ("Oggetto: TRIBUTI"), finisce in mezzo all'elenco delle parti
  /^[Oo]ggetto:\s*[\p{Lu}\p{N}\s.,'’-]*$/u,
  // Numeri di pagina e frammenti isolati ("4", "2 ", "t", "Pag. 3 di 9")
  /^\d{1,3}$/,
  /^\p{L}$/u,
  /^pag(?:ina)?\.?\s*\d+(?:\s*(?:di|\/)\s*\d+)?$/i,
  /^il\s+segretario$/i,
];

/** Firme in calce del Consiglio di Stato: da qui in poi solo nomi già elencati nel collegio. */
const SIGNATURE_BLOCK_START = /^(?:l'|l’)?estensore\s*il\s+presidente$/i;

/** Titoli di sezione tipici dei provvedimenti. */
const HEADING_PATTERNS: RegExp[] = [
  /^(?:sentenza|ordinanza|decreto|ordinanza interlocutoria)$/i,
  /^repubblica italiana$/i,
  /^in nome del popolo italiano$/i,
  /^(?:fatto|diritto|fatto e diritto|motivi della decisione|ragioni della decisione)$/i,
  /^(?:fatti di causa|svolgimento del processo|motivi in fatto e in diritto)$/i,
  /^(?:ritenuto|considerato|rilevato)\s+in\s+(?:fatto|diritto)(?:\s+e\s+(?:considerato|ritenuto)\s+in\s+diritto)?$/i,
  /^(?:considerato|ritenuto)\s+che$/i,
  /^p\s*\.?\s*q\s*\.?\s*m\s*\.?$/i,
];

/** "R E P U B B L I C A   I T A L I A N A" → "REPUBBLICA ITALIANA". */
function collapseLetterSpacing(line: string): string {
  if (!/^(?:\p{Lu} ){3,}\p{Lu}/u.test(line)) return line;
  return line
    .split(/\s{2,}/)
    .map((word) => word.replace(/ /g, ""))
    .join(" ");
}

interface Line {
  text: string;
  /** Lunghezza con gli spazi di giustificazione: le righe piene di un paragrafo hanno lunghezze simili. */
  width: number;
}

function normalizeLine(raw: string): Line {
  const trimmed = raw.replace(/\u00a0/g, " ").trim();
  return { text: collapseLetterSpacing(trimmed).replace(/[ \t]{2,}/g, " "), width: trimmed.length };
}

function isNoise(line: string): boolean {
  return NOISE_LINE_PATTERNS.some((re) => re.test(line));
}

function isHeading(line: string): boolean {
  return HEADING_PATTERNS.some((re) => re.test(line));
}

/** Numerazione di paragrafo da sola sulla riga: "1.", "2.1.", "3)". */
const isBareNumbering = (line: string) => /^\d+(?:\.\d+)*[.)]$/.test(line);

/** Riga che apre un punto numerato: "1. Il ricorso…", "2.1. la violazione…", "a) …". */
const startsNumbered = (line: string) => /^(?:\d+(?:\.\d+)*[.)]|[a-z]\))\s/.test(line);

/** Righe di intestazione delle parti: "- ricorrente -", "contro", "nei confronti". */
const isStandaloneLine = (line: string) =>
  /^-\s*[\p{L} ]+\s*-$/u.test(line) || /^(?:contro|nonch[eé] contro|nei confronti(?: di)?|e)$/i.test(line);

/** Componenti del collegio: "Vincenzo Lopilato, Presidente", "Riccardo Carpino, Consigliere, Estensore". */
const isPanelMember = (line: string) =>
  /^\p{Lu}[\p{L}'’ .-]+,\s*(?:presidente|consigliere|(?:primo\s+)?referendario|estensore)(?:,\s*estensore)?$/iu.test(line);

/** Formula di chiusura, sempre in un paragrafo a sé. */
const startsClosing = (line: string) => /^cos[iì] deciso\b/i.test(line);

const startsUppercase = (line: string) => /^[\p{Lu}«"“]/u.test(line);

const endsSentence = (line: string) => /[.;:!?»"”)]$/.test(line);

/** Lunghezza "piena" di una riga giustificata, per riconoscere l'ultima riga (corta) di un paragrafo. */
function typicalLineLength(lines: Line[]): number {
  const lengths = lines.map((l) => l.width).filter((n) => n >= 30).sort((a, b) => a - b);
  if (lengths.length === 0) return 80;
  return lengths[Math.floor(lengths.length * 0.75)];
}

function joinLines(current: string, next: string): string {
  if (!current) return next;
  // A capo dopo un trattino ("comma 4-" / "bis", "C-" / "281/20", "Entrate-" / "Riscossione"): si unisce
  // senza spazio. Non vale per "-OMISSIS-", che è un segnaposto e non una parola spezzata.
  const lastWord = current.slice(current.lastIndexOf(" ") + 1);
  if (/^[^-]\S*-$/.test(lastWord) || (lastWord === "-" && /^\p{Lu}/u.test(next))) return current + next;
  return `${current} ${next}`;
}

/** "-OMISSIS-e di" / "-OMISSIS-Le spese" → "-OMISSIS- e di" / "-OMISSIS- Le spese". */
const spaceOmissis = (text: string) =>
  text.replace(/-OMISSIS-(?=[\p{L}\d])/gu, "-OMISSIS- ").replace(/(?<=[\p{L}\d])-OMISSIS-/gu, " -OMISSIS-");

/**
 * Converte il testo grezzo estratto dal PDF in blocchi (titoli e paragrafi) senza
 * timbri, intestazioni di pagina e numeri di pagina. Non anonimizza.
 */
export function formatSentenceText(raw: string): SentenceTextBlock[] {
  const allLines = (raw ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map(normalizeLine)
    .filter((line) => line.text.length > 0 && !isNoise(line.text));
  const signatureAt = allLines.findIndex((line) => SIGNATURE_BLOCK_START.test(line.text));
  const lines = signatureAt >= 0 ? allLines.slice(0, signatureAt) : allLines;

  const fullLength = typicalLineLength(lines);
  const blocks: SentenceTextBlock[] = [];
  let paragraph = "";
  let lastLine: Line = { text: "", width: 0 };

  const flush = () => {
    const text = paragraph.trim();
    if (text) blocks.push({ type: "paragraph", text: spaceOmissis(text) });
    paragraph = "";
    lastLine = { text: "", width: 0 };
  };

  for (const { text: line, width } of lines) {
    if (isHeading(line)) {
      flush();
      blocks.push({ type: "heading", text: line.replace(/\s+/g, " ").toUpperCase().replace(/^P\s*\.?\s*Q\s*\.?\s*M\s*\.?$/, "P.Q.M.") });
      continue;
    }

    if (isStandaloneLine(line) || isPanelMember(line)) {
      flush();
      blocks.push({ type: "paragraph", text: line });
      continue;
    }

    if (paragraph) {
      const previousIsShort = lastLine.width < fullLength * 0.8;
      const previousIsVeryShort = lastLine.width < fullLength * 0.6;
      const breakHere =
        isBareNumbering(paragraph) || lastLine.text.endsWith("-") ? false
        : startsClosing(line) ? true
        : startsNumbered(line) && endsSentence(lastLine.text) ? true
        : endsSentence(lastLine.text) ? previousIsShort
        // Riga molto corta senza punteggiatura seguita da maiuscola: fine di un blocco d'intestazione
        // ("depositata il 14/02/2024" ↵ "Vista la proposta…").
        : previousIsVeryShort && startsUppercase(line);
      if (breakHere) flush();
    }

    paragraph = joinLines(paragraph, line);
    lastLine = { text: line, width };
  }
  flush();

  return blocks;
}

/**
 * Applica l'anonimizzazione euristica in uso nel server MCP. Lavora sul testo intero
 * (blocchi separati da una riga vuota) perché i cognomi individuati nell'intestazione
 * vanno mascherati anche quando ricompaiono da soli nella motivazione.
 */
export function anonymizeBlocks(blocks: SentenceTextBlock[]): SentenceTextBlock[] {
  const masked = anonimizzaTesto(blocks.map((b) => b.text).join("\n\n")).split("\n\n");
  if (masked.length !== blocks.length) {
    // Non dovrebbe accadere (l'anonimizzazione non tocca gli a capo): si ripiega sul singolo blocco.
    return blocks.map((block) => ({ ...block, text: anonimizzaTesto(block.text) }));
  }
  return blocks.map((block, i) => ({ ...block, text: masked[i] }));
}

/** Pipeline completa: pulizia, ricomposizione dei paragrafi, anonimizzazione. */
export function buildReadableSentenceText(raw: string): SentenceTextBlock[] {
  return anonymizeBlocks(formatSentenceText(raw));
}
