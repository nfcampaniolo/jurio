import { executeRequestedTools } from "./_helper";
import type { ExecutionProfile, ToolContext } from "./_schema";

/**
 * Ciclo del Consulente libero: il modello chiama gli strumenti quando serve, ne legge i risultati e continua,
 * finché risponde. Il codice fissa solo i tetti (giri, ricerche, tempo), poi chiede la risposta con quanto raccolto.
 *
 * Il ciclo è qui e non in Genkit (maxTurns) perché oltre il limite Genkit solleva un errore e la risposta va persa.
 */

/** Giri con strumenti; la risposta finale è in più. */
export const MAX_TOOL_ROUNDS = 8;
/** Oltre questo tempo non si avviano altre ricerche: la funzione scade a 300 secondi. */
export const TOOL_TIME_BUDGET_MS = 120_000;
/** Chiamate massime per risposta: una ricerca semantica dura 13-16 secondi, un testo integrale fino a 60.000 caratteri. */
export const TOOL_CALL_LIMITS: Record<string, number> = {
  internalDatabaseSearch: 6,
  analyzeDistinguishingFacts: 2,
  readFullText: 3,
  webSearch: 3,
  testoNorma: 8,
  // Documenti troppo lunghi per essere letti per intero: servono più ricerche nello stesso testo.
  userFileSearch: 6,
};
const DEFAULT_CALL_LIMIT = 3;

const STATUS_LABELS: Record<string, string> = {
  internalDatabaseSearch: "Ricerca nella giurisprudenza...",
  analyzeDistinguishingFacts: "Ricerca di casi simili...",
  readFullText: "Lettura integrale del provvedimento...",
  testoNorma: "Lettura della norma...",
  webSearch: "Ricerca sul web...",
  doctrineSearch: "Ricerca nella dottrina...",
  userFileSearch: "Consultazione dei tuoi documenti...",
  userManualSearch: "Consultazione della guida di Jurio...",
};

const FINAL_ANSWER_INSTRUCTION =
  "[SISTEMA]: Non sono disponibili altre ricerche in questo turno. Rispondi ora alla richiesta con quanto raccolto e segnala che cosa resta da verificare.";

export type LoopStop = "risposta" | "giri" | "tempo" | "vuota";

interface ToolRequestPart {
  toolRequest: { name: string; ref?: string; input?: unknown };
}

export interface FreeLoopOptions {
  messages: any[];
  tools: any[];
  toolContext: ToolContext;
  profile: ExecutionProfile;
  sendStatus: (status: string) => void;
  /** Chiamata al modello, con telemetria e nuovi tentativi a carico del chiamante. */
  generate: (stage: string, request: Record<string, unknown>) => Promise<any>;
  onToolDone?: (name: string, output: unknown, durationMs: number) => void;
  now?: () => number;
  /** Risultati raccolti: l'elenco è del chiamante, che li conserva anche se il ciclo viene interrotto. */
  toolResponses?: any[];
  onText?: (delta: string) => void;
  onReset?: () => void;
  /** Interruzione da parte dell'utente. */
  signal?: AbortSignal;
}

export interface FreeLoopResult {
  response: any;
  /** Messaggi del turno, compresi strumenti e risultati, senza la risposta finale. */
  messages: any[];
  toolResponses: any[];
  rounds: number;
  stoppedBy: LoopStop;
}

const hasText = (response: any): boolean => typeof response?.text === "string" && response.text.trim().length > 0;

export async function runFreeLoop(options: FreeLoopOptions): Promise<FreeLoopResult> {
  const { tools, toolContext, profile, sendStatus, generate, onToolDone, onText, onReset, signal } = options;
  const now = options.now ?? Date.now;
  const start = now();
  const messages = [...options.messages];
  const toolResponses = options.toolResponses ?? [];
  const callsByTool = new Map<string, number>();
  const seenCalls = new Set<string>();
  let rounds = 0;
  let streamed = false;
  let stoppedBy: LoopStop = "risposta";

  const request = (thinkingLevel: ExecutionProfile["thinkingLevel"], toolChoice: "auto" | "none") => ({
    model: profile.model,
    messages: [...messages],
    tools,
    toolChoice,
    returnToolRequests: true,
    context: toolContext,
    config: { maxOutputTokens: profile.maxOutputTokens, thinkingConfig: { thinkingLevel } },
    ...(signal ? { abortSignal: signal } : {}),
    ...(onText ? {
      onChunk: (chunk: any) => {
        if (typeof chunk?.text !== "string" || chunk.text.length === 0) return;
        streamed = true;
        onText(chunk.text);
      },
    } : {}),
  });

  /** Ogni richiesta riceve una risposta, anche se rifiutata: Gemini esige una risposta per ogni chiamata. */
  const runTool = async (part: ToolRequestPart) => {
    const { name, ref, input } = part.toolRequest;
    const refuse = (message: string) => ({ toolResponse: { name, ref, output: { message } } });
    const key = JSON.stringify([name, input ?? {}]);
    if (seenCalls.has(key)) return refuse("Chiamata identica già eseguita in questo turno: usa il risultato precedente o cambia i termini.");
    const used = callsByTool.get(name) ?? 0;
    if (used >= (TOOL_CALL_LIMITS[name] ?? DEFAULT_CALL_LIMIT)) {
      return refuse("Limite di utilizzo di questo strumento raggiunto per questa risposta: prosegui con quanto raccolto.");
    }
    seenCalls.add(key);
    callsByTool.set(name, used + 1);
    const [response] = await executeRequestedTools([part], tools, toolContext, () => undefined, onToolDone);
    toolResponses.push(response);
    return response;
  };

  for (;;) {
    signal?.throwIfAborted();
    streamed = false;
    const response = await generate(`giro_${rounds + 1}`, request(profile.thinkingLevel, "auto"));
    const requests: ToolRequestPart[] = Array.isArray(response?.toolRequests) ? response.toolRequests : [];

    if (requests.length === 0) {
      if (hasText(response)) return { response, messages, toolResponses, rounds, stoppedBy };
      stoppedBy = "vuota";
      break;
    }

    if (streamed) onReset?.();
    rounds += 1;
    // Il contenuto originale del modello conserva le firme di ragionamento che Gemini richiede nel giro successivo.
    messages.push({ role: "model", content: response.message?.content ?? requests });
    sendStatus(Array.from(new Set(requests.map((part) => STATUS_LABELS[part.toolRequest.name] ?? "Consultazione delle fonti..."))).join(" "));
    messages.push({ role: "tool", content: await Promise.all(requests.map(runTool)) });

    if (rounds >= MAX_TOOL_ROUNDS) {
      stoppedBy = "giri";
      break;
    }
    if (now() - start >= TOOL_TIME_BUDGET_MS) {
      stoppedBy = "tempo";
      break;
    }
  }

  signal?.throwIfAborted();
  sendStatus("Stesura della risposta...");
  messages.push({ role: "user", content: [{ text: FINAL_ANSWER_INSTRUCTION }] });
  // Ragionamento ridotto: conta nel limite di token in uscita e può averlo esaurito.
  const response = await generate("risposta_finale", request("LOW", "none"));
  return { response, messages, toolResponses, rounds, stoppedBy };
}
