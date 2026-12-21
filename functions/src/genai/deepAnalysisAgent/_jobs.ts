import { FieldValue, Timestamp, type DocumentReference } from "firebase-admin/firestore";
import { getDb } from "../../_deps";
import { logSafeError } from "../../_logging";

/**
 * Avvio dei job del deep analysis.
 *
 * Ogni job parte da un documento nuovo in `deep_analysis_sessions/{sessionId}/job_dispatches`, che fa
 * scattare il trigger startDeepAnalysisJob (onDocumentCreated). Prima il trigger ascoltava ogni
 * scrittura della sessione: partiva anche a ogni aggiornamento di avanzamento e a ogni modifica del
 * client, quasi sempre per non fare nulla (in prod circa 12 avvii per job).
 *
 * Lo stato del job resta in `session.job`: la transazione di avvio in logic.ts decide se eseguirlo,
 * quindi un avvio doppio (recupero e trigger insieme) non lo esegue due volte.
 *
 * Il recupero (recoverDeepAnalysisJobs, ogni 5 minuti) non esegue più i job: crea un nuovo avvio per
 * ciascuno, così i job bloccati ripartono in parallelo, ognuno nella propria istanza del trigger
 * con memoria, timeout e chiavi API del deep analysis.
 *
 * Il trigger cancella l'avvio appena lo riceve: è solo un segnale, non resta nulla da conservare.
 */

export const JOB_DISPATCHES_COLLECTION = "job_dispatches";

/** Un job "processing" senza notizie da tanto è fermo: la funzione ha un timeout di 9 minuti. */
export const STALE_PROCESSING_MS = 10 * 60 * 1000;
/** Un job "queued" da tanto non è partito: il trigger non è scattato o è fallito prima dell'avvio. */
export const STALE_QUEUED_MS = 5 * 60 * 1000;
export const RECOVERY_BATCH_LIMIT = 20;

export type JobDispatchReason = "queued" | "recovery";

export interface JobDispatch {
  jobId: string;
  action: string;
  reason: JobDispatchReason;
  createdAt: FieldValue;
}

export function jobDispatchData(jobId: string, action: string, reason: JobDispatchReason): JobDispatch {
  return { jobId, action, reason, createdAt: FieldValue.serverTimestamp() };
}

/** Riferimento del primo avvio di un job: l'id del job, così una richiesta ripetuta non crea un secondo avvio. */
export function initialDispatchRef(sessionRef: DocumentReference, jobId: string): DocumentReference {
  return sessionRef.collection(JOB_DISPATCHES_COLLECTION).doc(jobId);
}

/**
 * Crea un nuovo avvio per i job fermi: in coda da più di 5 minuti o in elaborazione da più di 10.
 * Restituisce quanti avvii ha creato.
 */
export async function dispatchStuckDeepAnalysisJobs(nowMs: number = Date.now()): Promise<number> {
  const db = getDb();
  const sessions = db.collection("deep_analysis_sessions");
  const [queued, processing] = await Promise.all([
    sessions
      .where("job.status", "==", "queued")
      .where("job.createdAt", "<=", Timestamp.fromMillis(nowMs - STALE_QUEUED_MS))
      .limit(RECOVERY_BATCH_LIMIT)
      .get(),
    sessions
      .where("job.status", "==", "processing")
      .where("job.startedAt", "<=", Timestamp.fromMillis(nowMs - STALE_PROCESSING_MS))
      .limit(RECOVERY_BATCH_LIMIT)
      .get(),
  ]);

  const stuck = [...queued.docs, ...processing.docs];
  const results = await Promise.allSettled(stuck.map((session) => {
    const job = session.data().job as { id?: unknown; action?: unknown } | undefined;
    if (typeof job?.id !== "string") return Promise.resolve(null);
    return session.ref.collection(JOB_DISPATCHES_COLLECTION)
      .add(jobDispatchData(job.id, typeof job.action === "string" ? job.action : "unknown", "recovery"));
  }));

  let dispatched = 0;
  for (const result of results) {
    if (result.status === "fulfilled") {
      if (result.value) dispatched++;
    } else {
      logSafeError("[DEEP_ANALYSIS] recupero del job non riuscito", result.reason);
    }
  }
  if (dispatched > 0) console.log(`[DEEP_ANALYSIS] job fermi riavviati: ${dispatched}`);
  return dispatched;
}
