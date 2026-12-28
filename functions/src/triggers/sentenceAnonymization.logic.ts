import type { FirestoreEvent, QueryDocumentSnapshot } from "firebase-functions/v2/firestore";
import { logSafeError } from "../_logging";
import { anonymizeSentenceFields } from "../privacy/sentenceAnonymization";
import { getMaskedSentenceText } from "../support/maskedSentenceText";

/**
 * Oltre questa dimensione il PDF non si legge nel trigger (512MiB di memoria): un errore di memoria
 * interromperebbe anche l'embedding. Quei provvedimenti restano coperti dalle regole sui soli campi.
 */
const TRIGGER_MAX_PDF_BYTES = 5 * 1024 * 1024;

/**
 * Cognomi delle parti dal testo integrale del provvedimento (e testo anonimizzato salvato in cache, pronto per
 * pagina web, chat e MCP). Vuoto se il PDF non c'è ancora o non si legge: si prosegue con i soli campi.
 */
async function fullTextSurnames(docId: string | undefined): Promise<string[]> {
  if (!docId) return [];
  try {
    return (await getMaskedSentenceText(docId, { maxPdfBytes: TRIGGER_MAX_PDF_BYTES })).partySurnames;
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code !== "FILE_NOT_FOUND" && code !== "FILE_TOO_LARGE") logSafeError("SENTENCE_FULL_TEXT_FAILED", error);
    return [];
  }
}

/**
 * Anonimizza i campi di testo di un provvedimento appena creato in "sentences".
 * La massimazione di reasoningAdmin arriva già anonimizzata; questo copre gli altri canali di caricamento e
 * aggiunge i cognomi trovati nel testo integrale. Non lancia: un errore non deve bloccare l'embedding.
 */
export async function handleSentenceAnonymization(
  event: FirestoreEvent<QueryDocumentSnapshot | undefined, { docId: string }>
): Promise<void> {
  const snap = event.data;
  if (!snap?.exists) return;
  try {
    const surnames = await fullTextSurnames(event.params?.docId ?? snap.id);
    const changes = anonymizeSentenceFields(snap.data() ?? {}, surnames);
    if (Object.keys(changes).length === 0) return;
    await snap.ref.update(changes);
  } catch (error) {
    logSafeError("SENTENCE_ANONYMIZATION_FAILED", error);
  }
}
