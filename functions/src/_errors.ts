/**
 * Errori condivisi senza dipendenze (importabili ovunque, anche dove _utils è simulato nei test).
 */

/**
 * Funzione non inclusa nel piano dell'utente (o nessun piano attivo): 403, non 429.
 * Il messaggio resta "FORBIDDEN" per i chiamanti che lo confrontano; `reason` spiega all'utente il perché
 * (costruita da planFeatureDeniedReason in _utils).
 */
export class PlanFeatureError extends Error {
  readonly feature: string;
  readonly planId: string;
  readonly reason: string;
  constructor(feature: string, planId: string, reason: string) {
    super("FORBIDDEN");
    this.name = "PlanFeatureError";
    this.feature = feature;
    this.planId = planId;
    this.reason = reason;
  }
}

/** Testo d'errore per il modello: se la funzione non è nel piano, la spiegazione da riferire all'utente. */
export function toolErrorText(error: unknown, fallback: string): string {
  return error instanceof PlanFeatureError ? error.reason : fallback;
}
