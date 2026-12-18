import { createHash } from "crypto";
import { Timestamp } from "firebase-admin/firestore";
import { getDb } from "../../_deps";

/**
 * Limiti delle email del modulo contatti. Il modulo è pubblico, quindi senza limiti chiunque potrebbe far
 * partire email da jurio.it verso indirizzi qualsiasi o riempire la casella contatti@.
 * - Conferma a chi scrive: una ogni 24 ore per indirizzo e un tetto giornaliero complessivo.
 * - Notifica interna a contatti@jurio.it: tetto giornaliero. Oltre il tetto i messaggi restano in `contacts`.
 * Gli indirizzi sono salvati come impronta SHA-256, mai in chiaro; i contatori scadono da soli (`expireAt`).
 */
export const CONTACT_LIMITS = {
  confirmationsPerDay: 50,
  notificationsPerDay: 200,
  confirmationIntervalMs: 24 * 60 * 60 * 1000,
} as const;

const COUNTERS_TTL_MS = 2 * 24 * 60 * 60 * 1000;

export interface ContactEmailClaim {
  /** Si può inviare la notifica interna a contatti@jurio.it. */
  notification: boolean;
  /** Si può inviare la conferma a chi ha scritto. */
  confirmation: boolean;
}

/** Giorno di calendario italiano (AAAA-MM-GG): il tetto si azzera a mezzanotte ora di Roma. */
function dayKeyRome(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function recipientKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/** Riserva in una transazione gli invii consentiti per un nuovo messaggio del modulo contatti. */
export async function claimContactEmails(email: string, now: Date = new Date()): Promise<ContactEmailClaim> {
  const db = getDb();
  const limits = db.collection("contact_limits");
  const dayRef = limits.doc(`day_${dayKeyRome(now)}`);
  const recipientRef = limits.doc(`to_${recipientKey(email)}`);
  const expireAt = Timestamp.fromMillis(now.getTime() + COUNTERS_TTL_MS);

  return db.runTransaction(async (tx) => {
    const [daySnap, recipientSnap] = await Promise.all([tx.get(dayRef), tx.get(recipientRef)]);
    const day = daySnap.exists ? daySnap.data() ?? {} : {};
    const notifications = Number(day.notifications ?? 0);
    const confirmations = Number(day.confirmations ?? 0);
    const lastConfirmation = recipientSnap.exists ? recipientSnap.data()?.lastConfirmationAt : undefined;
    const lastConfirmationMs = typeof lastConfirmation?.toMillis === "function" ? lastConfirmation.toMillis() : 0;

    const claim: ContactEmailClaim = {
      notification: notifications < CONTACT_LIMITS.notificationsPerDay,
      confirmation:
        confirmations < CONTACT_LIMITS.confirmationsPerDay &&
        now.getTime() - lastConfirmationMs >= CONTACT_LIMITS.confirmationIntervalMs,
    };

    tx.set(dayRef, {
      notifications: notifications + (claim.notification ? 1 : 0),
      confirmations: confirmations + (claim.confirmation ? 1 : 0),
      expireAt,
    }, { merge: true });
    if (claim.confirmation) {
      tx.set(recipientRef, { lastConfirmationAt: Timestamp.fromDate(now), expireAt });
    }
    return claim;
  });
}
