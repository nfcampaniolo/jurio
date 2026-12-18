import type { Request, Response } from "express";
import { getAdminAuth, getAdminStorage, getDb } from "../_deps";
import { UnauthorizedError, withSecureApiEndpoint } from "../_utils";
import { removeUserFromActivityReports } from "./reportPrivacy";
import { recordTrialClaimOnDeletion } from "./trialClaims";

/**
 * Cancellazione dell'account lato server (art. 17 GDPR).
 *
 * Prima la cancellazione avveniva dal browser: restavano l'utente in Firebase Authentication e i dati
 * che il client non può toccare (register, utilizzi, deep analysis, token MCP e add-in Word, notifiche,
 * report mensili). Qui tutto passa dall'Admin SDK, e l'utente in Authentication si cancella per ultimo:
 * se qualcosa fallisce, l'utente può riprovare.
 *
 * Restano, di proposito:
 * - `stripeSessions`: prova dei pagamenti, da conservare 10 anni (art. 2220 c.c.);
 * - `trial_claims`: impronta dell'email per non ripetere la prova gratuita, 24 mesi (privacy/trialClaims.ts);
 * - `consentLog`: non contiene uid né email (solo un ID casuale del browser);
 * - le voci del registro dei team già lasciati: legittimo interesse del team, scadono dopo 12 mesi.
 */

/** Il login deve essere recente: chi trova un computer con una sessione aperta non può cancellare l'account. */
export const RECENT_LOGIN_MAX_AGE_SECONDS = 5 * 60;

/** Collection con un documento per elemento dell'utente: [collection, campo con l'uid]. */
export const USER_OWNED_COLLECTIONS: ReadonlyArray<readonly [string, string]> = [
  ["chats", "user"],
  ["fascicoli", "user"],
  ["documents", "user"],
  ["document_chunks", "user"],
  ["deep_analysis_sessions", "user"],
  ["notification", "user"],
  ["oauth_tokens", "user"],
  ["oauth_codes", "user"],
  ["word_login_sessions", "uid"],
  ["complaints", "uid"],
];

/** Collection con un documento per utente (id = uid), sottocollection comprese. */
export const PER_USER_DOCUMENTS = ["users", "register", "usage", "rate", "mcp_usage", "word_usage"] as const;

const DELETE_CONCURRENCY = 10;

async function inBatches<T>(items: T[], fn: (item: T) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < items.length; i += DELETE_CONCURRENCY) {
    await Promise.all(items.slice(i, i + DELETE_CONCURRENCY).map(fn));
  }
}

export async function isTeamMember(uid: string): Promise<boolean> {
  const teams = getDb().collection("teams");
  const [members, owners] = await Promise.all([
    teams.where("member_ids", "array-contains", uid).limit(1).get(),
    teams.where("owners", "array-contains", uid).limit(1).get(),
  ]);
  return !members.empty || !owners.empty;
}

/** Cancella tutti i dati dell'utente tranne l'utente in Authentication. Idempotente: si può ripetere. */
export async function deleteAccountData(uid: string, email: string | null): Promise<Record<string, number>> {
  const db = getDb();
  const counts: Record<string, number> = {};

  // Prima di cancellare register: chi aveva un account ha già avuto la sua prova gratuita
  // (copre anche gli account nati prima del registro delle prove).
  const register = await db.collection("register").doc(uid).get();
  if (register.exists) {
    const start = register.data()?.start as { toMillis?: () => number } | undefined;
    const usedAtMs = typeof start?.toMillis === "function" ? start.toMillis() : Date.now();
    counts.prova_registrata = (await recordTrialClaimOnDeletion(email, usedAtMs)) ? 1 : 0;
  }

  for (const [collection, field] of USER_OWNED_COLLECTIONS) {
    const snap = await db.collection(collection).where(field, "==", uid).get();
    counts[collection] = snap.size;
    await inBatches(snap.docs, (doc) => db.recursiveDelete(doc.ref));
  }

  await inBatches([...PER_USER_DOCUMENTS], (collection) => db.recursiveDelete(db.collection(collection).doc(uid)));

  // Utilizzo dei coupon (discount/{codice}/userby/{uid}): listDocuments trova anche i codici senza documento.
  const coupons = await db.collection("discount").listDocuments();
  await inBatches(coupons, (coupon) => coupon.collection("userby").doc(uid).delete());

  // Email ancora conservate (scadono comunque dopo 30 giorni).
  if (email) {
    const mail = await db.collection("mail").where("to", "==", email).get();
    counts.mail = mail.size;
    await inBatches(mail.docs, (doc) => doc.ref.delete());
  }

  // File caricati e avatar.
  await getAdminStorage().bucket().deleteFiles({ prefix: `users/${uid}/` });

  counts.report_aggiornati = await removeUserFromActivityReports(uid);
  return counts;
}

async function deleteAuthUser(uid: string): Promise<void> {
  try {
    await getAdminAuth().deleteUser(uid);
  } catch (error) {
    if ((error as { code?: string })?.code !== "auth/user-not-found") throw error;
  }
}

/** Token con login recente e non revocato; null se il login è troppo vecchio. */
async function recentLoginToken(req: Request): Promise<{ email?: string } | null> {
  const header = req.headers?.authorization ?? "";
  const token = typeof header === "string" && header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  let decoded: { auth_time?: number; email?: string };
  try {
    decoded = await getAdminAuth().verifyIdToken(token, true);
  } catch (error) {
    throw new UnauthorizedError("Invalid or revoked ID token", { cause: error });
  }
  const ageSeconds = Math.floor(Date.now() / 1000) - Number(decoded.auth_time ?? 0);
  return ageSeconds <= RECENT_LOGIN_MAX_AGE_SECONDS ? decoded : null;
}

export async function executeDeleteAccount(req: Request, res: Response): Promise<void> {
  return withSecureApiEndpoint(req, res, async (uid): Promise<void> => {
    const decoded = await recentLoginToken(req);
    if (!decoded) {
      res.status(403).json({ error: "Forbidden", code: "requires-recent-login" });
      return;
    }
    if (await isTeamMember(uid)) {
      res.status(409).json({ error: "Conflict", code: "team-membership" });
      return;
    }

    const counts = await deleteAccountData(uid, typeof decoded.email === "string" ? decoded.email : null);
    await deleteAuthUser(uid);
    // Nessun identificativo nel log: solo quanti elementi sono stati cancellati.
    console.log(`[ACCOUNT_DELETED] ${JSON.stringify(counts)}`);
    res.status(200).json({ ok: true });
  });
}
