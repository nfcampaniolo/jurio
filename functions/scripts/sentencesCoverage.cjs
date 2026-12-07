/**
 * Copertura dei metadati delle sentenze (SOLA LETTURA: solo conteggi aggregati, nessuna scrittura).
 *
 * Serve a decidere se occorre recuperare dal testo la data dei provvedimenti già presenti:
 * nei report di novembre la data mancava in 124 fonti su 124, ma la ricerca semantica non la
 * restituiva affatto, quindi il dato in archivio va misurato prima di qualunque migrazione.
 *
 * Uso (credenziali: gcloud auth application-default login):
 *   node functions/scripts/sentencesCoverage.cjs jurio-it-dev
 *   node functions/scripts/sentencesCoverage.cjs jurio-it
 */
const admin = require("firebase-admin");

const projectId = process.argv[2];
if (!projectId) {
  console.error("Indicare il progetto: node functions/scripts/sentencesCoverage.cjs <projectId>");
  process.exit(1);
}

admin.initializeApp({ projectId });
const sentences = admin.firestore().collection("sentences");
const count = async (query) => (await query.count().get()).data().count;

async function main() {
  const total = await count(sentences);
  // Un documento senza il campo è escluso da un filtro di intervallo: il conteggio misura i valori presenti.
  const withDate = await count(sentences.where("dataSentenza", ">=", new Date("1900-01-01T00:00:00Z")));
  const withNumber = await count(sentences.where("numero_sentenza", ">", ""));
  const withArea = await count(sentences.where("area", ">", ""));
  const withUrl = await count(sentences.where("sourceUrl", ">", ""));
  const byCourt = {};
  for (const court of ["CORTE DI CASSAZIONE", "CONSIGLIO DI STATO", "CORTE COSTITUZIONALE"]) {
    byCourt[court] = await count(sentences.where("organo_giudicante", "==", court));
  }
  // Giurisprudenza di merito (task 7): il caricamento admin accetta anche tribunali e corti d'appello.
  const prefix = (value) => sentences.where("organo_giudicante", ">=", value).where("organo_giudicante", "<", `${value}\uf8ff`);
  for (const court of ["TRIBUNALE", "CORTE D'APPELLO", "CORTE DI APPELLO", "GIUDICE DI PACE"]) {
    byCourt[`${court}*`] = await count(prefix(court));
  }
  const pct = (n) => (total ? `${((n / total) * 100).toFixed(1)}%` : "-");
  console.table({
    totale: { documenti: total, quota: "100%" },
    con_data: { documenti: withDate, quota: pct(withDate) },
    con_numero: { documenti: withNumber, quota: pct(withNumber) },
    con_area: { documenti: withArea, quota: pct(withArea) },
    con_url: { documenti: withUrl, quota: pct(withUrl) },
    ...Object.fromEntries(Object.entries(byCourt).map(([k, v]) => [k, { documenti: v, quota: pct(v) }])),
  });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
