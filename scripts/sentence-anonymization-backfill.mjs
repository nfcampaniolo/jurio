/**
 * Recupero: anonimizza i campi di testo dei provvedimenti già salvati nella collezione `sentences`
 * (e solo lì: dottrina e documenti degli utenti non vengono toccati).
 *
 * Le nuove sentenze arrivano già anonimizzate (reasoningAdmin e trigger processSentenceEmbedding);
 * quelle caricate prima contengono ancora i nomi delle parti in summary, fattispecie, ecc.
 * Usa la stessa funzione delle functions: functions/src/privacy/sentenceAnonymization.ts.
 *
 * Uso (credenziali: gcloud auth application-default login):
 *   npm --prefix functions run build      # lo script usa functions/lib/privacy/sentenceAnonymization.js
 *   node scripts/sentence-anonymization-backfill.mjs --project jurio-it                          # solo conteggio
 *   node scripts/sentence-anonymization-backfill.mjs --project jurio-it --apply --backup ~/anonimizzazione-backup.jsonl
 *   node scripts/sentence-anonymization-backfill.mjs --project jurio-it --restore ~/anonimizzazione-backup.jsonl
 *   opzionale: --limit 200 (prova su pochi documenti)
 *
 * Con --apply, prima di ogni scrittura salva nel file di backup (JSONL, permessi 600, mai sovrascritto)
 * i valori originali dei soli campi modificati: --restore li rimette com'erano. Le scritture hanno come
 * precondizione l'ora di ultimo aggiornamento letta: un documento modificato nel frattempo viene saltato.
 * Per una copia completa in più: gcloud firestore export gs://<bucket>/backup-sentences --collection-ids=sentences
 *
 * In console stampa solo conteggi. Il file di backup contiene i testi originali, con i nomi: tenerlo
 * fuori dal repo e cancellarlo quando il risultato è verificato.
 */
import { createRequire } from "node:module";
import { appendFileSync, closeSync, openSync, readFileSync } from "node:fs";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getFirestore, FieldPath } from "firebase-admin/firestore";

const require = createRequire(import.meta.url);
const { ANONYMIZED_SENTENCE_FIELDS, anonymizeSentenceFields } = require("../functions/lib/privacy/sentenceAnonymization.js");

const COLLECTION = "sentences";
const PAGE_SIZE = 500;

const args = process.argv.slice(2);
const argValue = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const projectId = argValue("--project");
const apply = args.includes("--apply");
const backupPath = argValue("--backup");
const restorePath = argValue("--restore");
const limit = args.includes("--limit") ? Number(argValue("--limit")) : Infinity;

if (!projectId) {
  console.error("Indica il progetto: --project jurio-it-dev | jurio-it");
  process.exit(1);
}
if (apply && !backupPath) {
  console.error("Con --apply serve --backup <file.jsonl>: i valori originali vanno salvati prima di scrivere");
  process.exit(1);
}
if (apply && restorePath) {
  console.error("--apply e --restore non vanno insieme");
  process.exit(1);
}
if (limit !== Infinity && (!Number.isInteger(limit) || limit <= 0)) {
  console.error("--limit deve essere un intero positivo");
  process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId });
const db = getFirestore();

async function restore() {
  const lines = readFileSync(restorePath, "utf8").split("\n").filter(Boolean);
  const writer = db.bulkWriter();
  let failed = 0;
  writer.onWriteError((error) => {
    failed++;
    console.error(`Ripristino non riuscito per un documento: ${error.code ?? error.message}`);
    return false;
  });
  for (const line of lines) {
    const { id, before } = JSON.parse(line);
    writer.update(db.collection(COLLECTION).doc(id), before);
  }
  await writer.close();
  console.log(`Ripristinati ${lines.length - failed} documenti su ${lines.length} (progetto ${projectId}).`);
}

async function backfill() {
  // "wx": non sovrascrive mai un backup esistente.
  if (apply) closeSync(openSync(backupPath, "wx", 0o600));

  const perField = Object.fromEntries(ANONYMIZED_SENTENCE_FIELDS.map((f) => [f, 0]));
  let scanned = 0;
  let toChange = 0;
  let written = 0;
  let skipped = 0;
  let cursor;

  const writer = apply ? db.bulkWriter() : null;
  writer?.onWriteError((error) => {
    // FAILED_PRECONDITION: il documento è cambiato dopo la lettura. Si salta, senza ritentare.
    skipped++;
    if (error.code !== 9) console.error(`Scrittura non riuscita per un documento: ${error.code ?? error.message}`);
    return false;
  });
  writer?.onWriteResult(() => {
    written++;
  });

  while (scanned < limit) {
    let query = db
      .collection(COLLECTION)
      .select(...ANONYMIZED_SENTENCE_FIELDS)
      .orderBy(FieldPath.documentId())
      .limit(Math.min(PAGE_SIZE, limit - scanned));
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    if (snap.empty) break;

    for (const doc of snap.docs) {
      scanned++;
      const data = doc.data();
      const changes = anonymizeSentenceFields(data);
      const fields = Object.keys(changes);
      if (fields.length === 0) continue;
      toChange++;
      fields.forEach((f) => perField[f]++);
      if (!writer) continue;
      const before = Object.fromEntries(fields.map((f) => [f, data[f]]));
      appendFileSync(backupPath, `${JSON.stringify({ id: doc.id, before })}\n`);
      writer.update(doc.ref, changes, { lastUpdateTime: doc.updateTime });
    }
    cursor = snap.docs[snap.docs.length - 1].id;
    process.stderr.write(`\rDocumenti letti: ${scanned}, da anonimizzare: ${toChange}`);
  }
  await writer?.close();
  process.stderr.write("\n");

  console.log(`\nProgetto ${projectId}, collezione ${COLLECTION}: ${scanned} documenti letti.`);
  console.log(`Documenti con almeno un campo da anonimizzare: ${toChange}`);
  console.table(Object.entries(perField).filter(([, n]) => n > 0).map(([campo, documenti]) => ({ campo, documenti })));
  if (apply) {
    console.log(`Aggiornati: ${written}. Saltati (modificati nel frattempo o errore): ${skipped}.`);
    console.log(`Valori originali in ${backupPath} (contiene i nomi: cancellalo dopo la verifica).`);
  } else {
    console.log("Solo conteggio: nessuna scrittura. Per applicare: --apply --backup <file.jsonl>");
  }
}

await (restorePath ? restore() : backfill());
