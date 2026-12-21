#!/usr/bin/env node
/**
 * Controllo una tantum degli ECLI su tutta la collezione "sentences".
 *
 * La manutenzione admin elabora un giorno di caricamento alla volta: questo script applica la stessa regola
 * (ecliCorrection in src/admin/_utils.ts) a tutto l'archivio. Di default legge e basta; scrive solo con --apply.
 *
 * Uso (dalla cartella functions, dopo `npm run build`):
 *   node scripts/ecli-audit.cjs --project=jurio-it-dev [--out=/percorso/report.csv]
 *   node scripts/ecli-audit.cjs --project=jurio-it --apply [--anche-mancanti]
 *
 *   --project         progetto Firebase (obbligatorio, nessun default per non toccare prod per sbaglio)
 *   --apply           scrive le correzioni; senza, mostra solo il report
 *   --anche-mancanti  compila anche gli ECLI assenti (come fa la manutenzione giornaliera); di default
 *                     si correggono solo quelli presenti e incoerenti
 *   --out             salva il dettaglio in CSV (id documento, ECLI, motivo): niente dati personali
 *
 * Credenziali: Application Default Credentials (`gcloud auth application-default login`).
 */
"use strict";

const { writeFileSync } = require("node:fs");
const { initializeApp, applicationDefault } = require("firebase-admin/app");
const { getFirestore, FieldPath } = require("firebase-admin/firestore");
const { ecliCorrection, sentenceIdentity } = require("../lib/admin/_utils.js");

const PAGE_SIZE = 1000;
const ESEMPI = 15;
const CAMPI = [
  "ecli", "organo_giudicante", "materia", "tipo_documento", "tipo_ordinanza", "tipo_decreto",
  "data_sentenza", "numero_sentenza",
];

function parseArgs(argv) {
  const args = { apply: false, ancheMancanti: false, project: "", out: "" };
  for (const arg of argv) {
    if (arg === "--apply") args.apply = true;
    else if (arg === "--anche-mancanti") args.ancheMancanti = true;
    else if (arg.startsWith("--project=")) args.project = arg.slice("--project=".length).trim();
    else if (arg.startsWith("--out=")) args.out = arg.slice("--out=".length).trim();
    else throw new Error(`Argomento non riconosciuto: ${arg}`);
  }
  if (!args.project) throw new Error("Indica il progetto: --project=jurio-it-dev oppure --project=jurio-it");
  return args;
}

const csvCell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  initializeApp({ credential: applicationDefault(), projectId: args.project });
  const db = getFirestore();

  console.log(`Progetto: ${args.project} — modalità: ${args.apply ? "SCRITTURA" : "solo controllo"}` +
    (args.ancheMancanti ? " (anche ECLI mancanti)" : ""));

  const correzioni = [];
  const perMotivo = new Map();
  /** ECLI finale → identità (organo + numero) → id dei documenti */
  const perEcli = new Map();
  let scansionati = 0;
  let last = null;

  while (true) {
    let query = db.collection("sentences").select(...CAMPI).orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (last) query = query.startAfter(last);
    const snap = await query.get();
    if (snap.empty) break;

    for (const doc of snap.docs) {
      const data = doc.data();
      const attuale = typeof data.ecli === "string" ? data.ecli.trim() : "";
      const correzione = ecliCorrection(data);
      const daApplicare = correzione && (correzione.motivo !== "mancante" || args.ancheMancanti);

      if (correzione) {
        perMotivo.set(correzione.motivo, (perMotivo.get(correzione.motivo) ?? 0) + 1);
        correzioni.push({ id: doc.id, attuale, nuovo: correzione.ecli, motivo: correzione.motivo, applicata: Boolean(daApplicare) });
      }

      const finale = daApplicare ? correzione.ecli : attuale;
      if (finale) {
        const identita = sentenceIdentity(data) || "(numero mancante)";
        if (!perEcli.has(finale)) perEcli.set(finale, new Map());
        const gruppi = perEcli.get(finale);
        if (!gruppi.has(identita)) gruppi.set(identita, []);
        gruppi.get(identita).push(doc.id);
      }
    }

    scansionati += snap.size;
    last = snap.docs[snap.docs.length - 1];
    process.stdout.write(`\rDocumenti letti: ${scansionati}`);
    if (snap.size < PAGE_SIZE) break;
  }
  process.stdout.write("\n");

  // ECLI che restano condivisi da provvedimenti diversi anche dopo le correzioni: vanno guardati a mano.
  const collisioni = [...perEcli.entries()].filter(([, gruppi]) => gruppi.size > 1);

  console.log("\nECLI da correggere per motivo:");
  if (perMotivo.size === 0) console.log("  nessuno");
  for (const [motivo, n] of perMotivo) {
    const nota = motivo === "mancante" && !args.ancheMancanti ? " (non applicati: usa --anche-mancanti)" : "";
    console.log(`  ${motivo}: ${n}${nota}`);
  }

  const incoerenti = correzioni.filter((c) => c.motivo !== "mancante");
  if (incoerenti.length > 0) {
    console.log(`\nEsempi di ECLI incoerenti (primi ${Math.min(ESEMPI, incoerenti.length)}):`);
    for (const c of incoerenti.slice(0, ESEMPI)) console.log(`  ${c.id}: ${c.attuale} → ${c.nuovo} (${c.motivo})`);
  }

  console.log(`\nECLI condivisi da provvedimenti diversi dopo le correzioni: ${collisioni.length}`);
  for (const [ecli, gruppi] of collisioni.slice(0, ESEMPI)) {
    const dettaglio = [...gruppi.entries()].map(([identita, ids]) => `${identita} [${ids.join(", ")}]`).join(" | ");
    console.log(`  ${ecli}: ${dettaglio}`);
  }

  if (args.out) {
    const righe = [["tipo", "id", "ecli_attuale", "ecli_nuovo", "motivo", "applicata"].map(csvCell).join(",")];
    for (const c of correzioni) {
      righe.push(["correzione", c.id, c.attuale, c.nuovo, c.motivo, c.applicata ? "si" : "no"].map(csvCell).join(","));
    }
    for (const [ecli, gruppi] of collisioni) {
      for (const [identita, ids] of gruppi) {
        for (const id of ids) righe.push(["collisione", id, ecli, "", identita, "no"].map(csvCell).join(","));
      }
    }
    writeFileSync(args.out, righe.join("\n") + "\n");
    console.log(`\nDettaglio salvato in ${args.out}`);
  }

  const daScrivere = correzioni.filter((c) => c.applicata);
  if (!args.apply) {
    console.log(`\nSolo controllo: ${daScrivere.length} documenti verrebbero aggiornati. Rilancia con --apply per scrivere.`);
    return;
  }

  let errori = 0;
  const writer = db.bulkWriter();
  writer.onWriteError((error) => {
    errori++;
    console.error(`Scrittura fallita su ${error.documentRef.path}: ${error.message}`);
    return false;
  });
  for (const c of daScrivere) void writer.update(db.collection("sentences").doc(c.id), { ecli: c.nuovo });
  await writer.close();
  console.log(`\nAggiornati ${daScrivere.length - errori} documenti su ${daScrivere.length}` + (errori ? ` (${errori} errori)` : "") + ".");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
