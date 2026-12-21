/**
 * Catalogo dei piani acquistabili, senza dipendenze (niente Stripe): lo usano anche le email e i cron.
 */

export const PAID_PLAN_IDS = ["personale", "business", "word", "personale_m", "business_m", "word_m"] as const;
export type PaidPlanId = (typeof PAID_PLAN_IDS)[number];

/**
 * Piani con la sottoscrizione sospesa mentre alcune funzionalità vengono affinate: il checkout li rifiuta.
 * I piani Team non sono in PAID_PLAN_IDS, quindi il checkout li rifiuta già.
 * Allineato a src/features/plans/hooks/planAvailability.ts, che mostra l'avviso nella pagina dei piani.
 */
export const PLANS_ON_HOLD: ReadonlySet<string> = new Set<PaidPlanId>(["word", "word_m", "business", "business_m"]);

export function isPlanOnHold(planId: string): boolean {
  return PLANS_ON_HOLD.has(planId);
}

/** Provider di chi ha pagato di persona. I membri di un team ("team_invite") non rinnovano: paga il titolare. */
export const PAID_PROVIDERS = new Set(["stripe", "paypal"]);

const PLAN_LABELS: Record<PaidPlanId, string> = {
  personale: "Essential annuale",
  personale_m: "Essential mensile",
  word: "Legal Integration annuale",
  word_m: "Legal Integration mensile",
  business: "Business annuale",
  business_m: "Business mensile",
};

export function isPaidPlan(planId: unknown): planId is PaidPlanId {
  return typeof planId === "string" && (PAID_PLAN_IDS as readonly string[]).includes(planId);
}

export function isMonthlyPlan(planId: string): boolean {
  return planId.endsWith("_m");
}

/** Nome commerciale del piano (come sulla pagina prezzi); per id sconosciuti torna l'id. */
export function planLabel(planId: string): string {
  return isPaidPlan(planId) ? PLAN_LABELS[planId] : planId;
}
