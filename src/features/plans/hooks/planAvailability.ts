/**
 * Piani la cui sottoscrizione è sospesa mentre alcune funzionalità vengono affinate:
 * Legal Integration (word, word_m), Business (business, business_m) e i piani Team.
 * Il server rifiuta comunque il checkout: per riaprirli svuotare anche PLANS_ON_HOLD
 * in functions/src/subscriptions/_catalog.ts.
 */
const ON_HOLD_ID_PREFIXES = ["word", "business"] as const;
const ON_HOLD_NAME_PATTERN = /\b(business|legal integration|word|team)\b/i;

export function isPlanOnHold(plan: { id?: string | null; name?: string | null }): boolean {
  const id = (plan.id ?? "").trim().toLowerCase();
  // "team" ovunque nell'id, come il filtro di TeamPlansSection
  if (id) return id.includes("team") || ON_HOLD_ID_PREFIXES.some((prefix) => id.startsWith(prefix));
  return ON_HOLD_NAME_PATTERN.test(plan.name ?? "");
}
