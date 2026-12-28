/**
 * Titolo di un documento dell'utente mostrabile a un modello esterno.
 *
 * I nomi dei file contengono spesso il cliente in forme che i rilevatori di nomi non riconoscono
 * ("ricorso_cutrupi_def.pdf"). Qui si procede al contrario: restano solo le parole dell'elenco e i numeri brevi
 * (anni, versioni), tutto il resto diventa "[…]". Una parola mancante
 * nell'elenco rende il titolo meno chiaro, ma non espone un nome.
 */
const PAROLE_AMMESSE = new Set(
  (
    // Preposizioni, articoli, congiunzioni
    "a ad al allo alla ai agli alle da dal dallo dalla dai dagli dalle di del dello della dei degli delle in nel nello nella nei " +
    "nelle su sul sullo sulla sui sulle per con tra fra e ed o il lo la i gli le un uno una contro vs c n nr art ex " +
    // Atti e documenti
    "accertamento accordo allegato allegati appello appunti atto atti autorizzazione avviso bando bilancio bozza busta capitolato " +
    "cartella certificato chiamata circolare citazione comodato comparsa compravendita comunicazione conclusionale conclusioni " +
    "consulenza contestazione contratto controricorso convenzione copia costituzione ctu ctp decreto delega delibera denuncia " +
    "determina deposito diffida disciplinare dichiarazione documento documenti elenco esposto estratto fattura fatture foglio " +
    "generico giudiziario giurisprudenza incarico informativa ingiunzione ingiuntivo integrativa integrativo intimazione istanza " +
    "lettera licenziamento locazione mail mandato memoria memorie messa mora mutuo nota note notifica offerta opposizione ordinanza " +
    "parere parte patto pec perizia pignoramento precetto preliminare preventivo procura proposta protocollo provvedimento quesito " +
    "querela reclamo referto regolamento relazione relata replica repliche ricevuta richiesta ricorso rinuncia risposta risoluzione " +
    "ruolo scheda scrittura sentenza sfratto statuto testamento transazione udienza verbale visura " +
    // Materie e uffici
    "amministrativo amministrativa appalto assemblea assicurazione bancario cassazione cautelare civile condominio condominiale " +
    "consiglio corte crediti credito danni danno divorzio esecuzione fallimento famiglia fiscale giudice immobile immobiliare inps " +
    "inail lavoro merito pace penale privata privato privacy procedura pubblico responsabilita risarcimento separazione sinistro " +
    "societa societario stato stragiudiziale stradale successione tar tribunale tributario tributaria urgenza usucapione vendita " +
    // Stato del file
    "aggiornata aggiornato corretta corretto def definitiva definitivo finale firmata firmato nuova nuovo originale prima primo " +
    "revisione scansione seconda secondo terza terzo ultima ultimo ver versione"
  ).split(" ")
);

const OMESSO = "[…]";

export function mascheraTitolo(titolo: string): string {
  const senzaEstensione = titolo.replace(/\.[a-z0-9]{2,5}$/i, "");
  // Lettere e cifre attaccate sono una parola sola: un codice fiscale non va spezzato in pezzi ammessi.
  const parole = senzaEstensione.normalize("NFC").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const uscita: string[] = [];
  for (const parola of parole) {
    const chiave = parola.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    const ammessa = PAROLE_AMMESSE.has(chiave) || /^\d{1,4}$/.test(parola);
    if (ammessa) uscita.push(parola);
    else if (uscita[uscita.length - 1] !== OMESSO) uscita.push(OMESSO);
  }
  return uscita.join(" ") || OMESSO;
}
