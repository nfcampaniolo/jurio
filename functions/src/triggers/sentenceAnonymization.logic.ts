import type { FirestoreEvent, QueryDocumentSnapshot } from "firebase-functions/v2/firestore";
import { logSafeError } from "../_logging";
import { anonymizeSentenceFields } from "../privacy/sentenceAnonymization";

/**
 * Anonimizza i campi di testo di un provvedimento appena creato in "sentences".
 * La massimazione di reasoningAdmin arriva già anonimizzata (nessuna scrittura); questo copre
 * gli altri canali di caricamento. Non lancia: un errore non deve bloccare l'embedding.
 */
export async function handleSentenceAnonymization(
  event: FirestoreEvent<QueryDocumentSnapshot | undefined, { docId: string }>
): Promise<void> {
  const snap = event.data;
  if (!snap?.exists) return;
  try {
    const changes = anonymizeSentenceFields(snap.data() ?? {});
    if (Object.keys(changes).length === 0) return;
    await snap.ref.update(changes);
  } catch (error) {
    logSafeError("SENTENCE_ANONYMIZATION_FAILED", error);
  }
}
