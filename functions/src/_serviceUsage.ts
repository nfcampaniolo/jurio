import { FieldValue } from "firebase-admin/firestore";
import { getDb } from "./_deps";
import { logSafeWarning } from "./_logging";

/**
 * Contatori d'uso lato server dei canali che Firebase Analytics non vede (server MCP, add-in Word).
 *
 * Dato di servizio aggregato per giorno (fuso di Roma), in due documenti scritti nello stesso batch:
 *  - {perUser}/{uid}/days/{YYYY-MM-DD} → utilizzo per utente
 *  - {daily}/{YYYY-MM-DD}              → totali di piattaforma per la dashboard admin
 * Mai contenuti (query, testi, documenti): solo nome dell'operazione, esito, durata e client.
 */

export interface ServiceUsageSpec {
  perUser: string;
  daily: string;
  /** Campo mappa con il conteggio per operazione ("tools" per MCP, "actions" per Word). */
  namesField: string;
  /** Campo mappa con le sole chiamate andate a buon fine, per operazione ("toolsOk" per MCP). */
  okNamesField?: string;
  /** Evento di log se la scrittura fallisce. */
  warning: string;
}

/** ok; rejected = richiesta rifiutata (4xx: input non valido, piano, limiti); error = errore del servizio. */
export type ServiceOutcome = "ok" | "rejected" | "error";

export interface ServiceCall {
  uid: string;
  /** Client già normalizzato (vedi normalizeUsageKey). */
  client: string;
  name: string;
  outcome: ServiceOutcome;
  durationMs: number;
}

export const UNKNOWN_CLIENT = "unknown";
const MAX_KEY_LENGTH = 40;

/**
 * Tetto all'input prima di qualsiasi elaborazione: il valore arriva anche dalla registrazione
 * dinamica dei client OAuth (endpoint pubblico), quindi la lunghezza è decisa dal chiamante.
 */
const MAX_INPUT_LENGTH = 256;

/** Toglie i "_" iniziali e finali in tempo lineare (una regex come /^_+|_+$/ è quadratica). */
function trimUnderscores(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s[start] === "_") start++;
  while (end > start && s[end - 1] === "_") end--;
  return s.slice(start, end);
}

/** Rende una stringa sicura come chiave di mappa Firestore (niente punti, spazi o caratteri speciali). */
export function normalizeUsageKey(value: unknown): string {
  if (typeof value !== "string") return UNKNOWN_CLIENT;
  const normalized = value
    .slice(0, MAX_INPUT_LENGTH)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_");
  const key = trimUnderscores(normalized).slice(0, MAX_KEY_LENGTH);
  return key || UNKNOWN_CLIENT;
}

/** Giorno corrente nel fuso di Roma, es. "2026-11-23" (stesso criterio dei contatori `usage`). */
export function usageDayKey(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function usageIncrements(spec: ServiceUsageSpec, call: ServiceCall) {
  const durationMs = Math.max(0, Math.round(call.durationMs));
  const name = normalizeUsageKey(call.name);
  return {
    calls: FieldValue.increment(1),
    errors: FieldValue.increment(call.outcome === "error" ? 1 : 0),
    // Solo se c'è un rifiuto: i giorni senza rifiuti non hanno il campo.
    ...(call.outcome === "rejected" ? { rejected: FieldValue.increment(1) } : {}),
    durationMsTotal: FieldValue.increment(durationMs),
    [spec.namesField]: { [name]: FieldValue.increment(1) },
    ...(spec.okNamesField && call.outcome === "ok" ? { [spec.okNamesField]: { [name]: FieldValue.increment(1) } } : {}),
    clients: { [call.client]: FieldValue.increment(1) },
    updatedAt: FieldValue.serverTimestamp(),
  };
}

/**
 * Registra una chiamata. Non lancia mai: un errore di tracciamento
 * non deve far fallire la risposta all'utente.
 */
export async function recordServiceCall(spec: ServiceUsageSpec, call: ServiceCall): Promise<void> {
  try {
    const db = getDb();
    const day = usageDayKey();
    const data = usageIncrements(spec, call);
    const batch = db.batch();
    batch.set(db.collection(spec.perUser).doc(call.uid).collection("days").doc(day), data, { merge: true });
    batch.set(db.collection(spec.daily).doc(day), data, { merge: true });
    await batch.commit();
  } catch (error) {
    logSafeWarning(spec.warning, error);
  }
}
