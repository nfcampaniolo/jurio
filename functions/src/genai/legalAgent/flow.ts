import { z } from 'genkit';
import { ai, CFG, getWebDomains } from "../_config";
import { buildWebSearchQuery, classifyWebSearchOutput, detectWebSearchRequest, type WebSearchOutcome } from "./_helper";
import { WEB_ERROR_NOTICE, WEB_NO_RESULTS_NOTICE } from "./_webRequest";
import { TurnTelemetry } from "./_telemetry";
import { DRAFTING_MAX_OUTPUT_TOKENS, getExecutionProfile, generateChatTitle, prepareContextAndMessages, appendOrchestrationRule, extractAndFormatSources, appendRetrievalContext, extractToolName, executeRequestedTools } from "./_helper";
import { FlowChunkPayload, ToolContext } from "./_schema";
import { userFileSearch, internalDatabaseSearch, webSearch, doctrineSearch, dynamicTools, freeTools, readAttachedDocumentsInOrder } from "../tools/index";
import { logSafeError } from "../../_logging";
import { getActivePseudonymizationVault } from "../../privacy/pseudonymization";
import { extractConversationFilters, stripExclusionClauses } from "../tools/_retrieval";
import {
  anchorCitations, buildCitationRules, collectTurnCitationSources, decisionsCitedInFullTexts, decisionsFromHistory,
} from "./_citations";
import { runFreeLoop } from "./_freeLoop";
import {
  ATTACHMENTS_FULL_CHARS, ATTACHMENTS_MAX_DOCS, ATTACHMENTS_OPENING_CHARS, getFreeProfile, isFreeModeEnabled, RECENT_MESSAGES,
} from "./_freeContext";
import {
  buildReviewInstruction, checkReviewFindings, detectDocumentReviewRequest, parseReviewOutput, renderReview,
  ReviewOutputSchema, type ReviewOutput,
} from "./_review";
import {
  appendPlaceholderList, assessInstructions, buildInstructionChecklist, buildLimitsLine, collectTurnEvidence,
  extractUserInstructions, fixHeadingAgreement, fixTitleAgreement, LIMITS_LABEL,
} from "./_instructions";

/** Revisione di un atto: modello pieno, ragionamento MEDIUM (con HIGH il ragionamento esauriva il limite, task 1). */
const REVIEW_MODEL = "vertexai/gemini-3.5-flash";

interface ToolResponseContext {
  toolResponse?: {
    name?: string;
    output?: unknown;
  };
}

function isToolNamed(tool: unknown, expectedName: string): boolean {
  if (!tool || (typeof tool !== "object" && typeof tool !== "function")) return false;
  const candidate = tool as { name?: unknown; __action?: { name?: unknown } };
  return candidate.name === expectedName || candidate.__action?.name === expectedName;
}

const isQuotaError = (error: unknown): boolean => {
  const e = error as { status?: string; code?: number } | null;
  return e?.status === "RESOURCE_EXHAUSTED" || e?.code === 429;
};

// Vertex restituisce 429 prima di emettere token: riprovare non duplica l'output in streaming.
async function generateWithQuotaRetry<T>(fn: () => Promise<T>, delaysMs: number[] = [2000, 5000]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!isQuotaError(error) || attempt >= delaysMs.length) throw error;
      console.warn(`[legalAgentFlow] 429 da Vertex, nuovo tentativo ${attempt + 1}/${delaysMs.length}`);
      await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]));
    }
  }
}

export const EMPTY_GENERATION_MESSAGE =
  "Non è stato possibile generare la risposta a questa richiesta. Riprova tra qualche istante oppure riformula la domanda in modo più sintetico.";

/** Il modello ha chiuso senza errori ma senza testo (es. budget di token esaurito dal ragionamento). */
export class EmptyGenerationError extends Error {
  constructor() {
    super(EMPTY_GENERATION_MESSAGE);
    this.name = "EmptyGenerationError";
  }
}

/** L'utente ha interrotto prima che comparisse del testo: non c'è nulla da salvare. */
export class StoppedByUserError extends Error {
  constructor() {
    super("Risposta interrotta dall'utente.");
    this.name = "StoppedByUserError";
  }
}

/** Istruzione di continuazione: usata sia in automatico (limite di token) sia dal pulsante "Continua". */
export const CONTINUATION_INSTRUCTION =
  "[SISTEMA - CONTINUAZIONE]: La tua risposta precedente si è interrotta prima della fine. Prosegui esattamente dall'ultimo carattere scritto, anche se è a metà parola o a metà frase, senza ripetere nulla di quanto già scritto, senza premesse né commenti, mantenendo stile e struttura. Non introdurre fonti, sentenze o dati che non compaiano nel contesto della conversazione.";
/** Continuazioni automatiche massime per risposta, oltre alla generazione iniziale. */
const MAX_AUTO_CONTINUATIONS = 2;
/** Motivi di chiusura che indicano un testo non terminato (Genkit: MAX_TOKENS → "length"). */
const INCOMPLETE_FINISH_REASONS = new Set(["length", "interrupted", "aborted"]);

const RETRY_SOURCES_PER_TOOL = 3;
const RETRY_MAX_TOOL_CHARS = 12_000;

interface GenerationLike {
  text?: unknown;
  finishReason?: unknown;
  finishMessage?: unknown;
  usage?: { inputTokens?: number; outputTokens?: number; thoughtsTokens?: number };
}

const rawText = (response: GenerationLike | null | undefined): string =>
  typeof response?.text === "string" ? response.text : "";
const responseText = (response: GenerationLike | null | undefined): string => rawText(response).trim();
const finishReasonOf = (response: GenerationLike | null | undefined): string | undefined =>
  typeof response?.finishReason === "string" ? response.finishReason : undefined;

/** L'ultima domanda "vera" dell'utente nella cronologia: serve a una continuazione per profilo e documenti. */
function lastUserRequest(history: Array<Record<string, unknown>> | undefined): string | null {
  const users = (history ?? []).filter((msg) => msg.role === "user" && typeof msg.content === "string");
  for (let i = users.length - 1; i >= 0; i--) {
    const content = String(users[i].content).trim();
    if (content && !content.startsWith(CONTINUE_PROMPT_PREFIX)) return content;
  }
  return null;
}

/** Parti della risposta già consegnate: messaggi del modello dopo l'ultima richiesta "vera" dell'utente. */
function answerSoFar(history: Array<Record<string, unknown>> | undefined): string {
  const parts: string[] = [];
  for (const msg of [...(history ?? [])].reverse()) {
    const content = typeof msg.content === "string" ? msg.content : "";
    if (msg.role === "user" && !content.trim().startsWith(CONTINUE_PROMPT_PREFIX)) break;
    if (msg.role === "model") parts.unshift(content);
  }
  return parts.join("\n");
}

/** Testo che il frontend invia (e salva come messaggio utente) quando si preme "Continua". */
export const CONTINUE_PROMPT_PREFIX = "Continua la risposta precedente";

const RESULT_ARRAY_KEYS = ["topMatches", "risultati", "results"] as const;

function countOutputItems(output: unknown): number {
  if (Array.isArray(output)) return output.length;
  if (output && typeof output === "object") {
    const record = output as Record<string, unknown>;
    const key = RESULT_ARRAY_KEYS.find((k) => Array.isArray(record[k]));
    return key ? (record[key] as unknown[]).length : 1;
  }
  return output ? 1 : 0;
}

/** Fonti passate al modello: risultati dei tool più gli estratti dei documenti allegati. */
function countSources(toolResponses: ToolResponseContext[], preloaded: unknown[]): number {
  return preloaded.length + toolResponses.reduce((sum, tr) => sum + countOutputItems(tr.toolResponse?.output), 0);
}

/** Per il nuovo tentativo: solo i primi risultati di ogni tool (gli archivi li restituiscono ordinati per pertinenza). */
function compactToolOutput(output: unknown): unknown {
  if (Array.isArray(output)) return output.slice(0, RETRY_SOURCES_PER_TOOL);
  if (typeof output === "string") return output.slice(0, RETRY_MAX_TOOL_CHARS);
  if (output && typeof output === "object") {
    const copy: Record<string, unknown> = { ...(output as Record<string, unknown>) };
    for (const key of RESULT_ARRAY_KEYS) {
      if (Array.isArray(copy[key])) copy[key] = (copy[key] as unknown[]).slice(0, RETRY_SOURCES_PER_TOOL);
    }
    return copy;
  }
  return output;
}

/** Frasi fisse per una ricerca web chiesta dall'utente e rimasta senza risultati. */
export { WEB_NO_RESULTS_NOTICE, WEB_ERROR_NOTICE };

function webSearchInstruction(outcome: WebSearchOutcome | null): string {
  if (outcome === null) return "";
  const common = " Non scrivere che la ricerca è stata svolta \"nei sistemi interni\" o \"nel database interno\": l'utente ha chiesto il web. Non ripetere la risposta precedente.";
  if (outcome === "results") {
    return `\n\n[RICERCA WEB RICHIESTA DALL'UTENTE]: I dati reperiti da [webSearch] provengono dal web. Usali e citali indicando il sito; tieni distinte le fonti web da quelle degli archivi.${common}`;
  }
  const notice = outcome === "empty" ? WEB_NO_RESULTS_NOTICE : WEB_ERROR_NOTICE;
  return `\n\n[RICERCA WEB RICHIESTA DALL'UTENTE]: La ricerca web non ha prodotto risultati utilizzabili. Inizia la risposta con la frase esatta: "${notice}" Poi, se ci sono altri dati reperiti, usali dichiarandone la provenienza.${common}`;
}

export const LOW_CONFIDENCE_NOTICE =
  "Non ho trovato precedenti con pertinenza sufficiente né nell'archivio interno né sul web: le eventuali pronunce citate sono solo affini al quesito e vanno verificate.";
export const LOW_CONFIDENCE_INTERNAL_NOTICE =
  "Non ho trovato precedenti con pertinenza sufficiente nell'archivio interno: le eventuali pronunce citate sono solo affini al quesito e vanno verificate.";
const LOW_CONFIDENCE_INSTRUCTION =
  "\n\n[PERTINENZA BASSA] I provvedimenti dell'archivio interno hanno pertinenza bassa rispetto al quesito: non presentarli come precedenti sul punto e dichiara all'inizio che non risultano precedenti specifici.";

const INTERNAL_SEARCH_NAMES = new Set(["internalDatabaseSearch", "ricerca in banca dati interna"]);

/** Punteggio massimo dei provvedimenti restituiti dalla ricerca interna; searched=false se non è stata eseguita. */
export function internalSearchConfidence(toolResponses: ToolResponseContext[]): { searched: boolean; maxScore: number | null } {
  let searched = false;
  let maxScore: number | null = null;
  for (const tr of toolResponses) {
    if (!INTERNAL_SEARCH_NAMES.has(tr.toolResponse?.name ?? "")) continue;
    searched = true;
    const output = tr.toolResponse?.output;
    for (const item of Array.isArray(output) ? output : [output]) {
      const score = (item as { _score?: unknown } | null)?._score;
      if (typeof score === "number" && Number.isFinite(score)) maxScore = Math.max(maxScore ?? 0, score);
    }
  }
  return { searched, maxScore };
}

function buildSynthesisInstruction(toolResponses: ToolResponseContext[], webOutcome: WebSearchOutcome | null = null, lowConfidence = false): string {
  const toolResultsContext = toolResponses.map((tr) => {
    const name = tr.toolResponse?.name || "archivio";
    const output = tr.toolResponse?.output;
    const content = typeof output === "string" ? output : JSON.stringify(output, null, 2);
    return `--- DATI REPERITI DA [${name}] ---\n${content}`;
  }).join("\n\n");
  const citationRules = buildCitationRules(collectTurnCitationSources(toolResponses.map((tr) => tr.toolResponse?.output)));
  return `[DATI REPERITI DAGLI ARCHIVI/TOOL]:\n${toolResultsContext}${citationRules}\n\n[ISTRUZIONE DI SINTESI]: Rispondi in modo chiaro e strutturato basandoti ESCLUSIVAMENTE sui dati reperiti. Cita nel testo le fonti pertinenti con i riferimenti riconoscibili presenti nei risultati (organo, numero, titolo o URL); se i risultati non contengono fonti verificabili, dichiaralo e non presentare conclusioni non supportate come certe. Fornisci una motivazione sintetica quando utile, senza esporre ragionamenti interni. Non menzionare i nomi dei tool o passaggi tecnici.${webSearchInstruction(webOutcome)}${lowConfidence ? LOW_CONFIDENCE_INSTRUCTION : ""}`;
}

/** Solo metadati (nessun contenuto utente): motivo di chiusura, durata, token e numero di fonti. */
function logEmptyGeneration(details: {
  stage: string;
  attempt: number;
  response: GenerationLike | null;
  durationMs: number;
  sourcesCount: number;
}) {
  const { response } = details;
  console.warn("[legalAgentFlow] Empty generation", JSON.stringify({
    stage: details.stage,
    attempt: details.attempt,
    finishReason: typeof response?.finishReason === "string" ? response.finishReason : undefined,
    finishMessage: typeof response?.finishMessage === "string" ? response.finishMessage.slice(0, 120) : undefined,
    durationMs: details.durationMs,
    inputTokens: response?.usage?.inputTokens,
    outputTokens: response?.usage?.outputTokens,
    thoughtsTokens: response?.usage?.thoughtsTokens,
    sourcesCount: details.sourcesCount,
  }));
}

export const legalAgentFlow = ai.defineFlow(
  {
    name: "legalAgentFlow",
    inputSchema: z.object({
      prompt: z.string().min(1).max(20_000),
      filters: z.array(z.unknown()).optional(),
      docs: z.array(z.string()).optional(),
      history: z.array(z.record(z.string(), z.unknown())).optional(),
      isFirstMessage: z.boolean().optional(),
      userId: z.string().min(1),
      fascicoloId: z.string().nullable().optional(),
      metadatiFascicolo: z.record(z.unknown()).optional(),
      fascicoloTitolo: z.string().nullable().optional(),
      continuation: z.boolean().optional(),
      /** Piano dell'utente: serve a spiegare se una funzione richiesta (es. ricerca approfondita) è inclusa. */
      planId: z.string().optional(),
    }),
    outputSchema: z.object({
      risposta: z.string(),
      fonti: z.array(z.unknown()),
      titoloGenerato: z.string().optional(),
      motivoFine: z.string().optional(),
      incompleta: z.boolean().optional(),
      /** Metadati della risposta (task 9): salvati sul messaggio, non inviati al browser. */
      telemetria: z.record(z.unknown()).optional(),
    }),
    streamSchema: z.object({
      status: z.string().optional(),
      text: z.string().optional(),
      delta: z.string().optional(),
      reset: z.boolean().optional(),
      error: z.any().optional(),
    }),
  },
  async (input, { sendChunk, abortSignal }) => {
    
    // Wrapper sicuro per prevenire crash su disconnessione client
    const safeSend = (payload: FlowChunkPayload | { error: { message: string } }) => {
      try {
        sendChunk(payload as any);
      } catch (e: any) {
        if (e?.code === 'ERR_INVALID_STATE' || e?.message?.includes('already closed')) {
          // Client disconnesso prematuramente: ignoriamo l'errore
        } else {
          logSafeError("LEGAL_AGENT_CHUNK_SEND_FAILED", e);
        }
      }
    };

    const prompt = input.prompt.trim();
    // Pulsante "Continua": profilo e documenti seguono la richiesta originale, non il testo del pulsante.
    const originalRequest = input.continuation ? lastUserRequest(input.history) : null;
    const isContinuation = originalRequest !== null;
    const requestText = originalRequest ?? prompt;
    const promptLower = requestText.toLowerCase();

    safeSend({ status: "Analisi della richiesta..." });

    const flowStart = Date.now();
    const telemetry = new TurnTelemetry();
    const requestTime = new Date();
    const stageTimes: Record<string, number> = {};
    const markStage = (name: string, since: number) => { stageTimes[name] = Date.now() - since; };

    // Consulente libero: il modello decide se e quante volte usare gli strumenti. Spento = percorso precedente.
    const freeMode = isFreeModeEnabled();

    const baseProfile = getExecutionProfile(promptLower, {
      hasDocs: Array.isArray(input.docs) && input.docs.length > 0,
      hasFascicolo: Boolean(input.fascicoloId),
      hasFilters: Array.isArray(input.filters) && input.filters.length > 0,
    });
    const profile = freeMode ? getFreeProfile(baseProfile) : baseProfile;
    const selectedModel = profile.model;

    const titlePromise = input.isFirstMessage
      ? generateChatTitle(prompt, true)
      : Promise.resolve(undefined);

    const messages = prepareContextAndMessages({
      ...input, prompt: isContinuation ? CONTINUATION_INSTRUCTION : prompt, now: requestTime, freeMode,
    });
    if (!freeMode) appendOrchestrationRule(messages);

    const toolContext: ToolContext = {
      userId: input.userId,
      fascicoloId: input.fascicoloId ?? null,
      uiFilters: Array.isArray(input.filters) ? input.filters : [],
      docs: Array.isArray(input.docs) ? input.docs : [],
      dbLimit: profile.dbLimit,
      webLimit: profile.webLimit,
      // Date, giurisdizione ed esclusioni scritte dall'utente valgono per ogni ricerca interna del turno.
      requestFilters: extractConversationFilters(
        requestText,
        // Solo scambi recenti: un criterio di molti messaggi fa non deve filtrare le ricerche di oggi.
        (input.history ?? []).slice(freeMode ? -RECENT_MESSAGES : 0).filter((msg) => msg.role === "user").map((msg) => String(msg.content ?? ""))
      ),
    };
    // Richiesta esplicita di ricerca web: la esegue il sistema in questo turno, non la decide il modello.
    const webRequested = !isContinuation && detectWebSearchRequest(prompt);
    const availableTools = freeMode ? freeTools : dynamicTools.filter((tool) =>
      !(toolContext.docs.length > 0 && isToolNamed(tool, "userFileSearch")) &&
      !(webRequested && isToolNamed(tool, "webSearch"))
    );

    let rawOutputs: any[] = []; 

    // Revisione di un atto allegato: il modello legge l'atto intero, non i soli passaggi simili alla domanda.
    const reviewRequested = !isContinuation && toolContext.docs.length > 0 && detectDocumentReviewRequest(prompt);
    const reviewMaxChars = CFG.maxChars.fullText;
    let reviewDocument: { text: string; truncated: boolean } | null = null;
    if (reviewRequested) {
      safeSend({ status: "Lettura integrale dei documenti allegati..." });
      const readStart = Date.now();
      try {
        const read = await telemetry.tool("lettura_integrale_allegati", "sistema", () =>
          readAttachedDocumentsInOrder(toolContext.docs, input.userId, reviewMaxChars, ...(freeMode ? [{ joinOverlaps: true }] : []))
        );
        if (read.text.trim()) {
          reviewDocument = { text: read.text, truncated: read.truncated };
          rawOutputs = read.chunks;
          appendRetrievalContext(messages, read.text, "Documentazione Allegata (testo integrale)");
        }
      } catch (e) {
        logSafeError("LEGAL_AGENT_REVIEW_DOCUMENT_READ_FAILED", e);
      } finally {
        markStage("reviewReadMs", readStart);
      }
    }

    // Consulente libero: allegati interi se rientrano nel limite; altrimenti l'inizio, poi i passaggi pertinenti qui sotto.
    let attachmentsRead = false;
    if (freeMode && toolContext.docs.length > 0 && !reviewDocument) {
      safeSend({ status: "Lettura dei documenti allegati..." });
      const readStart = Date.now();
      try {
        const read = await telemetry.tool("lettura_integrale_allegati", "sistema", () =>
          readAttachedDocumentsInOrder(toolContext.docs, input.userId, ATTACHMENTS_FULL_CHARS, { maxDocs: ATTACHMENTS_MAX_DOCS, joinOverlaps: true })
        );
        if (read.text.trim() && !read.truncated) {
          attachmentsRead = true;
          rawOutputs = read.chunks;
          const unread = new Set(toolContext.docs).size - new Set(read.chunks.map((chunk) => chunk.documentId)).size;
          const note = unread > 0
            ? `\n\n[${unread} dei documenti allegati non è leggibile o è ancora in elaborazione: dillo all'utente.]`
            : "";
          appendRetrievalContext(messages, `${read.text}${note}`, "Documenti allegati, testo integrale (non serve cercarvi con gli strumenti)");
        } else if (read.text.trim()) {
          appendRetrievalContext(
            messages,
            `${read.text.slice(0, ATTACHMENTS_OPENING_CHARS)}\n\n[I documenti sono troppo lunghi per essere riportati per intero. Qui c'è solo l'inizio; altri passaggi si trovano con 'userFileSearch', anche con più ricerche mirate. Non trarre conclusioni sulle parti non lette e, se la richiesta riguarda l'intero documento, dichiara che l'esame è parziale.]`,
            "Documenti allegati, parte iniziale"
          );
        }
      } catch (e) {
        logSafeError("LEGAL_AGENT_ATTACHMENTS_READ_FAILED", e);
      } finally {
        markStage("attachmentsReadMs", readStart);
      }
    }

    // Pre-caricamento intelligente dei documenti allegati
    if (toolContext.docs.length > 0 && !reviewDocument && !attachmentsRead) {
      safeSend({ status: "Lettura dei documenti allegati..." });
      const preRetrievalStart = Date.now();
      try {
        const documentQuery = requestText.length >= 3
          ? requestText.slice(0, 4000)
          : "Analizza i documenti allegati";
        const preRetrievalOutput = await telemetry.tool("userFileSearch", "sistema", () =>
          userFileSearch({ query: documentQuery }, { context: toolContext })
        );
        
        if (Array.isArray(preRetrievalOutput)) {
          rawOutputs = preRetrievalOutput;
        } else if (preRetrievalOutput && typeof preRetrievalOutput === "object") {
          const po = preRetrievalOutput as any;
          rawOutputs = Array.isArray(po.topMatches) ? po.topMatches 
                     : Array.isArray(po.risultati) ? po.risultati 
                     : Array.isArray(po.results) ? po.results 
                     : [po];
        }

        const noticeText = (item: any): string =>
          typeof item?.message === "string" ? item.message : typeof item?.messaggio === "string" ? item.messaggio : "";
        const isErr = rawOutputs.length > 0 && rawOutputs.every((item) => noticeText(item).includes("Nessun paragrafo") || typeof item?.error === "string");
        
        if (!isErr && rawOutputs.length > 0) {
          const retrievalText = JSON.stringify(preRetrievalOutput);
          appendRetrievalContext(messages, retrievalText, "Documentazione Allegata");
        } else if (isErr) {
          appendRetrievalContext(
            messages,
            "Non è stato possibile recuperare contenuti dai documenti allegati (documenti non accessibili o non ancora elaborati). Informa l'utente e invitalo a verificare il caricamento del file.",
            "Documentazione Allegata"
          );
        }
      } catch (e) {
        logSafeError("LEGAL_AGENT_INITIAL_DOCUMENT_READ_FAILED", e);
      } finally {
        markStage("preRetrievalMs", preRetrievalStart);
      }
    }

    // FIX ANT-ALLUCINAZIONE: L'istruzione in coda "sopravvive" al testo lungo dei PDF allegati.
    // Viene appesa all'ultimissimo messaggio dell'utente per bypassare il 'Recency Bias'.
    const orchestrationReminder = `\n\n[SISTEMA - ISTRUZIONE IMPERATIVA]: Se la richiesta prevede di cercare provvedimenti, sentenze o casi analoghi, DEVI OBBLIGATORIAMENTE USARE ORA il tool 'internalDatabaseSearch' passandogli gli argomenti chiave. È SEVERAMENTE VIETATO inventare giurisprudenza o rispondere affidandoti solo alla memoria. Usa sempre i tool.`;
    
    const lastUserMessage = messages[messages.length - 1];
    if (!freeMode && !isContinuation && !reviewDocument && lastUserMessage && lastUserMessage.role === "user") {
      lastUserMessage.content.push({ text: orchestrationReminder });
    }

    // Istruzioni esplicite dell'utente (strumenti, fonti, domande, prompt): promemoria per il modello qui,
    // verifica sulle fonti e sul testo dopo la bozza.
    const userInstructions = !isContinuation && !reviewDocument ? extractUserInstructions(prompt) : [];
    const instructionChecklist = buildInstructionChecklist(userInstructions);
    if (instructionChecklist && lastUserMessage && lastUserMessage.role === "user") {
      lastUserMessage.content.push({ text: instructionChecklist });
    }
    if (freeMode && webRequested && lastUserMessage && lastUserMessage.role === "user") {
      lastUserMessage.content.push({ text: "\n\n[L'utente chiede una ricerca sul web: usa 'webSearch' in questo turno prima di rispondere.]" });
    }
    let doctrineSearchFailed = false;
    const primaryDomains = getWebDomains("primary");

    let finalResponse: any = null;
    let activeToolResponses: ToolResponseContext[] = [];
    const initialTextChunks: string[] = [];

    let currentStage = "turn1";
    let webOutcome: WebSearchOutcome | null = null;
    // Ricerca interna poco pertinente: null = non valutata; altrimenti esito della ricerca web automatica.
    let lowConfidence: { webOutcome: WebSearchOutcome | null } | null = null;
    let completion: { text: string; reason: string | undefined } = { text: "", reason: undefined };
    let maxInternalScore: number | null = null;
    let unverifiedCitations = 0;
    let cachedTokens = 0;
    // Consulente libero: testo già mostrato all'utente. Se interrompe, diventa la risposta (controllata e salvata).
    let liveText = "";
    let stoppedByUser = false;
    const sendDelta = (delta: string) => {
      liveText += delta;
      safeSend({ delta });
    };
    const liveOptions = freeMode ? {
      ...(abortSignal ? { abortSignal } : {}),
      onChunk: (chunk: any) => {
        if (typeof chunk?.text === "string" && chunk.text.length > 0) sendDelta(chunk.text);
      },
    } : {};

    // Se il modello si ferma per il limite di token, chiede il seguito fino a MAX_AUTO_CONTINUATIONS volte.
    const continueIfCut = async (base: any[], first: GenerationLike, model: string, maxOutputTokens: number, extra: Record<string, unknown> = {}) => {
      let text = rawText(first);
      let reason = finishReasonOf(first);
      for (let i = 0; i < MAX_AUTO_CONTINUATIONS && reason === "length"; i++) {
        currentStage = "continuation";
        safeSend({ status: "Completamento del testo..." });
        const continuationStart = Date.now();
        const next = await telemetry.generation("continuazione_automatica", model, () => generateWithQuotaRetry(() => ai.generate({
          ...liveOptions,
          ...extra,
          model,
          messages: [
            ...base,
            { role: "model" as const, content: [{ text }] },
            { role: "user" as const, content: [{ text: CONTINUATION_INSTRUCTION }] },
          ],
          config: { maxOutputTokens, thinkingConfig: { thinkingLevel: "LOW" } },
        })));
        console.log("[legalAgentFlow] Continuation", JSON.stringify({
          attempt: i + 1, previousFinishReason: reason, finishReason: finishReasonOf(next),
          durationMs: Date.now() - continuationStart, outputTokens: next?.usage?.outputTokens,
          thoughtsTokens: next?.usage?.thoughtsTokens, addedChars: rawText(next).length,
        }));
        reason = finishReasonOf(next);
        if (!rawText(next).trim()) break;
        text += rawText(next);
      }
      return { text, reason };
    };

    try {
      if (isContinuation) {
        currentStage = "continuation";
        safeSend({ status: "Prosecuzione della risposta..." });
        finalResponse = await telemetry.generation("continuazione", profile.synthesisModel, () => generateWithQuotaRetry(() => ai.generate({
          ...liveOptions,
          model: profile.synthesisModel,
          messages,
          config: {
            maxOutputTokens: profile.synthesisMaxOutputTokens,
            thinkingConfig: { thinkingLevel: "LOW" },
          },
        })));
        if (!responseText(finalResponse)) {
          logEmptyGeneration({
            stage: "continuation", attempt: 1, response: finalResponse,
            durationMs: Date.now() - flowStart, sourcesCount: countSources([], rawOutputs),
          });
          throw new EmptyGenerationError();
        }
        completion = await continueIfCut(messages, finalResponse, profile.synthesisModel, profile.synthesisMaxOutputTokens);
      } else if (reviewDocument) {
        currentStage = "review";
        safeSend({ status: "Revisione dell'atto..." });
        const reviewStart = Date.now();
        const reviewMessages = [...messages, { role: "user" as const, content: [{ text: buildReviewInstruction(reviewDocument.truncated) }] }];
        const runReview = (thinkingLevel: "LOW" | "MEDIUM") => telemetry.generation("revisione_atto", REVIEW_MODEL, () => generateWithQuotaRetry(() => ai.generate({
          model: REVIEW_MODEL,
          messages: reviewMessages,
          output: { schema: ReviewOutputSchema },
          config: { maxOutputTokens: DRAFTING_MAX_OUTPUT_TOKENS, thinkingConfig: { thinkingLevel } },
        })));

        finalResponse = await runReview("MEDIUM");
        let review: ReviewOutput | null = parseReviewOutput(finalResponse);
        if (!review) {
          logEmptyGeneration({
            stage: "review", attempt: 1, response: finalResponse,
            durationMs: Date.now() - reviewStart, sourcesCount: countSources([], rawOutputs),
          });
          safeSend({ status: "Revisione dell'atto (nuovo tentativo)..." });
          finalResponse = await runReview("LOW");
          review = parseReviewOutput(finalResponse);
          if (!review) {
            logEmptyGeneration({
              stage: "review", attempt: 2, response: finalResponse,
              durationMs: Date.now() - reviewStart, sourcesCount: countSources([], rawOutputs),
            });
            throw new EmptyGenerationError();
          }
        }

        // Il confronto avviene nello spazio pseudonimizzato: le varianti dello stesso nome hanno lo stesso segnaposto.
        const vault = getActivePseudonymizationVault();
        const check = checkReviewFindings(review.rilievi, {
          sourceText: reviewDocument.text,
          now: requestTime,
          canonical: vault ? (text: string) => vault.pseudonymize(text) : undefined,
        });
        console.log("[legalAgentFlow] Document review", JSON.stringify({
          proposed: review.rilievi.length,
          errori: check.errori.length,
          sospetti: check.sospetti.length,
          formali: check.formali.length,
          declassati: check.declassati,
          scartati: check.scartati.map((item) => `${item.livello}:${item.motivo}`),
          truncated: reviewDocument.truncated,
          chars: reviewDocument.text.length,
          durationMs: Date.now() - reviewStart,
        }));
        // Testo impaginato dal codice: arriva nel risultato finale, non in streaming.
        completion = { text: renderReview(check, { truncated: reviewDocument.truncated, maxChars: reviewMaxChars }), reason: "stop" };
        markStage("reviewMs", reviewStart);
      } else if (freeMode) {
        currentStage = "freeLoop";
        safeSend({ status: "Analisi del quesito..." });
        const loopStart = Date.now();
        const collected: ToolResponseContext[] = [];
        activeToolResponses = collected;
        const loop = await runFreeLoop({
          toolResponses: collected,
          onText: sendDelta,
          onReset: () => {
            liveText = "";
            safeSend({ reset: true });
          },
          signal: abortSignal,
          messages,
          tools: availableTools,
          toolContext,
          profile,
          sendStatus: (status) => safeSend({ status }),
          generate: async (stage, request) => {
            const response = await telemetry.generation(stage, profile.model, () => generateWithQuotaRetry(() => ai.generate(request as any)));
            cachedTokens += response?.usage?.cachedContentTokens ?? 0;
            return response;
          },
          onToolDone: (name, output, durationMs) => telemetry.recordTool(name, "modello", output, durationMs),
        });
        finalResponse = loop.response;
        markStage("freeLoopMs", loopStart);
        if (!responseText(finalResponse)) {
          logEmptyGeneration({
            stage: "freeLoop", attempt: 2, response: finalResponse,
            durationMs: Date.now() - loopStart, sourcesCount: countSources(activeToolResponses, rawOutputs),
          });
          throw new EmptyGenerationError();
        }
        completion = await continueIfCut(loop.messages, finalResponse, profile.model, profile.maxOutputTokens, { tools: availableTools, toolChoice: "none" });
        maxInternalScore = internalSearchConfidence(activeToolResponses).maxScore;
        const webOutputs = activeToolResponses.filter((tr) => tr.toolResponse?.name === "webSearch").map((tr) => tr.toolResponse?.output);
        if (webRequested && webOutputs.length > 0) {
          const outcomes = webOutputs.map(classifyWebSearchOutput);
          webOutcome = outcomes.includes("results") ? "results" : outcomes.includes("empty") ? "empty" : "error";
        }
        doctrineSearchFailed = activeToolResponses.some((tr) => tr.toolResponse?.name === "doctrineSearch" &&
          Array.isArray(tr.toolResponse.output) && tr.toolResponse.output.some((item) => typeof item?.error === "string"));
        console.log("[legalAgentFlow] Free loop", JSON.stringify({
          rounds: loop.rounds, toolCalls: activeToolResponses.length, stoppedBy: loop.stoppedBy, durationMs: Date.now() - loopStart,
        }));
      } else {
        safeSend({ status: "Districando..." });
        const turn1Start = Date.now();

        // PRIMA CHIAMATA LLM (Totalmente Agentica)
        const turn1Response = await telemetry.generation("turno_1", selectedModel, () => generateWithQuotaRetry(() => ai.generate({
          model: selectedModel,
          messages: messages,
          tools: availableTools,
          returnToolRequests: true,
          context: toolContext,
          config: {
            maxOutputTokens: profile.maxOutputTokens,
            thinkingConfig: { thinkingLevel: profile.thinkingLevel },
          },
          onChunk: (chunk: any) => {
            const toolName = extractToolName(chunk);
            if (toolName) {
              safeSend({ status: `Ricerca in corso: ${toolName}...` });
            } else if (typeof chunk?.text === "string" && chunk.text.length > 0) {
              initialTextChunks.push(chunk.text);
            }
          },
        })));

        finalResponse = turn1Response;
        markStage("turn1Ms", turn1Start);

        // ESECUZIONE TOOL E SINTESI (Solo se l'LLM ha deciso di chiamarli)
        if (Array.isArray(turn1Response.toolRequests) && turn1Response.toolRequests.length > 0) {
          safeSend({ status: "Consultazione archivi in corso..." });
          currentStage = "tools";
          const toolsStart = Date.now();

          const toolResponses = await executeRequestedTools(
            turn1Response.toolRequests,
            availableTools,
            toolContext,
            safeSend,
            (name, output, durationMs) => telemetry.recordTool(name, "modello", output, durationMs)
          );
        
          activeToolResponses = toolResponses;
          markStage("toolsMs", toolsStart);
        }

        const isConversational = /^(grazie|ok|chiaro|perfetto|ciao|va bene|ottimo|esatto)[.!?]*$/i.test(promptLower);
        // Con una richiesta web, la banca dati interna si interroga in automatico solo se l'utente la nomina:
        // un follow-up come "cerca sul web" non è una query utile per la ricerca semantica.
        const asksInternalArchives = /\b(?:banch[ae]\s+dati|database|archivi\w*)\b/i.test(prompt);
        if (!isConversational && activeToolResponses.length === 0 && rawOutputs.length === 0 && (!webRequested || asksInternalArchives)) {
          safeSend({ status: "Ricerca delle fonti giuridiche..." });
          currentStage = "fallbackSearch";
          const fallbackStart = Date.now();
          const legalReferenceQuery = !webRequested && /\b(art(?:icolo)?\.?|legge|d\.?\s*lgs\.?|codice|normativa|vigente|aggiornament\w*)\b/i.test(prompt);
          const fallbackToolName = legalReferenceQuery ? "ricerca web" : "ricerca in banca dati interna";
          const sourceQuery = webRequested ? buildWebSearchQuery(prompt, input.history) : prompt.slice(0, 3000);
          const fallbackOutput = legalReferenceQuery
            ? await telemetry.tool("webSearch", "sistema", () => webSearch({ query: sourceQuery, focus: "institutional" }, { context: toolContext }))
            : await telemetry.tool("internalDatabaseSearch", "sistema", () => internalDatabaseSearch({ searchType: "semantic", query: sourceQuery }, { context: toolContext }));
          activeToolResponses = [{
            toolResponse: { name: fallbackToolName, output: fallbackOutput },
          }];
          markStage("fallbackSearchMs", fallbackStart);
        }

        if (webRequested) {
          safeSend({ status: "Ricerca sul web..." });
          currentStage = "requestedWebSearch";
          const webStart = Date.now();
          const webOutput = await telemetry.tool("webSearch", "sistema", () =>
            webSearch({ query: buildWebSearchQuery(prompt, input.history), focus: "all" }, { context: toolContext })
          );
          webOutcome = classifyWebSearchOutput(webOutput);
          activeToolResponses = [{ toolResponse: { name: "webSearch", output: webOutput } }, ...activeToolResponses];
          console.log("[legalAgentFlow] Requested web search", JSON.stringify({
            outcome: webOutcome, results: countOutputItems(webOutput), durationMs: Date.now() - webStart,
          }));
          markStage("requestedWebSearchMs", webStart);
        }

        // Dottrina e fonti primarie chieste dall'utente: se il modello non le ha cercate, le cerca il sistema.
        const turnOutputs = () => activeToolResponses.map((tr) => tr.toolResponse?.output);
        if (userInstructions.includes("dottrina") && !collectTurnEvidence(turnOutputs(), primaryDomains).doctrine) {
          safeSend({ status: "Ricerca nella dottrina..." });
          currentStage = "requestedDoctrineSearch";
          const doctrineStart = Date.now();
          const doctrineOutput = await telemetry.tool("doctrineSearch", "sistema", () =>
            doctrineSearch({ query: (stripExclusionClauses(prompt) || prompt).slice(0, 3000) }, { context: toolContext })
          );
          if (collectTurnEvidence([doctrineOutput], primaryDomains).doctrine) {
            activeToolResponses = [...activeToolResponses, { toolResponse: { name: "doctrineSearch", output: doctrineOutput } }];
          } else {
            doctrineSearchFailed = Array.isArray(doctrineOutput) && doctrineOutput.some((item) => typeof item?.error === "string");
          }
          markStage("requestedDoctrineSearchMs", doctrineStart);
        }
        if (userInstructions.includes("fonti_primarie") && !collectTurnEvidence(turnOutputs(), primaryDomains).primary) {
          safeSend({ status: "Ricerca delle fonti primarie..." });
          currentStage = "requestedPrimarySearch";
          const primaryStart = Date.now();
          const primaryOutput = await telemetry.tool("webSearch", "sistema", () =>
            webSearch({ query: buildWebSearchQuery(prompt, input.history), focus: "primary" }, { context: toolContext })
          );
          if (classifyWebSearchOutput(primaryOutput) === "results") {
            activeToolResponses = [...activeToolResponses, { toolResponse: { name: "webSearch", output: primaryOutput } }];
          }
          markStage("requestedPrimarySearchMs", primaryStart);
        }

        // Pertinenza bassa della ricerca interna: si prova anche il web, se non è già stato consultato nel turno.
        const confidence = internalSearchConfidence(activeToolResponses);
        maxInternalScore = confidence.maxScore;
        const confidentScore = CFG.relevance?.confidentScore ?? 0;
        const webAlreadyUsed = activeToolResponses.some((tr) => tr.toolResponse?.name === "webSearch" || tr.toolResponse?.name === "ricerca web");
        if (!isConversational && confidence.searched && (confidence.maxScore ?? 0) < confidentScore && !webAlreadyUsed) {
          safeSend({ status: "Pertinenza bassa: ricerca anche sul web..." });
          currentStage = "lowConfidenceWebSearch";
          const autoWebStart = Date.now();
          const autoWebOutput = await telemetry.tool("webSearch", "sistema", () => webSearch(
            { query: buildWebSearchQuery(stripExclusionClauses(prompt) || prompt, input.history), focus: "all" },
            { context: { ...toolContext, minWebScore: CFG.relevance?.minWebScore } }
          ));
          const autoWebOutcome = classifyWebSearchOutput(autoWebOutput);
          if (autoWebOutcome === "results") {
            activeToolResponses = [...activeToolResponses, { toolResponse: { name: "webSearch", output: autoWebOutput } }];
          }
          lowConfidence = { webOutcome: autoWebOutcome };
          markStage("lowConfidenceWebSearchMs", autoWebStart);
        }
        console.log("[legalAgentFlow] Retrieval confidence", JSON.stringify({
          searched: confidence.searched,
          maxScore: confidence.maxScore === null ? null : Number(confidence.maxScore.toFixed(3)),
          threshold: confidentScore,
          autoWeb: lowConfidence?.webOutcome ?? null,
        }));

        if (activeToolResponses.length === 0 && initialTextChunks.length > 0) {
          safeSend({ text: initialTextChunks.join("") });
        }

        if (activeToolResponses.length > 0) {
          safeSend({ status: "Sintesi finale..." });
          currentStage = "synthesis";
          const synthesisStart = Date.now();
          let synthesisMessages: any[] = messages;
          const runSynthesis = (toolResponses: ToolResponseContext[], thinkingLevel: typeof profile.thinkingLevel, streamText: boolean) => {
            synthesisMessages = [...messages, { role: "user" as const, content: [{ text: buildSynthesisInstruction(toolResponses, webOutcome, lowConfidence !== null) }] }];
            return telemetry.generation("sintesi", profile.synthesisModel, () => generateWithQuotaRetry(() => ai.generate({
              model: profile.synthesisModel,
              messages: synthesisMessages,
              config: {
                maxOutputTokens: profile.synthesisMaxOutputTokens,
                thinkingConfig: { thinkingLevel },
              },
              onChunk: streamText
                ? (chunk: any) => {
                  if (typeof chunk?.text === "string" && chunk.text.length > 0) safeSend({ text: chunk.text });
                }
                : undefined,
            })));
          };

          finalResponse = await runSynthesis(activeToolResponses, profile.thinkingLevel, true);

          if (!responseText(finalResponse)) {
            logEmptyGeneration({
              stage: "synthesis", attempt: 1, response: finalResponse,
              durationMs: Date.now() - synthesisStart, sourcesCount: countSources(activeToolResponses, rawOutputs),
            });
            // Il ragionamento conta nel limite di token in uscita: il nuovo tentativo ragiona meno e riceve
            // solo le fonti più pertinenti. Il testo non viene trasmesso in streaming (arriva nel risultato finale).
            safeSend({ status: "Sintesi finale (nuovo tentativo)..." });
            const retryStart = Date.now();
            const compactResponses = activeToolResponses.map((tr) => ({
              toolResponse: { ...tr.toolResponse, output: compactToolOutput(tr.toolResponse?.output) },
            }));
            finalResponse = await runSynthesis(compactResponses, "LOW", false);
            if (!responseText(finalResponse)) {
              logEmptyGeneration({
                stage: "synthesis", attempt: 2, response: finalResponse,
                durationMs: Date.now() - retryStart, sourcesCount: countSources(compactResponses, rawOutputs),
              });
              throw new EmptyGenerationError();
            }
          }
          completion = await continueIfCut(synthesisMessages, finalResponse, profile.synthesisModel, profile.synthesisMaxOutputTokens);
          markStage("synthesisMs", synthesisStart);
        } else {
          if (!responseText(finalResponse)) {
            logEmptyGeneration({
              stage: "direct", attempt: 1, response: finalResponse,
              durationMs: Date.now() - flowStart, sourcesCount: countSources([], rawOutputs),
            });
            throw new EmptyGenerationError();
          }
          completion = await continueIfCut(messages, finalResponse, profile.model, profile.maxOutputTokens);
        }
      }

    } catch (error: unknown) {
      if (freeMode && abortSignal?.aborted) {
        if (!liveText.trim()) throw new StoppedByUserError();
        stoppedByUser = true;
        completion = { text: liveText, reason: "interrupted" };
      } else {
        logSafeError("LEGAL_AGENT_GENERATION_FAILED", error);
        // Solo metadati del provider (nessun contenuto utente): servono a diagnosticare errori Vertex/Genkit.
        const providerError = error as { status?: unknown; code?: unknown; name?: unknown } | null;
        console.error("[legalAgentFlow] Generation failure detail", JSON.stringify({
          stage: currentStage,
          status: typeof providerError?.status === "string" ? providerError.status : undefined,
          code: typeof providerError?.code === "number" || typeof providerError?.code === "string" ? providerError.code : undefined,
          name: typeof providerError?.name === "string" ? providerError.name.slice(0, 60) : undefined,
          durationMs: Date.now() - flowStart,
          sourcesCount: countSources(activeToolResponses, rawOutputs),
        }));
        const msg = error instanceof EmptyGenerationError
          ? EMPTY_GENERATION_MESSAGE
          : isQuotaError(error)
            ? "Il servizio AI è temporaneamente sovraccarico. Riprova tra qualche istante."
            : "Il motore neurale ha incontrato un errore imprevisto durante l'elaborazione.";
        safeSend({ error: { message: msg } }); 
        throw new Error(msg);
      }
    }

    // Pertinenza bassa: dichiarata in apertura se nemmeno il web ha dato fonti pertinenti.
    if (lowConfidence && lowConfidence.webOutcome !== "results") {
      const notice = lowConfidence.webOutcome === "error" ? LOW_CONFIDENCE_INTERNAL_NOTICE : LOW_CONFIDENCE_NOTICE;
      if (!completion.text.startsWith(notice)) completion = { ...completion, text: `${notice}\n\n${completion.text}` };
    }

    // Garanzia deterministica: una ricerca web richiesta e rimasta senza risultati è sempre dichiarata.
    if (webOutcome === "empty" || webOutcome === "error") {
      const notice = webOutcome === "empty" ? WEB_NO_RESULTS_NOTICE : WEB_ERROR_NOTICE;
      if (!completion.text.toLowerCase().includes(notice.toLowerCase().replace(/\.$/, ""))) {
        completion = { ...completion, text: `${notice}\n\n${completion.text}` };
      }
    }

    const generatedTitle = await titlePromise;
    const titoloGenerato = typeof generatedTitle === "string" ? fixTitleAgreement(generatedTitle) : generatedTitle;
    console.log("[legalAgentFlow] Timing", JSON.stringify({ ...stageTimes, totalMs: Date.now() - flowStart }));
    const sourceMessages = finalResponse?.messages ?? messages;

    // Ancoraggio delle citazioni: numeri di provvedimenti e massime virgolettate verificati sulle fonti del turno.
    // La revisione dell'atto ha un testo impaginato dal codice e non cita giurisprudenza.
    let citedDecisions = new Set<string>();
    if (!reviewDocument) {
      const toolOutputs = [
        ...activeToolResponses.map((tr) => tr.toolResponse?.output),
        ...(Array.isArray(sourceMessages) ? sourceMessages : [])
          .filter((msg: any) => msg?.role === "tool")
          .flatMap((msg: any) => (msg.content ?? []).map((part: any) => part?.toolResponse?.output)),
        rawOutputs,
      ];
      const citationSources = collectTurnCitationSources(toolOutputs);
      const check = anchorCitations(completion.text, {
        knownDecisions: new Set([
          ...citationSources.decisions.keys(),
          ...decisionsFromHistory(input.history),
          ...(freeMode ? decisionsCitedInFullTexts(toolOutputs) : []),
        ]),
        literalTexts: citationSources.literalTexts,
      });
      completion = { ...completion, text: check.text };
      citedDecisions = new Set(check.verified);
      unverifiedCitations = check.unverified.length;
      console.log("[legalAgentFlow] Citation check", JSON.stringify({
        sources: citationSources.decisions.size,
        fullRead: Array.from(citationSources.decisions.values()).filter((d) => d.status === "integrale").length,
        verified: check.verified.length,
        unverified: check.unverified.length,
        dequoted: check.dequoted,
      }));
    }
    
    // Un testo interrotto non riceve l'elenco dei segnaposto in coda: il "Continua" deve riprendere dall'ultima parola.
    const answerIncomplete = completion.reason !== undefined && INCOMPLETE_FINISH_REASONS.has(completion.reason);

    // Secondo controllo delle istruzioni esplicite: ciò che non è stato eseguito si dichiara nella prima riga.
    if (!reviewDocument && !isContinuation && !stoppedByUser) {
      const turnToolOutputs = [
        ...activeToolResponses.map((tr) => tr.toolResponse?.output),
        ...(Array.isArray(sourceMessages) ? sourceMessages : [])
          .filter((msg: any) => msg?.role === "tool")
          .flatMap((msg: any) => (msg.content ?? []).map((part: any) => part?.toolResponse?.output)),
      ];
      const assessment = assessInstructions(userInstructions, {
        evidence: collectTurnEvidence(turnToolOutputs, primaryDomains),
        answer: completion.text,
        planId: input.planId,
        doctrineSearchFailed,
        doctrineSearched: freeMode ? activeToolResponses.some((tr) => tr.toolResponse?.name === "doctrineSearch") : undefined,
      });
      const limitsLine = buildLimitsLine(assessment.limits);
      let text = fixHeadingAgreement(completion.text);
      if (!answerIncomplete) text = appendPlaceholderList(text);
      if (limitsLine && !text.startsWith(LIMITS_LABEL)) text = `${limitsLine}\n\n${text}`;
      completion = { ...completion, text };
      if (userInstructions.length > 0) {
        console.log("[legalAgentFlow] User instructions", JSON.stringify(assessment.outcome));
      }
    } else if (isContinuation && !answerIncomplete) {
      // "Continua" che completa il testo: l'elenco copre anche i segnaposto delle parti già consegnate.
      completion = { ...completion, text: appendPlaceholderList(completion.text, answerSoFar(input.history)) };
    }

    // Estrazione Fonti Combinata 
    const defaultSourceType = toolContext.docs.length > 0 ? "documento_allegato" : "database_interno";
    const fontiFinali = extractAndFormatSources(sourceMessages, rawOutputs, defaultSourceType, activeToolResponses, {
      citedDecisions, ...(freeMode ? { minSources: CFG.limits.maxSources } : {}),
    });

    const telemetria = telemetry.finish({
      finishReason: completion.reason,
      fonti: fontiFinali,
      maxInternalScore,
      threshold: CFG.relevance?.confidentScore ?? 0,
      webRequested,
      attachments: toolContext.docs.length,
      unverifiedCitations,
      continuation: isContinuation,
      planId: input.planId,
    });

    if (freeMode) {
      // Costo della risposta: solo conteggi, per misurare la media prima della messa in produzione.
      console.log("[legalAgentFlow] Usage", JSON.stringify({
        generazioni: telemetria.generazioni.length, strumenti: telemetria.strumenti.length,
        tokenIngresso: telemetria.token_ingresso, tokenCache: cachedTokens,
        tokenUscita: telemetria.token_uscita, tokenRagionamento: telemetria.token_ragionamento,
        allegati: toolContext.docs.length, allegatiInteri: attachmentsRead, durataMs: telemetria.durata_ms,
      }));
    }

    return {
      // Un testo vuoto non arriva qui: viene trasformato in EmptyGenerationError nel blocco di generazione.
      risposta: completion.text,
      fonti: fontiFinali,
      titoloGenerato,
      motivoFine: completion.reason,
      incompleta: completion.reason !== undefined && INCOMPLETE_FINISH_REASONS.has(completion.reason),
      telemetria: telemetria as unknown as Record<string, unknown>,
    };
  }
);
