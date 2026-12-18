import type { MonthlyUsageReportData, RenewalStep } from "../_interfaces";
import {
  SITE_URL,
  button,
  callout,
  detailsTable,
  escapeHtml,
  featureList,
  link,
  paragraph,
  renderEmailLayout,
  sectionLabel,
  statHighlight,
  trackedUrl,
} from "../_layout";
import { formatTimeSaved } from "./time";
import { TERMS_VERSION } from "../../privacy/policyVersions";

const REPLY_INVITE = paragraph(
  "Hai dubbi o domande? Rispondi direttamente a questa email: ti risponde una persona del team.",
  "margin-top:16px; font-size:14px; color:#5f6672;",
);

/** Versione dei Termini richiamata nella conferma d'ordine: una sola fonte, privacy/policyVersions.ts. */
export { TERMS_VERSION };

const TERMS_URL = `${SITE_URL}/termini`;
const TERMS_LINK = link(TERMS_URL, "Termini e condizioni");
const WITHDRAWAL_LINK = link(`${TERMS_URL}#recesso`, "art. 4 dei Termini");
const WITHDRAWAL_FORM_LINK = link(`${TERMS_URL}#modulo-recesso`, "modulo di recesso");
const CONTACT_LINK = link("mailto:contatti@jurio.it", "contatti@jurio.it");

/** Conferma d'ordine: Termini accettati e recesso del consumatore (art. 51, comma 7, Codice del consumo). */
const PURCHASE_TERMS_SECTION = [
  sectionLabel("Condizioni e recesso"),
  paragraph(`L'acquisto è regolato dai ${TERMS_LINK} (versione ${TERMS_VERSION}).`),
  paragraph(
    "Se hai acquistato come consumatore, cioè per scopi estranei alla tua attività professionale, " +
      `puoi recedere entro 14 giorni dalla data di acquisto scrivendo a ${CONTACT_LINK}, anche con il ${WITHDRAWAL_FORM_LINK}. ` +
      `Condizioni e rimborso sono all'${WITHDRAWAL_LINK}.`,
  ),
].join("\n");

const MCP_ACCESS_NOTE = "La ricerca sulla piattaforma e il connettore Jurio in Claude, ChatGPT e Mistral Vibe smettono di rispondere finché non attivi un piano.";

export interface DowngradeEmailOptions {
  /** "trial" per la fine del periodo di prova, "plan" per un piano acquistato. */
  kind: "trial" | "plan";
  /** Nome commerciale del piano scaduto (solo per kind "plan"). */
  planName?: string;
}

export const generateDowngradeEmail = (nome: string, { kind, planName }: DowngradeEmailOptions = { kind: "plan" }) => {
  if (kind === "trial") {
    return renderEmailLayout({
      title: "Prova terminata | Jurio",
      preheader: "Il periodo di prova è terminato. I tuoi dati restano nel tuo account: puoi riattivare l'accesso quando vuoi.",
      eyebrow: "Periodo di prova",
      heading: "La tua prova di Jurio è terminata",
      body: `
        ${paragraph(`Ciao ${escapeHtml(nome)},`)}
        ${paragraph("i 7 giorni di prova sono terminati e l'accesso alle funzionalità è stato sospeso. La prova non si trasforma in abbonamento: non è previsto alcun addebito.")}
        ${featureList([
          { title: "Cosa resta", text: "I tuoi dati, i fascicoli e lo storico restano nel tuo account." },
          { title: "Cosa si ferma", text: MCP_ACCESS_NOTE },
          { title: "Per continuare", text: "Il piano Essential include la ricerca giurisprudenziale e l'integrazione MCP. Dopo l'acquisto il connettore già configurato nel tuo assistente AI torna attivo." },
        ])}
        ${button(trackedUrl("/profilo/piani", "trial_ended"), "Scegli il piano")}
        ${REPLY_INVITE}
      `,
      footerNote: `Ricevi questa email perché hai attivato il periodo di prova di Jurio. Puoi gestire le comunicazioni dalle ${link(`${SITE_URL}/profilo/modifica`, "preferenze email")}.`,
    });
  }

  const planLabelHtml = planName ? ` <strong>${escapeHtml(planName)}</strong>` : "";
  return renderEmailLayout({
    title: "Piano scaduto | Jurio",
    preheader: "Il tuo piano Jurio è scaduto. I tuoi dati restano nel tuo account: puoi riattivare l'accesso in qualsiasi momento.",
    eyebrow: "Stato dell'abbonamento",
    heading: "Il tuo piano è scaduto",
    body: `
      ${paragraph(`Ciao ${escapeHtml(nome)},`)}
      ${paragraph(`il tuo piano${planLabelHtml} è giunto a scadenza. I piani Jurio non si rinnovano automaticamente, quindi l'accesso alle funzionalità è stato sospeso.`)}
      ${featureList([
        { title: "Cosa resta", text: "I tuoi dati, i fascicoli e lo storico restano nel tuo account." },
        { title: "Cosa si ferma", text: MCP_ACCESS_NOTE },
        { title: "Per riattivare", text: "Acquista un nuovo periodo dalla pagina dei piani: l'accesso, compreso il connettore MCP, torna attivo subito." },
      ])}
      ${button(trackedUrl("/profilo/piani", "plan_expired"), "Riattiva il piano")}
      ${REPLY_INVITE}
    `,
    footerNote: `Ricevi questa email perché sei titolare di un account Jurio. Puoi verificare lo stato del piano dal tuo ${link(`${SITE_URL}/profilo/piani`, "profilo")}.`,
  });
};

export interface RenewalReminderEmailData {
  nome: string;
  step: RenewalStep;
  planName: string;
  /** Data di scadenza già formattata, es. "19 ottobre 2026". */
  expireLabel: string;
  /** Giorni alla scadenza (solo per gli avvisi prima della scadenza). */
  daysLeft: number;
  mcpCalls30d: number;
}

const giorni = (n: number) => (n === 1 ? "1 giorno" : `${n} giorni`);

const mcpUsageBlock = (calls: number, caption: string) =>
  calls > 0 ? statHighlight(String(calls), caption) : "";

/** Oggetto dell'avviso di rinnovo, coerente con il contenuto. */
export const renewalReminderSubject = ({ step, expireLabel, daysLeft }: Pick<RenewalReminderEmailData, "step" | "expireLabel" | "daysLeft">): string => {
  if (step === "after_7") return "Il tuo accesso a Jurio è sospeso: puoi riattivarlo quando vuoi";
  if (step === "before_3") return daysLeft <= 1 ? "Il tuo piano Jurio scade domani" : `Il tuo piano Jurio scade tra ${giorni(daysLeft)}`;
  return `Il tuo piano Jurio scade il ${expireLabel}`;
};

export const generateRenewalReminderEmail = (data: RenewalReminderEmailData) => {
  const nome = escapeHtml(data.nome);
  const plan = escapeHtml(data.planName);
  const scadenza = escapeHtml(data.expireLabel);
  const footerNote = `Ricevi questo promemoria perché hai acquistato un piano Jurio. Puoi disattivare queste comunicazioni dalle ${link(`${SITE_URL}/profilo/modifica`, "preferenze email")}.`;

  if (data.step === "after_7") {
    return renderEmailLayout({
      title: "Accesso sospeso | Jurio",
      preheader: "I tuoi dati sono ancora nel tuo account. Con un nuovo piano l'accesso torna attivo subito.",
      eyebrow: "Promemoria",
      heading: "Il tuo accesso a Jurio è sospeso",
      body: `
        ${paragraph(`Ciao ${nome},`)}
        ${paragraph(`il tuo piano <strong>${plan}</strong> è scaduto il <strong>${scadenza}</strong>. I tuoi dati e i fascicoli sono ancora nel tuo account e puoi riattivare l'accesso in qualsiasi momento.`)}
        ${mcpUsageBlock(data.mcpCalls30d, "richieste a Jurio dal tuo assistente AI negli ultimi 30 giorni")}
        ${paragraph("Con un nuovo piano la ricerca giurisprudenziale e il connettore MCP in Claude, ChatGPT e Mistral Vibe tornano attivi subito, senza nuove configurazioni.")}
        ${button(trackedUrl("/profilo/piani", "renew_after_7"), "Riattiva il piano")}
        ${paragraph("Se Jurio non ti è stato utile come speravi, rispondi a questa email e dicci cosa è mancato: leggiamo ogni risposta.", "margin-top:16px; font-size:14px; color:#5f6672;")}
      `,
      footerNote: `È l'ultimo promemoria su questo piano. ${footerNote}`,
      showPreferences: true,
    });
  }

  const urgent = data.step === "before_3";
  return renderEmailLayout({
    title: "Rinnovo del piano | Jurio",
    preheader: `Il tuo piano ${data.planName} scade il ${data.expireLabel}. Rinnova ora senza perdere i giorni residui.`,
    eyebrow: "Promemoria di rinnovo",
    heading: urgent && data.daysLeft <= 1 ? "Il tuo piano scade domani" : `Il tuo piano scade tra ${giorni(data.daysLeft)}`,
    body: `
      ${paragraph(`Ciao ${nome},`)}
      ${paragraph(`ti ricordiamo che il tuo piano <strong>${plan}</strong> scade il <strong>${scadenza}</strong>. I piani Jurio non si rinnovano automaticamente: senza un nuovo acquisto, alla scadenza l'accesso verrà sospeso, compreso il connettore MCP nel tuo assistente AI.`)}
      ${mcpUsageBlock(data.mcpCalls30d, "richieste a Jurio dal tuo assistente AI negli ultimi 30 giorni")}
      ${callout("<strong>Puoi rinnovare già adesso senza perdere giorni.</strong> Se rinnovi lo stesso piano, il nuovo periodo si aggiunge alla scadenza attuale.", "accent")}
      ${button(trackedUrl("/profilo/piani", `renew_${data.step}`), "Rinnova il piano")}
      ${REPLY_INVITE}
    `,
    footerNote,
    showPreferences: true,
  });
};

export const generatePurchaseEmail = (
  nome: string,
  piano: string,
  prezzo: string,
  dataAcquisto: string,          // es. "2026-01-19 19:30"
  dataScadenza: string,          // es. "2027-01-19"
  ordineId: string,              // es. "JURIO-20260119-000123" o PayPal orderId
  transazioneId?: string,        // opzionale
  metodoPagamento?: string,      // es. "PayPal"
  linkRicevuta?: string,         // opzionale (URL)
  linkFattura?: string,          // opzionale (URL)
  giorniConvertiti?: { days: number; fromPlan: string } // giorni residui del piano precedente
) => {
  const rows: Array<[string, string]> = [
    ["Piano", escapeHtml(piano)],
    ["Importo", escapeHtml(prezzo)],
    ["Data di acquisto", escapeHtml(dataAcquisto)],
    ["Valido fino al", escapeHtml(dataScadenza)],
    ["Numero d'ordine", escapeHtml(ordineId)],
  ];
  if (transazioneId) rows.push(["ID transazione", escapeHtml(transazioneId)]);
  if (metodoPagamento) rows.push(["Metodo di pagamento", escapeHtml(metodoPagamento)]);
  if (linkRicevuta) rows.push(["Ricevuta", link(linkRicevuta, "Apri ricevuta")]);
  if (linkFattura) rows.push(["Fattura", link(linkFattura, "Apri fattura")]);

  return renderEmailLayout({
    title: "Acquisto completato | Jurio",
    preheader: `Il tuo piano ${piano} è attivo. Qui trovi il riepilogo dell'ordine.`,
    eyebrow: "Conferma d'ordine",
    heading: "Grazie, il tuo piano è attivo",
    body: `
      ${paragraph(`Ciao ${escapeHtml(nome)},`)}
      ${paragraph("ti confermiamo che il pagamento è andato a buon fine e che l'accesso al piano è già attivo sul tuo account.")}
      ${sectionLabel("Riepilogo dell'ordine")}
      ${detailsTable(rows)}
      ${giorniConvertiti ? paragraph(`Abbiamo aggiunto <strong>${giorniConvertiti.days === 1 ? "1 giorno" : `${giorniConvertiti.days} giorni`}</strong> al nuovo periodo: è il valore dei giorni che restavano sul tuo piano ${escapeHtml(giorniConvertiti.fromPlan)}. La data di scadenza qui sopra li comprende già.`) : ""}
      ${callout("Il piano è <strong>una tantum</strong>: non prevede rinnovi automatici né addebiti ricorrenti. Alla scadenza potrai scegliere liberamente se acquistare un nuovo periodo.", "accent")}
      ${PURCHASE_TERMS_SECTION}
      ${button(SITE_URL, "Accedi a Jurio")}
    `,
    footerNote: `Conserva questa email come conferma dell'acquisto. Puoi verificare in ogni momento stato e scadenza del piano dal tuo ${link(`${SITE_URL}/profilo/piani`, "profilo")}.`,
  });
};

export const generateMonthlyReportEmail = (data: MonthlyUsageReportData) => {
  const totalTimeSavedLabel = formatTimeSaved(data.totalTimeSavedMinutes);
  const mese = escapeHtml(data.mese);

  // Formula senza accordo di genere ("circa 1,4 ore" / "circa 45 minuti")
  const risparmio = (minutes: number, rispetto = "") =>
    `con un risparmio stimato di circa <strong>${formatTimeSaved(minutes)}</strong>${rispetto}.`;
  const conta = (count: number, singolare: string, plurale: string) =>
    `<strong>${count}</strong> ${count === 1 ? singolare : plurale}`;

  const attivita: Array<{ title: string; text: string }> = [];
  const mcp = data.mcp ?? { count: 0, timeSavedMinutes: 0 };
  const word = data.word ?? { count: 0, timeSavedMinutes: 0 };
  if (mcp.count > 0) {
    attivita.push({
      title: "Dal tuo assistente AI (MCP)",
      text: `${conta(mcp.count, "richiesta", "richieste")} a Jurio da Claude, ChatGPT o Mistral Vibe, ${risparmio(mcp.timeSavedMinutes)}`,
    });
  }
  if (word.count > 0) {
    attivita.push({
      title: "In Microsoft Word",
      text: `${conta(word.count, "operazione AI", "operazioni AI")} tra redazione, revisione, ricerca e domande sul documento, ${risparmio(word.timeSavedMinutes)}`,
    });
  }
  if (data.ricerca.count > 0) {
    attivita.push({
      title: mcp.count > 0 || word.count > 0 ? "Ricerca giurisprudenziale sul sito" : "Ricerca giurisprudenziale",
      text: `${conta(data.ricerca.count, "ricerca", "ricerche")}, ${risparmio(data.ricerca.timeSavedMinutes, " rispetto alla ricerca tradizionale")}`,
    });
  }
  if (data.analisi.count > 0) {
    attivita.push({
      title: "Analisi documentale",
      text: `${conta(data.analisi.count, "elaborazione", "elaborazioni")} tra analisi, reasoning e OCR, ${risparmio(data.analisi.timeSavedMinutes)}`,
    });
  }
  if (data.deepAnalysis.count > 0) {
    attivita.push({
      title: "Ricerca giurisprudenziale approfondita",
      text: `${conta(data.deepAnalysis.count, "indagine completata", "indagini completate")}, ${risparmio(data.deepAnalysis.timeSavedMinutes)}`,
    });
  }
  if (data.sintesi.count > 0) {
    attivita.push({
      title: "Sintesi e redazione",
      text: `${conta(data.sintesi.count, "sintesi generata", "sintesi generate")}, ${risparmio(data.sintesi.timeSavedMinutes, " sulla stesura manuale")}`,
    });
  }

  // MCP è il canale su cui puntiamo: a chi non l'ha usato nel mese lo si propone, con link tracciato
  const bloccoMcp = mcp.count === 0
    ? callout(`<strong>Usa Jurio dentro il tuo assistente AI.</strong> Collega Jurio a Claude, ChatGPT o Mistral Vibe e cerca la giurisprudenza direttamente in chat: ${link(trackedUrl("/mcp-ai", "monthly_report"), "ecco come")}.`, "neutral")
    : "";

  const bloccoPrompting = data.haFattoPrompting
    ? callout("<strong>Consulente legale.</strong> Questo mese hai posto quesiti in forma libera (prompting libero). Se una risposta non ti ha convinto, scrivici: ogni segnalazione ci aiuta a migliorare la qualità dell'assistente.", "accent")
    : "";

  return renderEmailLayout({
    title: "Il tuo mese su Jurio",
    preheader: `Resoconto di ${data.mese}: ${totalTimeSavedLabel} di lavoro risparmiato con Jurio.`,
    eyebrow: `Resoconto di ${mese}`,
    heading: "Il tuo mese su Jurio",
    body: `
      ${paragraph(`Ecco il riepilogo della tua attività di <strong>${mese}</strong>. Affidando a Jurio le attività di ricerca e analisi, hai recuperato tempo per il lavoro a maggior valore.`)}
      ${statHighlight(totalTimeSavedLabel, "di lavoro risparmiato, secondo una stima indicativa")}
      ${attivita.length ? `${sectionLabel("Dettaglio delle attività")}${featureList(attivita)}` : ""}
      ${bloccoPrompting}
      ${bloccoMcp}
      ${button(`${SITE_URL}/profilo/utilizzi`, "Vedi il dettaglio degli utilizzi")}
    `,
    footerNote: "Le stime del tempo risparmiato sono indicative e calcolate sui tempi medi delle attività svolte manualmente.",
    showPreferences: true,
  });
};

export interface InternalPurchaseEmailData {
  customerEmail: string;
  uid: string;
  planId: string;
  amountLabel: string;
  provider: string;
  orderId: string;
  dataAcquisto: string;
  dataScadenza: string;
}

/** Notifica interna (contatti@jurio.it) per ogni nuovo acquisto. */
export const generateInternalPurchaseNotificationEmail = (data: InternalPurchaseEmailData) => {
  const rows: Array<[string, string]> = [
    ["Cliente", data.customerEmail || "Email non disponibile"],
    ["UID", data.uid],
    ["Piano", data.planId || "Non disponibile"],
    ["Importo", data.amountLabel],
    ["Provider", data.provider],
    ["ID ordine", data.orderId],
    ["Data acquisto", data.dataAcquisto || "Non disponibile"],
    ["Scadenza", data.dataScadenza || "Non disponibile"],
  ].map(([label, value]) => [escapeHtml(label), escapeHtml(value)]);

  return renderEmailLayout({
    title: "Nuovo acquisto | Jurio",
    preheader: `Nuovo acquisto: ${data.planId || "piano"} · ${data.amountLabel}`,
    eyebrow: "Notifica interna",
    heading: "Nuovo acquisto",
    body: detailsTable(rows),
    signature: false,
  });
};
