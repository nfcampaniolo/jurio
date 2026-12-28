import { normalizeUsageKey, recordServiceCall, UNKNOWN_CLIENT, usageDayKey, type ServiceOutcome, type ServiceUsageSpec } from "../_serviceUsage";

/**
 * Tracciamento d'uso del server MCP.
 *
 * Firebase Analytics vive solo nel browser e non vede le chiamate MCP: qui contiamo le
 * chiamate ai tool lato server, come dato di servizio aggregato per giorno.
 * Non salviamo mai gli argomenti dei tool (query, testi), solo nome del tool, esito, durata e client.
 * `toolsOk` conta per tool le sole chiamate andate a buon fine (né errori né rifiuti per piano o limite):
 * è la base del tempo risparmiato nel resoconto mensile (vedi usageReport.ts).
 *
 *  - mcp_usage/{uid}/days/{YYYY-MM-DD}  → utilizzo per utente (base per eventuali limiti di piano)
 *  - mcp_usage_daily/{YYYY-MM-DD}       → totali di piattaforma per la dashboard admin
 *
 * Stesso schema dell'add-in Word (genai/wordAgent/_usage.ts): vedi _serviceUsage.ts.
 */

export { normalizeUsageKey, UNKNOWN_CLIENT };

export type McpUsageContext = {
  uid: string;
  /** Nome del client dichiarato alla Dynamic Client Registration (es. "claude"), già normalizzato. */
  client: string;
};

export type McpToolCall = McpUsageContext & {
  tool: string;
  /** ok; rejected = rifiuto per piano o limite (vedi callOutcome.ts); error = errore o eccezione. */
  outcome: ServiceOutcome;
  durationMs: number;
};

export const MCP_USAGE: ServiceUsageSpec = {
  perUser: "mcp_usage",
  daily: "mcp_usage_daily",
  namesField: "tools",
  okNamesField: "toolsOk",
  warning: "MCP_USAGE_RECORD_FAILED",
};

/** Giorno corrente nel fuso di Roma, es. "2026-11-23" (stesso criterio dei contatori `usage`). */
export const mcpDayKey = usageDayKey;

/** Registra una chiamata a un tool. Non lancia mai. */
export async function recordMcpToolCall(call: McpToolCall): Promise<void> {
  await recordServiceCall(MCP_USAGE, {
    uid: call.uid,
    client: call.client,
    name: call.tool,
    outcome: call.outcome,
    durationMs: call.durationMs,
  });
}
