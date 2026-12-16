/**
 * Funzione non inclusa nel piano (403 con code PLAN_FEATURE_NOT_INCLUDED): il server spiega in `details`
 * quale funzione manca e con quali piani è disponibile. Distinto dal 429, che è un limite di utilizzo raggiunto.
 */
export const PLAN_FEATURE_NOT_INCLUDED = "PLAN_FEATURE_NOT_INCLUDED";

/** Spiegazione del server se il corpo di una risposta 403 è un diniego di piano, altrimenti null. */
export function planDenialReason(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const { code, details } = body as { code?: unknown; details?: unknown };
  return code === PLAN_FEATURE_NOT_INCLUDED && typeof details === "string" && details.trim() ? details : null;
}

/** Come planDenialReason, leggendo una copia della risposta (il corpo originale resta leggibile). */
export async function readPlanDenialReason(response: Response): Promise<string | null> {
  if (response.status !== 403) return null;
  try {
    return planDenialReason(await response.clone().json());
  } catch {
    return null; // corpo non JSON o non leggibile: resta il messaggio generico
  }
}

/** Errore lanciato quando la risposta è un diniego di piano: il messaggio contiene "403", `reason` la spiegazione. */
export class PlanDeniedError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`Errore API: 403 ${PLAN_FEATURE_NOT_INCLUDED}`);
    this.name = "PlanDeniedError";
    this.reason = reason;
  }
}
