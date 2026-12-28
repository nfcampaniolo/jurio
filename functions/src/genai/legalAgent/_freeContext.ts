import type { ExecutionProfile } from "./_schema";

/**
 * Contesto del Consulente libero: interruttore, modello, cronologia e limiti degli allegati.
 * Modulo senza dipendenze: lo usa anche l'endpoint, che non deve caricare Genkit per leggere l'interruttore.
 */

/** Interruttore: LEGAL_AGENT_FREE=true nel file .env del progetto (assente = percorso precedente). */
export function isFreeModeEnabled(): boolean {
  return process.env.LEGAL_AGENT_FREE === "true";
}

const FREE_MODEL = "vertexai/gemini-3.5-flash";
/** Su Gemini il ragionamento consuma lo stesso limite del testo: serve margine anche per le risposte brevi. */
const FREE_MAX_OUTPUT_TOKENS = 24_576;

/** Modello pieno per ogni richiesta; dal profilo per parole chiave resta solo quanto ragionare. */
export function getFreeProfile(base: ExecutionProfile): ExecutionProfile {
  return {
    ...base,
    model: FREE_MODEL,
    synthesisModel: FREE_MODEL,
    maxOutputTokens: FREE_MAX_OUTPUT_TOKENS,
    synthesisMaxOutputTokens: FREE_MAX_OUTPUT_TOKENS,
    thinkingLevel: base.thinkingLevel === "LOW" ? "MEDIUM" : base.thinkingLevel,
  };
}

/** Allegati letti per intero fino a questo limite (circa 50 pagine in tutto): il testo si ripaga a ogni giro del ciclo. */
export const ATTACHMENTS_FULL_CHARS = 150_000;
export const ATTACHMENTS_MAX_DOCS = 10;
/** Oltre il limite: l'inizio del primo documento (intestazione, parti, premesse), poi si cerca nel testo. */
export const ATTACHMENTS_OPENING_CHARS = 12_000;

/** Messaggi riletti dal database: 15 scambi. */
export const FREE_HISTORY_MESSAGES = 30;
/** Gli ultimi messaggi restano interi. */
export const RECENT_MESSAGES = 6;
const OLD_ANSWER_MAX_CHARS = 2_000;
const OLD_REQUEST_MAX_CHARS = 8_000;
const HISTORY_MAX_CHARS = 100_000;

type HistoryMessage = Record<string, unknown>;

const lengthOf = (message: HistoryMessage) => String(message.content ?? "").length;

/** Accorcia al centro: l'inizio dice di cosa si parla, la fine contiene conclusioni e richieste. */
function shorten(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.7);
  return `${text.slice(0, head).trimEnd()}\n[... testo abbreviato ...]\n${text.slice(text.length - (maxChars - head)).trimStart()}`;
}

/**
 * Cronologia per il modello: messaggi recenti interi, i più vecchi abbreviati. Se non basta si tolgono gli scambi
 * centrali più vecchi, mai la prima richiesta: di solito contiene i fatti del caso.
 */
export function compactHistory(history: HistoryMessage[], maxChars = HISTORY_MAX_CHARS): HistoryMessage[] {
  const window = history.slice(-FREE_HISTORY_MESSAGES);
  const firstRecent = Math.max(0, window.length - RECENT_MESSAGES);
  const messages = window.map((message, index) => index >= firstRecent
    ? message
    : { ...message, content: shorten(String(message.content ?? ""), message.role === "user" ? OLD_REQUEST_MAX_CHARS : OLD_ANSWER_MAX_CHARS) });

  let total = messages.reduce((sum, message) => sum + lengthOf(message), 0);
  while (total > maxChars && messages.length > RECENT_MESSAGES + 2) {
    // Risposta alla prima richiesta e domanda successiva: i ruoli restano alternati.
    total -= messages.splice(1, 2).reduce((sum, message) => sum + lengthOf(message), 0);
  }
  return messages;
}
