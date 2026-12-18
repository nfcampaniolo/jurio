import { getDb } from "@/infrastructure/db";

/**
 * Conservazione dei dati: chat e deep analysis non aperte né modificate da 24 mesi vengono cancellate
 * dal server (con un'email di preavviso 30 giorni prima). Aprirle sul sito sposta in avanti la scadenza.
 */
export type RetainedCollection = "chats" | "deep_analysis_sessions";

/** Una scrittura per elemento e per sessione del browser basta: la scadenza si misura in mesi. */
const markedInThisSession = new Set<string>();

/** Segna l'apertura (`lastOpenedAt`). Silenziosa: se non riesce (non proprietario, offline) non succede nulla. */
export async function markOpened(collectionName: RetainedCollection, id: string): Promise<void> {
  const key = `${collectionName}/${id}`;
  if (!id || markedInThisSession.has(key)) return;
  markedInThisSession.add(key);
  try {
    const db = await getDb();
    const { doc, updateDoc, serverTimestamp } = await import("firebase/firestore");
    await updateDoc(doc(db, collectionName, id), { lastOpenedAt: serverTimestamp() });
  } catch {
    markedInThisSession.delete(key);
  }
}

/** Solo per i test. */
export function resetMarkedOpened(): void {
  markedInThisSession.clear();
}
