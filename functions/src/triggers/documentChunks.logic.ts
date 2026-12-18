import type { Change, DocumentSnapshot, FirestoreEvent } from "firebase-functions/v2/firestore";
import { FieldValue, type DocumentReference, type WriteBatch } from "firebase-admin/firestore";
import { getDb } from "../_deps";

/**
 * I chunk di un documento (`document_chunks`) li scrive solo il server (firestore.rules).
 * Questo trigger li tiene allineati al documento padre:
 * - modifica del documento: copia sui chunk proprietario, visibilità, fascicoli e nome del file;
 * - cancellazione del documento: cancella i suoi chunk.
 * Così basta che il client (o il server: team, cancellazione dell'account) scriva il documento.
 */

const BATCH_SIZE = 400;

/** Campi del documento ripetuti su ogni chunk: servono ai filtri della ricerca nei documenti. */
export interface ChunkMirror {
  user: string | null;
  visibleTo: string[];
  fascicoloIds: string[];
  nome_file: string | null;
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

export function chunkMirror(data: FirebaseFirestore.DocumentData | undefined): ChunkMirror {
  return {
    user: typeof data?.user === "string" ? data.user : null,
    visibleTo: stringList(data?.visibleTo),
    fascicoloIds: stringList(data?.fascicoloIds),
    nome_file: typeof data?.nome_file === "string" ? data.nome_file : null,
  };
}

/** I campi di `mirror` che sul chunk hanno un valore diverso. */
export function chunkMirrorChanges(
  chunk: FirebaseFirestore.DocumentData | undefined,
  mirror: ChunkMirror,
): Partial<ChunkMirror> {
  const current = chunkMirror(chunk);
  const changes: Partial<ChunkMirror> = {};
  (Object.keys(mirror) as Array<keyof ChunkMirror>).forEach((key) => {
    if (JSON.stringify(current[key]) !== JSON.stringify(mirror[key])) {
      (changes as Record<string, unknown>)[key] = mirror[key];
    }
  });
  return changes;
}

async function commitInBatches<T>(
  items: T[],
  apply: (batch: WriteBatch, item: T) => void,
): Promise<void> {
  const db = getDb();
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const batch = db.batch();
    items.slice(i, i + BATCH_SIZE).forEach((item) => apply(batch, item));
    await batch.commit();
  }
}

function chunksOf(docId: string) {
  return getDb().collection("document_chunks").where("parentId", "==", docId);
}

export async function deleteDocumentChunks(docId: string): Promise<number> {
  const snap = await chunksOf(docId).select().get();
  await commitInBatches(snap.docs.map((d) => d.ref), (batch, ref) => batch.delete(ref));
  return snap.size;
}

/** Aggiorna solo i chunk che differiscono: le scritture del server sui chunk (team) non si ripetono. */
export async function syncDocumentChunks(docId: string, mirror: ChunkMirror): Promise<number> {
  const snap = await chunksOf(docId).get();
  const updates = snap.docs
    .map((d) => ({ ref: d.ref, changes: chunkMirrorChanges(d.data(), mirror) }))
    .filter((u) => Object.keys(u.changes).length > 0);
  await commitInBatches(updates, (batch, { ref, changes }) => batch.update(ref, changes));
  return updates.length;
}

export async function handleDocumentWritten(
  event: FirestoreEvent<Change<DocumentSnapshot> | undefined, { docId: string }>,
): Promise<void> {
  const change = event.data;
  if (!change) return;
  const docId = event.params.docId;

  if (!change.after.exists) {
    const deleted = await deleteDocumentChunks(docId);
    if (deleted > 0) console.log(`[DOCUMENT_CHUNKS] cancellati ${deleted} chunk`);
    return;
  }
  // Alla creazione i chunk non esistono ancora: li crea il trigger dell'embedding, già allineati.
  if (!change.before.exists) return;

  const before = chunkMirror(change.before.data());
  const after = chunkMirror(change.after.data());
  // Gli aggiornamenti dell'embedding e gli altri campi non toccano i chunk.
  if (Object.keys(chunkMirrorChanges(before, after)).length === 0) return;

  const updated = await syncDocumentChunks(docId, after);
  if (updated > 0) console.log(`[DOCUMENT_CHUNKS] allineati ${updated} chunk`);
}

/**
 * Fascicolo cancellato: lo si toglie dai documenti collegati (i chunk seguono con il trigger sopra)
 * e si cancellano thread e messaggi rimasti.
 */
export async function handleFascicoloDeleted(fascicoloId: string, ref: DocumentReference): Promise<void> {
  const db = getDb();
  const linked = await db.collection("documents").where("fascicoloIds", "array-contains", fascicoloId).select().get();
  await commitInBatches(linked.docs.map((d) => d.ref), (batch, docRef) =>
    batch.update(docRef, { fascicoloIds: FieldValue.arrayRemove(fascicoloId) }));
  await db.recursiveDelete(ref);
  if (linked.size > 0) console.log(`[FASCICOLO_DELETED] scollegati ${linked.size} documenti`);
}
