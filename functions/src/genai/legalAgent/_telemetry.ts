/**
 * Telemetria di una risposta dell'agente legale (task 9), salvata sul messaggio dell'assistente.
 *
 * Solo metadati, nessun contenuto: tempi, modelli, token, strumenti (esito e durata), motivo di chiusura,
 * fonti per tipo e gli indicatori che servono ai segnali del report mensile.
 * Modulo senza dipendenze: lo leggono anche i report, che non devono caricare Genkit.
 */

export type ToolOutcome = "risultati" | "nessun_risultato" | "errore";
/** "modello": lo strumento l'ha chiesto il modello; "sistema": l'ha eseguito il codice (allegati, web richiesto...). */
export type ToolOrigin = "modello" | "sistema";

export interface ToolCallRecord {
  nome: string;
  origine: ToolOrigin;
  esito: ToolOutcome;
  risultati: number;
  durata_ms: number;
}

export interface GenerationRecord {
  fase: string;
  modello: string;
  durata_ms: number;
  token_ingresso: number | null;
  token_uscita: number | null;
  token_ragionamento: number | null;
  motivo_fine: string | null;
}

export interface AnswerTelemetry {
  inizio: string;
  fine: string;
  durata_ms: number;
  /** Modelli usati nella risposta, nell'ordine della prima chiamata. */
  modelli: string[];
  token_ingresso: number;
  token_uscita: number;
  token_ragionamento: number;
  generazioni: GenerationRecord[];
  strumenti: ToolCallRecord[];
  motivo_fine: string | null;
  fonti: { totale: number; per_tipo: Record<string, number> };
  /** Massimo punteggio (0-1) della ricerca interna del turno e soglia sotto cui è giudicato poco pertinente. */
  punteggio_massimo_interno: number | null;
  soglia_pertinenza: number;
  web_richiesto: boolean;
  /** Documenti allegati alla richiesta (id ricevuti dal frontend). */
  allegati: number;
  /** Provvedimenti citati per numero e assenti dalle fonti del turno (marcati nel testo). */
  citazioni_non_verificate: number;
  continuazione: boolean;
  piano: string | null;
}

interface GenerationLike {
  finishReason?: unknown;
  usage?: { inputTokens?: number; outputTokens?: number; thoughtsTokens?: number };
}

const RESULT_ARRAY_KEYS = ["topMatches", "risultati", "results"] as const;

function itemsOf(output: unknown): unknown[] {
  if (Array.isArray(output)) return output;
  if (output && typeof output === "object") {
    const record = output as Record<string, unknown>;
    const key = RESULT_ARRAY_KEYS.find((k) => Array.isArray(record[k]));
    return key ? (record[key] as unknown[]) : [output];
  }
  return output ? [output] : [];
}

const isErrorItem = (item: unknown) =>
  Boolean(item) && typeof item === "object" && typeof (item as { error?: unknown }).error === "string";

/** Avviso senza risultati: { message } o { messaggio } e nessun altro contenuto utile. */
const isNoticeItem = (item: unknown) => {
  if (!item || typeof item !== "object") return false;
  const keys = Object.keys(item as Record<string, unknown>).filter((k) => !k.startsWith("_"));
  return keys.length > 0 && keys.every((k) => k === "message" || k === "messaggio");
};

/** Esito di uno strumento dalla sua uscita: errore, nessun risultato (solo avvisi) o risultati. */
export function classifyToolOutput(output: unknown): { esito: ToolOutcome; risultati: number } {
  const items = itemsOf(output);
  const results = items.filter((item) => !isErrorItem(item) && !isNoticeItem(item)).length;
  if (results > 0) return { esito: "risultati", risultati: results };
  return { esito: items.some(isErrorItem) ? "errore" : "nessun_risultato", risultati: 0 };
}

/** Fonti finali della risposta raggruppate per tipo (_type). */
export function countSourcesByType(fonti: unknown[]): { totale: number; per_tipo: Record<string, number> } {
  const perTipo: Record<string, number> = {};
  for (const fonte of fonti) {
    const tipo = String((fonte as { _type?: unknown } | null)?._type ?? "sconosciuto");
    perTipo[tipo] = (perTipo[tipo] ?? 0) + 1;
  }
  return { totale: fonti.length, per_tipo: perTipo };
}

const tokens = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

export class TurnTelemetry {
  readonly startedAt: number;
  private readonly generations: GenerationRecord[] = [];
  private readonly tools: ToolCallRecord[] = [];

  constructor(private readonly now: () => number = Date.now) {
    this.startedAt = now();
  }

  /** Esegue una chiamata al modello e ne registra durata, token e motivo di chiusura (anche se fallisce). */
  async generation<T extends GenerationLike | null | undefined>(fase: string, modello: string, call: () => Promise<T>): Promise<T> {
    const start = this.now();
    try {
      const response = await call();
      this.recordGeneration(fase, modello, response, this.now() - start);
      return response;
    } catch (error) {
      this.recordGeneration(fase, modello, null, this.now() - start, "errore");
      throw error;
    }
  }

  recordGeneration(fase: string, modello: string, response: GenerationLike | null | undefined, durationMs: number, reason?: string) {
    this.generations.push({
      fase,
      modello,
      durata_ms: durationMs,
      token_ingresso: tokens(response?.usage?.inputTokens),
      token_uscita: tokens(response?.usage?.outputTokens),
      token_ragionamento: tokens(response?.usage?.thoughtsTokens),
      motivo_fine: reason ?? (typeof response?.finishReason === "string" ? response.finishReason : null),
    });
  }

  /** Esegue uno strumento e ne registra esito e durata; un'eccezione è registrata come errore e rilanciata. */
  async tool<T>(nome: string, origine: ToolOrigin, call: () => Promise<T>): Promise<T> {
    const start = this.now();
    try {
      const output = await call();
      this.recordTool(nome, origine, output, this.now() - start);
      return output;
    } catch (error) {
      this.tools.push({ nome, origine, esito: "errore", risultati: 0, durata_ms: this.now() - start });
      throw error;
    }
  }

  recordTool(nome: string, origine: ToolOrigin, output: unknown, durationMs: number) {
    this.tools.push({ nome, origine, ...classifyToolOutput(output), durata_ms: durationMs });
  }

  finish(details: {
    finishReason: string | undefined;
    fonti: unknown[];
    maxInternalScore: number | null;
    threshold: number;
    webRequested: boolean;
    attachments: number;
    unverifiedCitations: number;
    continuation: boolean;
    planId: string | null | undefined;
  }): AnswerTelemetry {
    const end = this.now();
    const sum = (key: "token_ingresso" | "token_uscita" | "token_ragionamento") =>
      this.generations.reduce((total, g) => total + (g[key] ?? 0), 0);
    return {
      inizio: new Date(this.startedAt).toISOString(),
      fine: new Date(end).toISOString(),
      durata_ms: end - this.startedAt,
      modelli: Array.from(new Set(this.generations.map((g) => g.modello))),
      token_ingresso: sum("token_ingresso"),
      token_uscita: sum("token_uscita"),
      token_ragionamento: sum("token_ragionamento"),
      generazioni: [...this.generations],
      strumenti: [...this.tools],
      motivo_fine: details.finishReason ?? null,
      fonti: countSourcesByType(details.fonti),
      punteggio_massimo_interno: details.maxInternalScore === null ? null : Number(details.maxInternalScore.toFixed(3)),
      soglia_pertinenza: details.threshold,
      web_richiesto: details.webRequested,
      allegati: details.attachments,
      citazioni_non_verificate: details.unverifiedCitations,
      continuazione: details.continuation,
      piano: details.planId || null,
    };
  }
}
