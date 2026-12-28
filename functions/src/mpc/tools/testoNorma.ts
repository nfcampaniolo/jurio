import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getDb } from "../../_deps";
import { verifyPlanAndLimits } from "../helpers";
import { articoloNormattiva, linkNormattiva, oggiRoma, urnConVigenza, urnDaRiferimento, type ArticoloNormattiva } from "../normattiva";

const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;

function dataValida(s: string): boolean {
  if (!DATA_ISO.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const daIso = (s: string) => s.split("-").reverse().join("/");

function formatta(
  articolo: ArticoloNormattiva,
  richiesta: { urn: string; comma?: string; lettera?: string },
  dataVigenza: string,
  versioneOriginale: boolean,
): string {
  const righe = [`FONTE: Normattiva (Istituto Poligrafico e Zecca dello Stato) — ${articolo.titolo}`];
  if (articolo.sottotitolo) righe.push(`TITOLO DELL'ATTO: ${articolo.sottotitolo}`);
  if (versioneOriginale) {
    righe.push("VERSIONE: testo originale, come pubblicato in Gazzetta Ufficiale");
  } else {
    const periodo = articolo.inizioVigenza
      ? ` (questa formulazione è in vigore dal ${articolo.inizioVigenza}${articolo.fineVigenza ? ` al ${articolo.fineVigenza}` : ""})`
      : "";
    righe.push(`VIGENZA: testo vigente al ${daIso(dataVigenza)}${periodo}`);
  }
  righe.push(`URL: ${linkNormattiva(richiesta.urn)}`);
  if (richiesta.comma || richiesta.lettera) {
    const parte = [richiesta.comma && `comma ${richiesta.comma}`, richiesta.lettera && `lettera ${richiesta.lettera})`].filter(Boolean).join(", ");
    righe.push(`NOTA: il riferimento indica ${parte}; il testo riporta l'intero articolo.`);
  }
  if (articolo.alternative > 0) {
    righe.push("NOTA: per questi estremi Normattiva ha anche una ripubblicazione o rettifica; è riportato il testo dell'atto.");
  }
  righe.push(
    "NOTA: le parti tra (( )) sono state inserite o modificate da atti successivi. " +
      "Testo non ufficiale: fa fede la Gazzetta Ufficiale. Cita la norma con il link URL.",
    "",
    "TESTO:",
    articolo.testo,
  );
  if (articolo.troncato) righe.push("", `[Testo troncato: l'articolo completo è su ${linkNormattiva(richiesta.urn)}]`);
  return righe.join("\n");
}

/**
 * Testo di un articolo di legge dalla fonte ufficiale Normattiva (API Open Data IPZS, server in Italia, gratuita).
 * Complementare a ricercaNormativa, che dalla norma risale alle sentenze che la applicano.
 */
export function registerTestoNorma(server: McpServer, authHeader: string): void {
  server.registerTool(
    "testoNorma",
    {
      title: "Testo di una Norma da Normattiva",
      description:
        "Recupera il testo ufficiale di UN articolo di legge italiana da Normattiva, vigente oggi o a una data indicata.\n" +
        "- QUANDO USARLO: per citare o leggere il testo esatto di una norma, verificare la formulazione vigente, " +
        "confrontare il testo in vigore a una data passata (es. alla data dei fatti) o quello originale.\n" +
        "- DIFFERENZA: questo strumento dà il TESTO della norma; 'ricercaNormativa' trova le SENTENZE che la applicano.\n" +
        "- FORMATO del riferimento: 'art. [numero] [atto]', un solo articolo per chiamata. Esempi: 'art. 2051 c.c.', " +
        "'art. 52 c.p.', 'art. 183 c.p.c.', 'art. 405 c.p.p.', 'art. 3 Cost.', 'art. 12 preleggi', 'art. 3 l. 241/1990', " +
        "'art. 2 d.l. 180/2008', 'art. 13-bis l. 400/1988', 'art. 3 d.p.r. 380/2001'. Sono riconosciuti anche t.u.b., t.u.f., " +
        "t.u.e.l., ord. pen. e l. fall.; per gli altri codici cita il decreto che li approva (es. codice della strada = " +
        "'art. 186 d.lgs. 285/1992'). Si può passare anche una URN NIR.\n" +
        "- Per più articoli fai chiamate in parallelo. Solo normativa statale italiana: niente atti UE né leggi regionali.",
      inputSchema: {
        riferimento: z
          .string()
          .min(3)
          .max(200)
          .describe("Articolo da recuperare, es. 'art. 2051 c.c.' o 'art. 3 l. 241/1990', oppure una URN NIR."),
        dataVigenza: z
          .string()
          .regex(DATA_ISO)
          .optional()
          .describe("Data (AAAA-MM-GG) a cui leggere il testo vigente, es. la data dei fatti. Default: oggi."),
        versioneOriginale: z
          .boolean()
          .optional()
          .describe("true per il testo originale come pubblicato in Gazzetta Ufficiale, senza le modifiche successive."),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ riferimento, dataVigenza, versioneOriginale }) => {
      const authCheck = await verifyPlanAndLimits(authHeader, getDb());
      if (!authCheck.ok) {
        return { content: [{ type: "text", text: authCheck.text }], isError: authCheck.isError };
      }

      if (dataVigenza && !dataValida(dataVigenza)) {
        return { content: [{ type: "text", text: `Data di vigenza non valida: '${dataVigenza}'. Usa il formato AAAA-MM-GG.` }], isError: true };
      }

      const richiesta = urnDaRiferimento(riferimento);
      if (!richiesta.ok) {
        return { content: [{ type: "text", text: richiesta.errore }], isError: true };
      }

      const data = dataVigenza ?? oggiRoma();
      const urn = versioneOriginale ? `${richiesta.urn.replace(/[!@].*$/, "")}@originale` : urnConVigenza(richiesta.urn, data);
      const esito = await articoloNormattiva(urn);

      if (!esito.ok) {
        const testi = {
          non_trovato:
            `Normattiva non ha trovato ${riferimento} (URN ${urn}). Controlla numero dell'articolo e estremi dell'atto; ` +
            "se la data di vigenza è anteriore all'atto o l'articolo non esisteva ancora, prova senza data.",
          richiesta_non_valida: `Normattiva non riconosce l'URN ${urn} generata da '${riferimento}'. Controlla tipo, numero e anno dell'atto.`,
          non_disponibile:
            `Normattiva non risponde in questo momento. Riprova tra poco; intanto il testo è consultabile su ${linkNormattiva(urn)}`,
        } as const;
        return { content: [{ type: "text", text: testi[esito.motivo] }], isError: esito.motivo !== "non_trovato" };
      }

      return {
        content: [{ type: "text", text: formatta(esito.articolo, { ...richiesta, urn }, data, Boolean(versioneOriginale)) }],
      };
    }
  );
}
