/**
 * Anonimizzazione euristica dei dati delle persone fisiche nei testi restituiti dal server MCP.
 *
 * Maschera con "[omissis]":
 * - codici fiscali, indirizzi email, luogo e data di nascita;
 * - nomi introdotti da avv./sig. o da formule di parte ("proposto da", "contro", "a carico di"…);
 * - nomi che precedono "nato/nata a";
 * - sequenze nome+cognome riconosciute tramite un elenco di nomi propri italiani;
 * - nomi introdotti da un ruolo o da un'etichetta ("tale", "teste", "il ricorrente", "dott." non magistrato);
 * - cognomi usati da soli con l'articolo ("il Cutrupi", "i Pirrone");
 * - ogni altra occorrenza, nello stesso testo, dei nomi e cognomi già individuati.
 *
 * Non maschera i magistrati (Presidente, Consigliere, Relatore, P.M.) né enti, società, sigle o luoghi
 * (regioni, sedi degli uffici: "Tribunale di Torre Annunziata", "CTR Lombardia").
 * Non maschera nemmeno i nomi usati come citazione, come fanno le banche dati giuridiche: leggi
 * ("legge Pinto", "riforma Cartabia") e precedenti ("De Tommaso c. Italia", "n. 12232/2012, Di Giacomo, Rv.",
 * "Sez. U, Dasgupta"), anche quando una parte ha lo stesso cognome.
 * È un filtro euristico: riduce l'esposizione di dati personali, ma non garantisce
 * un'anonimizzazione completa.
 */

import {
  detectArticleSurnames,
  detectPersonNames,
  firstNamesOf,
  isAfterPlaceWord,
  isInPlaceContext,
  isInstitutionalWord,
  surnamesOf,
} from "../privacy/personNames";

export const OMISSIS = "[omissis]";

/** Prima di un nome: lo introduce come nome di una legge o di un precedente. */
const CITATION_BEFORE = new RegExp(
  [
    // "legge Pinto", "c.d. riforma Cartabia", "decreto Balduzzi", "sentenza Mannino", "ex Cirielli", "(c.d. De Maria)"
    String.raw`\b(?:legge|leggi|l\.|decreto|d\.\s?l\.|d\.\s?lgs\.|riforma|lodo|codice|sentenz[ae]|sent\.|pronuncia|caso|criteri|ex)\s+$`,
    String.raw`(?:\bc\.\s?d\.|\bcd\.|\bcosiddett[oaie])\s*$`,
    // "Sez. U, Dasgupta", "S.U. Mannino", "Sez. Un., Beschi"
    String.raw`\b(?:sez(?:ioni)?\.?\s*u(?:n(?:ite)?)?\.?|s\.\s?u\.)\s*,?\s*$`,
    // "n. 12232/2012, Di Giacomo", "n. 48044 del 2/7/2019, Di Giacinto", "1996, n. 15, Di Francesco",
    // "n. 20416 del 04/03/2021 (La Rosa)"
    String.raw`\bn\.\s*\d+(?:\s*\/\s*\d{2,4}|\s+del\s+\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})?\s*[,(]\s*$`,
  ].join("|"),
  "iu"
);
/** Dopo un nome: "De Tommaso c. Italia", "Di Giacomo, Rv. 252923". */
const CITATION_AFTER = /^(?:\s+c\.\s+\p{Lu}|\s*,\s*rv\.)/iu;

/** Vero se il tratto [start, end) è il nome di una legge o di un precedente citato. */
export function isCitationName(text: string, start: number, end: number): boolean {
  return CITATION_BEFORE.test(text.slice(Math.max(0, start - 40), start)) || CITATION_AFTER.test(text.slice(end, end + 12));
}

/** Parole che nel testo compaiono almeno una volta come citazione ("sentenza Mannino" → "Mannino"). */
function citedWords(text: string, words: Iterable<string>): Set<string> {
  const cited = new Set<string>();
  for (const word of words) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const m of text.matchAll(new RegExp(`(?<![\\p{L}])${escaped}(?![\\p{L}])`, "gu"))) {
      if (isCitationName(text, m.index ?? 0, (m.index ?? 0) + m[0].length)) {
        cited.add(word);
        break;
      }
    }
  }
  return cited;
}

/** Rimuove dati identificativi strutturati: codice fiscale, email, luogo e data di nascita. */
function maskStructuredData(text: string): string {
  return text
    .replace(/\b[A-Z]{6}\d{2}[A-EHLMPRST]\d{2}[A-Z]\d{3}[A-Z]\b/gi, OMISSIS)
    .replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, OMISSIS)
    .replace(
      /\b(nat[oa])\s+(?:(?:a|ad|in)\s+[^,;\n]{1,60}?\s*,?\s+il\s+|il\s+)\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/gi,
      `$1 ${OMISSIS}`
    );
}

/**
 * Cognomi delle parti individuati con le regole forti (nome+cognome, formule di parte, ruoli), esclusi
 * magistrati e citazioni. Servono a coprire gli stessi cognomi in altri testi dello stesso provvedimento
 * ("Ricorso di Mario Pontrelli" nel summary → "il Pontrelli" nella fattispecie).
 */
export function partySurnamesOf(input: string): string[] {
  if (!input) return [];
  const text = maskStructuredData(input);
  const { matches, judgeWords } = detectPersonNames(text);
  return matches
    .filter((m) => !isCitationName(text, m.start, m.end))
    .flatMap((m) => surnamesOf(m.tokens))
    // Una sequenza riconosciuta per errore ("Mario Rossi Convenzione") non deve propagare un sostantivo.
    .filter((word) => !judgeWords.has(word.toLowerCase()) && !isInstitutionalWord(word));
}

/**
 * @param extraSurnames cognomi delle parti trovati in altri testi dello stesso provvedimento (vedi
 *   `partySurnamesOf`): vengono coperti anche qui, con le stesse eccezioni di citazioni e luoghi.
 */
export function anonimizzaTesto(input: string, extraSurnames: Iterable<string> = []): string {
  if (!input) return input;
  const text = maskStructuredData(input);
  const detection = detectPersonNames(text);
  const { judgeWords } = detection;
  const matches = detection.matches.filter((m) => !isCitationName(text, m.start, m.end));
  const partySurnames = new Set(matches.flatMap((m) => surnamesOf(m.tokens)));
  const extra = [...extraSurnames].filter((word) => !judgeWords.has(word.toLowerCase()));
  // Un cognome usato solo con l'articolo che altrove è citato come precedente ("sentenza Mannino… la Mannino")
  // è il nome del precedente, salvo che sia anche il cognome di una parte.
  const articleCandidates = detectArticleSurnames(text, judgeWords);
  const cited = citedWords(text, articleCandidates);
  const articleSurnames = articleCandidates.filter((word) => partySurnames.has(word) || !cited.has(word));
  if (matches.length === 0 && articleSurnames.length === 0 && extra.length === 0) return text;

  // Sostituzione delle sequenze individuate (già ordinate e senza sovrapposizioni).
  let out = "";
  let cursor = 0;
  const masked = new Set<string>([...articleSurnames, ...extra]);
  const firstNames = new Set<string>();
  for (const match of matches) {
    out += text.slice(cursor, match.start) + OMISSIS;
    cursor = match.end;
    surnamesOf(match.tokens).forEach((word) => masked.add(word));
    firstNamesOf(match.tokens).forEach((word) => firstNames.add(word));
  }
  out += text.slice(cursor);

  // Nomi propri ripetuti da soli ("Antonella veniva trasportata…"), esclusi magistrati e luoghi ("Santa Maria").
  for (const name of firstNames) {
    if (judgeWords.has(name.toLowerCase())) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`(?<![\\p{L}])${escaped}(?![\\p{L}])`, "gu");
    out = out.replace(pattern, (found: string, offset: number, whole: string) => {
      const after = whole.slice(offset + found.length, offset + found.length + 3);
      if (isAfterPlaceWord(whole, offset) || isCitationName(whole, offset, offset + found.length)) return found;
      return /^[ \t]+\p{Lu}\p{Ll}/u.test(after) ? found : OMISSIS;
    });
  }

  // Propagazione: altre occorrenze degli stessi cognomi (es. "il ROSSI", "la Bianchi"), non nelle citazioni
  // ("Giuseppe Pinto… la legge Pinto") né dopo un ufficio ("Di Napoli Armando… Corte d'Appello di Napoli").
  for (const word of masked) {
    if (judgeWords.has(word.toLowerCase())) continue;
    const lower = word.toLowerCase();
    const variants = new Set([word, word.toUpperCase(), lower.charAt(0).toUpperCase() + lower.slice(1)]);
    for (const v of variants) {
      const escaped = v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(`(?<![\\p{L}])${escaped}(?![\\p{L}])`, "gu"), (found: string, offset: number, whole: string) =>
        isCitationName(whole, offset, offset + found.length) || isInPlaceContext(whole, offset) ? found : OMISSIS
      );
    }
  }

  return out.replace(/\[omissis\](?:[ \t]+\[omissis\])+/g, OMISSIS);
}
