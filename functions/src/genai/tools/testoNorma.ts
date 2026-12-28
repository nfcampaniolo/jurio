import { z } from "zod";
import { ai } from "../_config";
import { logSafeError } from "../../_logging";
import {
  articoloNormattiva, DATA_ISO, dataIsoValida, linkNormattiva, messaggioErroreNorma, oggiRoma, urnDaLeggere, urnDaRiferimento,
} from "../../mpc/normattiva";

const daIso = (iso: string) => iso.split("-").reverse().join("/");

/** Testo ufficiale di un articolo da Normattiva: stessa fonte dello strumento "testoNorma" del server MCP. */
export const testoNorma = ai.defineTool(
  {
    name: "testoNorma",
    description:
      "Reads the official text of ONE article of Italian legislation from Normattiva, in force today or on a given date. " +
      "Use it to quote or verify a provision, check whether it is still in force, or compare versions over time. " +
      "Call it in parallel for several articles. Only Italian national legislation: no EU acts, no regional laws. " +
      "To find court decisions applying a provision use 'internalDatabaseSearch' with 'legal_reference'.",
    inputSchema: z.object({
      riferimento: z
        .string()
        .min(3)
        .max(200)
        .describe("One article, e.g. 'art. 2051 c.c.', 'art. 3 l. 241/1990', 'art. 186 d.lgs. 285/1992', 'art. 3 Cost.'."),
      dataVigenza: z
        .string()
        .regex(DATA_ISO)
        .optional()
        .describe("Date (YYYY-MM-DD) at which to read the text in force, e.g. the date of the facts. Default: today."),
    }),
    outputSchema: z.any(),
  },
  async ({ riferimento, dataVigenza }) => {
    try {
      if (dataVigenza && !dataIsoValida(dataVigenza)) {
        return { error: `Data di vigenza non valida: '${dataVigenza}'. Usa il formato AAAA-MM-GG.` };
      }
      const richiesta = urnDaRiferimento(riferimento);
      if (!richiesta.ok) return { error: richiesta.errore };

      const data = dataVigenza ?? oggiRoma();
      const urn = urnDaLeggere(richiesta.urn, data);
      const esito = await articoloNormattiva(urn);
      if (!esito.ok) {
        const testo = messaggioErroreNorma(esito.motivo, riferimento, urn);
        return esito.motivo === "non_trovato" ? { message: testo } : { error: testo };
      }

      const { articolo } = esito;
      const url = linkNormattiva(urn);
      return {
        id: urn,
        titolo: `${riferimento} (Normattiva)`,
        atto: articolo.titolo,
        titoloAtto: articolo.sottotitolo,
        testoVigenteAl: daIso(data),
        inVigoreDal: articolo.inizioVigenza,
        inVigoreFinoAl: articolo.fineVigenza,
        fullText: articolo.testo,
        truncated: articolo.troncato,
        nota: "Le parti tra (( )) sono state inserite o modificate da atti successivi.",
        link: url,
        url,
        // Etichetta della fonte mostrata in chat.
        source: `${riferimento} – Normattiva`,
        score: 1,
        _type: "web_search",
        sourceType: "legislation",
        // Testo ufficiale letto nel turno: si può citare tra virgolette.
        lettura: "integrale",
      };
    } catch (error) {
      logSafeError("TESTO_NORMA_FAILED", error);
      return { error: "Errore temporaneo durante la lettura della norma." };
    }
  }
);
