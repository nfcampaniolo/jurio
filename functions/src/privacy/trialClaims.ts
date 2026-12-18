import { createHmac } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";
import { getDb } from "../_deps";
import { logSafeError } from "../_logging";
import { RETENTION, daysToMs } from "./retention";

/**
 * Registro delle prove gratuite già usate: impedisce di ripetere la prova cancellando l'account
 * e registrandosi di nuovo, anche con le varianti dello stesso indirizzo.
 *
 * - Si salva solo un'impronta dell'email (HMAC-SHA256 con la chiave TRIAL_CLAIM_SECRET): senza la
 *   chiave non si risale all'indirizzo, nemmeno provando indirizzi a tentativi.
 * - Resta dopo la cancellazione dell'account, per RETENTION.trialClaimDays (TTL su `expireAt`).
 * - Base giuridica: legittimo interesse a prevenire abusi della prova (art. 6.1.f GDPR).
 */

export const TRIAL_CLAIMS_COLLECTION = "trial_claims";

const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

/** Stesso indirizzo nelle sue varianti: minuscole, senza "+etichetta", per Gmail senza punti. */
export function normalizeEmailForTrial(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0) return trimmed;
  let local = trimmed.slice(0, at).split("+")[0];
  let domain = trimmed.slice(at + 1);
  if (GMAIL_DOMAINS.has(domain)) {
    local = local.replace(/\./g, "");
    domain = "gmail.com";
  }
  return `${local}@${domain}`;
}

/** Impronta dell'email; null se la chiave non è configurata. */
export function trialClaimId(email: string, secret = process.env.TRIAL_CLAIM_SECRET): string | null {
  if (!secret) return null;
  return createHmac("sha256", secret).update(`trial:v1:${normalizeEmailForTrial(email)}`).digest("hex");
}

function claimRef(email: string | null | undefined): FirebaseFirestore.DocumentReference | null {
  if (!email) return null;
  const id = trialClaimId(email);
  if (!id) {
    // Senza chiave la registrazione non si blocca: si perde solo la protezione dagli abusi.
    logSafeError("TRIAL_CLAIM_SECRET_MISSING", new Error("TRIAL_CLAIM_SECRET non configurata"));
    return null;
  }
  return getDb().collection(TRIAL_CLAIMS_COLLECTION).doc(id);
}

export function trialClaimData(usedAtMs: number) {
  return {
    usedAt: Timestamp.fromMillis(usedAtMs),
    expireAt: Timestamp.fromMillis(usedAtMs + daysToMs(RETENTION.trialClaimDays)),
  };
}

/** La prova risulta già usata (la TTL può cancellare con ritardo: conta anche `expireAt`). */
export function isActiveClaim(data: FirebaseFirestore.DocumentData | undefined, nowMs = Date.now()): boolean {
  const expireAt = data?.expireAt as { toMillis?: () => number } | undefined;
  return typeof expireAt?.toMillis === "function" && expireAt.toMillis() > nowMs;
}

/** Riferimento al documento della prova per questa email, da leggere e scrivere nella transazione di registrazione. */
export function trialClaimRefFor(email: string | null | undefined): FirebaseFirestore.DocumentReference | null {
  return claimRef(email);
}

/**
 * Alla cancellazione dell'account: segna la prova come usata (per gli account nati prima di questo
 * registro). Non sovrascrive una prova già registrata. Non lancia: la cancellazione deve proseguire.
 */
export async function recordTrialClaimOnDeletion(email: string | null, usedAtMs: number): Promise<boolean> {
  try {
    const ref = claimRef(email);
    if (!ref) return false;
    const data = trialClaimData(usedAtMs);
    if (data.expireAt.toMillis() <= Date.now()) return false;
    await ref.create(data);
    return true;
  } catch (error) {
    // ALREADY_EXISTS: la prova era già registrata.
    if ((error as { code?: unknown })?.code === 6) return true;
    logSafeError("TRIAL_CLAIM_RECORD_FAILED", error);
    return false;
  }
}
