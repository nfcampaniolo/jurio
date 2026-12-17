import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { JURIO_DOCTRINE_SEARCH_URL } from "../constants";
import { mcpFetch } from "../utils/mcpFetch";
import { formatDoctrineDocument, DoctrineDocument } from "../helpers";

export function registerRicercaDottrina(server: McpServer, authHeader: string): void {
  server.registerTool(
    "ricercaDottrina",
    {
      title: "Ricerca Semantica Dottrina, Relazioni e Novità Legislative",
      description:
        "Cerca nella dottrina ufficiale (Relazioni dell'Ufficio del Massimario, Quaderni, approfondimenti sulle novità normative) " +
        "confrontando il quesito con TEMATICA, QUESTIONE DI DIRITTO, ORIENTAMENTO e SINTESI dei documenti.\n" +
        "- QUANDO USARLO: Per ottenere un inquadramento teorico e dogmatico, spiegazioni su contrasti giurisprudenziali, analisi di nuove leggi o per comprendere la 'ratio' di un istituto.\n" +
        "- DIFFERENZA CON LA GIURISPRUDENZA: Usa questo tool per la TEORIA, usa 'ricercaSemantica' per la PRATICA e i casi concreti.\n" +
        "- COME STRUTTURARE LA QUERY: Costruisci una frase densa con l'ISTITUTO, la QUESTIONE DI DIRITTO e, se utili, le norme di riferimento. " +
        "I risultati sono ordinati anche in base alle parole chiave presenti nel documento: usa i termini tecnici esatti.\n" +
        "- DA EVITARE: Non inserire convenevoli, stop-word o i fatti concreti del caso.\n" +
        "- ESEMPIO OTTIMALE: 'contrasto giurisprudenziale clausola claims made validità meritevolezza tutela contratto assicurazione responsabilità civile'\n" +
        "- Se i risultati sono solo a pertinenza parziale, riformula con sinonimi o con l'istituto più generale.",
      inputSchema: {
        query: z
          .string()
          .min(5)
          .describe("Istituto e questione di diritto da approfondire, con i termini tecnici esatti. Evitare stop-word e fatti concreti."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe("Numero massimo di documenti da estrarre (default: 5)."),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ query, limit }) => {
      const safeLimit = Math.min(limit ?? 5, 10);
      const res = await mcpFetch<{ results?: DoctrineDocument[] }>(
        JURIO_DOCTRINE_SEARCH_URL,
        authHeader,
        { query, limit: safeLimit }
      );

      if (res.errorText) {
        return { content: [{ type: "text", text: res.errorText }], isError: res.isError };
      }

      const matches = res.data?.results ?? [];
      if (matches.length === 0) {
        return {
          content: [{
            type: "text",
            text: "Nessun approfondimento dottrinale pertinente trovato per questo quesito. Riformula con l'istituto più generale o con sinonimi tecnici.",
          }],
        };
      }

      const blocks = matches.map((m) =>
        m.pertinenza === "parziale"
          ? `${formatDoctrineDocument(m)}\nPERTINENZA: parziale (non tutte le parole chiave del quesito compaiono nel documento).`
          : formatDoctrineDocument(m)
      );
      const totale = blocks.length;
      const header = totale < safeLimit
        ? `Trovati ${totale} ${totale === 1 ? "documento" : "documenti"} sopra la soglia di pertinenza (richiesti: ${safeLimit}).\n\n`
        : "";
      return { content: [{ type: "text", text: header + blocks.join("\n\n---\n\n") }] };
    }
  );
}
