import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Esito di una chiamata a un tool MCP, raccolto mentre il tool gira.
 *
 * Un rifiuto per piano o per limite non è un errore per il client (isError: false, così il modello
 * mostra la scheda dei piani) ma non è nemmeno una chiamata andata a buon fine: chi lo decide
 * (verifyPlanAndLimits, mcpFetch) lo segnala qui, e il tracciamento lo registra come "rejected".
 * Così il resoconto mensile non conta come tempo risparmiato le chiamate rifiutate.
 */
export interface McpCallState {
  rejected: boolean;
}

const currentCall = new AsyncLocalStorage<McpCallState>();

/** Esegue un tool con `state` come esito della chiamata in corso. */
export function runMcpCall<T>(state: McpCallState, run: () => T): T {
  return currentCall.run(state, run);
}

/** Segnala che la chiamata in corso è stata rifiutata (piano non abilitato, limite raggiunto). */
export function markMcpCallRejected(): void {
  const state = currentCall.getStore();
  if (state) state.rejected = true;
}
