/**
 * Conservazione delle email inviate: aggiunge `expireAt` ai documenti `mail` creati prima
 * che il codice lo scrivesse, così la policy TTL di Firestore li cancella come i nuovi.
 *
 * expireAt = data di creazione del documento + 90 giorni (come MAIL_RETENTION_DAYS nelle functions).
 * I documenti più vecchi di 90 giorni ricevono una data già passata: Firestore li elimina
 * di norma entro 24 ore dall'attivazione della policy TTL.
 *
 * Uso (credenziali: gcloud auth application-default login):
 *   node scripts/mail-retention-backfill.mjs --project jurio-it-dev           # solo conteggio
 *   node scripts/mail-retention-backfill.mjs --project jurio-it-dev --apply   # scrive expireAt
 *
 * Non legge né stampa il contenuto delle email: solo id, date di creazione e conteggi.
 */
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getFirestore, FieldPath, Timestamp } from "firebase-admin/firestore";

const RETENTION_DAYS = 90;
const PAGE_SIZE = 400;
const DAY_MS = 24 * 60 * 60 * 1000;

const args = process.argv.slice(2);
const projectIndex = args.indexOf("--project");
const projectId = projectIndex >= 0 ? args[projectIndex + 1] : undefined;
const apply = args.includes("--apply");

if (!projectId) {
  console.error("Indica il progetto: --project jurio-it-dev | jurio-it");
  process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId });
const db = getFirestore();
const nowMs = Date.now();

let scanned = 0;
let missing = 0;
let alreadyExpired = 0;
let written = 0;
let last = null;

for (;;) {
  let query = db.collection("mail").orderBy(FieldPath.documentId()).select("expireAt").limit(PAGE_SIZE);
  if (last) query = query.startAfter(last);
  const page = await query.get();
  if (page.empty) break;

  const batch = db.batch();
  let pending = 0;
  for (const doc of page.docs) {
    scanned++;
    if (doc.get("expireAt")) continue;
    missing++;
    const expireMs = doc.createTime.toMillis() + RETENTION_DAYS * DAY_MS;
    if (expireMs <= nowMs) alreadyExpired++;
    if (apply) {
      batch.update(doc.ref, { expireAt: Timestamp.fromMillis(expireMs) });
      pending++;
    }
  }
  if (pending > 0) {
    await batch.commit();
    written += pending;
  }
  last = page.docs[page.docs.length - 1];
  if (page.size < PAGE_SIZE) break;
}

console.log(JSON.stringify({
  project: projectId,
  mode: apply ? "apply" : "dry-run",
  documenti_letti: scanned,
  senza_expireAt: missing,
  di_cui_oltre_90_giorni: alreadyExpired,
  aggiornati: written,
}, null, 2));
