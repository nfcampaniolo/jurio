import { Request, Response } from "express";
import { FieldValue } from "firebase-admin/firestore";
import {
  consumeMonthlyFeature,
  corsHandlerWordAddin,
  readMonthlyFeatureCount,
  validateUserPlanAndLimits,
  withSecureApiEndpoint,
} from "../../_utils";
import { JurioFeatureType, WORD_AI_MONTHLY_FEATURE, WORD_AI_MONTHLY_LIMITS, wordPlanTier } from "../../_constants";
import { getDb } from "../../_deps";
import { logSafeError } from "../../_logging";
import {
  valutaInformazioniMancanti,
  wordAskFlow,
  wordCaseLawFlow,
  wordQuoteFlow,
  wordRedraftFlow,
  wordReviewFlow,
} from "./flow";
import { InformazioneGiro, MAX_GIRI_DOMANDE, MAX_INFORMAZIONI, RichiestaInformazioni } from "./_schema";
import { SEARCH_MODES, SearchMode, searchJurioDatabase } from "./_search";
import { PLAYBOOK_PROMPT_TYPE, WRITING_PROMPT_TYPE } from "../../support/wordPromptTypes";
import { DICTATION_MAX_BYTES, isSupportedWav, transcribeDictation } from "./_dictation";
import {
  DocumentiLetti,
  DocumentoSelezionato,
  MAX_DOCUMENTI,
  elencaDocumenti,
  leggiDocumentiUtente,
  verificaDocumenti,
} from "./_documents";
import { outcomeOfError, wordUsageRecorder } from "./_usage";

const db = getDb();

/** Azioni con modello generativo → feature per i limiti giornalieri. Consumano anche il tetto AI mensile. */
const AI_ACTIONS = {
  research: "research_agent",
  review: "review_agent",
  redraft: "redraft_agent",
  ask: "ask_agent",
  case_law: "case_law_agent",
} as const satisfies Record<string, JurioFeatureType>;

/** Azioni senza modello generativo: non toccano il tetto AI mensile. */
const DATA_ACTIONS = [
  "usage",
  "writing_prompts",
  "save_writing_prompt",
  "playbooks",
  "save_playbook",
  "documents",
  "search",
  "transcribe",
] as const;

type AiAction = keyof typeof AI_ACTIONS;
type DataAction = (typeof DATA_ACTIONS)[number];

/** Tetti all'input: proteggono costi del modello e tempi di risposta. */
export const WORD_LIMITS = {
  researchContextChars: 10_000,
  reviewTotalChars: 200_000,
  reviewMaxChunks: 200,
  redraftTextChars: 30_000,
  instructionChars: 2_000,
  /** Istruzioni di scrittura e di revisione (scritte o salvate come playbook): più ampie delle direttive brevi. */
  writingInstructionChars: 10_000,
  askQuestionChars: 2_000,
  askDocumentChars: 60_000,
  askHistoryTurns: 10,
  askTurnChars: 4_000,
  caseLawDocumentChars: 120_000,
  searchQueryChars: 1_500,
  criteriaChars: 20_000,
  /** Istruzioni di scrittura e playbook salvati: stessi limiti per titolo, obiettivo e numero per utente. */
  writingPromptTitleChars: 120,
  writingPromptObjectiveChars: 1_000,
  writingPromptsPerUser: 50,
  questionChars: 300,
  answerChars: 1_000,
} as const;

const STREAM_ERROR_MESSAGE = "Si è verificato un errore durante l'elaborazione. Riprova tra qualche istante.";
export const MONTHLY_AI_QUOTA_MESSAGE =
  "Hai utilizzato tutte le richieste AI del mese incluse nel tuo piano. Gli strumenti senza AI restano disponibili; per un uso continuativo dell'AI passa al piano Business.";

class BadRequest extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const has = (obj: object, key: unknown): boolean =>
  typeof key === "string" && Object.prototype.hasOwnProperty.call(obj, key);

function isAiAction(action: unknown): action is AiAction {
  return has(AI_ACTIONS, action);
}

function isDataAction(action: unknown): action is DataAction {
  return typeof action === "string" && (DATA_ACTIONS as readonly string[]).includes(action);
}

function optionalString(value: unknown, field: string, max: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new BadRequest(`Il campo '${field}' deve essere una stringa.`);
  if (value.length > max) throw new BadRequest(`Il campo '${field}' supera ${max} caratteri.`, 413);
  return value;
}

function requiredString(value: unknown, field: string, max: number): string {
  const s = optionalString(value, field, max);
  if (!s.trim()) throw new BadRequest(`Il parametro '${field}' è obbligatorio.`);
  return s;
}

function parseChunks(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((c) => typeof c === "string")) {
    throw new BadRequest("Per la review serve un array di chunks.");
  }
  if (value.length > WORD_LIMITS.reviewMaxChunks) {
    throw new BadRequest(`Troppi blocchi di testo (massimo ${WORD_LIMITS.reviewMaxChunks}).`, 413);
  }
  const total = value.reduce((sum, c) => sum + c.length, 0);
  if (total > WORD_LIMITS.reviewTotalChars) {
    throw new BadRequest(`Il documento supera ${WORD_LIMITS.reviewTotalChars} caratteri: analizza una sezione alla volta.`, 413);
  }
  if (!value.some((c) => c.trim())) throw new BadRequest("Il testo da analizzare è vuoto.");
  return value;
}

function parseHistory(value: unknown): { role: "user" | "model"; text: string }[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new BadRequest("La cronologia deve essere un array.");
  return value.slice(-WORD_LIMITS.askHistoryTurns).map((turn) => {
    const role = (turn as { role?: unknown })?.role;
    const text = (turn as { text?: unknown })?.text;
    if ((role !== "user" && role !== "model") || typeof text !== "string") {
      throw new BadRequest("Cronologia non valida.");
    }
    return { role, text: text.slice(0, WORD_LIMITS.askTurnChars) };
  });
}

/** Domande dei giri precedenti con le risposte dell'avvocato ("" = lasciata senza risposta). */
function parseInformazioni(value: unknown): InformazioneGiro[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_INFORMAZIONI) {
    throw new BadRequest(`Le informazioni aggiuntive devono essere al massimo ${MAX_INFORMAZIONI}.`);
  }
  return value
    .map((item) => ({
      domanda: optionalString((item as { domanda?: unknown })?.domanda, "domanda", WORD_LIMITS.questionChars).trim(),
      risposta: optionalString((item as { risposta?: unknown })?.risposta, "risposta", WORD_LIMITS.answerChars).trim(),
    }))
    .filter((i) => i.domanda);
}

const DOC_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Documenti dell'utente selezionati nel pannello (id), al massimo MAX_DOCUMENTI. */
function parseDocs(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && DOC_ID.test(v))) {
    throw new BadRequest("Documenti selezionati non validi.");
  }
  const ids = Array.from(new Set(value as string[]));
  if (ids.length > MAX_DOCUMENTI) throw new BadRequest(`Puoi selezionare al massimo ${MAX_DOCUMENTI} documenti.`);
  return ids;
}

/** Giri di domande già fatti (0 alla prima richiesta). */
function parseGiro(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100) {
    throw new BadRequest("Il parametro 'giro' non è valido.");
  }
  return value;
}

const PROMPT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Prompt semplici dell'add-in Word (titolo, obiettivo, testo), pubblici in `prompt_list` (creati
 * direttamente nel DB) o personali in `register/{uid}/prompts` (salvati dall'add-in). Ogni tipo
 * serve a UN solo strumento e tutti gli altri consumatori dei prompt (prompt builder, analisi
 * documenti, MCP, web app) li escludono:
 * - "scrittura": istruzioni della redazione con fonti;
 * - "playbook": criteri della revisione con semaforo (scanner documentale).
 */
export { PLAYBOOK_PROMPT_TYPE, WRITING_PROMPT_TYPE };
type WordPromptType = typeof WRITING_PROMPT_TYPE | typeof PLAYBOOK_PROMPT_TYPE;

const WORD_PROMPT_LABELS: Record<WordPromptType, {
  personale: string;
  pubblico: string;
  idNonValido: string;
  nonTrovato: string;
  troppi: string;
}> = {
  scrittura: {
    personale: "Istruzioni",
    pubblico: "Istruzioni Jurio",
    idNonValido: "Identificativo delle istruzioni non valido.",
    nonTrovato: "Istruzioni non trovate.",
    troppi: `Hai raggiunto il massimo di ${WORD_LIMITS.writingPromptsPerUser} istruzioni salvate: eliminane qualcuna dalla sezione Prompt di Jurio.`,
  },
  playbook: {
    personale: "Playbook",
    pubblico: "Playbook Jurio",
    idNonValido: "Identificativo del playbook non valido.",
    nonTrovato: "Playbook non trovato.",
    troppi: `Hai raggiunto il massimo di ${WORD_LIMITS.writingPromptsPerUser} playbook salvati: eliminane qualcuno dalla sezione Prompt di Jurio.`,
  },
};

const hasText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** Testo di un prompt pubblico: prima `content`, poi `chatContent`. */
const publicPromptText = (d: Record<string, unknown> | undefined): string | undefined =>
  hasText(d?.content) ? d.content : hasText(d?.chatContent) ? d.chatContent : undefined;

/** Un prompt del tipo richiesto per id: prima quello personale, poi quello pubblico di Jurio. */
async function loadWordPrompt(
  uid: string,
  type: WordPromptType,
  promptId: string
): Promise<{ titolo: string; testo: string }> {
  const labels = WORD_PROMPT_LABELS[type];
  if (!PROMPT_ID.test(promptId)) throw new BadRequest(labels.idNonValido);

  const personal = await db.collection("register").doc(uid).collection("prompts").doc(promptId).get();
  const pd = personal.exists ? personal.data() : undefined;
  if (pd?.type === type && hasText(pd?.content)) {
    return { titolo: String(pd.title || labels.personale), testo: pd.content.slice(0, WORD_LIMITS.writingInstructionChars) };
  }

  const pub = await db.collection("prompt_list").doc(promptId).get();
  const d = pub.exists ? pub.data() : undefined;
  const testo = d?.type === type ? publicPromptText(d) : undefined;
  if (testo) {
    return { titolo: String(d?.title || labels.pubblico), testo: testo.slice(0, WORD_LIMITS.criteriaChars) };
  }
  throw new BadRequest(labels.nonTrovato, 404);
}

/** Elenco per il pannello: pubblici di Jurio e personali del tipo richiesto, per titolo. */
async function listWordPrompts(uid: string, type: WordPromptType) {
  const labels = WORD_PROMPT_LABELS[type];
  await loadUser(uid);
  const [pubblici, personali] = await Promise.all([
    db.collection("prompt_list").where("type", "==", type).select("title", "type", "objective", "content", "chatContent").get(),
    db.collection("register").doc(uid).collection("prompts").where("type", "==", type)
      .select("title", "type", "objective", "content").get(),
  ]);
  const opzione = (id: string, d: FirebaseFirestore.DocumentData, titolo: string) => ({
    id,
    titolo: String(d.title || titolo),
    obiettivo: String(d.objective || ""),
  });
  return {
    jurio: pubblici.docs
      .filter((d) => d.data().type === type && publicPromptText(d.data()))
      .map((d) => opzione(d.id, d.data(), "Senza titolo"))
      .sort(byTitolo),
    personali: personali.docs
      .filter((d) => d.data().type === type && hasText(d.data().content))
      .map((d) => opzione(d.id, d.data(), labels.personale))
      .sort(byTitolo),
  };
}

/** Salvataggio dall'add-in: titolo, obiettivo e testo obbligatori, al massimo writingPromptsPerUser per tipo. */
async function saveWordPrompt(uid: string, type: WordPromptType, body: Record<string, unknown>) {
  const titolo = requiredString(body.titolo, "titolo", WORD_LIMITS.writingPromptTitleChars).trim();
  const obiettivo = requiredString(body.obiettivo, "obiettivo", WORD_LIMITS.writingPromptObjectiveChars).trim();
  const testo = requiredString(body.testo, "testo", WORD_LIMITS.writingInstructionChars).trim();
  await loadUser(uid);
  const prompts = db.collection("register").doc(uid).collection("prompts");
  const esistenti = await prompts.where("type", "==", type).count().get();
  if (esistenti.data().count >= WORD_LIMITS.writingPromptsPerUser) {
    throw new BadRequest(WORD_PROMPT_LABELS[type].troppi, 409);
  }
  const ref = await prompts.add({
    type,
    title: titolo,
    objective: obiettivo,
    content: testo,
    createdAt: FieldValue.serverTimestamp(),
  });
  return { id: ref.id, titolo, obiettivo };
}

const byTitolo = (a: { titolo: string }, b: { titolo: string }) => a.titolo.localeCompare(b.titolo, "it");

/** Verifica che l'utente possa usare il fascicolo come contesto (proprietario o condiviso). */
async function assertFascicoloAccess(fascicoloId: string, uid: string): Promise<void> {
  const snap = await db.collection("fascicoli").doc(fascicoloId).get();
  const data = snap.exists ? snap.data() : undefined;
  const allowed = data && (data.user === uid || (Array.isArray(data.visibleTo) && data.visibleTo.includes(uid)));
  if (!allowed) throw new Error("FORBIDDEN");
}

async function loadUser(uid: string) {
  const userSnap = await db.collection("register").doc(uid).get();
  if (!userSnap.exists) throw new Error("NOT_FOUND");
  return { userSnap, planId: String(userSnap.data()?.planId ?? "") };
}

function openSse(res: Response): void {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
}

async function streamFlowResponse<T, Output>(
  startFlow: () => { stream: AsyncIterable<T>; output: Promise<Output> },
  res: Response,
  isClientDisconnected: () => boolean,
  /** Chiamata prima di chiudere lo stream, con l'esito (es. tracciamento d'uso). Non deve lanciare. */
  beforeEnd: (failed: boolean) => Promise<void> = async () => {}
): Promise<void> {
  let failed = false;
  try {
    const flowStream = startFlow();
    for await (const chunk of flowStream.stream) {
      if (isClientDisconnected() || res.writableEnded) break;
      res.write(`data: ${JSON.stringify({ message: chunk })}\n\n`);
    }

    if (isClientDisconnected()) return;

    const finalOutput = await flowStream.output;
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ result: finalOutput })}\n\n`);
    }
  } catch (err) {
    // Gli header SSE sono già inviati: l'errore va comunicato come evento, non come status HTTP.
    logSafeError("WORD_AGENT_STREAM_FAILED", err);
    failed = true;
    if (!res.writableEnded && !isClientDisconnected()) {
      res.write(`data: ${JSON.stringify({ error: { message: STREAM_ERROR_MESSAGE } })}\n\n`);
    }
  } finally {
    await beforeEnd(failed);
    if (!res.writableEnded) {
      res.write("data: [DONE]\n\n");
      res.end();
    }
  }
}

// ─────────────────────────────────────────────
// Azioni senza AI
// ─────────────────────────────────────────────

interface DataReply {
  status: number;
  body: unknown;
}

async function handleDataAction(action: DataAction, body: Record<string, unknown>, uid: string): Promise<DataReply> {
  if (action === "usage") {
    const { planId } = await loadUser(uid);
    const limiteMensile = WORD_AI_MONTHLY_LIMITS[planId] ?? null;
    const usateMese = await readMonthlyFeatureCount(uid, WORD_AI_MONTHLY_FEATURE);
    return { status: 200, body: { piano: wordPlanTier(planId), ai: { limiteMensile, usateMese } } };
  }

  if (action === "writing_prompts" || action === "playbooks") {
    const type = action === "playbooks" ? PLAYBOOK_PROMPT_TYPE : WRITING_PROMPT_TYPE;
    return { status: 200, body: await listWordPrompts(uid, type) };
  }

  if (action === "save_writing_prompt" || action === "save_playbook") {
    const type = action === "save_playbook" ? PLAYBOOK_PROMPT_TYPE : WRITING_PROMPT_TYPE;
    return { status: 201, body: await saveWordPrompt(uid, type, body) };
  }

  if (action === "documents") {
    await loadUser(uid);
    return { status: 200, body: { documenti: await elencaDocumenti(uid), max: MAX_DOCUMENTI } };
  }

  if (action === "transcribe") {
    const audio = body.audio;
    if (typeof audio !== "string" || !audio) throw new BadRequest("Registrazione mancante.");
    if (audio.length > Math.ceil(DICTATION_MAX_BYTES / 3) * 4 + 4) {
      throw new BadRequest("La registrazione supera la durata massima di 60 secondi.", 413);
    }
    const wav = Buffer.from(audio, "base64");
    if (!isSupportedWav(wav)) throw new BadRequest("Formato audio non supportato.");
    const { userSnap } = await loadUser(uid);
    await validateUserPlanAndLimits(uid, "word_dictation", userSnap);
    return { status: 200, body: { testo: await transcribeDictation(wav) } };
  }

  // search
  const mode = body.mode;
  if (typeof mode !== "string" || !(SEARCH_MODES as readonly string[]).includes(mode)) {
    throw new BadRequest("Modalità di ricerca non valida.");
  }
  const query = requiredString(body.query, "query", WORD_LIMITS.searchQueryChars).trim();
  const { userSnap } = await loadUser(uid);
  await validateUserPlanAndLimits(uid, "research", userSnap);
  const esito = await searchJurioDatabase({ mode: mode as SearchMode, query, userId: uid, limit: 10 });
  return { status: 200, body: esito };
}

// ─────────────────────────────────────────────
// Azioni con AI
// ─────────────────────────────────────────────

type FlowStarter = () => { stream: AsyncIterable<unknown>; output: Promise<unknown> };

interface PreparedAction {
  start: FlowStarter;
  /** Solo redazione con fonti al primo giro: domande sulle informazioni mancanti, senza tetto AI mensile. */
  domande?: () => Promise<(RichiestaInformazioni & { giro: number; maxGiri: number }) | null>;
  /** Lavoro da fare solo dopo i controlli di piano e limiti (es. lettura dei documenti dell'utente). */
  prepara?: () => Promise<void>;
}

/** Documenti di Jurio scelti nel pannello: verificati subito (prima di quote e limiti), letti dopo. */
async function documentiSelezionati(uid: string, body: Record<string, unknown>): Promise<DocumentoSelezionato[]> {
  const selezionati = await verificaDocumenti(uid, parseDocs(body.docs));
  if (!selezionati) throw new BadRequest("Uno dei documenti selezionati non esiste più o non è accessibile.", 404);
  return selezionati;
}

/** Lettura dei documenti selezionati (stessa logica degli allegati della chat) rimandata a dopo i controlli di piano. */
function letturaDocumenti(uid: string, selezionati: DocumentoSelezionato[], query: string) {
  const stato: { documenti: DocumentiLetti | null } = { documenti: null };
  const prepara = selezionati.length
    ? async () => {
        stato.documenti = await leggiDocumentiUtente(uid, selezionati, query);
      }
    : undefined;
  return { stato, prepara };
}

async function prepareAiAction(action: AiAction, body: Record<string, unknown>, uid: string): Promise<PreparedAction> {
  if (action === "research") {
    const contesto = requiredString(body.contesto, "contesto", WORD_LIMITS.researchContextChars);
    const promptIndirizzamento = optionalString(body.promptIndirizzamento, "promptIndirizzamento", WORD_LIMITS.writingInstructionChars);
    const filters = Array.isArray(body.filters) ? body.filters : [];
    const promptId = optionalString(body.promptId, "promptId", 128).trim();
    // O un modello di istruzioni o istruzioni scritte dall'utente: mai entrambi.
    if (promptId && promptIndirizzamento.trim()) {
      throw new BadRequest("Scegli un modello oppure scrivi le tue istruzioni, non entrambi.");
    }
    const informazioni = parseInformazioni(body.informazioni);
    const giro = parseGiro(body.giro);
    // Domande fino a MAX_GIRI_DOMANDE giri; poi, o con "Redigi comunque", si redige sempre con [●] per i dati mancanti.
    const puoChiedere = body.redigiComunque !== true && giro < MAX_GIRI_DOMANDE;
    const istruzioni = promptId ? await loadWordPrompt(uid, WRITING_PROMPT_TYPE, promptId) : null;
    const risposte = informazioni.filter((i) => i.risposta);
    const selezionati = await documentiSelezionati(uid, body);

    // Letti una sola volta e condivisi da domande e redazione (le domande non chiedono ciò che è nei documenti).
    const queryDocumenti = [contesto, istruzioni?.testo ?? "", promptIndirizzamento].join("\n").trim();
    const lettura = letturaDocumenti(uid, selezionati, queryDocumenti);
    return {
      prepara: lettura.prepara,
      start: () =>
        wordQuoteFlow.stream({
          contesto,
          promptIndirizzamento,
          istruzioni,
          informazioni: risposte,
          documenti: lettura.stato.documenti,
          filters,
          userId: uid,
        }),
      domande: puoChiedere
        ? async () => {
            const richiesta = await valutaInformazioniMancanti({
              contesto,
              istruzioni,
              promptIndirizzamento,
              informazioni,
              documenti: lettura.stato.documenti?.testo ?? null,
            });
            return richiesta ? { ...richiesta, giro: giro + 1, maxGiri: MAX_GIRI_DOMANDE } : null;
          }
        : undefined,
    };
  }
  if (action === "redraft") {
    const text = requiredString(body.text, "text", WORD_LIMITS.redraftTextChars);
    const promptDirettiva = optionalString(body.promptDirettiva, "promptDirettiva", WORD_LIMITS.instructionChars);
    const fascicoloId = await fascicoloSelezionato(body, uid);
    const lettura = letturaDocumenti(uid, await documentiSelezionati(uid, body), `${promptDirettiva}\n${text}`.trim());
    return {
      prepara: lettura.prepara,
      start: () =>
        wordRedraftFlow.stream({ text, promptDirettiva, fascicoloId, documenti: lettura.stato.documenti, userId: uid }),
    };
  }
  if (action === "ask") {
    const domanda = requiredString(body.domanda, "domanda", WORD_LIMITS.askQuestionChars);
    const documento = optionalString(body.documento, "documento", WORD_LIMITS.askDocumentChars);
    const cronologia = parseHistory(body.cronologia);
    const fascicoloId = await fascicoloSelezionato(body, uid);
    const lettura = letturaDocumenti(uid, await documentiSelezionati(uid, body), domanda);
    return {
      prepara: lettura.prepara,
      start: () =>
        wordAskFlow.stream({ domanda, documento, cronologia, fascicoloId, documenti: lettura.stato.documenti, userId: uid }),
    };
  }
  return { start: await prepareFlowStarter(action, body, uid) };
}

/** Fascicolo di contesto facoltativo: null se assente, FORBIDDEN se non accessibile. */
async function fascicoloSelezionato(body: Record<string, unknown>, uid: string): Promise<string | null> {
  const fascicoloId = optionalString(body.fascicoloId, "fascicoloId", 200).trim() || null;
  if (fascicoloId) await assertFascicoloAccess(fascicoloId, uid);
  return fascicoloId;
}

async function prepareFlowStarter(
  action: Exclude<AiAction, "research" | "redraft" | "ask">,
  body: Record<string, unknown>,
  uid: string
): Promise<FlowStarter> {
  switch (action) {
    case "review": {
      const chunks = parseChunks(body.chunks);
      // Istruzioni scritte (salvabili come playbook): stesso tetto dei playbook salvati.
      const promptIndirizzamento = optionalString(body.promptIndirizzamento, "promptIndirizzamento", WORD_LIMITS.writingInstructionChars);
      const promptId = optionalString(body.promptId, "promptId", 128).trim();
      // O un playbook o istruzioni scritte dall'utente: mai entrambi.
      if (promptId && promptIndirizzamento.trim()) {
        throw new BadRequest("Scegli un playbook oppure scrivi le tue istruzioni, non entrambi.");
      }
      const criteri = promptId ? await loadWordPrompt(uid, PLAYBOOK_PROMPT_TYPE, promptId) : null;
      return () => wordReviewFlow.stream({ chunks, promptIndirizzamento, criteri, userId: uid });
    }
    case "case_law": {
      const documento = requiredString(body.documento, "documento", WORD_LIMITS.caseLawDocumentChars);
      return () => wordCaseLawFlow.stream({ documento, userId: uid });
    }
  }
}

export async function executeWordAgent(req: Request, res: Response): Promise<any> {
  return withSecureApiEndpoint(
    req,
    res,
    async (uid): Promise<void> => {
      let clientDisconnected = false;
      req.on("close", () => {
        clientDisconnected = true;
      });

      const body = (req.body ?? {}) as Record<string, unknown>;
      const action = body.action;
      if (!isAiAction(action) && !isDataAction(action)) {
        res.status(400).json({ error: "Bad Request", details: "Parametro 'action' mancante o non valido." });
        return;
      }

      // Tracciamento d'uso (word_usage): l'esito si registra sempre PRIMA di inviare la risposta.
      const usage = wordUsageRecorder(uid, action, body.client);

      try {
        if (isDataAction(action)) {
          const reply = await handleDataAction(action, body, uid);
          await usage.record("ok");
          res.status(reply.status).json(reply.body);
          return;
        }

        // 1. Validazione dell'input PRIMA di consumare quota e di aprire lo stream
        const prepared = await prepareAiAction(action, body, uid);

        // 2. Piano e limiti giornalieri per azione
        const { userSnap, planId } = await loadUser(uid);
        await validateUserPlanAndLimits(uid, AI_ACTIONS[action], userSnap);
        await prepared.prepara?.();

        // 3. Domande sulle informazioni mancanti: non consumano il tetto AI mensile.
        //    Se la valutazione fallisce si redige comunque (mai bloccare per un controllo accessorio).
        if (prepared.domande) {
          const richiesta = await prepared.domande().catch((err: unknown) => {
            logSafeError("WORD_QUOTE_QUESTIONS_FAILED", err);
            return null;
          });
          if (richiesta) {
            await usage.record("ok");
            openSse(res);
            res.write(`data: ${JSON.stringify({ result: { esito: "domande", ...richiesta } })}\n\n`);
            res.write("data: [DONE]\n\n");
            res.end();
            return;
          }
        }

        // 4. Tetto AI mensile (Essential e prova)
        const limiteMensile = WORD_AI_MONTHLY_LIMITS[planId];
        if (typeof limiteMensile === "number") {
          try {
            await consumeMonthlyFeature(uid, WORD_AI_MONTHLY_FEATURE, limiteMensile);
          } catch (err) {
            if ((err as { code?: string })?.code !== "monthly_quota_exceeded") throw err;
            await usage.record("rejected");
            res.status(429).json({ error: "monthly_ai_quota", details: MONTHLY_AI_QUOTA_MESSAGE });
            return;
          }
        }

        // 5. Stream SSE
        openSse(res);
        await streamFlowResponse(prepared.start, res, () => clientDisconnected, (failed) =>
          usage.record(failed ? "error" : "ok")
        );
      } catch (err) {
        if (err instanceof BadRequest) {
          await usage.record("rejected");
          res.status(err.status).json({ error: "Bad Request", details: err.message });
          return;
        }
        // Risposta inviata da withSecureApiEndpoint (handleApiError): stesso status, quindi stesso esito.
        await usage.record(outcomeOfError(err, res.headersSent));
        throw err;
      }
    },
    corsHandlerWordAddin
  );
}
