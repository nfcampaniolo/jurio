/**
 * Recupero degli embedding delle sentenze persi dal trigger `processSentenceEmbedding`.
 *
 * Dal deploy del 2026-11-27 (commit fa505b9, import dinamici) al fix di `_deps.ts` il trigger andava in crash al caricamento
 * ("The default Firebase app does not exist") prima di eseguire il codice: le sentenze
 * create in quel periodo non hanno né `embedding` né `isEmbeddingFinished` né
 * `isEmbeddingFailed`, e i trigger Firestore non ritentano da soli.
 *
 * Lo script scorre `sentences` leggendo solo i due flag, considera i documenti creati
 * dopo --since senza flag e, con --apply, calcola l'embedding come
 * functions/src/triggers/embedding.logic.ts (handleEmbeddingCreation): stessa scelta del
 * testo, stesso modello e dimensioni. Se cambi lì, allinea qui.
 *
 * Uso (credenziali: gcloud auth application-default login):
 *   node scripts/sentence-embedding-backfill.mjs --project jurio-it                       # solo conteggio
 *   OPENAI_API_KEY=... node scripts/sentence-embedding-backfill.mjs --project jurio-it --apply
 *   opzionale: --since 2026-11-27 (default, giorno del deploy che ha introdotto il bug)
 *
 * Stampa solo id, date e conteggi: nessun testo delle sentenze.
 */
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getFirestore, FieldPath, FieldValue, Timestamp } from "firebase-admin/firestore";

const SCAN_PAGE_SIZE = 1000;
const EMBED_BATCH_SIZE = 100;
const MODEL = "text-embedding-3-small";
const DIMENSIONS = 1536;
const TEXT_FIELDS = ["summary", "massima", "sintesi", "nucleo", "tipo_documento", "fattispecie_rilevante", "testo_integrale"];

const args = process.argv.slice(2);
const argValue = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const projectId = argValue("--project");
const since = new Date(`${argValue("--since") ?? "2026-11-27"}T00:00:00Z`);
const apply = args.includes("--apply");

if (!projectId) {
  console.error("Indica il progetto: --project jurio-it-dev | jurio-it");
  process.exit(1);
}
if (Number.isNaN(since.getTime())) {
  console.error("Data --since non valida (formato AAAA-MM-GG)");
  process.exit(1);
}
if (apply && !process.env.OPENAI_API_KEY) {
  console.error("Per --apply serve OPENAI_API_KEY nell'ambiente");
  process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId });
const db = getFirestore();
const sinceTs = Timestamp.fromDate(since);

/** Stessa scelta del testo di handleEmbeddingCreation. */
function pickText(data) {
  let text = data.summary || data.massima || data.sintesi;
  if (!text) {
    text = data.tipo_documento === "documento_giurisprudenza_generico"
      ? (data.nucleo || data.sintesi)
      : data.fattispecie_rilevante;
  }
  return typeof text === "string" && text.trim() !== "" ? text.trim() : null;
}

async function createEmbeddings(inputs) {
  const response = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({ model: MODEL, input: inputs, dimensions: DIMENSIONS }),
  });
  if (!response.ok) {
    throw new Error(`OpenAI embeddings: HTTP ${response.status}`);
  }
  const json = await response.json();
  return json.data.sort((a, b) => a.index - b.index).map((item) => item.embedding);
}

// 1. Scansione: solo i flag, niente vettori né testi.
const missingRefs = [];
const perDay = new Map();
let scanned = 0;
let last = null;

for (;;) {
  let query = db.collection("sentences")
    .orderBy(FieldPath.documentId())
    .select("isEmbeddingFinished", "isEmbeddingFailed")
    .limit(SCAN_PAGE_SIZE);
  if (last) query = query.startAfter(last);
  const page = await query.get();
  if (page.empty) break;

  for (const doc of page.docs) {
    scanned++;
    if (doc.createTime.toMillis() < sinceTs.toMillis()) continue;
    if (doc.get("isEmbeddingFinished") || doc.get("isEmbeddingFailed")) continue;
    missingRefs.push(doc.ref);
    const day = doc.createTime.toDate().toISOString().slice(0, 10);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }
  last = page.docs[page.docs.length - 1];
  process.stdout.write(`\rScansionati ${scanned} documenti, senza embedding ${missingRefs.length}`);
}

console.log(`\n\nSentenze create dal ${since.toISOString().slice(0, 10)} senza embedding: ${missingRefs.length}`);
for (const [day, count] of [...perDay.entries()].sort()) {
  console.log(`  ${day}  ${count}`);
}

if (!apply) {
  console.log("\nSolo conteggio. Rilancia con --apply (e OPENAI_API_KEY) per calcolare gli embedding.");
  process.exit(0);
}

// 2. Calcolo e scrittura, a blocchi.
let written = 0;
let withoutText = 0;
let failed = 0;

for (let i = 0; i < missingRefs.length; i += EMBED_BATCH_SIZE) {
  const refs = missingRefs.slice(i, i + EMBED_BATCH_SIZE);
  const snaps = await db.getAll(...refs, { fieldMask: TEXT_FIELDS });
  const batch = db.batch();
  const toEmbed = [];

  for (const snap of snaps) {
    if (!snap.exists) continue;
    const text = pickText(snap.data());
    if (!text) {
      batch.update(snap.ref, { isEmbeddingFinished: true });
      withoutText++;
      continue;
    }
    toEmbed.push({ snap, text });
  }

  try {
    if (toEmbed.length) {
      const vectors = await createEmbeddings(toEmbed.map((item) => item.text));
      toEmbed.forEach(({ snap }, index) => {
        batch.update(snap.ref, {
          isEmbeddingFinished: true,
          embedding: FieldValue.vector(vectors[index]),
          lastVectorizedAt: FieldValue.serverTimestamp(),
          ...(Array.isArray(snap.get("testo_integrale")) ? { testo_integrale: FieldValue.delete() } : {}),
        });
      });
    }
    await batch.commit();
    written += toEmbed.length;
  } catch (error) {
    failed += toEmbed.length;
    console.error(`\nBlocco ${i}-${i + refs.length} non scritto: ${error.message}`);
  }
  process.stdout.write(`\rEmbedding scritti ${written}/${missingRefs.length} (senza testo ${withoutText}, falliti ${failed})`);
}

console.log(`\n\nFatto. Embedding scritti: ${written}, senza testo: ${withoutText}, falliti: ${failed}.`);
if (failed) console.log("Rilancia lo stesso comando: riprende solo i documenti ancora senza flag.");
