import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getDb } from "../../_deps";
import { PLAN_DISPLAY_NAMES } from "../../_constants";
import { isMcpPlanAllowed, resolveMcpUid } from "../helpers";
import { MCP_MANAGE_PLAN_URL, MCP_PLAN_REQUIRED_URL, PIANI_TOOL_NAME } from "../pianoRichiesto";
import { MCP_APP_MIME_TYPE, SCHEDA_PIANO_URI, schedaPianoHtml } from "../ui/schedaPiano";

/** Dati per la scheda (structuredContent): la scheda li legge dal risultato, il modello dal testo. */
export type StatoPianoJurio = {
  stato: "attivo" | "nessun_piano";
  piano: string | null;
  urlPrezzi: string;
  urlGestione: string;
};

function testoPerIlModello(dati: StatoPianoJurio): string {
  if (dati.stato === "attivo") {
    const piano = dati.piano ? `il piano Jurio ${dati.piano}` : "un piano Jurio";
    return (
      `L'utente ha ${piano} attivo: gli strumenti di ricerca sono disponibili. ` +
      "La scheda mostra il piano e i link per gestirlo o confrontare i piani; non ripeterne il contenuto. " +
      `Se serve un link: gestione del piano ${dati.urlGestione}, confronto dei piani ${dati.urlPrezzi}`
    );
  }
  return (
    "All'utente è stata mostrata la scheda dei piani Jurio: il suo account non ha un piano attivo. " +
    "Rispondi in una o due frasi, senza ripetere la scheda: il collegamento a Jurio è incluso da Essential in su e, " +
    "dopo l'attivazione, basta ripetere la richiesta (non serve ricollegare il connettore). " +
    `Chiudi con il link in Markdown, per i client che non mostrano la scheda: [Scopri i piani Jurio](${dati.urlPrezzi}). ` +
    "Non ripetere la ricerca e non chiamare altri strumenti Jurio finché l'utente non conferma di aver attivato un piano."
  );
}

/**
 * Scheda dei piani (MCP Apps): la apre il modello quando una ricerca viene rifiutata per il piano, al posto di un errore.
 * Gli host senza MCP Apps ignorano la risorsa e ricevono solo il testo.
 */
export function registerPianiJurio(server: McpServer, authHeader: string): void {
  server.registerResource(
    "scheda-piani-jurio",
    SCHEDA_PIANO_URI,
    {
      title: "Piani Jurio",
      description: "Scheda con lo stato del piano Jurio dell'utente e il link per attivarlo o gestirlo.",
      mimeType: MCP_APP_MIME_TYPE,
    },
    async () => ({
      contents: [{
        uri: SCHEDA_PIANO_URI,
        mimeType: MCP_APP_MIME_TYPE,
        text: schedaPianoHtml(),
        // La scheda disegna da sé bordo e sfondo; nessuna origine esterna da autorizzare nella CSP.
        _meta: { ui: { prefersBorder: false } },
      }],
    })
  );

  server.registerTool(
    PIANI_TOOL_NAME,
    {
      title: "Piani Jurio",
      description:
        "Mostra all'utente una scheda con lo stato del suo piano Jurio e il pulsante per attivarlo o gestirlo.\n" +
        "- QUANDO USARLO: subito, quando un altro strumento Jurio risponde che manca un piano attivo o che la funzione " +
        "non è inclusa nel piano; oppure quando l'utente chiede del suo abbonamento, dei piani o dei prezzi di Jurio.\n" +
        "- Non richiede parametri e non consuma ricerche.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      // Formato attuale (ui.resourceUri) e chiave piatta per gli host che leggono ancora quella.
      _meta: { ui: { resourceUri: SCHEDA_PIANO_URI }, "ui/resourceUri": SCHEDA_PIANO_URI },
    },
    async () => {
      const db = getDb();
      const resolved = await resolveMcpUid(authHeader, db);
      if (!resolved.ok) {
        return { content: [{ type: "text", text: resolved.denial.text }], isError: true };
      }

      const userSnap = await db.collection("register").doc(resolved.uid).get();
      const planId = String(userSnap.data()?.planId ?? "");
      const attivo = isMcpPlanAllowed(planId);
      const dati: StatoPianoJurio = {
        stato: attivo ? "attivo" : "nessun_piano",
        piano: attivo ? PLAN_DISPLAY_NAMES[planId] ?? null : null,
        urlPrezzi: MCP_PLAN_REQUIRED_URL,
        urlGestione: MCP_MANAGE_PLAN_URL,
      };

      return {
        content: [{ type: "text", text: testoPerIlModello(dati) }],
        structuredContent: dati,
      };
    }
  );
}
