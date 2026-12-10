import {
  SITE_URL,
  button,
  callout,
  escapeHtml,
  featureList,
  link,
  paragraph,
  renderEmailLayout,
  statHighlight,
  trackedUrl,
} from "../_layout";
import { MCP_ENDPOINT } from "../comms/html";

/**
 * Email promozionali, solo a chi ha dato il consenso marketing (users.consents.marketing === true):
 *  - word_upsell:      Essential vicini al tetto di richieste AI mensili dell'add-in Word → Legal Integration
 *  - winback_customer: ex clienti, circa 45 giorni dopo la scadenza del piano pagato
 *  - winback_trial:    chi ha provato Jurio senza acquistare, circa 30 giorni dopo la fine della prova
 *
 * Ogni email ha il link di disiscrizione firmato (oltre agli header List-Unsubscribe) e invita a rispondere.
 */

const MUTED = "margin-top:16px; font-size:14px; color:#5f6672;";

export const marketingFooter = (unsubscribeUrl: string) =>
  `Ricevi questa email perché hai acconsentito a ricevere comunicazioni promozionali da Jurio. ` +
  `${link(unsubscribeUrl, "Disiscriviti con un clic")} oppure gestisci le comunicazioni dalle ` +
  `${link(`${SITE_URL}/profilo/modifica`, "preferenze email")}.`;

// ─────────────────────────────────────────────
// Word: Essential vicino al tetto mensile
// ─────────────────────────────────────────────

export interface WordUpsellEmailData {
  nome: string;
  /** Richieste AI dell'add-in usate nel mese. */
  used: number;
  /** Tetto mensile del piano (10 per Essential). */
  limit: number;
  unsubscribeUrl: string;
}

export const wordUpsellSubject = (used: number, limit: number) =>
  used >= limit
    ? "Hai usato tutte le richieste AI di Word di questo mese"
    : `Hai usato ${used} delle ${limit} richieste AI di Word di questo mese`;

export const generateWordUpsellEmail = ({ nome, used, limit, unsubscribeUrl }: WordUpsellEmailData) => {
  const reached = used >= limit;
  return renderEmailLayout({
    title: "Jurio in Word, senza tetto mensile",
    preheader: reached
      ? "Hai raggiunto il tetto mensile dell'add-in Word incluso in Essential: con Legal Integration non c'è."
      : `Hai usato ${used} richieste AI su ${limit} questo mese: con Legal Integration il tetto mensile non c'è.`,
    eyebrow: "Add-in per Microsoft Word",
    heading: reached ? "Hai raggiunto il tetto mensile di Word" : "Stai usando molto Jurio in Word",
    body: `
      ${paragraph(`Ciao ${escapeHtml(nome)},`)}
      ${paragraph(reached
        ? `questo mese hai usato tutte le ${limit} richieste AI dell'add-in Word incluse nel piano Essential. Si azzerano all'inizio del mese prossimo.`
        : `questo mese hai già usato ${used} delle ${limit} richieste AI dell'add-in Word incluse nel piano Essential.`)}
      ${statHighlight(`${Math.min(used, limit)} / ${limit}`, "richieste AI di Word usate questo mese")}
      ${paragraph("Se Word è dove scrivi atti e pareri, il piano <strong>Legal Integration</strong> toglie il tetto mensile e aggiunge gli strumenti pensati per la redazione:")}
      ${featureList([
        { title: "Add-in completo, senza tetto mensile", text: "Redazione con fonti, revisione con semaforo, riscrittura e domande sul documento aperto." },
        { title: "I tuoi documenti come fonte", text: "Carica atti e pareri: l'AI li analizza e li usa mentre scrivi in Word." },
        { title: "Dettatura in Word", text: "Detta il testo direttamente nel documento." },
      ])}
      ${paragraph("Restano incluse tutte le funzioni Essential, compreso il collegamento al tuo assistente AI tramite MCP.")}
      ${button(trackedUrl("/prezzi", "word_upsell"), "Scopri Legal Integration")}
      ${paragraph("I giorni che restano sul tuo piano Essential non si perdono: il loro valore diventa giorni in più di Legal Integration. Nella pagina dei piani vedi subito quanti.", MUTED)}
    `,
    footerNote: marketingFooter(unsubscribeUrl),
    showPreferences: true,
  });
};

// ─────────────────────────────────────────────
// Ex clienti
// ─────────────────────────────────────────────

export interface WinbackCustomerEmailData {
  nome: string;
  /** Nome commerciale del piano scaduto (es. "Essential annuale"). */
  planName: string;
  unsubscribeUrl: string;
}

export const WINBACK_CUSTOMER_SUBJECT = "Jurio ti aspetta: la giurisprudenza anche nel tuo assistente AI";

export const generateWinbackCustomerEmail = ({ nome, planName, unsubscribeUrl }: WinbackCustomerEmailData) =>
  renderEmailLayout({
    title: "Torna su Jurio",
    preheader: "Il tuo account è ancora lì: riattiva un piano quando vuoi e riprendi da dove avevi lasciato.",
    eyebrow: "Il tuo account Jurio",
    heading: "Riprendi da dove avevi lasciato",
    body: `
      ${paragraph(`Ciao ${escapeHtml(nome)},`)}
      ${paragraph(`il tuo piano ${escapeHtml(planName)} è scaduto da qualche settimana. Il tuo account è ancora attivo: quando riattivi un piano ritrovi ricerche, documenti e impostazioni.`)}
      ${paragraph("Nel frattempo Jurio lavora anche dentro gli strumenti che già usi:")}
      ${featureList([
        { title: "Nel tuo assistente AI", text: `Collega Jurio a Claude, ChatGPT o Mistral Vibe con l'indirizzo ${escapeHtml(MCP_ENDPOINT)}: chiedi un precedente e ricevi le sentenze pertinenti nella stessa chat, con le fonti.` },
        { title: "In Microsoft Word", text: "Redazione con fonti, revisione e riscrittura direttamente nel documento." },
      ])}
      ${button(trackedUrl("/prezzi", "winback_customer"), "Riattiva Jurio")}
      ${callout("Ci aiuti a migliorare? Rispondi a questa email con una riga: cosa ti è mancato o perché non hai rinnovato. Leggiamo ogni risposta.", "neutral")}
    `,
    footerNote: marketingFooter(unsubscribeUrl),
    showPreferences: true,
  });

// ─────────────────────────────────────────────
// Prove non convertite
// ─────────────────────────────────────────────

export interface WinbackTrialEmailData {
  nome: string;
  unsubscribeUrl: string;
}

export const WINBACK_TRIAL_SUBJECT = "Hai provato Jurio: l'hai già collegato al tuo assistente AI?";

export const generateWinbackTrialEmail = ({ nome, unsubscribeUrl }: WinbackTrialEmailData) =>
  renderEmailLayout({
    title: "Jurio nel tuo assistente AI",
    preheader: "La giurisprudenza di Jurio dentro Claude, ChatGPT o Mistral Vibe, con le fonti da verificare.",
    eyebrow: "Dopo la prova",
    heading: "Jurio rende di più dentro il tuo assistente AI",
    body: `
      ${paragraph(`Ciao ${escapeHtml(nome)},`)}
      ${paragraph("qualche settimana fa hai provato Jurio. Se usi già Claude, ChatGPT o Mistral Vibe, è lì che Jurio dà il meglio: chiedi un precedente mentre ragioni su un caso e ricevi le sentenze pertinenti nella stessa chat, con le fonti da verificare.")}
      ${callout("<strong>Un esempio:</strong> «Cerca su Jurio decisioni sul risarcimento del danno da perdita di chance e individua i principi di diritto rilevanti».", "accent")}
      ${button(trackedUrl("/mcp-ai", "winback_trial"), "Guarda come funziona")}
      ${paragraph(`Quando vuoi ripartire, scegli un piano dalla ${link(trackedUrl("/prezzi", "winback_trial"), "pagina dei prezzi")}: il tuo account è già pronto.`)}
      ${paragraph("Non ti ha convinto qualcosa? Rispondi a questa email: ci serve saperlo.", MUTED)}
    `,
    footerNote: marketingFooter(unsubscribeUrl),
    showPreferences: true,
  });
