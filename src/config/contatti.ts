/**
 * Canali per parlare con una persona del team Jurio.
 * Gli stessi valori sono in public/contatto.js e word/src/site/index.html: se cambiano, aggiornarli anche lì.
 */
export const EMAIL_CONTATTI = "contatti@jurio.it";
/** ig.me apre direttamente la conversazione privata con l'account (app o web). */
export const INSTAGRAM_DIRECT = "https://ig.me/m/jurio.it";
/** LinkedIn non offre un link diretto ai messaggi di una pagina aziendale: si apre la pagina, con il pulsante "Messaggio". */
export const LINKEDIN_PAGINA = "https://www.linkedin.com/company/jurio-it/";

/** mailto verso il supporto con l'argomento nell'oggetto, così chi risponde sa già di cosa si tratta. */
export function mailtoContatti(argomento?: string) {
  const oggetto = argomento ? `Richiesta di contatto - ${argomento}` : "Richiesta di contatto";
  return `mailto:${EMAIL_CONTATTI}?subject=${encodeURIComponent(oggetto)}`;
}
