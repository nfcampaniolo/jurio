/**
 * Quanto conta l'uso del server MCP nella pagina Utilizzi.
 *
 * Copia di functions/src/mpc/usageReport.ts (il test mcpUsage.test.ts le confronta): stesso calcolo
 * del resoconto mensile, applicato al mese in corso.
 * Lavora sui documenti mcp_usage/{uid}/days/{YYYY-MM-DD} scritti dal server MCP.
 */

/**
 * Tool che valgono una ricerca (7 minuti) di tempo risparmiato, con le chiavi di mcp_usage
 * (normalizeUsageKey: minuscole). Restano fuori pianiJurio (scheda dei piani), catalogoPrompt
 * (elenco di istruzioni), estrattoAnonimizzato (lettura a parti di un provvedimento già trovato),
 * elencoDocumenti e documentoMascherato (documenti dell'utente, non ricerche).
 */
export const MCP_SEARCH_TOOLS = [
  "ricercasemantica",
  "ricercanormativa",
  "ricercaidentificativo",
  "ricercapermateria",
  "testonorma",
] as const;

/**
 * Tool che consumano il contatore giornaliero "research" (sul server: verifyPlanAndLimits, e vectorSearchJurio
 * per ricercaSemantica): le loro chiamate vanno tolte da quel contatore per non contarle due volte.
 */
export const MCP_RESEARCH_COUNTER_TOOLS = [...MCP_SEARCH_TOOLS, "catalogoprompt"] as const;

export interface McpUsageSummary {
  /** Ricerche andate a buon fine: la base del tempo risparmiato. */
  searches: number;
  /** Chiamate già contate nel contatore "research" dell'utente. */
  researchCalls: number;
  /** Tutte le chiamate ai tool, comprese quelle fallite o rifiutate. */
  calls: number;
}

export const EMPTY_MCP_USAGE: McpUsageSummary = { searches: 0, researchCalls: 0, calls: 0 };

const positive = (value: unknown): number => (typeof value === "number" && value > 0 ? value : 0);
const asMap = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const sumOf = (map: Record<string, unknown> | null, keys: readonly string[]): number =>
  map ? keys.reduce((sum, key) => sum + positive(map[key]), 0) : 0;

/** Uso MCP di un giorno (dati di un documento mcp_usage/{uid}/days/{giorno}). */
export function mcpUsageOfDay(data: Record<string, unknown>): McpUsageSummary {
  const tools = asMap(data.tools);
  const toolsOk = asMap(data.toolsOk);

  // I giorni registrati prima di toolsOk hanno solo i totali: si tolgono errori e rifiuti del giorno.
  const searches = toolsOk
    ? sumOf(toolsOk, MCP_SEARCH_TOOLS)
    : Math.max(0, sumOf(tools, MCP_SEARCH_TOOLS) - positive(data.errors) - positive(data.rejected));

  return {
    searches,
    researchCalls: sumOf(tools, MCP_RESEARCH_COUNTER_TOOLS),
    calls: positive(data.calls),
  };
}

export function addMcpUsage(a: McpUsageSummary, b: McpUsageSummary): McpUsageSummary {
  return {
    searches: a.searches + b.searches,
    researchCalls: a.researchCalls + b.researchCalls,
    calls: a.calls + b.calls,
  };
}
