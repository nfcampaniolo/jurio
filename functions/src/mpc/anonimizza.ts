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
 * - le parti dei precedenti citati ("n. 12232/2012, Di Giacomo, Rv." → "n. 12232/2012, [omissis], Rv.",
 *   "Sez. U, Dasgupta", "la sentenza Mannino"): nel penale sono il cognome dell'imputato (dato giudiziario,
 *   art. 10 GDPR) e il precedente resta citabile per numero e Rv.
 *
 * Non maschera i magistrati (Presidente, Consigliere, Relatore, P.M.), che esercitano una funzione pubblica,
 * né enti, società, sigle o luoghi (regioni, sedi degli uffici: "Tribunale di Torre Annunziata", "CTR Lombardia").
 * Non maschera i nomi delle leggi ("legge Pinto", "riforma Cartabia") né i titoli delle sentenze CEDU
 * ("De Tommaso c. Italia"), pubblicati così dalla Corte, anche quando una parte ha lo stesso cognome.
 * È un filtro euristico: riduce l'esposizione di dati personali, ma non garantisce
 * un'anonimizzazione completa.
 */

import {
  bareWord,
  CAPITALIZED_FUNCTION_WORDS,
  detectArticleSurnames,
  detectPersonNames,
  firstNamesOf,
  isAfterPlaceWord,
  isInPlaceContext,
  isInstitutionalWord,
  PARTICLES,
  surnamesOf,
} from "../privacy/personNames";

export const OMISSIS = "[omissis]";

/** Prima di un nome: lo introduce come nome di una legge ("legge Pinto", "c.d. riforma Cartabia", "ex Cirielli"). */
const CITATION_BEFORE = new RegExp(
  [
    String.raw`\b(?:legge|leggi|l\.|decreto|d\.\s?l\.|d\.\s?lgs\.|riforma|lodo|codice|ex)\s+$`,
    String.raw`(?:\bc\.\s?d\.|\bcd\.|\bcosiddett[oaie])\s*$`,
  ].join("|"),
  "iu"
);
/** Dopo un nome: titolo di una sentenza CEDU ("De Tommaso c. Italia"). */
const CITATION_AFTER = /^\s+c\.\s+\p{Lu}/u;

/** Vero se il tratto [start, end) è il nome di una legge o il titolo di una sentenza CEDU. */
export function isCitationName(text: string, start: number, end: number): boolean {
  return CITATION_BEFORE.test(text.slice(Math.max(0, start - 40), start)) || CITATION_AFTER.test(text.slice(end, end + 12));
}

// Parti dei precedenti citati. Un nome è una sequenza di 1-4 parole maiuscole ("Di Giacomo", "Okoronko Samuel",
// "D'aguanno", "La Rosa"); il controllo `isPrecedentPartyName` scarta sezioni, sigle e parole istituzionali.
const NAME_TOKEN = String.raw`(?:\p{Lu}\p{Ll}{0,3}['’]\s?\p{L}+|\p{Lu}\p{L}*)(?:-\p{L}+)*`;
const NAME = String.raw`${NAME_TOKEN}(?:[ \t]+${NAME_TOKEN}){0,3}(?![ \t]+\p{Lu})`;
const NUMERO = String.raw`\bn\.\s*\d+(?:\s*\/\s*\d{2,4}|\s+del\s+\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})?`;
const SEZIONI_UNITE = String.raw`(?:\b[Ss]ez(?:ioni)?\.?\s*[Uu](?:n(?:ite)?)?\.?|\b[Ss]\.\s?[Uu]\.)`;
const PRECEDENT_PATTERNS = [
  // "Sez. 1, n. 12232/2012, Di Giacomo, Rv. 252923"
  new RegExp(String.raw`(,[ \t]*)(${NAME})(?=[ \t]*,[ \t]*(?:Rv|RV|rv)\b)`, "gu"),
  // "n. 12232/2012, Di Giacomo;", "n. 20416 del 04/03/2021 (La Rosa)"
  new RegExp(String.raw`(${NUMERO}[ \t]*[,(][ \t]*)(${NAME})(?=[ \t]*[,;)]|\.(?:\s|$)|[ \t]*$)`, "gmu"),
  // "Sez. U, Dasgupta, ha affermato", "S.U. Mannino"
  new RegExp(String.raw`(${SEZIONI_UNITE}[ \t]*,?[ \t]*)(${NAME})(?=[ \t]*[,;.)]|[ \t]+\p{Ll}|[ \t]*$)`, "gmu"),
  // "la sentenza Mannino", "i criteri Franzese", "il caso Englaro"
  new RegExp(String.raw`(\b(?:[Ss]entenz[ae]|[Ss]ent\.|[Pp]ronunci[ae]|[Cc]aso|[Cc]riteri)[ \t]+)(${NAME})`, "gu"),
];
/** Parole che dopo un numero o una sezione non sono la parte: sezioni, abbreviazioni, organi. */
const PRECEDENT_STOP_WORDS = new Set(
  (
    "sez sezione sezioni u un unite rv cass civ pen pres rel est ord sent conf cfr mass ud dep cons cost " +
    "costituzionale trib app grande camera plenaria adunanza ss n nn vedi contra conforme difforme art artt " +
    "corte cedu edu cgue ue " +
    // Riviste e banche dati citate dopo il numero ("n. 123/2019, Giust. civ.", "Foro it.", "CED").
    "giust foro riv dir giur rep guida nuova resp ced dejure"
  ).split(" ")
);

function isPrecedentPartyName(name: string): boolean {
  const words = name.split(/[ \t]+/);
  if (CAPITALIZED_FUNCTION_WORDS.has(words[0].toLowerCase())) return false;
  if (words.some((w) => PRECEDENT_STOP_WORDS.has(w.toLowerCase()) || isInstitutionalWord(w))) return false;
  return words.some((w) => !PARTICLES.has(bareWord(w)));
}

/** Articolo o preposizione articolata davanti al nome di un precedente già citato ("la Mannino", "della Franzese"). */
const ARTICLE_BEFORE = String.raw`\b(?:[Ii]l|[Ll]o|[Ll]a|[Ii]|[Gg]li|[Ll]e|[Dd]el|[Dd]ello|[Dd]ella|[Dd]ei|[Dd]egli|[Dd]elle|[Nn]el|[Nn]ella|[Dd]al|[Dd]alla|[Aa]l|[Aa]lla|[Ss]ul|[Ss]ulla)[ \t]+`;

/**
 * Maschera la parte nei precedenti citati e, nello stesso testo, lo stesso nome preceduto dall'articolo
 * ("la sentenza Mannino… la Mannino"). Il titolo di una sentenza CEDU ("X c. Italia") resta.
 */
export function maskPrecedentParties(text: string): string {
  const names = new Set<string>();
  const masked = PRECEDENT_PATTERNS.reduce(
    (out, pattern) =>
      out.replace(pattern, (found: string, before: string, name: string, offset: number, whole: string) => {
        const after = whole.slice(offset + found.length, offset + found.length + 12);
        if (CITATION_AFTER.test(after) || !isPrecedentPartyName(name)) return found;
        names.add(name);
        return before + OMISSIS;
      }),
    text
  );
  let out = masked;
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(String.raw`(${ARTICLE_BEFORE})${escaped}(?![\p{L}])`, "gu"), `$1${OMISSIS}`);
  }
  return out;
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
 * ("Ricorso di Ugo Brambillotti" nel summary → "il Brambillotti" nella fattispecie).
 */
export function partySurnamesOf(input: string): string[] {
  if (!input) return [];
  // Le parti dei precedenti si coprono solo dove sono citate: spesso sono parole comuni ("Testi", "Rosa").
  const text = maskPrecedentParties(maskStructuredData(input));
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
  const text = maskPrecedentParties(maskStructuredData(input));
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
