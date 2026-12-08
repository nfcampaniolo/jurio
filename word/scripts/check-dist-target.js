/**
 * Predeploy dell'hosting "word" (firebase.json): blocca la pubblicazione se word/dist è stato compilato
 * per un ambiente diverso dal progetto Firebase di destinazione.
 *
 * Firebase pubblica la cartella così com'è, senza ricompilarla: dopo `npm run deploy:dev` in word/dist resta
 * la build di staging, e un `firebase deploy` generico la caricava su word.jurio.it (successo l'8/12/2026).
 * L'ambiente si riconosce dall'Id del manifest compilato, che è diverso per ogni ambiente.
 *
 * Il CLI di Firebase passa il progetto di destinazione nella variabile GCLOUD_PROJECT.
 */
const { readFileSync, existsSync } = require("node:fs");
const { resolve } = require("node:path");
const { TARGETS } = require("../build-targets");

/** Restituisce il messaggio d'errore, oppure null se la build può essere pubblicata nel progetto. */
function verificaDist(manifestXml, progetto) {
  if (!progetto) return "Progetto Firebase di destinazione sconosciuto (GCLOUD_PROJECT non impostata).";
  if (manifestXml === null) return "word/dist/manifest.xml non esiste: compila l'add-in prima del deploy.";

  const id = (manifestXml.match(/<Id>([^<]+)<\/Id>/) || [])[1];
  const trovato = Object.entries(TARGETS).find(([, t]) => t.manifestId === id);
  if (!trovato) return `L'Id del manifest in word/dist (${id || "assente"}) non corrisponde a nessun ambiente.`;

  const [nome, target] = trovato;
  const atteso = Object.entries(TARGETS).find(([, t]) => t.firebaseProject === progetto);
  if (target.firebaseProject !== progetto) {
    const comando = atteso
      ? atteso[0] === "production"
        ? "cd word && npm run deploy:prod"
        : "cd word && npm run deploy:dev"
      : "cd word && npm run deploy:prod (o deploy:dev)";
    return (
      `word/dist contiene la build "${nome}" ma il deploy è verso ${progetto}` +
      (atteso ? ` (ambiente "${atteso[0]}")` : "") +
      `. Pubblica l'add-in con: ${comando}`
    );
  }
  return null;
}

if (require.main === module) {
  const manifest = resolve(__dirname, "../dist/manifest.xml");
  const errore = verificaDist(
    existsSync(manifest) ? readFileSync(manifest, "utf8") : null,
    process.env.GCLOUD_PROJECT
  );
  if (errore) {
    console.error(`\n[word] Deploy bloccato: ${errore}\n`);
    process.exit(1);
  }
  console.log(`[word] word/dist compilato per ${process.env.GCLOUD_PROJECT}: ok.`);
}

module.exports = { verificaDist };
