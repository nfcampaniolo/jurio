/**
 * Misura dell'anonimizzazione sui campi di testo della collezione `sentences` (SOLA LETTURA).
 *
 * La web app legge massima, fattispecie, fatti, ecc. direttamente da Firestore senza filtro:
 * l'unica protezione è l'istruzione "non citare i nomi delle parti" nel prompt di massimazione.
 * Lo script applica a ogni campo lo stesso anonimizzaTesto del server MCP e conta quanti testi
 * cambierebbero, per stimare quanti nomi sono sfuggiti al prompt e quanti falsi positivi
 * produrrebbe un recupero sui documenti esistenti. Non scrive nulla su Firestore.
 *
 * Uso (credenziali: gcloud auth application-default login):
 *   npm --prefix functions run build      # lo script usa functions/lib/mpc/anonimizza.js
 *   node scripts/anonymization-audit.mjs --project jurio-it                 # campione di 5.000 documenti
 *   node scripts/anonymization-audit.mjs --project jurio-it --limit 20000
 *   node scripts/anonymization-audit.mjs --project jurio-it --all           # intera collezione (~412k letture)
 *   opzionali: --examples 80 (documenti di esempio nel report), --out /percorso/report.md
 *
 * Gli ID sono UUID v4, quindi un tratto contiguo che parte da un ID casuale è un campione casuale.
 * In console stampa solo conteggi. Le parole mascherate e gli esempi (testi di sentenze, con
 * nomi) finiscono nel report locale, per default nella cartella temporanea di sistema: fuori dal repo.
 */
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getFirestore, FieldPath } from "firebase-admin/firestore";

const require = createRequire(import.meta.url);
const { anonimizzaTesto, OMISSIS } = require("../functions/lib/mpc/anonimizza.js");

/** Stessi campi anonimizzati al salvataggio (functions/src/privacy/sentenceAnonymization.ts). */
const { ANONYMIZED_SENTENCE_FIELDS } = require("../functions/lib/privacy/sentenceAnonymization.js");
const TEXT_FIELDS = [...ANONYMIZED_SENTENCE_FIELDS];
const PAGE_SIZE = 500;
const CONTEXT_CHARS = 50;

const args = process.argv.slice(2);
const argValue = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const projectId = argValue("--project");
const all = args.includes("--all");
const limit = all ? Infinity : Number(argValue("--limit") ?? 5000);
const maxExamples = Number(argValue("--examples") ?? 80);
const outPath = argValue("--out") ?? join(tmpdir(), `anonimizzazione-misura-${new Date().toISOString().slice(0, 10)}.md`);

if (!projectId) {
  console.error("Indica il progetto: --project jurio-it-dev | jurio-it");
  process.exit(1);
}
if (!all && (!Number.isInteger(limit) || limit <= 0)) {
  console.error("--limit deve essere un intero positivo");
  process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId });
const db = getFirestore();

/** Stringhe contenute in un campo: stringa, array di stringhe o oggetto (es. summary strutturato). */
function collectStrings(value, depth = 0) {
  if (typeof value === "string") return value.trim() ? [value] : [];
  if (depth > 3 || value === null || typeof value !== "object") return [];
  const items = Array.isArray(value) ? value : Object.values(value);
  return items.flatMap((item) => collectStrings(item, depth + 1));
}

/**
 * Tratti del testo originale sostituiti da [omissis]. Le parti non mascherate restano identiche,
 * quindi si riallineano i segmenti dell'output sul testo originale. Ritorna null se il testo
 * conteneva già "[omissis]" (allineamento ambiguo).
 */
function maskedSpans(original, masked) {
  if (original.includes(OMISSIS)) return null;
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const segments = masked.split(OMISSIS);
  // Ancorata a inizio e fine: un segmento corto ("." o ", ") non si aggancia dentro un tratto mascherato.
  let pattern = `^${escape(segments[0])}`;
  for (let i = 1; i < segments.length; i++) {
    // Due [omissis] attaccati: un solo tratto mascherato.
    if (segments[i] === "" && i < segments.length - 1) continue;
    pattern += `([\\s\\S]+?)${escape(segments[i])}`;
  }
  const match = new RegExp(`${pattern}$`, "d").exec(original);
  if (!match) return null;
  return match.indices.slice(1).map(([start, end]) => ({ start, end }));
}

const words = (span) => span.match(/[\p{L}'’]{2,}/gu) ?? [];

/**
 * Tratto mascherato che con ogni probabilità è il nome di una legge o di un precedente, non di una parte:
 * "legge [Pinto]", "riforma [Cartabia]", "sentenza [Mannino]", "[De Tommaso] c. Italia", "n. 12232/2012, [Di Giacomo], Rv.".
 */
const CITATION_BEFORE = /(?:\b(?:legge|l\.|decreto|d\.l\.|d\.lgs\.|riforma|lodo|codice|sentenza|sent\.|criteri|ex|Sez\. U\.?,?)\s*|\bn\. \d+\/\d{2,4},\s*)$/iu;
const CITATION_AFTER = /^(?:\s+c\.\s+\p{Lu}|,\s*Rv\.)/u;
const isCitationSpan = (text, start, end) =>
  CITATION_BEFORE.test(text.slice(Math.max(0, start - 30), start)) || CITATION_AFTER.test(text.slice(end, end + 12));

const fieldStats = Object.fromEntries(TEXT_FIELDS.map((f) => [f, { present: 0, changed: 0, spans: 0, citations: 0 }]));
const organoStats = new Map();
/** parola mascherata (minuscola) → { count, docs:Set } */
const wordStats = new Map();
const examples = [];
const citationExamples = [];
let scanned = 0;
let changedDocs = 0;
let unaligned = 0;

function inspect(doc) {
  const data = doc.data();
  let docChanged = false;
  const docExamples = [];

  for (const field of TEXT_FIELDS) {
    const texts = collectStrings(data[field]);
    if (texts.length === 0) continue;
    const stats = fieldStats[field];
    stats.present++;
    let fieldChanged = false;

    for (const text of texts) {
      const masked = anonimizzaTesto(text);
      if (masked === text) continue;
      fieldChanged = true;
      const spans = maskedSpans(text, masked);
      if (!spans) {
        unaligned++;
        continue;
      }
      stats.spans += spans.length;
      for (const { start, end } of spans) {
        const span = text.slice(start, end);
        if (isCitationSpan(text, start, end)) {
          stats.citations++;
          if (citationExamples.length < maxExamples) {
            const before = text.slice(Math.max(0, start - CONTEXT_CHARS), start).replace(/\s+/g, " ");
            const after = text.slice(end, end + CONTEXT_CHARS).replace(/\s+/g, " ");
            citationExamples.push(`- \`${field}\` (${doc.id}): …${before}⟦${span.replace(/\s+/g, " ")}⟧${after}…`);
          }
        }
        for (const w of words(span)) {
          const key = w.toLowerCase();
          const entry = wordStats.get(key) ?? { count: 0, docs: new Set() };
          entry.count++;
          entry.docs.add(doc.id);
          wordStats.set(key, entry);
        }
        if (docExamples.length < 6) {
          const before = text.slice(Math.max(0, start - CONTEXT_CHARS), start).replace(/\s+/g, " ");
          const after = text.slice(end, end + CONTEXT_CHARS).replace(/\s+/g, " ");
          docExamples.push(`- \`${field}\`: …${before}⟦${span.replace(/\s+/g, " ")}⟧${after}…`);
        }
      }
    }
    if (fieldChanged) {
      stats.changed++;
      docChanged = true;
    }
  }

  const organo = (typeof data.organo_giudicante === "string" && data.organo_giudicante.trim()) || "(non indicato)";
  const o = organoStats.get(organo) ?? { docs: 0, changed: 0 };
  o.docs++;
  if (docChanged) o.changed++;
  organoStats.set(organo, o);

  if (docChanged) {
    changedDocs++;
    if (examples.length < maxExamples) examples.push(`### ${doc.id} (${organo})\n${docExamples.join("\n")}`);
  }
}

async function scan(startAfterId, stopBeforeId) {
  let cursor = startAfterId;
  while (scanned < limit) {
    let query = db
      .collection("sentences")
      .select(...TEXT_FIELDS, "organo_giudicante")
      .orderBy(FieldPath.documentId())
      .limit(Math.min(PAGE_SIZE, limit - scanned));
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    if (snap.empty) return;
    for (const doc of snap.docs) {
      if (stopBeforeId && doc.id >= stopBeforeId) return;
      inspect(doc);
      scanned++;
    }
    cursor = snap.docs[snap.docs.length - 1].id;
    process.stderr.write(`\rDocumenti letti: ${scanned}`);
  }
}

const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(1)}%` : "-");

const randomStart = all ? undefined : randomUUID();
await scan(randomStart);
// Se il campione arriva in fondo alla collezione, riparte dall'inizio fino al punto di partenza.
if (randomStart && scanned < limit) await scan(undefined, randomStart);
process.stderr.write("\n");

const fieldRows = TEXT_FIELDS.filter((f) => fieldStats[f].present > 0).map((f) => {
  const s = fieldStats[f];
  return { campo: f, presenti: s.present, cambiati: s.changed, "% cambiati": pct(s.changed, s.present), "tratti mascherati": s.spans, "di cui citazioni": s.citations };
});
const organoRows = [...organoStats.entries()]
  .sort((a, b) => b[1].docs - a[1].docs)
  .slice(0, 15)
  .map(([organo, s]) => ({ organo, documenti: s.docs, cambiati: s.changed, "% cambiati": pct(s.changed, s.docs) }));

console.log(`\nProgetto ${projectId}: ${scanned} documenti letti${all ? " (intera collezione)" : " (campione casuale)"}`);
console.log(`Documenti con almeno un campo che cambierebbe: ${changedDocs} (${pct(changedDocs, scanned)})`);
if (unaligned) console.log(`Testi cambiati ma non riallineati (contenevano già [omissis]): ${unaligned}`);
console.log("\nPer campo:");
console.table(fieldRows);
console.log("Per organo giudicante (primi 15):");
console.table(organoRows);

const topWords = [...wordStats.entries()].sort((a, b) => b[1].docs.size - a[1].docs.size).slice(0, 150);
const report = [
  `# Misura anonimizzazione: ${projectId}, ${new Date().toISOString()}`,
  "",
  `Documenti letti: ${scanned}. Con almeno un campo che cambierebbe: ${changedDocs} (${pct(changedDocs, scanned)}).`,
  "",
  "## Nomi di leggi o di precedenti mascherati (falsi positivi probabili)",
  "",
  "Tratti preceduti da legge/decreto/riforma/lodo/codice/sentenza/Sez. U o seguiti da \"c. Italia\" / \", Rv.\".",
  "",
  ...(citationExamples.length ? citationExamples : ["Nessuno."]),
  "",
  "## Parole mascherate più frequenti",
  "",
  "Ordinate per numero di documenti distinti. Una parola mascherata in molti documenti diversi è quasi",
  "sempre un falso positivo (parola comune, istituzione, luogo); i nomi delle parti compaiono in pochi documenti.",
  "",
  "| parola | documenti | occorrenze |",
  "|---|---:|---:|",
  ...topWords.map(([w, s]) => `| ${w} | ${s.docs.size} | ${s.count} |`),
  "",
  `## Esempi (primi ${examples.length} documenti cambiati, ⟦…⟧ = tratto che verrebbe mascherato)`,
  "",
  ...examples,
  "",
].join("\n");
writeFileSync(outPath, report, { mode: 0o600 });
console.log(`Report con parole mascherate ed esempi (contiene testi delle sentenze, non condividerlo): ${outPath}`);
