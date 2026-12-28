import { internalDatabaseSearch, analyzeDistinguishingFacts } from "./internalDatabaseSearch";
import { userManualSearch } from "./support";
import { userFileSearch, readAttachedDocumentsInOrder } from "./userFileSearch";
import { webSearch, doctrineSearch } from "./webSearch";
import { readFullText } from "./readFullText";
import { testoNorma } from "./testoNorma";
import { enableFirebaseTelemetry } from "@genkit-ai/firebase";

// Metriche e tracce restano attive, ma senza il contenuto di input e output: i testi degli utenti
// (atti, contratti, documenti dei fascicoli) non devono finire in Cloud Logging / Cloud Trace.
void enableFirebaseTelemetry({ disableLoggingInputAndOutput: true });

export const dynamicTools = [
  internalDatabaseSearch,
  userFileSearch,
  webSearch,
  doctrineSearch,
  analyzeDistinguishingFacts,
  userManualSearch,
  readFullText,
];

/** Strumenti del Consulente libero (LEGAL_AGENT_FREE): in più il testo ufficiale delle norme. */
export const freeTools = [...dynamicTools, testoNorma];

export { userFileSearch, readAttachedDocumentsInOrder };
export { internalDatabaseSearch };
export { webSearch };
export { doctrineSearch };
export { analyzeDistinguishingFacts };
export { userManualSearch };
export { readFullText };