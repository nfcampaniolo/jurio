import type { RequestFilters } from "../tools/_retrieval";

export interface FlowChunkPayload {
  status?: string;
  text?: string;
  /** Consulente libero: testo da mostrare subito, mentre viene scritto. */
  delta?: string;
  /** Il testo mostrato finora era una premessa a una ricerca: va tolto. */
  reset?: boolean;
}

export interface ToolContext {
  userId: string;
  fascicoloId: string | null;
  uiFilters: unknown[];
  docs: string[];
  dbLimit: number;
  webLimit: number;
  /** Criteri espressi dall'utente nella richiesta (date, giurisdizione, esclusioni). */
  requestFilters?: RequestFilters;
  /** Punteggio Tavily minimo: i risultati web sotto soglia vengono scartati. */
  minWebScore?: number;
}

export interface ExecutionProfile {
  model: string;
  synthesisModel: string;
  maxOutputTokens: number;
  synthesisMaxOutputTokens: number;
  dbLimit: number;
  webLimit: number;
  thinkingLevel: "LOW" | "MEDIUM" | "HIGH";
}
