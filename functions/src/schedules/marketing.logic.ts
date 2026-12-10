import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getDb } from "../_deps";
import { logSafeError } from "../_logging";
import { monthKeyRome } from "../_utils";
import { WORD_AI_MONTHLY_FEATURE, WORD_AI_MONTHLY_LIMITS } from "../_constants";
import type { EnqueueMarketingArgs, MarketingStep } from "../email/_interfaces";
import { enqueueMarketingEmail } from "../email/marketing/logic";
import { isPaidPlan, PAID_PROVIDERS } from "../subscriptions/_catalog";
import { DAY_MS, LIFECYCLE_COOLDOWN_MS, toMillisOrNull } from "./_lifecycle";

/**
 * Email promozionali (fase 5), solo con consenso marketing esplicito (users.consents.marketing === true):
 *
 *  - word_upsell:      Essential attivi con almeno 8 richieste AI di Word nel mese (tetto 10); al più ogni 90 giorni
 *  - winback_customer: ex clienti (Stripe/PayPal) da 45 a 75 giorni dopo la scadenza; una volta per scadenza
 *  - winback_trial:    prove non convertite da 30 a 60 giorni dopo la fine; una sola volta
 *
 * Protezioni contro lo spam: al massimo MARKETING_DAILY_CAP invii al giorno (avvio graduale), almeno
 * 30 giorni tra due email promozionali allo stesso utente, 20 ore da qualsiasi altra email automatica.
 * Le finestre di 30 giorni assorbono i giorni saltati per il tetto o per un cron fallito.
 * Stato in register/{uid}: marketingEmails.<chiave>, lastMarketingEmailAt, lastLifecycleEmailAt.
 */

export const MARKETING_DAILY_CAP = 30;
export const MARKETING_MIN_GAP_MS = 30 * DAY_MS;
export const WORD_UPSELL_MIN_USED = 8;
const WORD_UPSELL_REPEAT_MS = 90 * DAY_MS;
const ESSENTIAL_PLANS = ["personale", "personale_m"];

const WINBACK_CUSTOMER_FROM_MS = 45 * DAY_MS;
const WINBACK_CUSTOMER_UNTIL_MS = 75 * DAY_MS;
const WINBACK_TRIAL_FROM_MS = 30 * DAY_MS;
const WINBACK_TRIAL_UNTIL_MS = 60 * DAY_MS;

export interface MarketingCandidate {
  planId: unknown;
  provider: unknown;
  downgradedFromPlan?: unknown;
  expireMs: number;
  marketingEmails?: Record<string, unknown>;
  lastMarketingEmailMs: number | null;
  lastLifecycleEmailMs: number | null;
}

/** Chiave di register.marketingEmails: il recupero clienti vale una volta per ogni scadenza. */
export function marketingEmailKey(step: MarketingStep, expireMs: number): string {
  return step === "winback_customer" ? `${step}_${Math.floor(expireMs / 1000)}` : step;
}

/** Distanze minime da altre email (promozionali e automatiche). Funzione pura. */
export function isMarketingThrottled(c: Pick<MarketingCandidate, "lastMarketingEmailMs" | "lastLifecycleEmailMs">, nowMs: number): boolean {
  if (c.lastMarketingEmailMs !== null && nowMs - c.lastMarketingEmailMs < MARKETING_MIN_GAP_MS) return true;
  if (c.lastLifecycleEmailMs !== null && nowMs - c.lastLifecycleEmailMs < LIFECYCLE_COOLDOWN_MS) return true;
  return false;
}

/** Recupero di chi non ha più un piano attivo (null = nessuna email). Funzione pura. */
export function pickWinbackStep(c: MarketingCandidate, nowMs: number): "winback_customer" | "winback_trial" | null {
  if (c.planId !== "nessuno") return null;
  if (isMarketingThrottled(c, nowMs)) return null;

  const since = nowMs - c.expireMs;
  const paidProvider = typeof c.provider === "string" && PAID_PROVIDERS.has(c.provider);
  let step: "winback_customer" | "winback_trial" | null = null;

  if (paidProvider && isPaidPlan(c.downgradedFromPlan)) {
    if (since >= WINBACK_CUSTOMER_FROM_MS && since <= WINBACK_CUSTOMER_UNTIL_MS) step = "winback_customer";
  } else if (c.downgradedFromPlan === "prova" && !paidProvider && c.provider !== "team_invite") {
    if (since >= WINBACK_TRIAL_FROM_MS && since <= WINBACK_TRIAL_UNTIL_MS) step = "winback_trial";
  }

  if (!step) return null;
  return c.marketingEmails?.[marketingEmailKey(step, c.expireMs)] ? null : step;
}

/** Proposta Legal Integration a un Essential attivo (null = no). Funzione pura. */
export function shouldSendWordUpsell(
  c: Pick<MarketingCandidate, "planId" | "expireMs" | "marketingEmails" | "lastMarketingEmailMs" | "lastLifecycleEmailMs">,
  wordAiUsed: number,
  nowMs: number,
): boolean {
  if (typeof c.planId !== "string" || !ESSENTIAL_PLANS.includes(c.planId)) return false;
  if (c.expireMs <= nowMs) return false;
  if (wordAiUsed < WORD_UPSELL_MIN_USED) return false;
  if (isMarketingThrottled(c, nowMs)) return false;
  const lastUpsellMs = toMillisOrNull(c.marketingEmails?.word_upsell);
  return lastUpsellMs === null || nowMs - lastUpsellMs >= WORD_UPSELL_REPEAT_MS;
}

export interface MarketingRunSummary {
  candidates: number;
  sent: Record<MarketingStep, number>;
  skippedNoConsent: number;
  deferredByCap: number;
  failed: number;
}

interface PlannedEmail {
  ref: FirebaseFirestore.DocumentReference;
  key: string;
  expectedPlanId: string;
  args: EnqueueMarketingArgs;
}

function candidateOf(data: FirebaseFirestore.DocumentData): MarketingCandidate | null {
  const expireMs = toMillisOrNull(data.expire)
    ?? (typeof data.expireSec === "number" && Number.isFinite(data.expireSec) ? data.expireSec * 1000 : null);
  if (expireMs === null) return null;
  return {
    planId: data.planId,
    provider: data.provider,
    downgradedFromPlan: data.downgradedFromPlan,
    expireMs,
    marketingEmails: data.marketingEmails,
    lastMarketingEmailMs: toMillisOrNull(data.lastMarketingEmailAt),
    lastLifecycleEmailMs: toMillisOrNull(data.lastLifecycleEmailAt),
  };
}

async function wordAiUsedThisMonth(uid: string, now: Date): Promise<number> {
  const snap = await getDb().collection("usage").doc(uid).collection("months")
    .doc(`${monthKeyRome(now)}_${WORD_AI_MONTHLY_FEATURE}`).get();
  return snap.exists ? Number(snap.data()?.count ?? 0) : 0;
}

/** Candidati in ordine di priorità: prima i clienti attivi (Word), poi gli ex clienti, infine le prove. */
async function planMarketingEmails(now: Date): Promise<PlannedEmail[]> {
  const db = getDb();
  const nowMs = now.getTime();
  const upsell: PlannedEmail[] = [];
  const customers: PlannedEmail[] = [];
  const trials: PlannedEmail[] = [];

  const essentials = await db.collection("register").where("planId", "in", ESSENTIAL_PLANS).get();
  for (const doc of essentials.docs) {
    const c = candidateOf(doc.data());
    if (!c || typeof c.planId !== "string") continue;
    // Prima i filtri senza letture: l'uso del mese si legge solo per chi può ricevere l'email
    if (!shouldSendWordUpsell(c, Number.MAX_SAFE_INTEGER, nowMs)) continue;
    const used = await wordAiUsedThisMonth(doc.id, now);
    if (!shouldSendWordUpsell(c, used, nowMs)) continue;
    const limit = WORD_AI_MONTHLY_LIMITS[c.planId] ?? 10;
    upsell.push({ ref: doc.ref, key: "word_upsell", expectedPlanId: c.planId, args: { uid: doc.id, step: "word_upsell", used, limit } });
  }

  const expired = await db.collection("register")
    .where("expire", ">=", Timestamp.fromMillis(nowMs - Math.max(WINBACK_CUSTOMER_UNTIL_MS, WINBACK_TRIAL_UNTIL_MS)))
    .where("expire", "<=", Timestamp.fromMillis(nowMs - Math.min(WINBACK_CUSTOMER_FROM_MS, WINBACK_TRIAL_FROM_MS)))
    .get();
  for (const doc of expired.docs) {
    const c = candidateOf(doc.data());
    if (!c) continue;
    const step = pickWinbackStep(c, nowMs);
    if (step === "winback_customer" && isPaidPlan(c.downgradedFromPlan)) {
      customers.push({
        ref: doc.ref,
        key: marketingEmailKey(step, c.expireMs),
        expectedPlanId: "nessuno",
        args: { uid: doc.id, step, previousPlanId: c.downgradedFromPlan },
      });
    } else if (step === "winback_trial") {
      trials.push({ ref: doc.ref, key: step, expectedPlanId: "nessuno", args: { uid: doc.id, step } });
    }
  }

  return [...upsell, ...customers, ...trials];
}

export async function sendMarketingEmails(
  now: Date = new Date(),
  dailyCap: number = MARKETING_DAILY_CAP,
): Promise<MarketingRunSummary> {
  const db = getDb();
  const summary: MarketingRunSummary = {
    candidates: 0,
    sent: { word_upsell: 0, winback_customer: 0, winback_trial: 0 },
    skippedNoConsent: 0,
    deferredByCap: 0,
    failed: 0,
  };

  const planned = await planMarketingEmails(now);
  summary.candidates = planned.length;
  let sentTotal = 0;

  for (const item of planned) {
    if (sentTotal >= dailyCap) {
      summary.deferredByCap++;
      continue;
    }
    const { ref, key, expectedPlanId, args } = item;
    try {
      const userSnap = await db.collection("users").doc(args.uid).get();
      if (userSnap.data()?.consents?.marketing !== true) {
        summary.skippedNoConsent++;
        continue;
      }

      const claimed = await db.runTransaction(async (tx) => {
        const fresh = (await tx.get(ref)).data() ?? {};
        if (fresh.planId !== expectedPlanId) return false;
        if (key !== "word_upsell" && fresh.marketingEmails?.[key]) return false;
        const lastMarketingMs = toMillisOrNull(fresh.lastMarketingEmailAt);
        if (lastMarketingMs !== null && now.getTime() - lastMarketingMs < MARKETING_MIN_GAP_MS) return false;
        tx.set(ref, {
          marketingEmails: { [key]: FieldValue.serverTimestamp() },
          lastMarketingEmailAt: FieldValue.serverTimestamp(),
          lastLifecycleEmailAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        return { previousKey: fresh.marketingEmails?.[key] ?? null, previousMarketing: fresh.lastMarketingEmailAt ?? null, previousLifecycle: fresh.lastLifecycleEmailAt ?? null };
      });
      if (!claimed) continue;

      try {
        const sent = await enqueueMarketingEmail(args);
        if (sent) {
          summary.sent[args.step]++;
          sentTotal++;
        }
      } catch (error) {
        // Ripristina lo stato precedente: l'email verrà ritentata al prossimo giro
        await ref.update({
          [`marketingEmails.${key}`]: claimed.previousKey ?? FieldValue.delete(),
          lastMarketingEmailAt: claimed.previousMarketing ?? FieldValue.delete(),
          lastLifecycleEmailAt: claimed.previousLifecycle ?? FieldValue.delete(),
        }).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      summary.failed++;
      logSafeError("MARKETING_EMAIL_FAILED", error);
    }
  }

  return summary;
}
