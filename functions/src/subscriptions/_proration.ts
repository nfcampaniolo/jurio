import { isPaidPlan, PAID_PROVIDERS } from "./_catalog";

/**
 * Giorni residui al cambio di piano. I piani sono una tantum: chi compra un piano diverso da quello
 * attivo paga il prezzo pieno e il valore non goduto del piano attuale diventa giorni del nuovo piano.
 *
 *   valore residuo = importo pagato × giorni residui / giorni del periodo
 *   giorni bonus   = floor(valore residuo / (prezzo di listino del nuovo piano / giorni del nuovo periodo))
 *
 * Stesso piano: la nuova scadenza parte dalla scadenza attuale (1:1, comportamento storico).
 * Esclusi: acquisti di piani team, prova, piani assegnati (membri di team, admin) e piani scaduti.
 *
 * ATTENZIONE: la stessa formula è replicata nel frontend (src/features/plans/hooks/proration.ts) per
 * l'anteprima nella pagina dei piani; un test verifica che le due versioni diano lo stesso risultato.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
/** Tetto ai giorni bonus: evita periodi anomali (es. Business annuale appena comprato → Essential mensile). */
export const MAX_CREDIT_DAYS = 365;

export interface CurrentRegister {
  planId?: unknown;
  provider?: unknown;
  expireMs: number | null;
  /** Importo pagato per il periodo in corso e piano a cui si riferisce (salvati dagli acquisti recenti). */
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
  /** Listino del piano attuale: si usa se l'importo pagato non è salvato (acquisti precedenti). */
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
  if (!isPaidPlan(purchasedPlanId)) return none; // piani team: i voucher hanno durate proprie
  if (current.expireMs === null || current.expireMs <= nowMs) return none;

  const residualMs = current.expireMs - nowMs;
  const residualDays = Math.floor(residualMs / DAY_MS);

  if (current.planId === purchasedPlanId) {
    return { mode: "same_plan", baseMs: current.expireMs, residualDays };
  }

  if (!isPaidPlan(current.planId)) return none;
  if (typeof current.provider !== "string" || !PAID_PROVIDERS.has(current.provider)) return none;

  const recorded = current.paidPlanId === current.planId;
  const paid = (recorded ? positive(current.paidValue) : null) ?? positive(currentPlanPrice?.price);
  const periodDays = (recorded ? positive(current.periodDays) : null) ?? positive(currentPlanPrice?.durationDays);
  const newPrice = positive(purchasedPlanPrice?.price);
  const newDays = positive(purchasedPlanPrice?.durationDays);
  if (paid === null || periodDays === null || newPrice === null || newDays === null) return none;

  const usableDays = Math.min(residualMs / DAY_MS, periodDays);
  const residualValue = (paid * usableDays) / periodDays;
  // Arrotondamento a 6 decimali prima del floor: evita che 99,9999999 giorni diventino 99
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
