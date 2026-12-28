import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerRicercaSemantica } from "./tools/ricercaSemantica";
import { registerRicercaNormativa } from "./tools/ricercaNormativa";
import { registerTestoNorma } from "./tools/testoNorma";
import { registerRicercaIdentificativo } from "./tools/ricercaIdentificativo";
import { registerRicercaPerMateria } from "./tools/ricercaPerMateria";
import { registerCatalogoPrompt } from "./tools/ricercaPrompt";
import { registerEstraiTestoDocumento } from "./tools/estraiTestoDocumento";
import { registerDocumentiUtente } from "./tools/documentiUtente";
import { registerPianiJurio } from "./tools/pianiJurio";
import { recordMcpToolCall, type McpUsageContext } from "./usage";
import { runMcpCall, type McpCallState } from "./callOutcome";
import type { ServiceOutcome } from "../_serviceUsage";

type AnyToolCallback = (...args: unknown[]) => unknown;

/**
 * Avvolge ogni tool registrato per misurarne durata ed esito e registrare la chiamata.
 * Così il tracciamento resta in un punto solo e i singoli tool non ne sanno nulla.
 */
function instrumentToolCalls(server: McpServer, usage: McpUsageContext): void {
  const registerTool = server.registerTool.bind(server) as (name: string, config: unknown, cb: AnyToolCallback) => unknown;

  server.registerTool = ((name: string, config: unknown, cb: AnyToolCallback) =>
    registerTool(name, config, async (...args: unknown[]) => {
      const startedAt = Date.now();
      const call: McpCallState = { rejected: false };
      let outcome: ServiceOutcome = "error";
      try {
        const result = await runMcpCall(call, () => cb(...args));
        const isError = !!result && typeof result === "object" && (result as { isError?: unknown }).isError === true;
        // Un rifiuto (piano, limite) segnalato dal tool vale più dell'esito: arriva al client senza isError.
        outcome = isError ? "error" : call.rejected ? "rejected" : "ok";
        return result;
      } finally {
        await recordMcpToolCall({ ...usage, tool: name, outcome, durationMs: Date.now() - startedAt });
      }
    })) as unknown as typeof server.registerTool;
}

export function createMcpServer(authHeader: string, usage?: McpUsageContext): McpServer {
  const server = new McpServer({
    name: "jurio-mcp",
    version: "1.1.0",
  });

  if (usage) instrumentToolCalls(server, usage);

  registerRicercaSemantica(server, authHeader);
  registerRicercaNormativa(server, authHeader);
  registerTestoNorma(server, authHeader);
  registerRicercaIdentificativo(server, authHeader);
  registerRicercaPerMateria(server, authHeader);
  registerCatalogoPrompt(server, authHeader);
  registerEstraiTestoDocumento(server, authHeader);
  registerDocumentiUtente(server, authHeader);
  registerPianiJurio(server, authHeader);

  return server;
}
