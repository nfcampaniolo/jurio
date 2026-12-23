/**
 * Piani che includono il collegamento MCP: copia di MCP_PLAN_IDS in functions/src/mpc/pianoRichiesto.ts,
 * che resta la fonte di verità (un test verifica che coincidano). Qui serve solo all'avviso della pagina
 * di consenso: il server MCP ripete il controllo a ogni ricerca.
 */
export const MCP_PLAN_IDS: readonly string[] = [
  "prova",
  "admin",
  "business",
  "personale",
  "business_m",
  "personale_m",
  "word",
  "word_m",
];

export function hasMcpPlan(planId: string): boolean {
  return MCP_PLAN_IDS.includes(planId);
}

/** Pagina prezzi dall'avviso del consenso OAuth: UTM distinti dal connettore per misurare la conversione. */
export const OAUTH_PLANS_URL = "/prezzi?utm_source=mcp&utm_medium=oauth_consent&utm_campaign=plan_required";
