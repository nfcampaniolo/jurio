import {
  SITE_URL,
  button,
  callout,
  codeBox,
  detailsTable,
  escapeHtml,
  featureList,
  link,
  paragraph,
  renderEmailLayout,
  sectionLabel,
  trackedUrl,
} from "../_layout";

export const MCP_ENDPOINT = "https://jurio.it/mcp";
export const CLAUDE_PLUGIN_URL = "https://claude.ai/plugins/id/plugin_01WLTCa5wRdowcM4N9bYUc6N?via=directory";

/**
 * Indirizzo del server MCP con l'avvertenza che va incollato nell'assistente AI:
 * aperto nel browser non mostra nulla di utile (il server rimanda comunque alla guida).
 */
export const mcpAddressBox = (campaign: string) => codeBox(
  "Indirizzo da incollare nel tuo assistente AI",
  MCP_ENDPOINT,
  `Non va aperto nel browser: si incolla nelle impostazioni dei connettori di Claude, ChatGPT o Mistral Vibe. Ti guidiamo passo passo nella ${link(trackedUrl("/mcp-ai", campaign), "guida al collegamento")}.`,
);

/** Passaggi per collegare Jurio, condivisi dalle email di onboarding. */
export const mcpSetupSteps = (campaign: string) => featureList([
  {
    title: "Claude",
    text: `Installa il ${link(CLAUDE_PLUGIN_URL, "plugin ufficiale di Jurio")} dalla directory di Claude, oppure aggiungi un connettore personalizzato da <em>Personalizza → Connettori</em> con l'indirizzo qui sopra.`,
  },
  {
    title: "ChatGPT e Mistral Vibe",
    text: `Crea un server MCP personalizzato con lo stesso indirizzo: trovi i passaggi per ogni piattaforma nella ${link(trackedUrl("/mcp-ai", campaign), "guida al collegamento")}.`,
  },
  {
    title: "Accedi con il tuo account Jurio",
    text: "Quando il tuo assistente lo chiede, completa l'accesso: non serve copiare chiavi o token.",
  },
]);

export const generateWelcomeEmail = (nome: string) => {
  return renderEmailLayout({
    title: "Benvenuto in Jurio",
    preheader: "La prova di 7 giorni è attiva. Collega Jurio a Claude o ChatGPT in 2 minuti e cerca la giurisprudenza direttamente in chat.",
    eyebrow: "Benvenuto",
    heading: "La tua prova di Jurio è attiva",
    body: `
      ${paragraph(`Ciao ${escapeHtml(nome)}, benvenuto in <strong>Jurio</strong>!`)}
      ${paragraph("Da oggi hai <strong>7 giorni di accesso completo</strong>. Il modo più rapido per provarlo è usarlo dove lavori già: collega Jurio al tuo assistente AI e chiedi sentenze e precedenti direttamente in chat, con le fonti verificabili.")}
      ${mcpAddressBox("welcome")}
      ${mcpSetupSteps("welcome")}
      ${callout("<strong>Prova subito con:</strong> «Cerca su Jurio sentenze della Cassazione sul licenziamento disciplinare e indica i principi di diritto».", "accent")}
      ${button(trackedUrl("/mcp-ai", "welcome"), "Collega Jurio al tuo assistente")}
      ${paragraph(`Preferisci lavorare nel browser? Puoi usare la ricerca, il consulente legale e l'analisi dei documenti direttamente su ${link(trackedUrl("/", "welcome"), "jurio.it")}.`, "margin-top:16px; font-size:14px; color:#5f6672;")}
      ${paragraph("<strong>Nessun rinnovo automatico:</strong> al termine della prova sarai tu a decidere se attivare un piano.", "font-size:14px; color:#5f6672;")}
    `,
    footerNote: `Hai ricevuto questa email perché hai creato un account su Jurio. Hai domande o qualcosa non funziona? Rispondi a questa email. Puoi gestire le comunicazioni dalle ${link(`${SITE_URL}/profilo/modifica`, "preferenze email")}.`,
  });
};

/**
 * Conferma a chi ha scritto dal modulo contatti. Volutamente senza nome, oggetto né messaggio: il modulo è
 * pubblico e l'indirizzo non è verificato, quindi qualunque testo inserito finirebbe in un'email di jurio.it
 * verso un destinatario scelto da chi compila (phishing con il nostro dominio). Resta solo il numero del ticket.
 */
export const generateRequestEmail = (id: string) => {
  return renderEmailLayout({
    title: "Ticket di Supporto Jurio",
    preheader: `Abbiamo ricevuto la tua richiesta #${id}. Ti risponderemo entro 24 ore lavorative.`,
    eyebrow: "Assistenza",
    heading: "Abbiamo ricevuto la tua richiesta",
    body: `
      ${paragraph("Ciao,")}
      ${paragraph("grazie per averci scritto. La tua richiesta è stata registrata e verrà presa in carico dal nostro team il prima possibile.")}
      ${sectionLabel("Riepilogo della richiesta")}
      ${detailsTable([
        ["Numero ticket", `<span style="font-family:'SFMono-Regular', Menlo, Consolas, monospace;">#${escapeHtml(id)}</span>`],
      ])}
      ${paragraph("Se non hai scritto tu a Jurio, ignora questa email: non riceverai altre comunicazioni.")}
      ${featureList([
        {
          title: "Tempi di risposta",
          text: "Rispondiamo di norma entro <strong>24 ore lavorative</strong>. Riceverai la risposta a questo indirizzo email.",
        },
        {
          title: "Ti serve una risposta subito?",
          text: "Nella pagina contatti trovi l'assistente virtuale, che può aiutarti in tempo reale su dubbi tecnici e sull'uso della piattaforma.",
        },
      ])}
      ${button(`${SITE_URL}/contatti`, "Vai alla pagina contatti")}
    `,
    footerNote: `Questa è una notifica automatica, ti preghiamo di non rispondere a questo messaggio. Per aggiungere informazioni apri una nuova richiesta dalla ${link(`${SITE_URL}/contatti`, "pagina contatti")} indicando il numero di ticket.`,
  });
};

/** Notifica interna a contatti@jurio.it con tutto il contenuto del messaggio (testo sempre con escape). */
export const generateContactNotificationEmail = (
  nome: string, email: string, id: string, subject: string, message: string
) => {
  return renderEmailLayout({
    title: "Nuova richiesta dal modulo contatti",
    preheader: `Ticket #${id}`,
    eyebrow: "Modulo contatti",
    heading: "Nuova richiesta di assistenza",
    body: `
      ${detailsTable([
        ["Numero ticket", `#${escapeHtml(id)}`],
        ["Nome", escapeHtml(nome)],
        ["Email (non verificata)", escapeHtml(email)],
        ["Oggetto", escapeHtml(subject)],
      ])}
      ${sectionLabel("Messaggio")}
      ${paragraph(`<span style="white-space:pre-wrap;">${escapeHtml(message)}</span>`)}
    `,
    footerNote: "Rispondi a questa email per scrivere a chi ha compilato il modulo: l'indirizzo non è verificato.",
  });
};
