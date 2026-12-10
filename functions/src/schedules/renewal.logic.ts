import { FieldPath, FieldValue, Timestamp } from "firebase-admin/firestore";
import { getDb } from "../_deps";
import { logSafeError, logSafeWarning } from "../_logging";
import { usageDayKey } from "../_serviceUsage";
import { enqueueRenewalReminderEmail } from "../email/plans/logic";
import type { RenewalStep } from "../email/_interfaces";
import { isMonthlyPlan, isPaidPlan, PAID_PROVIDERS } from "../subscriptions/_catalog";

/**
 * Promemoria di rinnovo dei piani pagati (i piani sono una tantum: senza un nuovo acquisto scadono).
 *
 *  - before_14: 14 giorni prima (solo piani annuali: sui mensili sarebbe metà periodo)
 *  - before_3:  3 giorni prima
 *  - after_7:   7 giorni dopo la scadenza, una sola volta
 * La scadenza vera e propria la comunica già il task di downgrade.
 *
 * Solo chi ha pagato di persona (Stripe/PayPal): i membri di un team e i piani assegnati a mano no.
 * Ogni promemoria parte una volta per scadenza: register.renewalEmails["<step>_<expireSec>"].
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** Oltre questa finestra dopo la scadenza non si scrive più (evita invii arretrati al primo deploy). */
const AFTER_WINDOW_DAYS = 21;
const BEFORE_WINDOW_DAYS = 14;

export interface RenewalCandidate {
  planId: unknown;
  provider: unknown;
  expireSec: number;
  downgradedFromPlan?: unknown;
  renewalEmails?: Record<string, unknown>;
}

export const renewalEmailKey = (step: RenewalStep, expireSec: number) => `${step}_${expireSec}`;

/** Piano a cui si riferisce il promemoria: quello attivo o, dopo il downgrade, quello scaduto. */
export function reminderPlanId(c: RenewalCandidate): string | null {
  if (isPaidPlan(c.planId)) return c.planId;
  if (c.planId === "nessuno" && isPaidPlan(c.downgradedFromPlan)) return c.downgradedFromPlan;
  return null;
}

/** Quale promemoria spetta oggi a questo register (null = nessuno). Funzione pura. */
export function pickRenewalStep(c: RenewalCandidate, nowMs: number): RenewalStep | null {
  if (typeof c.provider !== "string" || !PAID_PROVIDERS.has(c.provider)) return null;
  const planId = reminderPlanId(c);
  if (!planId) return null;

  const msLeft = c.expireSec * 1000 - nowMs;
  let step: RenewalStep | null = null;

  if (isPaidPlan(c.planId)) {
    if (msLeft <= 0) return null; // la scadenza la gestisce il task di downgrade
    if (msLeft <= 3 * DAY_MS) step = "before_3";
    else if (msLeft <= BEFORE_WINDOW_DAYS * DAY_MS && !isMonthlyPlan(planId)) step = "before_14";
  } else {
    const msSince = -msLeft;
    if (msSince >= 7 * DAY_MS && msSince <= AFTER_WINDOW_DAYS * DAY_MS) step = "after_7";
  }

  if (!step) return null;
  return c.renewalEmails?.[renewalEmailKey(step, c.expireSec)] ? null : step;
}

function expireSecOf(data: FirebaseFirestore.DocumentData): number | null {
  if (typeof data.expireSec === "number" && Number.isFinite(data.expireSec)) return data.expireSec;
  if (data.expire instanceof Timestamp) return Math.floor(data.expire.toMillis() / 1000);
  return null;
}

/** Chiamate MCP degli ultimi 30 giorni, per mostrare all'utente quanto usa Jurio dal suo assistente AI. */
export async function countMcpCalls30d(uid: string, nowMs: number): Promise<number> {
  try {
    const fromKey = usageDayKey(new Date(nowMs - 30 * DAY_MS));
    const snap = await getDb()
      .collection("mcp_usage").doc(uid).collection("days")
      .where(FieldPath.documentId(), ">=", fromKey)
      .get();
    let total = 0;
    snap.forEach((doc) => {
      const calls = doc.data()?.calls;
      if (typeof calls === "number" && calls > 0) total += calls;
    });
    return total;
  } catch (error) {
    logSafeWarning("RENEWAL_MCP_USAGE_READ_FAILED", error);
    return 0;
  }
}

export interface RenewalRunSummary {
  candidates: number;
  sent: Record<RenewalStep, number>;
  skippedOptOut: number;
  failed: number;
}

export async function sendRenewalReminders(now: Date = new Date()): Promise<RenewalRunSummary> {
  const db = getDb();
  const nowMs = now.getTime();
  const summary: RenewalRunSummary = {
    candidates: 0,
    sent: { before_14: 0, before_3: 0, after_7: 0 },
    skippedOptOut: 0,
    failed: 0,
  };

  // Una sola query per intervallo su `expire` (indice a campo singolo, automatico)
  const snap = await db.collection("register")
    .where("expire", ">=", Timestamp.fromMillis(nowMs - AFTER_WINDOW_DAYS * DAY_MS))
    .where("expire", "<=", Timestamp.fromMillis(nowMs + BEFORE_WINDOW_DAYS * DAY_MS))
    .get();

  for (const doc of snap.docs) {
    const data = doc.data();
    const expireSec = expireSecOf(data);
    if (expireSec === null) continue;

    const candidate: RenewalCandidate = {
      planId: data.planId,
      provider: data.provider,
      expireSec,
      downgradedFromPlan: data.downgradedFromPlan,
      renewalEmails: data.renewalEmails,
    };
    const step = pickRenewalStep(candidate, nowMs);
    if (!step) continue;
    summary.candidates++;

    const uid = doc.id;
    try {
      // Chi ha disattivato le comunicazioni dal profilo non riceve promemoria
      const userSnap = await db.collection("users").doc(uid).get();
      if (userSnap.data()?.consents?.comms === false) {
        summary.skippedOptOut++;
        continue;
      }

      // Claim in transazione: se il cron gira due volte, parte una sola email
      const key = renewalEmailKey(step, expireSec);
      const claimed = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(doc.ref);
        const freshData = fresh.data() ?? {};
        if (expireSecOf(freshData) !== expireSec || freshData.renewalEmails?.[key]) return false;
        tx.set(doc.ref, { renewalEmails: { [key]: FieldValue.serverTimestamp() } }, { merge: true });
        return true;
      });
      if (!claimed) continue;

      try {
        const sent = await enqueueRenewalReminderEmail({
          uid,
          step,
          planId: reminderPlanId(candidate) as string,
          expireMs: expireSec * 1000,
          mcpCalls30d: await countMcpCalls30d(uid, nowMs),
        }, nowMs);
        if (sent) summary.sent[step]++;
      } catch (error) {
        // Libera il claim: il promemoria verrà ritentato al prossimo giro
        await doc.ref.update({ [`renewalEmails.${key}`]: FieldValue.delete() }).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      summary.failed++;
      logSafeError("RENEWAL_REMINDER_FAILED", error);
    }
  }

  return summary;
}
