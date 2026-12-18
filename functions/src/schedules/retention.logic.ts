import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getDb } from "../_deps";
import { logSafeError, logSafeWarning } from "../_logging";
import { dispatchMailAndNotification, getAuthEmailAndName } from "../email/_helper";
import { generateInactivityNoticeEmail, inactivityNoticeSubject } from "../email/account/html";
import { enforceActivityReportRetention } from "../privacy/reportPrivacy";
import { RETENTION, daysToMs } from "../privacy/retention";

/**
 * Cron di conservazione (ogni notte):
 * 1. chat e deep analysis inattive da 24 mesi: preavviso via email 30 giorni prima, poi cancellazione;
 * 2. deep analysis mai portate a termine (bozze) ferme da 30 giorni: cancellazione;
 * 3. report mensili: cancellazione dopo 90 giorni e pseudonimizzazione di quelli precedenti.
 *
 * L'attività è l'ultima tra modifica (`updatedAt`), apertura (`lastOpenedAt`, scritta dal sito) e
 * creazione. Aprire o modificare dopo il preavviso annulla la cancellazione.
 * Ogni passo è idempotente: un errore si recupera la notte successiva.
 */

export const INACTIVE_COLLECTIONS = ["chats", "deep_analysis_sessions"] as const;
type InactiveCollection = (typeof INACTIVE_COLLECTIONS)[number];

const PAGE_SIZE = 300;
const MAX_PAGES = 20;
const DELETE_CONCURRENCY = 10;

function millis(value: unknown): number | null {
  const maybe = value as { toMillis?: () => number } | null | undefined;
  return typeof maybe?.toMillis === "function" ? maybe.toMillis() : null;
}

export function lastActivityMs(data: FirebaseFirestore.DocumentData): number {
  return Math.max(millis(data.updatedAt) ?? 0, millis(data.lastOpenedAt) ?? 0, millis(data.createdAt) ?? 0);
}

export type RetentionDecision =
  | { action: "keep" }
  | { action: "clear_notice" }
  | { action: "notify"; deleteAfterMs: number }
  | { action: "delete" }
  | { action: "wait" };

/** Cosa fare di una chat o deep analysis, dati i suoi campi e l'ora attuale. */
export function decideRetention(data: FirebaseFirestore.DocumentData, nowMs: number): RetentionDecision {
  const inactiveMs = daysToMs(RETENTION.inactiveConversationDays);
  const noticeMs = daysToMs(RETENTION.inactivityNoticeDays);
  const activity = lastActivityMs(data);
  const noticeAt = millis(data.retentionNoticeAt);
  const deleteAfter = millis(data.retentionDeleteAfter);

  if (activity > nowMs - inactiveMs + noticeMs) {
    return noticeAt === null ? { action: "keep" } : { action: "clear_notice" };
  }
  // Nessun preavviso, oppure aperta dopo il preavviso e poi di nuovo inattiva: nuovo preavviso.
  // Si arriva qui solo dopo 23 mesi di inattività, quindi la cancellazione cade sempre a 30 giorni
  // dal preavviso (anche per i dati già oltre i 24 mesi al primo passaggio del cron).
  if (noticeAt === null || noticeAt < activity) {
    return { action: "notify", deleteAfterMs: nowMs + noticeMs };
  }
  return deleteAfter !== null && nowMs >= deleteAfter ? { action: "delete" } : { action: "wait" };
}

interface PendingNotice {
  refs: FirebaseFirestore.DocumentReference[];
  chat: number;
  analisi: number;
  deleteAfterMs: number;
}

const dateLabel = (ms: number) =>
  new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Rome" }).format(ms);

async function inBatches<T>(items: T[], fn: (item: T) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < items.length; i += DELETE_CONCURRENCY) {
    await Promise.all(items.slice(i, i + DELETE_CONCURRENCY).map(fn));
  }
}

async function sendNotice(uid: string, notice: PendingNotice): Promise<boolean> {
  const recipient = await getAuthEmailAndName(uid, "RETENTION_NOTICE");
  // Account senza email (o già cancellato): i dati sono orfani, si procede senza preavviso.
  if (!recipient) return true;
  const deleteOnLabel = dateLabel(notice.deleteAfterMs);
  try {
    await dispatchMailAndNotification({
      to: recipient.email,
      subject: inactivityNoticeSubject({ deleteOnLabel }),
      html: generateInactivityNoticeEmail({ nome: recipient.name, chat: notice.chat, analisi: notice.analisi, deleteOnLabel }),
      notifications: {
        user: uid,
        title: "Conversazioni in scadenza",
        message: `Alcune conversazioni non aperte da quasi due anni verranno cancellate il ${deleteOnLabel}. Aprile per conservarle.`,
        type: "system",
      },
    });
    return true;
  } catch (error) {
    logSafeWarning("RETENTION_NOTICE_FAILED", error);
    return false;
  }
}

export async function enforceInactiveConversations(nowMs = Date.now()) {
  const db = getDb();
  const scanBefore = Timestamp.fromMillis(
    nowMs - daysToMs(RETENTION.inactiveConversationDays) + daysToMs(RETENTION.inactivityNoticeDays)
  );
  const notices = new Map<string, PendingNotice>();
  const toDelete: FirebaseFirestore.DocumentReference[] = [];
  const toClear: FirebaseFirestore.DocumentReference[] = [];

  for (const collection of INACTIVE_COLLECTIONS) {
    let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      let query = db.collection(collection)
        .where("updatedAt", "<", scanBefore)
        .orderBy("updatedAt", "asc")
        .select("user", "updatedAt", "lastOpenedAt", "createdAt", "retentionNoticeAt", "retentionDeleteAfter")
        .limit(PAGE_SIZE);
      if (cursor) query = query.startAfter(cursor);
      const snap = await query.get();
      for (const doc of snap.docs) {
        const data = doc.data();
        const decision = decideRetention(data, nowMs);
        if (decision.action === "delete") toDelete.push(doc.ref);
        else if (decision.action === "clear_notice") toClear.push(doc.ref);
        else if (decision.action === "notify") {
          const uid = String(data.user ?? "");
          const notice = notices.get(uid) ?? { refs: [], chat: 0, analisi: 0, deleteAfterMs: decision.deleteAfterMs };
          notice.refs.push(doc.ref);
          if ((collection as InactiveCollection) === "chats") notice.chat++;
          else notice.analisi++;
          notice.deleteAfterMs = Math.max(notice.deleteAfterMs, decision.deleteAfterMs);
          notices.set(uid, notice);
        }
      }
      if (snap.size < PAGE_SIZE) break;
      cursor = snap.docs[snap.docs.length - 1];
    }
  }

  let notified = 0;
  for (const [uid, notice] of notices) {
    // Il preavviso si segna solo se l'email è partita: altrimenti si riprova la notte dopo.
    if (!uid || !(await sendNotice(uid, notice))) continue;
    const fields = {
      retentionNoticeAt: Timestamp.fromMillis(nowMs),
      retentionDeleteAfter: Timestamp.fromMillis(notice.deleteAfterMs),
    };
    await inBatches(notice.refs, (ref) => ref.update(fields));
    notified++;
  }
  await inBatches(toClear, (ref) => ref.update({ retentionNoticeAt: FieldValue.delete(), retentionDeleteAfter: FieldValue.delete() }));
  await inBatches(toDelete, (ref) => db.recursiveDelete(ref));

  return { utenti_avvisati: notified, cancellate: toDelete.length, preavvisi_annullati: toClear.length };
}

/** Deep analysis rimaste in bozza (mai avviate o fallite all'avvio) e ferme da 30 giorni. */
export async function enforceUnfinishedDeepAnalysis(nowMs = Date.now()) {
  const db = getDb();
  const cutoff = Timestamp.fromMillis(nowMs - daysToMs(RETENTION.unfinishedDeepAnalysisDays));
  const snap = await db.collection("deep_analysis_sessions")
    .where("status", "==", "draft")
    .where("updatedAt", "<", cutoff)
    .select("job")
    .limit(500)
    .get();
  const stale = snap.docs.filter((doc) => {
    const jobStatus = (doc.data().job as { status?: unknown } | undefined)?.status;
    return jobStatus !== "queued" && jobStatus !== "processing";
  });
  await inBatches(stale, (doc) => db.recursiveDelete(doc.ref));
  return { bozze_cancellate: stale.length };
}

export async function runRetention(nowMs = Date.now()) {
  const steps = {
    conversazioni: () => enforceInactiveConversations(nowMs),
    deep_analysis_incomplete: () => enforceUnfinishedDeepAnalysis(nowMs),
    report: () => enforceActivityReportRetention(nowMs),
  };
  const summary: Record<string, unknown> = {};
  for (const [name, step] of Object.entries(steps)) {
    try {
      summary[name] = await step();
    } catch (error) {
      logSafeError(`RETENTION_${name.toUpperCase()}_FAILED`, error);
      summary[name] = "errore";
    }
  }
  return summary;
}
