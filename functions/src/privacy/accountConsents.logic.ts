import type { Change, DocumentSnapshot, FirestoreEvent } from "firebase-functions/v2/firestore";
import { Timestamp, type DocumentData } from "firebase-admin/firestore";
import { getDb } from "../_deps";
import { PRIVACY_VERSION, TERMS_VERSION } from "./policyVersions";

/**
 * Registro dei consensi dell'account (art. 7.1 GDPR: il Titolare deve poter dimostrare il consenso).
 *
 * `users/{uid}.consents` resta un insieme di vero/falso scritto dal client (registrazione, profilo) o dal
 * server (disiscrizione dalle email). Questo trigger confronta prima e dopo di ogni scrittura e, se un
 * consenso cambia, aggiunge un evento in `users/{uid}/consent_events`: quando, da dove, cosa è cambiato,
 * lo stato completo e le versioni di informativa e Termini in vigore. Le revoche restano nello storico.
 *
 * Solo il server scrive gli eventi; li legge il titolare dell'account, non i colleghi di team
 * (firestore.rules). Si cancellano con l'account (recursiveDelete di users/{uid}).
 */

export const CONSENT_EVENTS_COLLECTION = "consent_events";
export const ACCOUNT_CONSENT_KEYS = ["privacy", "terms", "comms", "marketing"] as const;

export type AccountConsentKey = (typeof ACCOUNT_CONSENT_KEYS)[number];
export type AccountConsentSource = "registrazione" | "profilo" | "disiscrizione_email";
export type AccountConsentState = Record<AccountConsentKey, boolean | null>;
export type AccountConsentChanges = Partial<Record<AccountConsentKey, { from: boolean | null; to: boolean | null }>>;

export interface AccountConsentEvent {
  at: Timestamp;
  source: AccountConsentSource;
  changes: AccountConsentChanges;
  consents: AccountConsentState;
  versions: { privacy: string; terms: string };
}

const consentsOf = (data: DocumentData | undefined): Record<string, unknown> | null => {
  const consents: unknown = data?.consents;
  return consents && typeof consents === "object" && !Array.isArray(consents)
    ? (consents as Record<string, unknown>)
    : null;
};

/** Stato dei quattro consensi; null per un valore mancante o non booleano. Le altre chiavi si ignorano. */
export function accountConsentState(data: DocumentData | undefined): AccountConsentState {
  const consents = consentsOf(data);
  const state = {} as AccountConsentState;
  for (const key of ACCOUNT_CONSENT_KEYS) {
    const value = consents?.[key];
    state[key] = typeof value === "boolean" ? value : null;
  }
  return state;
}

export function accountConsentChanges(before: AccountConsentState, after: AccountConsentState): AccountConsentChanges {
  const changes: AccountConsentChanges = {};
  for (const key of ACCOUNT_CONSENT_KEYS) {
    if (before[key] !== after[key]) changes[key] = { from: before[key], to: after[key] };
  }
  return changes;
}

/**
 * Da dove arriva la scelta: senza consensi prima è la registrazione; se nella stessa scrittura cambia
 * `marketingUnsubscribedAt` è il link di disiscrizione (unsubscribe.logic.ts); altrimenti il profilo.
 */
export function accountConsentSource(before: DocumentData | undefined, after: DocumentData | undefined): AccountConsentSource {
  if (!consentsOf(before)) return "registrazione";
  const unsubscribedBefore = before?.marketingUnsubscribedAt as { isEqual?: (other: unknown) => boolean } | undefined;
  const unsubscribedAfter: unknown = after?.marketingUnsubscribedAt;
  if (unsubscribedAfter != null && !(unsubscribedBefore?.isEqual?.(unsubscribedAfter) ?? false)) {
    return "disiscrizione_email";
  }
  return "profilo";
}

export async function handleAccountConsentsWritten(
  event: FirestoreEvent<Change<DocumentSnapshot> | undefined, { userId: string }>,
): Promise<void> {
  const change = event.data;
  // Account cancellato: lo storico se ne va con lui, non si riscrive nulla.
  if (!change?.after.exists) return;

  const beforeData = change.before.exists ? change.before.data() : undefined;
  const afterData = change.after.data();
  const consents = accountConsentState(afterData);
  const changes = accountConsentChanges(accountConsentState(beforeData), consents);
  if (Object.keys(changes).length === 0) return;

  const record: AccountConsentEvent = {
    // Ora della scrittura, non dell'esecuzione del trigger (che può arrivare dopo o essere ripetuto).
    at: Timestamp.fromDate(new Date(event.time)),
    source: accountConsentSource(beforeData, afterData),
    changes,
    consents,
    versions: { privacy: PRIVACY_VERSION, terms: TERMS_VERSION },
  };

  const db = getDb();
  const userRef = db.collection("users").doc(event.params.userId);
  // L'id dell'evento rende idempotenti le ripetizioni del trigger; la transazione evita di ricreare
  // lo storico di un account appena cancellato.
  await db.runTransaction(async (tx) => {
    const user = await tx.get(userRef);
    if (!user.exists) return;
    tx.set(userRef.collection(CONSENT_EVENTS_COLLECTION).doc(event.id), record);
  });
}
