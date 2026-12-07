import { mentionsAttachment } from "../genai/deepAnalysisAgent/_attachments";
import { RELEVANCE } from "../genai/_relevance";
import { decisionKeyFromCaseNumber, findDecisionReferences, UNVERIFIED_CITATION_MARK } from "../genai/legalAgent/_citations";
import { PLACEHOLDER_SECTION_TITLE } from "../genai/legalAgent/_instructions";
import { detectWebSearchRequest, WEB_ERROR_NOTICE, WEB_NO_RESULTS_NOTICE } from "../genai/legalAgent/_webRequest";

/**
 * Rilevatori di anomalie del report mensile delle conversazioni (task 1, 2 e 9).
 *
 * Lavorano sul messaggio come appare nel report (testo, fonti riassunte, telemetria se presente), così valgono
 * anche per i messaggi salvati prima della telemetria: in quel caso usano il testo e il tipo delle fonti.
 */

export type AnswerAnomaly =
  | "risposta_segnaposto"
  | "risposta_interrotta"
  | "web_richiesto_senza_web"
  | "allegato_citato_senza_allegato"
  | "sentenza_citata_non_in_fonti"
  | "punteggio_massimo_sotto_soglia";

export const ANSWER_ANOMALIES: AnswerAnomaly[] = [
  "risposta_segnaposto",
  "risposta_interrotta",
  "web_richiesto_senza_web",
  "allegato_citato_senza_allegato",
  "sentenza_citata_non_in_fonti",
  "punteggio_massimo_sotto_soglia",
];

/** Fonte come appare nel report (vedi summarizeSource). */
export interface ReportSource {
  tipo?: string | null;
  identificativo?: string | null;
  numero_sentenza?: string | null;
  match_percentage?: number | null;
}

/** Sottoinsieme della telemetria salvata sul messaggio (legalAgent/_telemetry.ts) usato dai segnali. */
export interface ReportTelemetry {
  durata_ms?: number;
  token_ingresso?: number;
  token_uscita?: number;
  web_richiesto?: boolean;
  allegati?: number;
  citazioni_non_verificate?: number;
  punteggio_massimo_interno?: number | null;
  soglia_pertinenza?: number;
}

export interface ReportMessage {
  id: string;
  ora: string | null;
  ruolo: string;
  testo: string;
  troncato?: true;
  lunghezza_originale?: number;
  migrato?: true;
  fonti?: ReportSource[];
  interrotta?: true;
  motivo_fine?: string;
  telemetria?: ReportTelemetry;
  feedback?: { voto: "su" | "giu"; motivo: string | null; ora: string | null };
  anomalie?: AnswerAnomaly[];
}

export interface ConversationSignals {
  messaggi_utente: number;
  messaggi_modello: number;
  risposte_vuote: number;
  risposte_interrotte: number;
  risposte_senza_fonti: number;
  domande_senza_risposta: number;
  lunghezza_media_risposta: number;
  /** Risposte con ciascuna anomalia (una risposta può averne più d'una). */
  per_anomalia: Record<AnswerAnomaly, number>;
}

/**
 * Segnaposto che l'agente legale salvava al posto di una risposta vuota (fino a dicembre 2026).
 * Il codice attuale non lo produce più, ma resta nei messaggi storici: va contato come risposta vuota.
 */
export const LEGACY_EMPTY_ANSWER_PLACEHOLDER = "Nessuna risposta generata.";

export const isEmptyAnswer = (text: string): boolean => {
  const trimmed = text.trim();
  return !trimmed || trimmed === LEGACY_EMPTY_ANSWER_PLACEHOLDER;
};

/** Fine "normale" di una riga: punteggiatura finale, chiusura di parentesi, virgolette, enfasi o tabella. */
const TERMINAL_ENDING = /[.!?…;)\]»"”'*`_|]$/;

/**
 * Risposta che sembra interrotta: ultima riga senza punteggiatura finale (anche dentro un elenco),
 * oppure un'intestazione Markdown senza corpo. Copre i messaggi salvati prima del campo `incomplete`.
 */
export function looksInterrupted(text: string): boolean {
  // L'elenco dei segnaposto aggiunto dal sistema (task 7) non è la fine del testo del modello.
  const section = text.lastIndexOf(PLACEHOLDER_SECTION_TITLE);
  const trimmed = (section >= 0 ? text.slice(0, section).replace(/\n-{3,}\s*$/, "") : text).trimEnd();
  if (isEmptyAnswer(trimmed)) return false;
  const lastLine = trimmed.slice(trimmed.lastIndexOf("\n") + 1).trim();
  if (/^#{1,6}\s/.test(lastLine)) return true;
  return !TERMINAL_ENDING.test(lastLine);
}

const WEB_TYPES = new Set(["web_search"]);
const ATTACHMENT_TYPES = new Set(["document_chunk", "documento_allegato"]);
/** Ricerca semantica nell'archivio interno: il suo punteggio misura la pertinenza (le ricerche puntuali valgono 100). */
const SEMANTIC_TYPES = new Set(["giurisprudenza_semantica", "database_interno"]);

const hasSourceOfType = (sources: ReportSource[], types: Set<string>) => sources.some((s) => types.has(String(s.tipo ?? "")));

function declaresWebOutcome(text: string): boolean {
  const lower = text.toLowerCase();
  return [WEB_NO_RESULTS_NOTICE, WEB_ERROR_NOTICE].some((notice) => lower.includes(notice.toLowerCase().replace(/\.$/, "")));
}

/**
 * Provvedimenti citati per numero/anno ma assenti dalle fonti della risposta e dalle risposte precedenti.
 * Con il marcatore del task 5 si conta il marcatore; per i messaggi precedenti si confrontano i numeri, ma
 * solo se ogni fonte giurisprudenziale ha un numero (a novembre le fonti semantiche non lo avevano: non valutabile).
 */
function unverifiedCitations(answer: ReportMessage, sources: ReportSource[], previousAnswers: string[]): number {
  if (typeof answer.telemetria?.citazioni_non_verificate === "number") return answer.telemetria.citazioni_non_verificate;
  const marks = answer.testo.split(UNVERIFIED_CITATION_MARK).length - 1;
  if (marks > 0) return marks;
  const caseLaw = sources.filter((s) => String(s.tipo ?? "").startsWith("giurisprudenza_"));
  const keyOf = (s: ReportSource) => decisionKeyFromCaseNumber(s.numero_sentenza) ?? decisionKeyFromCaseNumber(s.identificativo);
  if (caseLaw.some((s) => keyOf(s) === null)) return 0;
  const known = new Set(caseLaw.map(keyOf).filter((k): k is string => k !== null));
  for (const text of previousAnswers) findDecisionReferences(text).forEach((ref) => ref.keys.forEach((k) => known.add(k)));
  return findDecisionReferences(answer.testo).filter((ref) => !ref.keys.some((k) => known.has(k))).length;
}

/** Punteggio massimo (0-100) della ricerca semantica interna e soglia (0-100); null se la ricerca non c'è stata. */
function maxInternalScore(answer: ReportMessage, sources: ReportSource[]): { max: number; soglia: number } | null {
  const t = answer.telemetria;
  if (t && typeof t.punteggio_massimo_interno === "number") {
    return { max: t.punteggio_massimo_interno * 100, soglia: (t.soglia_pertinenza ?? RELEVANCE.confidentScore) * 100 };
  }
  const scores = sources
    .filter((s) => SEMANTIC_TYPES.has(String(s.tipo ?? "")) && typeof s.match_percentage === "number")
    .map((s) => s.match_percentage as number);
  return scores.length ? { max: Math.max(...scores), soglia: RELEVANCE.confidentScore * 100 } : null;
}

/** Anomalie di una risposta, dato il messaggio dell'utente che la precede e le risposte precedenti della conversazione. */
export function answerAnomalies(question: string | null, answer: ReportMessage, previousAnswers: string[] = []): AnswerAnomaly[] {
  const anomalies: AnswerAnomaly[] = [];
  const sources = answer.fonti ?? [];
  const telemetry = answer.telemetria;

  if (isEmptyAnswer(answer.testo)) {
    anomalies.push("risposta_segnaposto");
    // Una risposta vuota non ha altro da valutare.
    return anomalies;
  }
  // Sul testo troncato dal report vale solo il flag calcolato sul testo completo (mapMessage).
  if (answer.interrotta || (!answer.troncato && looksInterrupted(answer.testo))) anomalies.push("risposta_interrotta");

  const webRequested = telemetry?.web_richiesto ?? (question !== null && detectWebSearchRequest(question));
  if (webRequested && !hasSourceOfType(sources, WEB_TYPES) && !declaresWebOutcome(answer.testo)) {
    anomalies.push("web_richiesto_senza_web");
  }

  const attachmentMissing = typeof telemetry?.allegati === "number" ? telemetry.allegati === 0 : !hasSourceOfType(sources, ATTACHMENT_TYPES);
  if (question !== null && mentionsAttachment(question) && attachmentMissing) anomalies.push("allegato_citato_senza_allegato");

  if (unverifiedCitations(answer, sources, previousAnswers) > 0) anomalies.push("sentenza_citata_non_in_fonti");

  const score = maxInternalScore(answer, sources);
  if (score && score.max < score.soglia) anomalies.push("punteggio_massimo_sotto_soglia");
  return anomalies;
}

/** Aggiunge a ogni risposta le sue anomalie (campo `anomalie`), in ordine di conversazione. */
export function annotateAnswers(messages: ReportMessage[]): ReportMessage[] {
  const previousAnswers: string[] = [];
  return messages.map((message, index) => {
    if (message.ruolo !== "assistente") return message;
    const previous = messages[index - 1];
    const question = previous?.ruolo === "utente" ? previous.testo : null;
    const anomalie = answerAnomalies(question, message, previousAnswers);
    previousAnswers.push(message.testo);
    return { ...message, anomalie };
  });
}

export function computeConversationSignals(messages: ReportMessage[]): ConversationSignals {
  const user = messages.filter((m) => m.ruolo === "utente");
  const model = messages.filter((m) => m.ruolo === "assistente");
  const unanswered = messages.filter((m, i) => m.ruolo === "utente" && messages[i + 1]?.ruolo !== "assistente").length;
  const totalModelLength = model.reduce((sum, m) => sum + (m.lunghezza_originale ?? m.testo.length), 0);
  const annotated = model.every((m) => m.anomalie) ? model : annotateAnswers(messages).filter((m) => m.ruolo === "assistente");
  const perAnomalia = Object.fromEntries(ANSWER_ANOMALIES.map((a) => [a, 0])) as Record<AnswerAnomaly, number>;
  for (const m of annotated) for (const a of m.anomalie ?? []) perAnomalia[a] += 1;
  return {
    messaggi_utente: user.length,
    messaggi_modello: model.length,
    risposte_vuote: model.filter((m) => isEmptyAnswer(m.testo)).length,
    risposte_interrotte: annotated.filter((m) => m.anomalie?.includes("risposta_interrotta")).length,
    risposte_senza_fonti: model.filter((m) => (m.fonti?.length ?? 0) === 0).length,
    domande_senza_risposta: unanswered,
    lunghezza_media_risposta: model.length ? Math.round(totalModelLength / model.length) : 0,
    per_anomalia: perAnomalia,
  };
}
