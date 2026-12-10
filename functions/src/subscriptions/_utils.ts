import { defineSecret } from "firebase-functions/params";
import Stripe from "stripe";
import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { handleTeamCreationInTx } from "../team/_utils";
import { PAID_PLAN_IDS, type PaidPlanId } from "./_catalog";

export const STRIPE_SECRET_KEY = defineSecret("STRIPE_SECRET_KEY");
export const STRIPE_WEBHOOK_SECRET = defineSecret("STRIPE_WEBHOOK_SECRET");

export type PlanDoc = { price: number; currency?: string; durationDays?: number; stripePriceId?: string };

export function getStripe(): Stripe {
  const sk = STRIPE_SECRET_KEY.value();
  if (!sk) throw new Error("Missing STRIPE_SECRET_KEY");
  return new Stripe(sk);
}

export function getWebhookSecret(): string {
  const whsec = STRIPE_WEBHOOK_SECRET.value();
  if (!whsec) throw new Error("Missing STRIPE_WEBHOOK_SECRET");
  return whsec;
}

const PURCHASABLE_PLANS = PAID_PLAN_IDS;
export type PurchasablePlanId = PaidPlanId;

export function normalizePlanId(id: unknown): PurchasablePlanId | null {
  if (typeof id !== "string") return null;
  const v = id.toLowerCase().trim();
  return (PURCHASABLE_PLANS as readonly string[]).includes(v) ? (v as PurchasablePlanId) : null;
}

export async function processSubscriptionInTx(
  tx: any,
  db: any,
  uid: string,
  purchasedPlanId: string,
  providerData: Record<string, any>,
  amountTotal: number | null
): Promise<{ expireSec: number; needsTask: boolean }> {
  
  // 1. Letture prima di ogni scrittura (vincolo delle transazioni Firestore): piano e register attuale
  const planSnap = await tx.get(db.collection("plans").doc(purchasedPlanId));
  const planData = planSnap.data();
  const registerSnap = await tx.get(db.collection("register").doc(uid));
  const durationDays = planData?.durationDays ?? (purchasedPlanId.endsWith("_m") ? 30 : 365);
  
  // Calcolo del valore pagato (ammontare Stripe / 100 o prezzo del piano)
  const paidValue = typeof amountTotal === "number" 
    ? amountTotal / 100 
    : (typeof planData?.price === "number" ? planData.price : 0);

  // 2. Calcola date: chi ricompra lo stesso piano prima della scadenza non perde i giorni residui
  const now = Timestamp.now();
  const renewalBaseMs = renewalBaseMillis(registerSnap, purchasedPlanId, now.toMillis());
  const expire = Timestamp.fromMillis(renewalBaseMs + durationDays * 24 * 60 * 60 * 1000);
  const expireSec = Math.floor(expire.toMillis() / 1000);

  // 3. Esegui logica Team/Business
  const { finalUserStatus, needsTask } = await handleTeamCreationInTx(tx, db, uid, purchasedPlanId, expireSec, now);

  // ---> ESEGUIAMO LA FUNZIONE DI PULIZIA COUPON <---
  const hasCouponToClear = await processCouponInTx(tx, db, uid, paidValue, registerSnap);

  // 4. Prepara i dati per Register
  const registerUpdateData: any = {
    planId: finalUserStatus, 
    status: "active",
    ...providerData,
    start: now,
    expire,
    expireSec,
    update: now,
  };

  // Se il coupon è stato processato, aggiungiamo il comando per eliminarlo da register
  if (hasCouponToClear) {
    registerUpdateData.coupon = FieldValue.delete();
  }

  // Scrivi Register (eseguirà sia update dei campi che delete del coupon in un unico passaggio atomico)
  tx.set(db.collection("register").doc(uid), registerUpdateData, { merge: true });

  // 5. Aggiorna utente
  tx.set(db.collection("users").doc(uid), { status: finalUserStatus }, { merge: true });

  return { expireSec, needsTask };
}

/**
 * Da quando decorre il nuovo periodo: dalla scadenza attuale se l'utente ricompra lo stesso piano
 * ancora attivo (rinnovo anticipato), altrimenti da adesso (primo acquisto, cambio piano, piano scaduto).
 * I piani team restano esclusi: i loro voucher hanno durate proprie.
 */
export function renewalBaseMillis(registerSnap: any, purchasedPlanId: string, nowMs: number): number {
  if (purchasedPlanId.startsWith("team") || !registerSnap?.exists) return nowMs;
  const reg = registerSnap.data() ?? {};
  if (reg.planId !== purchasedPlanId) return nowMs;
  const currentExpireMs = typeof reg.expire?.toMillis === "function"
    ? reg.expire.toMillis()
    : typeof reg.expireSec === "number" ? reg.expireSec * 1000 : 0;
  return currentExpireMs > nowMs ? currentExpireMs : nowMs;
}

export async function processCouponInTx(
  tx: any,
  db: any,
  uid: string,
  paidValue: number,
  /** Snapshot di register già letto nella stessa transazione (evita una lettura dopo le scritture). */
  preloadedRegisterSnap?: any
): Promise<boolean> {
  const registerRef = db.collection("register").doc(uid);
  const registerSnap = preloadedRegisterSnap ?? await tx.get(registerRef);

  if (!registerSnap.exists) return false;

  const registerData = registerSnap.data();
  const coupon = registerData?.coupon;

  // Se c'è una mappa coupon con una proprietà 'name'
  if (coupon && typeof coupon === "object" && coupon.name) {
    const couponName = coupon.name;

    // Crea la reference alla subcollection: discount/{couponName}/userby/{uid}
    const discountUserRef = db
      .collection("discount")
      .doc(couponName)
      .collection("userby")
      .doc(uid);

    // Scrive il documento nella subcollection (aggiungendo merge: true per sicurezza se c'è già)
    tx.set(
      discountUserRef,
      {
        uid: uid,
        paidValue: paidValue,
        purchasedAt: Timestamp.now(),
      },
      { merge: true }
    );

    return true; // Segnala che dobbiamo eliminare il campo da register
  }

  return false;
}