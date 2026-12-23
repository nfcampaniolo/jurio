/**
 * Testi e link per chi usa il connettore senza un piano che lo includa.
 * Modulo senza dipendenze: lo importano anche mcpFetch e i test senza caricare Firestore.
 */

/**
 * Piani con accesso al server MCP: tutti quelli che includono le funzioni Essential.
 * Copia in src/features/auth/mcpPlan.ts (avviso della pagina di consenso), allineata da un test.
 */
export const MCP_PLAN_IDS: readonly string[] = [
  "prova",
  "admin",
  "business",
  "personale",
  "business_m",
  "personale_m",
  "word",
  "word_m",
];

/** Strumento che mostra la scheda dei piani (MCP Apps) al posto di un messaggio d'errore. */
export const PIANI_TOOL_NAME = "pianiJurio";

/** Link della scheda e dei messaggi di piano mancante: i parametri UTM attribuiscono gli acquisti al connettore MCP. */
export const MCP_PLAN_REQUIRED_URL = "https://jurio.it/prezzi?utm_source=mcp&utm_medium=connector&utm_campaign=plan_required";

/** Dove chi ha già un piano lo gestisce (Profilo › Piani della web app). */
export const MCP_MANAGE_PLAN_URL = "https://jurio.it/profilo/piani?utm_source=mcp&utm_medium=connector&utm_campaign=manage_plan";

/**
 * Istruzioni per il modello: invece di riferire un errore, apre la scheda dei piani.
 * Senza scheda (client che non supportano MCP Apps) resta una spiegazione breve con il link.
 */
const ISTRUZIONI_SCHEDA =
  `Chiama ora lo strumento ${PIANI_TOOL_NAME}, senza parametri: mostra all'utente una scheda con i piani Jurio e il pulsante per attivarli. ` +
  "Non ripetere la richiesta e non provare altri strumenti Jurio: darebbero la stessa risposta finché il piano non è attivo. " +
  `Se ${PIANI_TOOL_NAME} non è disponibile, spiega in una frase che il collegamento a Jurio è incluso da Essential in su e indica questo link: ${MCP_PLAN_REQUIRED_URL}`;

/** Utente senza piano attivo: nessuna ricerca eseguita. */
export const TESTO_PIANO_RICHIESTO =
  "PIANO JURIO NON ATTIVO: la richiesta non è stata eseguita perché l'account collegato non ha un piano attivo.\n" +
  ISTRUZIONI_SCHEDA;

/** Funzione non inclusa nel piano: la spiegazione del backend, poi la scheda per confrontare i piani. */
export function testoFunzioneNonInclusa(motivo: string): string {
  return `FUNZIONE NON INCLUSA NEL PIANO: ${motivo}\n${ISTRUZIONI_SCHEDA}`;
}
