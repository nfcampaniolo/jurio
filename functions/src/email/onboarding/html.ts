import {
  SITE_URL,
  button,
  callout,
  codeBox,
  escapeHtml,
  featureList,
  link,
  paragraph,
  renderEmailLayout,
  sectionLabel,
  statHighlight,
  trackedUrl,
} from "../_layout";
import { MCP_ENDPOINT, mcpSetupSteps } from "../comms/html";

/**
 * Email del percorso di prova centrato su MCP:
 *  - trial_connect: il giorno dopo la registrazione, se Jurio non è ancora collegato a un assistente AI
 *  - mcp_connected: al primo collegamento OAuth, con tre ricerche da provare
 *  - trial_ending:  due giorni prima della fine della prova
 */

const MUTED = "margin-top:16px; font-size:14px; color:#5f6672;";

const REPLY_HELP = paragraph(
  "Qualcosa non funziona nel collegamento? Rispondi a questa email indicando la piattaforma che usi: ti aiutiamo noi.",
  MUTED,
);

const preferencesFooter = (reason: string) =>
  `${reason} Puoi gestire le comunicazioni dalle ${link(`${SITE_URL}/profilo/modifica`, "preferenze email")}.`;

/** Nome leggibile del client MCP dichiarato in fase di registrazione OAuth. */
export function mcpClientLabel(client: string): string {
  const key = client.toLowerCase();
  if (key.includes("claude") || key.includes("anthropic")) return "Claude";
  if (key.includes("chatgpt") || key.includes("openai")) return "ChatGPT";
  if (key.includes("mistral") || key.includes("vibe") || key.includes("le_chat")) return "Mistral Vibe";
  if (key.includes("cursor")) return "Cursor";
  return "il tuo assistente AI";
}

const giorni = (n: number) => (n === 1 ? "1 giorno" : `${n} giorni`);

export const generateTrialConnectEmail = (nome: string) =>
  renderEmailLayout({
    title: "Collega Jurio al tuo assistente AI",
    preheader: "Due minuti per portare la giurisprudenza di Jurio dentro Claude, ChatGPT o Mistral Vibe.",
    eyebrow: "Periodo di prova",
    heading: "Hai già provato Jurio dentro il tuo assistente AI?",
    body: `
      ${paragraph(`Ciao ${escapeHtml(nome)},`)}
      ${paragraph("il tuo account non risulta ancora collegato a un assistente AI. È il modo in cui Jurio rende di più: chiedi un precedente mentre scrivi o ragioni su un caso e ricevi le sentenze pertinenti nella stessa chat, con le fonti da verificare.")}
      ${codeBox("Indirizzo del server MCP", MCP_ENDPOINT)}
      ${mcpSetupSteps("trial_connect")}
      ${callout("<strong>Prima ricerca da provare:</strong> «Cerca su Jurio decisioni sul risarcimento del danno da perdita di chance e individua i principi di diritto rilevanti».", "accent")}
      ${button(trackedUrl("/mcp-ai", "trial_connect"), "Apri la guida al collegamento")}
      ${REPLY_HELP}
    `,
    footerNote: preferencesFooter("Ricevi questa email perché hai attivato il periodo di prova di Jurio."),
    showPreferences: true,
  });

export interface McpConnectedEmailData {
  nome: string;
  clientLabel: string;
  /** Data di fine prova già formattata, se l'utente è in prova. */
  trialEndLabel: string | null;
}

export const generateMcpConnectedEmail = ({ nome, clientLabel, trialEndLabel }: McpConnectedEmailData) => {
  const client = escapeHtml(clientLabel);
  return renderEmailLayout({
    title: "Jurio è collegato",
    preheader: `Jurio è collegato a ${clientLabel}: ecco tre ricerche da provare subito.`,
    eyebrow: "Collegamento completato",
    heading: `Jurio è collegato a ${client}`,
    body: `
      ${paragraph(`Ciao ${escapeHtml(nome)},`)}
      ${paragraph(`il collegamento è attivo: da ora ${client} può cercare e consultare la giurisprudenza di Jurio durante la conversazione. Per far usare gli strumenti di Jurio, nomina Jurio nella richiesta.`)}
      ${sectionLabel("Tre ricerche da provare")}
      ${featureList([
        { title: "Ricerca per questione giuridica", text: "«Cerca su Jurio decisioni sul risarcimento del danno da perdita di chance e individua i principi di diritto rilevanti»." },
        { title: "Ricerca di una sentenza precisa", text: "«Recupera da Jurio la sentenza con questo numero o identificativo ECLI e mostrami i passaggi rilevanti»." },
        { title: "Approfondimento del provvedimento", text: "«Consulta il provvedimento su Jurio e riassumi motivi, massime e argomentazioni centrali»." },
      ])}
      ${callout("Le risposte citano i provvedimenti di Jurio: apri le fonti e verifica i passaggi prima di usarli in un atto.", "neutral")}
      ${trialEndLabel ? paragraph(`La tua prova è attiva fino al <strong>${escapeHtml(trialEndLabel)}</strong>.`, MUTED) : ""}
      ${button(trackedUrl("/casi-studio", "mcp_connected"), "Vedi altri esempi d'uso")}
    `,
    footerNote: preferencesFooter("Ricevi questa email perché hai collegato Jurio a un assistente AI."),
    showPreferences: true,
  });
};

export interface TrialEndingEmailData {
  nome: string;
  daysLeft: number;
  /** Data di fine prova già formattata. */
  endLabel: string;
  mcpCalls: number;
  mcpConnected: boolean;
}

export const trialEndingSubject = (daysLeft: number) =>
  daysLeft <= 1 ? "La tua prova di Jurio termina domani" : `La tua prova di Jurio termina tra ${giorni(daysLeft)}`;

export const generateTrialEndingEmail = ({ nome, daysLeft, endLabel, mcpCalls, mcpConnected }: TrialEndingEmailData) => {
  const usage = mcpCalls > 0
    ? `${statHighlight(String(mcpCalls), "richieste a Jurio dal tuo assistente AI durante la prova")}
       ${paragraph("Con un piano il connettore continua a funzionare così com'è: nessuna nuova configurazione.")}`
    : mcpConnected
      ? paragraph("Hai già collegato Jurio al tuo assistente AI: in questi ultimi giorni prova a usarlo su una pratica reale, è il modo migliore per valutarlo.")
      : paragraph(`Non hai ancora collegato Jurio al tuo assistente AI: bastano due minuti con la ${link(trackedUrl("/mcp-ai", "trial_ending"), "guida al collegamento")}, e la prova è ancora attiva.`);

  return renderEmailLayout({
    title: "La prova sta per terminare | Jurio",
    preheader: `La tua prova termina il ${endLabel}. Scegli il piano per continuare a usare Jurio, anche dal tuo assistente AI.`,
    eyebrow: "Periodo di prova",
    heading: daysLeft <= 1 ? "La tua prova termina domani" : `La tua prova termina tra ${giorni(daysLeft)}`,
    body: `
      ${paragraph(`Ciao ${escapeHtml(nome)},`)}
      ${paragraph(`la tua prova di Jurio termina il <strong>${escapeHtml(endLabel)}</strong>. Dopo quella data la ricerca e il connettore MCP si fermano finché non attivi un piano; i tuoi dati restano nel tuo account.`)}
      ${usage}
      ${sectionLabel("Quale piano scegliere")}
      ${featureList([
        { title: "Essential", text: "Ricerca giurisprudenziale ed estrazione delle sentenze, anche dal tuo assistente AI tramite MCP (Claude, ChatGPT, Mistral Vibe)." },
        { title: "Legal Integration", text: "Tutto Essential, più l'add-in per Microsoft Word e l'analisi dei tuoi documenti: per chi scrive gli atti in Word." },
        { title: "Business", text: "La suite completa: agente legale, archivio dello studio e redazione sui fascicoli." },
      ])}
      ${callout("<strong>Nessun rinnovo automatico.</strong> Paghi un periodo e decidi tu se rinnovarlo alla scadenza.", "accent")}
      ${button(trackedUrl("/profilo/piani", "trial_ending"), "Scegli il piano")}
      ${paragraph("Hai dubbi su quale piano fa per te? Rispondi a questa email: ti risponde una persona del team.", MUTED)}
    `,
    footerNote: preferencesFooter("Ricevi questa email perché hai attivato il periodo di prova di Jurio."),
    showPreferences: true,
  });
};
