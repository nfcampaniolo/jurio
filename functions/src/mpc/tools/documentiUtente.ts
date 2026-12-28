import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getDb } from "../../_deps";
import { PlanFeatureError } from "../../_errors";
import { validateUserPlanAndLimits } from "../../_utils";
import { markMcpCallRejected } from "../callOutcome";
import { JURIO_EXTRACT_TEXT_URL } from "../constants";
import { elencaDocumentiUtente, filtraDocumenti, leggiDocumentoUtente } from "../documentiUtente";
import { formatDataProvvedimento, resolveMcpUid } from "../helpers";
import { testoFunzioneNonInclusa } from "../pianoRichiesto";
import { mascheraTitolo } from "../titoloMascherato";
import { mcpFetch } from "../utils/mcpFetch";
import { splitInParti } from "./estraiTestoDocumento";

export const ELENCO_TOOL_NAME = "elencoDocumenti";
export const MASCHERATO_TOOL_NAME = "documentoMascherato";
export const MAX_DOCUMENTI_ELENCO = 30;

const SOLO_BUSINESS =
  "DISPONIBILE SOLO CON IL PIANO BUSINESS di Jurio: con gli altri piani, compresa la prova gratuita, la richiesta viene rifiutata.";

const AVVISO_MASCHERAMENTO =
  "NOTA: i dati personali sono sostituiti automaticamente da segnaposto ({NOME_1}, {COGNOME_1}, {CODICE_FISCALE_1}…). " +
  "Lo stesso segnaposto indica sempre lo stesso dato in tutte le parti del documento; {COGNOME_n} è il cognome di {NOME_n}. " +
  "La stessa persona può però comparire con più segnaposto, se il nome è scritto in modi diversi. " +
  "Usa i segnaposto così come sono, senza ipotizzare i valori originali. Il filtro è automatico e può non coprire tutto: " +
  "se il testo va condiviso con altri, ricorda all'utente di ricontrollarlo.";

const risposta = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], isError });

export function registerDocumentiUtente(server: McpServer, authHeader: string): void {
  server.registerTool(
    ELENCO_TOOL_NAME,
    {
      title: "Elenco dei documenti personali",
      description:
        "Elenca i documenti che l'utente ha caricato su Jurio o che il suo team condivide con lui, dal più recente.\n" +
        `${SOLO_BUSINESS}\n` +
        "- I titoli sono mascherati: le parole che potrebbero essere nomi sono sostituite da […].\n" +
        `- L'id serve a leggere il testo mascherato con ${MASCHERATO_TOOL_NAME}.\n` +
        "- Non riguarda le sentenze della banca dati, né i file allegati alla conversazione.",
      inputSchema: {
        cerca: z
          .string()
          .max(200)
          .optional()
          .describe(
            "Parole da cercare nel nome originale del file, nel tipo o nel fascicolo (es. 'comparsa'). " +
              "Usa un nome di persona solo se l'utente lo ha già scritto nella conversazione: non chiederglielo."
          ),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ cerca }) => {
      const db = getDb();
      const resolved = await resolveMcpUid(authHeader, db);
      if (!resolved.ok) return risposta(resolved.denial.text, true);

      try {
        await validateUserPlanAndLimits(resolved.uid, "masked_document");
      } catch (error) {
        if (error instanceof PlanFeatureError) {
          markMcpCallRejected();
          return risposta(testoFunzioneNonInclusa(error.reason));
        }
        if (error instanceof Error && error.message === "TOO_MANY_REQUESTS") {
          markMcpCallRejected();
          return risposta("Hai raggiunto il limite di richieste disponibili per il tuo piano. Riprova più tardi.");
        }
        throw error;
      }

      const trovati = filtraDocumenti(await elencaDocumentiUtente(resolved.uid, db), cerca ?? "");
      if (trovati.length === 0) {
        return risposta(
          cerca?.trim()
            ? "Nessun documento corrisponde alla ricerca. Prova con meno parole o senza il parametro 'cerca'."
            : "L'utente non ha documenti su Jurio. Può caricarli da https://jurio.it."
        );
      }

      const mostrati = trovati.slice(0, MAX_DOCUMENTI_ELENCO);
      const righe = mostrati.map((d) =>
        [
          `ID: ${d.id}`,
          `TITOLO: ${mascheraTitolo(d.nome)}`,
          d.tipo ? `TIPO: ${mascheraTitolo(d.tipo)}` : "",
          `CARICATO IL: ${formatDataProvvedimento(d.createdAt) || "n.d."}`,
          d.leggibile ? "" : "TESTO: non leggibile da qui (il file originale non è un PDF)",
        ]
          .filter(Boolean)
          .join("\n")
      );
      const resto =
        trovati.length > mostrati.length
          ? `\n\n[Mostrati i ${mostrati.length} più recenti su ${trovati.length}: per gli altri usa il parametro 'cerca'.]`
          : "";
      return risposta(`DOCUMENTI TROVATI: ${trovati.length} (titoli mascherati)\n\n${righe.join("\n\n")}${resto}`);
    }
  );

  server.registerTool(
    MASCHERATO_TOOL_NAME,
    {
      title: "Documento personale mascherato",
      description:
        "Restituisce il testo di un documento PDF che l'utente ha caricato su Jurio, con nomi, codici fiscali, recapiti, " +
        "indirizzi, IBAN e altri dati personali sostituiti da segnaposto prima di lasciare i server di Jurio.\n" +
        `${SOLO_BUSINESS}\n` +
        `- L'id si ottiene da ${ELENCO_TOOL_NAME}.\n` +
        "- Non maschera i file allegati alla conversazione né il testo incollato: vanno prima caricati su Jurio.\n" +
        "- DOCUMENTI LUNGHI: il testo è diviso in parti ('Parte N di M'). Per leggere il seguito richiama lo strumento " +
        "con lo stesso 'id' e 'parte' = N+1, fino alla parte M.",
      inputSchema: {
        id: z.string().describe(`L'id del documento restituito da ${ELENCO_TOOL_NAME}.`),
        parte: z.coerce.number().int().min(1).default(1).describe("Numero della parte da restituire, a partire da 1."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id, parte }) => {
      const db = getDb();
      const resolved = await resolveMcpUid(authHeader, db);
      if (!resolved.ok) return risposta(resolved.denial.text, true);

      const documento = await leggiDocumentoUtente(resolved.uid, id.trim(), db);
      if (!documento) {
        return risposta(`Documento non trovato tra quelli dell'utente. Ricava l'id da ${ELENCO_TOOL_NAME}.`, true);
      }
      if (!documento.leggibile) {
        return risposta("Il file originale non è un PDF: il testo mascherato è disponibile solo per i PDF. L'utente può ricaricarlo su Jurio in PDF.", true);
      }

      // Piano e limiti li verifica l'endpoint, che maschera il testo prima di restituirlo.
      const res = await mcpFetch<{ pages?: number; text?: string; masked?: boolean }>(JURIO_EXTRACT_TEXT_URL, authHeader, {
        storagePath: `users/${documento.ownerUid}/documents/${documento.id}.pdf`,
        format: "masked",
      });
      if (res.errorText) return risposta(res.errorText, res.isError);

      // Un endpoint non ancora aggiornato ignora "masked" e restituisce il testo in chiaro: non deve uscire.
      if (res.data?.masked !== true) {
        return risposta("Il mascheramento non è al momento disponibile: il testo non viene mostrato. Riprova più tardi.", true);
      }

      const text = res.data.text ?? "";
      if (!text.trim()) {
        return risposta("Il PDF non contiene testo leggibile: probabilmente è una scansione. Serve un PDF con testo selezionabile.", true);
      }

      const parti = splitInParti(text);
      const richiesta = parte ?? 1;
      if (richiesta > parti.length) {
        return risposta(`La parte richiesta non esiste. Il documento ha ${parti.length} ${parti.length === 1 ? "parte" : "parti"}.`, true);
      }
      const ultima = richiesta === parti.length;
      const header =
        `DOCUMENTO MASCHERATO: ${mascheraTitolo(documento.nome)} (Pagine: ${res.data.pages ?? 0}) — ` +
        `Parte ${richiesta} di ${parti.length}${ultima ? " — fine del documento" : ""}\n${AVVISO_MASCHERAMENTO}`;
      const footer = ultima ? "" : `\n\n[Continua: richiama ${MASCHERATO_TOOL_NAME} con lo stesso id e parte: ${richiesta + 1}]`;
      return risposta(`${header}\n\n${parti[richiesta - 1]}${footer}`);
    }
  );
}
