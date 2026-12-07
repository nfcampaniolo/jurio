/**
 * Richiesta esplicita di ricerca web e avvisi deterministici collegati (task 3).
 * Modulo senza dipendenze: lo usano l'agente legale e i report mensili, che non devono caricare Genkit.
 */

export const WEB_NO_RESULTS_NOTICE = "La ricerca web non ha restituito fonti pertinenti.";
export const WEB_ERROR_NOTICE = "Non è stato possibile completare la ricerca web in questo momento.";

const WEB_TERM = String.raw`(?:web|internet|in\s+rete|on[\s-]?line|sul\s+sito|siti\s+(?:web|istituzionali|giuridici)|google)`;
const SEARCH_CUE = String.raw`(?:cerc|ricerc|verific|trov|consult|controll|reperi|fonti|banch[ae]\s+(?:dati|giuridiche))`;
/** Un verbo o un oggetto di ricerca seguito, nella stessa frase, da un riferimento al web. */
const WEB_SEARCH_REQUEST = new RegExp(String.raw`\b${SEARCH_CUE}[^.?!\n]{0,80}?\b${WEB_TERM}\b`, "i");
const WEB_FOLLOW_UP = /\b(?:sul|nel)\s+web\b|\bsu\s+internet\b|\bin\s+rete\b|\bon[\s-]?line\b/i;
export const SHORT_FOLLOW_UP_CHARS = 150;

/**
 * L'utente chiede di cercare sul web. Serve un'indicazione di ricerca ("cerca", "verifica", "fonti"...) nella
 * stessa frase del riferimento al web, così che un tema come "diffamazione su internet" non basti;
 * nei messaggi brevi ("ti ho detto sul web") basta il riferimento al web.
 */
export function detectWebSearchRequest(text: string): boolean {
  if (/\bfonti\s+esterne\b/i.test(text)) return true;
  if (WEB_SEARCH_REQUEST.test(text)) return true;
  return text.trim().length <= SHORT_FOLLOW_UP_CHARS && WEB_FOLLOW_UP.test(text);
}
