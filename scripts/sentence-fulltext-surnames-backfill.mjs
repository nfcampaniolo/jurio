/**
 * Recupero una tantum: copre nei campi dei provvedimenti già salvati in `sentences` i cognomi delle parti
 * trovati nel testo integrale (intestazione del PDF: "proposto da PONTRELLI ARCANGELO" → "il Pontrelli" nella
 * massima), e salva il testo anonimizzato in `sentence_texts`, la cache usata da pagina web, chat e MCP.
 *
 * I nuovi provvedimenti lo fanno già da soli (reasoningAdmin e trigger processSentenceEmbedding). Usa le stesse
 * funzioni delle functions: support/maskedSentenceText.ts e privacy/sentenceAnonymization.ts.
 *
 * Uso (credenziali: gcloud auth application-default login):
 *   npm --prefix functions run build      # lo script usa functions/lib
 *   node scripts/sentence-fulltext-surnames-backfill.mjs --project jurio-it --limit 500        # solo conteggio
 *   node scripts/sentence-fulltext-surnames-backfill.mjs --project jurio-it --apply --backup ~/cognomi-backup.jsonl
 *   node scripts/sentence-fulltext-surnames-backfill.mjs --project jurio-it --restore ~/cognomi-backup.jsonl
 *   opzionali: --limit N (pochi documenti), --start-after <id> (ripresa), --concurrency N (PDF in parallelo, default 8)
 *
 * Senza --apply non scrive nulla, nemmeno la cache: legge i PDF e conta. Con --apply, prima di ogni scrittura salva
 * nel file di backup (JSONL, permessi 600, mai sovrascritto) i valori originali dei soli campi modificati:
 * --restore li rimette com'erano. Le scritture hanno come precondizione l'ora di ultimo aggiornamento letta: un
 * documento modificato nel frattempo viene saltato. La cache in `sentence_texts` è un dato derivato: il ripristino
 * non la tocca (si ricalcola da sola al cambio di SENTENCE_TEXT_FORMAT_VERSION).
 *
 * In console stampa solo conteggi e, ogni 500 documenti, l'ultimo id letto (per --start-after). Il file di backup
 * contiene i testi originali, con i nomi: tenerlo fuori dal repo e cancellarlo quando il risultato è verificato.
 */
import { createRequire } from "node:module";
import { appendFileSync, closeSync, openSync, readFileSync } from "node:fs";

// firebase-admin dalle dipendenze di functions: deve essere la stessa istanza usata da functions/lib.
const require = createRequire(new URL("../functions/package.json", import.meta.url));
const { initializeApp, applicationDefault } = require("firebase-admin/app");
const { FieldPath } = require("firebase-admin/firestore");
const { getDb } = require("../functions/lib/_deps.js");
const { getMaskedSentenceText } = require("../functions/lib/support/maskedSentenceText.js");
const {
  ANONYMIZED_SENTENCE_FIELDS,
  SENTENCE_FIELDS_TO_READ,
  anonymizeSentenceFields,
} = require("../functions/lib/privacy/sentenceAnonymization.js");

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
const startAfter = argValue("--start-after");
const limit = args.includes("--limit") ? Number(argValue("--limit")) : Infinity;
const concurrency = args.includes("--concurrency") ? Number(argValue("--concurrency")) : 8;

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
if (!projectId) fail("Indica il progetto: --project jurio-it-dev | jurio-it");
if (apply && !backupPath) fail("Con --apply serve --backup <file.jsonl>: i valori originali vanno salvati prima di scrivere");
if (apply && restorePath) fail("--apply e --restore non vanno insieme");
if (limit !== Infinity && (!Number.isInteger(limit) || limit <= 0)) fail("--limit deve essere un intero positivo");
if (!Number.isInteger(concurrency) || concurrency <= 0 || concurrency > 32) fail("--concurrency deve essere tra 1 e 32");

initializeApp({ credential: applicationDefault(), projectId, storageBucket: `${projectId}.firebasestorage.app` });
const db = getDb();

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

/** Esegue `task` su ogni elemento con al massimo `size` operazioni in corso. */
async function inPool(items, size, task) {
  let next = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await task(items[next++]);
  });
  await Promise.all(workers);
}

async function backfill() {
  // "wx": non sovrascrive mai un backup esistente.
  if (apply) closeSync(openSync(backupPath, "wx", 0o600));

  const perField = Object.fromEntries(ANONYMIZED_SENTENCE_FIELDS.map((f) => [f, 0]));
  const counts = { scanned: 0, toChange: 0, withSurnames: 0, noPdf: 0, tooLarge: 0, failed: 0, written: 0, skipped: 0 };
  let cursor = startAfter;

  const writer = apply ? db.bulkWriter() : null;
  writer?.onWriteError((error) => {
    // FAILED_PRECONDITION: il documento è cambiato dopo la lettura. Si salta, senza ritentare.
    counts.skipped++;
    if (error.code !== 9) console.error(`Scrittura non riuscita per un documento: ${error.code ?? error.message}`);
    return false;
  });
  writer?.onWriteResult(() => {
    counts.written++;
  });

  const processDoc = async (doc) => {
    let surnames;
    try {
      // Senza --apply nemmeno la cache: il conteggio non scrive nulla.
      surnames = (await getMaskedSentenceText(doc.id, { writeCache: apply })).partySurnames;
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code === "FILE_NOT_FOUND") counts.noPdf++;
      else if (code === "FILE_TOO_LARGE") counts.tooLarge++;
      else counts.failed++;
      return;
    }
    if (surnames.length > 0) counts.withSurnames++;
    const data = doc.data();
    // Solo ciò che i cognomi del testo integrale aggiungono: il resto lo copriva già il recupero precedente.
    const changes = anonymizeSentenceFields(data, surnames);
    const fields = Object.keys(changes);
    if (fields.length === 0) return;
    counts.toChange++;
    fields.forEach((f) => perField[f]++);
    if (!writer) return;
    const before = Object.fromEntries(fields.map((f) => [f, data[f]]));
    appendFileSync(backupPath, `${JSON.stringify({ id: doc.id, before })}\n`);
    writer.update(doc.ref, changes, { lastUpdateTime: doc.updateTime });
  };

  while (counts.scanned < limit) {
    let query = db
      .collection(COLLECTION)
      .select(...SENTENCE_FIELDS_TO_READ)
      .orderBy(FieldPath.documentId())
      .limit(Math.min(PAGE_SIZE, limit - counts.scanned));
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    if (snap.empty) break;

    counts.scanned += snap.size;
    await inPool(snap.docs, concurrency, processDoc);
    cursor = snap.docs[snap.docs.length - 1].id;
    process.stderr.write(
      `\rLetti: ${counts.scanned}, da aggiornare: ${counts.toChange}, senza PDF: ${counts.noPdf}, errori: ${counts.failed}, ultimo id: ${cursor}   `
    );
  }
  await writer?.close();
  process.stderr.write("\n");

  console.log(`\nProgetto ${projectId}, collezione ${COLLECTION}: ${counts.scanned} documenti letti.`);
  console.log(`Con cognomi delle parti nel testo integrale: ${counts.withSurnames}`);
  console.log(`Senza PDF: ${counts.noPdf}. PDF oltre 30MB: ${counts.tooLarge}. Errori di lettura: ${counts.failed}.`);
  console.log(`Documenti con almeno un campo da aggiornare: ${counts.toChange}`);
  console.table(Object.entries(perField).filter(([, n]) => n > 0).map(([campo, documenti]) => ({ campo, documenti })));
  if (apply) {
    console.log(`Aggiornati: ${counts.written}. Saltati (modificati nel frattempo o errore): ${counts.skipped}.`);
    console.log(`Valori originali in ${backupPath} (contiene i nomi: cancellalo dopo la verifica).`);
  } else {
    console.log("Solo conteggio: nessuna scrittura. Per applicare: --apply --backup <file.jsonl>");
  }
}

await (restorePath ? restore() : backfill());
