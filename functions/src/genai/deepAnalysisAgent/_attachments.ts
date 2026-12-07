/**
 * Allegati del Deep Analysis (task 8).
 *
 * - Un quesito che rimanda a un allegato ("sull'allegato comparsa", "l'atto allegato") senza documenti allegati
 *   non avvia l'indagine: si chiede di allegare il file o di confermare che non esiste. Lo stesso controllo è
 *   ripetuto nel frontend (src/features/analisi/utils/attachmentMention.ts) per non creare la sessione.
 * - Le norme citate nel testo dell'atto diventano nodi "norma" della mappa, collegati all'allegato.
 */

/** "allegato", "allegati", "in allegato", "l'atto allegato", "il documento caricato". */
const ATTACHMENT_WORD = /\ballegat[oaie]\b/gi;
const UPLOADED_DOCUMENT = /\b(?:documento|documenti|atto|atti|file|comparsa|ricorso|contratto)\s+(?:che\s+ti\s+ho\s+)?(?:caricat|inviat|trasmess|fornit)\w*/i;
/** "Allegato A", "allegato 2", "Allegato IV": allegato di una legge o di un bando, non un file dell'utente. */
const NORMATIVE_ANNEX = /^\s+(?:[A-Z]{1,2}|[IVX]{1,5}|\d{1,3})\b/;

export function mentionsAttachment(prompt: string): boolean {
  for (const match of prompt.matchAll(ATTACHMENT_WORD)) {
    const after = prompt.slice((match.index ?? 0) + match[0].length);
    if (!NORMATIVE_ANNEX.test(after)) return true;
  }
  return UPLOADED_DOCUMENT.test(prompt);
}

export const ATTACHMENT_REQUIRED_MESSAGE =
  "Il quesito fa riferimento a un allegato, ma non è stato allegato alcun documento. Allega il file oppure conferma che non esiste.";

const CODE = String.raw`(?:c\.\s?c\.|c\.\s?p\.\s?c\.|c\.\s?p\.\s?p\.|c\.\s?p\.\s?a\.|c\.\s?p\.|cod\.\s?civ\.|cod\.\s?proc\.\s?civ\.|disp\.\s?att\.\s?c\.\s?p\.\s?c\.|cost\.|(?:del\s+)?codice\s+(?:di\s+procedura\s+)?(?:civile|penale)|(?:del\s+)?codice\s+del\s+processo\s+amministrativo)`;
const ACT = String.raw`(?:l\.|legge|d\.\s?lgs\.?|d\.\s?l\.|d\.\s?p\.\s?r\.|r\.\s?d\.)\s*(?:n\.\s*)?\d+\s*(?:\/|del\s+)\s*\d{4}`;
const ARTICLE = String.raw`\b(?:artt?\.|articol[oi])\s*(\d+(?:[-\s]?(?:bis|ter|quater|quinquies|sexies|septies|octies|novies|nonies|decies|undecies|duodecies))?)(?:\s*,?\s*(?:comma|co\.)\s*\d+)?\s*,?\s*(${CODE}|${ACT})`;

/** Forme estese → abbreviazioni, perché "articolo 2051 del codice civile" e "art. 2051 c.c." siano la stessa norma. */
const CODE_ABBREVIATIONS: Array<[RegExp, string]> = [
  [/^(?:del\s+)?codice\s+di\s+procedura\s+civile$|^cod\.\s?proc\.\s?civ\.$|^c\.\s?p\.\s?c\.$/i, "c.p.c."],
  [/^(?:del\s+)?codice\s+di\s+procedura\s+penale$|^c\.\s?p\.\s?p\.$/i, "c.p.p."],
  [/^(?:del\s+)?codice\s+civile$|^cod\.\s?civ\.$|^c\.\s?c\.$/i, "c.c."],
  [/^(?:del\s+)?codice\s+penale$|^c\.\s?p\.$/i, "c.p."],
  [/^(?:del\s+)?codice\s+del\s+processo\s+amministrativo$|^c\.\s?p\.\s?a\.$/i, "c.p.a."],
];

function abbreviate(source: string): string {
  const compact = source.replace(/\s+/g, " ").trim();
  return CODE_ABBREVIATIONS.find(([pattern]) => pattern.test(compact))?.[1] ?? compact;
}

/** Norme citate nel testo ("art. 2051 c.c.", "articolo 291 del codice di procedura civile"), senza duplicati. */
export function extractNormReferences(text: string, max = 20): string[] {
  const found = new Map<string, string>();
  for (const match of text.matchAll(new RegExp(ARTICLE, "gi"))) {
    const article = match[1].replace(/\s+/g, "-").toLowerCase();
    const label = `art. ${article} ${abbreviate(match[2])}`;
    const key = label.toLowerCase().replace(/\s+/g, "");
    if (!found.has(key)) found.set(key, label);
    if (found.size >= max) break;
  }
  return Array.from(found.values());
}
