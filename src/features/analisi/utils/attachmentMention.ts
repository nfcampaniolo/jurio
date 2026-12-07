/**
 * Stessa regola di functions/src/genai/deepAnalysisAgent/_attachments.ts (mentionsAttachment): un test
 * verifica che le due implementazioni diano lo stesso esito. Qui serve a chiedere l'allegato prima di
 * creare la sessione; il backend ripete il controllo.
 */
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

export const ATTACHMENT_REQUIRED_ERROR = "ATTACHMENT_REQUIRED";
