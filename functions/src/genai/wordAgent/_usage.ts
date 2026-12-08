import { apiErrorStatus } from "../../_utils";
import { normalizeUsageKey, recordServiceCall, UNKNOWN_CLIENT, type ServiceOutcome, type ServiceUsageSpec } from "../../_serviceUsage";

/**
 * Tracciamento d'uso dell'add-in Word, sullo schema del server MCP (mpc/usage.ts):
 *
 *  - word_usage/{uid}/days/{YYYY-MM-DD}  → utilizzo per utente
 *  - word_usage_daily/{YYYY-MM-DD}       → totali di piattaforma per la dashboard admin
 *
 * Per ogni richiesta a wordAgent: azione (`actions`), piattaforma Office (`clients`), esito
 * (`errors`, `rejected`) e durata. Mai testi, documenti o query.
 */
export const WORD_USAGE: ServiceUsageSpec = {
  perUser: "word_usage",
  daily: "word_usage_daily",
  namesField: "actions",
  warning: "WORD_USAGE_RECORD_FAILED",
};

/**
 * Piattaforme di Office.context.diagnostics.platform, normalizzate. Il valore arriva dal corpo della
 * richiesta: fuori da questo elenco vale "unknown", così un client non può creare chiavi arbitrarie.
 */
export const WORD_PLATFORMS = ["pc", "mac", "officeonline", "ios", "android", "universal"] as const;

export function wordClient(value: unknown): string {
  const key = normalizeUsageKey(value);
  return (WORD_PLATFORMS as readonly string[]).includes(key) ? key : UNKNOWN_CLIENT;
}

/** Esito di una richiesta terminata con un'eccezione: dopo gli header SSE è sempre un errore del servizio. */
export function outcomeOfError(err: unknown, headersSent: boolean): ServiceOutcome {
  if (headersSent) return "error";
  return apiErrorStatus(err) >= 500 ? "error" : "rejected";
}

export interface WordUsageRecorder {
  /** Registra la richiesta una sola volta (le chiamate successive non fanno nulla). Non lancia mai. */
  record(outcome: ServiceOutcome): Promise<void>;
}

/** Va creato all'arrivo della richiesta: la durata parte da qui. */
export function wordUsageRecorder(uid: string, action: string, client: unknown, now: () => number = Date.now): WordUsageRecorder {
  const startedAt = now();
  let recorded = false;
  return {
    async record(outcome) {
      if (recorded) return;
      recorded = true;
      await recordServiceCall(WORD_USAGE, { uid, client: wordClient(client), name: action, outcome, durationMs: now() - startedAt });
    },
  };
}
