import type{ MonthlyUsageReportData } from "./_interfaces";
import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { DispatchMailArgs } from "./_interfaces";
import { getAdminAuth, getDb } from "../_deps";
import { logSafeWarning } from "../_logging";
import { htmlToText } from "./_layout";
import { RETENTION } from "../privacy/retention";
import { EMPTY_MCP_USAGE, type McpUsageSummary } from "../mpc/usageReport";

const db = getDb();

/**
 * Conservazione dei documenti `mail` (contengono destinatari e testo delle email).
 * Firestore li cancella da solo tramite la policy TTL sul campo `expireAt` della collection `mail`.
 */
export const MAIL_RETENTION_DAYS = RETENTION.mailDays;

/** Casella del team: notifiche interne (acquisti, riepilogo contatti) e risposte alle email del ciclo di vita. */
export const INTERNAL_TEAM_EMAIL = "contatti@jurio.it";

/** Le risposte alle email del ciclo di vita arrivano al team (aiutano anche la reputazione del dominio). */
export const LIFECYCLE_REPLY_TO = INTERNAL_TEAM_EMAIL;

export async function getAuthEmailAndName(
  uid: string,
  context: string
): Promise<{ email: string; name: string } | null> {
  let email: string | null;
  try {
    email = (await getAdminAuth().getUser(uid)).email ?? null;
  } catch (error) {
    logSafeWarning(`${context}_AUTH_EMAIL_LOOKUP_FAILED`, error);
    return null;
  }
  if (!email) return null;

  const userSnap = await db.collection("users").doc(uid).get();
  const name = userSnap.exists ? userSnap.data()?.name : undefined;
  return {
    email,
    name: typeof name === "string" && name.trim() ? name.trim() : "utente",
  };
}

export async function dispatchMailAndNotification({
  to,
  bcc,
  cc,
  from = "Jurio Support <info@jurio.it>",
  replyTo,
  headers,
  subject,
  html,
  text,
  notifications
}: DispatchMailArgs): Promise<void> {
  const batch = db.batch();

  // 1. Preparazione Documento Email (sempre anche la versione testo: le email solo HTML penalizzano la consegna)
  const mailRef = db.collection("mail").doc();
  const plainText = text ?? (html ? htmlToText(html) : "");
  const mailData: any = {
    message: plainText ? { subject, html, text: plainText } : { subject, html },
    from,
    expireAt: Timestamp.fromMillis(Date.now() + MAIL_RETENTION_DAYS * 24 * 60 * 60 * 1000),
  };

  if (replyTo) mailData.replyTo = replyTo;
  if (headers && Object.keys(headers).length > 0) mailData.headers = headers;
  if (to) mailData.to = to;
  if (bcc) mailData.bcc = bcc;
  if (cc) mailData.cc = cc;

  batch.set(mailRef, mailData);

  // 2. Preparazione Documenti Notifica (singola o multiple)
  if (notifications) {
    const notifsArray = Array.isArray(notifications) ? notifications : [notifications];
    
    for (const notif of notifsArray) {
      const notifRef = db.collection("notification").doc();
      batch.set(notifRef, {
        user: notif.user,
        title: notif.title,
        message: notif.message,
        type: notif.type || "system",
        link: notif.link || "",
        isRead: false,
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  }

  await batch.commit();
}

const TIME_SAVED_MINUTES = {
  research: 7,
  analysis: 10,
  synthesis: 15,
  deepAnalysis: 45,
};

/**
 * Minuti stimati per azione AI dell'add-in Word (stessi valori delle attività equivalenti sul sito;
 * "ask" è una domanda sul documento aperto).
 */
export const WORD_AI_MINUTES: Record<string, number> = {
  research: TIME_SAVED_MINUTES.research,
  case_law: TIME_SAVED_MINUTES.research,
  review: TIME_SAVED_MINUTES.analysis,
  redraft: TIME_SAVED_MINUTES.synthesis,
  ask: 3,
};

/** Uso dei canali esterni nel mese: server MCP e add-in Word (contatori mcp_usage e word_usage). */
export interface UsageChannels {
  /** Uso del server MCP nel mese (mpc/usageReport.ts). */
  mcp?: McpUsageSummary;
  /** Azioni AI dell'add-in Word, per azione (research, review, redraft, ask, case_law). */
  wordActions?: Record<string, number>;
}

const positive = (value: unknown) => (typeof value === "number" && value > 0 ? value : 0);

/**
 * Dati del resoconto mensile. I contatori `usage` (limiti giornalieri) contano anche le chiamate MCP
 * (feature "research") e le azioni Word di ricerca e revisione ("research_agent", "review_agent"):
 * qui vengono tolte da quei contatori e mostrate nei rispettivi canali, così nulla è contato due volte.
 * Per l'MCP valgono come tempo risparmiato solo le ricerche andate a buon fine (MCP_SEARCH_TOOLS):
 * non errori, rifiuti per piano o limite, scheda dei piani, catalogo dei prompt e letture del testo.
 */
export function calculateReportData(
  rawUsage: Record<string, number>,
  targetMonthStr: string,
  channels: UsageChannels = {},
): MonthlyUsageReportData {
  const haFattoPrompting = positive(rawUsage['prompting']) > 0;
  const interazioniCount = positive(rawUsage['legal_agent']);

  const mcp = channels.mcp ?? EMPTY_MCP_USAGE;
  const mcpCount = positive(mcp.searches);
  const wordActions = channels.wordActions ?? {};
  const wordOf = (action: string) => positive(wordActions[action]);

  const wordCount = Object.keys(WORD_AI_MINUTES).reduce((sum, action) => sum + wordOf(action), 0);
  const wordTime = Object.entries(WORD_AI_MINUTES).reduce((sum, [action, minutes]) => sum + wordOf(action) * minutes, 0);
  const mcpTime = mcpCount * TIME_SAVED_MINUTES.research;

  const analisiCount = Math.max(0, positive(rawUsage['review_agent']) - wordOf("review")) +
                       positive(rawUsage['reasoning']) +
                       positive(rawUsage['speech_to_text']);
  const analisiTime = analisiCount * TIME_SAVED_MINUTES.analysis;

  const ricercaCount = Math.max(0, positive(rawUsage['research_agent']) - wordOf("research")) +
                       Math.max(0, positive(rawUsage['research']) - positive(mcp.researchCalls));
  const ricercaTime = ricercaCount * TIME_SAVED_MINUTES.research;

  const sintesiCount = positive(rawUsage['drafting_agent']);
  const sintesiTime = sintesiCount * TIME_SAVED_MINUTES.synthesis;

  const deepAnalysisCount = positive(rawUsage['deep_analysis']);
  const deepAnalysisTime = deepAnalysisCount * TIME_SAVED_MINUTES.deepAnalysis;

  return {
    mese: targetMonthStr,
    haFattoPrompting,
    interazioniCount,
    ricerca: { count: ricercaCount, timeSavedMinutes: ricercaTime },
    analisi: { count: analisiCount, timeSavedMinutes: analisiTime },
    sintesi: { count: sintesiCount, timeSavedMinutes: sintesiTime },
    deepAnalysis: { count: deepAnalysisCount, timeSavedMinutes: deepAnalysisTime },
    mcp: { count: mcpCount, timeSavedMinutes: mcpTime },
    word: { count: wordCount, timeSavedMinutes: wordTime },
    totalTimeSavedMinutes: analisiTime + ricercaTime + sintesiTime + deepAnalysisTime + mcpTime + wordTime
  };
}

export function fmtRome(ts: Timestamp): string {
  return ts.toDate().toLocaleString("it-IT", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "long",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
