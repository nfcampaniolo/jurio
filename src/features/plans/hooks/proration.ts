/**
 * Anteprima dei giorni residui al cambio di piano (pagina dei piani).
 *
 * Copia di functions/src/subscriptions/_proration.ts (computePlanChangeCredit), che è la fonte di verità
 * usata all'acquisto: tests/functions/subscriptions/_proration.test.ts verifica che le due versioni diano
 * lo stesso risultato. Se cambi la formula qui, cambiala anche là.
 */

const PAID_PLAN_IDS = ["personale", "business", "word", "personale_m", "business_m", "word_m"];
const PAID_PROVIDERS = ["stripe", "paypal"];

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_CREDIT_DAYS = 365;

const isPaidPlan = (planId: unknown): planId is string =>
  typeof planId === "string" && PAID_PLAN_IDS.includes(planId);

export interface CurrentRegister {
  planId?: unknown;
  provider?: unknown;
  expireMs: number | null;
  paidValue?: unknown;
  paidPlanId?: unknown;
  periodDays?: unknown;
}

export interface PlanPrice {
  price: number;
  durationDays: number;
}

export interface PlanChangeInput {
  current: CurrentRegister;
  currentPlanPrice: PlanPrice | null;
  purchasedPlanId: string;
  purchasedPlanPrice: PlanPrice | null;
  nowMs: number;
}

export type PlanChangeCredit =
  | { mode: "none"; baseMs: number }
  | { mode: "same_plan"; baseMs: number; residualDays: number }
  | { mode: "converted"; baseMs: number; residualDays: number; creditedDays: number; fromPlanId: string };

const positive = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

export function computePlanChangeCredit({
  current,
  currentPlanPrice,
  purchasedPlanId,
  purchasedPlanPrice,
  nowMs,
}: PlanChangeInput): PlanChangeCredit {
  const none = { mode: "none" as const, baseMs: nowMs };
  if (!isPaidPlan(purchasedPlanId)) return none;
  if (current.expireMs === null || current.expireMs <= nowMs) return none;

  const residualMs = current.expireMs - nowMs;
  const residualDays = Math.floor(residualMs / DAY_MS);

  if (current.planId === purchasedPlanId) {
    return { mode: "same_plan", baseMs: current.expireMs, residualDays };
  }

  if (!isPaidPlan(current.planId)) return none;
  if (typeof current.provider !== "string" || !PAID_PROVIDERS.includes(current.provider)) return none;

  const recorded = current.paidPlanId === current.planId;
  const paid = (recorded ? positive(current.paidValue) : null) ?? positive(currentPlanPrice?.price);
  const periodDays = (recorded ? positive(current.periodDays) : null) ?? positive(currentPlanPrice?.durationDays);
  const newPrice = positive(purchasedPlanPrice?.price);
  const newDays = positive(purchasedPlanPrice?.durationDays);
  if (paid === null || periodDays === null || newPrice === null || newDays === null) return none;

  const usableDays = Math.min(residualMs / DAY_MS, periodDays);
  const residualValue = (paid * usableDays) / periodDays;
  const creditedDays = Math.min(MAX_CREDIT_DAYS, Math.floor(Number(((residualValue * newDays) / newPrice).toFixed(6))));
  if (creditedDays <= 0) return none;

  return {
    mode: "converted",
    baseMs: nowMs + creditedDays * DAY_MS,
    residualDays,
    creditedDays,
    fromPlanId: current.planId,
  };
}

const giorni = (n: number) => (n === 1 ? "1 giorno" : `${n} giorni`);

/** Testo mostrato sotto il pulsante di un piano diverso da quello attivo (null = nessun credito). */
export function planChangeNote(credit: PlanChangeCredit, newPlanName: string): string | null {
  if (credit.mode !== "converted") return null;
  const n = credit.residualDays;
  const residuo = n >= 2 ? `I ${n} giorni residui del piano attuale diventano` : n === 1
    ? "Il giorno residuo del piano attuale diventa"
    : "Il tempo residuo del piano attuale diventa";
  return `${residuo} ${giorni(credit.creditedDays)} in più di ${newPlanName}.`;
}

/** Millisecondi di scadenza dal documento register (Timestamp di Firestore o expireSec). */
export function registerExpireMs(reg: { expire?: { toMillis?: () => number } | null; expireSec?: number } | null): number | null {
  if (!reg) return null;
  if (typeof reg.expire?.toMillis === "function") return reg.expire.toMillis();
  if (typeof reg.expireSec === "number" && Number.isFinite(reg.expireSec)) return reg.expireSec * 1000;
  return null;
}
