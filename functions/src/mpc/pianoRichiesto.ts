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

/** Il piano c'è ma non comprende la funzione: gli altri strumenti restano utilizzabili. */
const ISTRUZIONI_CAMBIO_PIANO =
  "Riferisci all'utente questa spiegazione in una o due frasi, indicando il piano necessario. " +
  `Chiama poi lo strumento ${PIANI_TOOL_NAME}, senza parametri: mostra una scheda con il pulsante per gestire o confrontare i piani. ` +
  "Non ripetere questa richiesta finché l'utente non conferma di aver cambiato piano; " +
  "gli altri strumenti Jurio inclusi nel suo piano restano disponibili. " +
  `Se ${PIANI_TOOL_NAME} non è disponibile, indica questo link: ${MCP_PLAN_REQUIRED_URL}`;

/** Funzione non inclusa nel piano: la spiegazione del backend, poi la scheda per confrontare i piani. */
export function testoFunzioneNonInclusa(motivo: string): string {
  return `FUNZIONE NON INCLUSA NEL PIANO: ${motivo}\n${ISTRUZIONI_CAMBIO_PIANO}`;
}
