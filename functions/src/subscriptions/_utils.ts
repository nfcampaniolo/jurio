import { defineSecret } from "firebase-functions/params";
import Stripe from "stripe";
import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { handleTeamCreationInTx } from "../team/_utils";
import { isPaidPlan, PAID_PLAN_IDS, type PaidPlanId } from "./_catalog";
import { computePlanChangeCredit, type PlanChangeCredit, type PlanPrice } from "./_proration";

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
): Promise<{ expireSec: number; needsTask: boolean; credit: PlanChangeCredit }> {
  
  // 1. Letture prima di ogni scrittura (vincolo delle transazioni Firestore): piano e register attuale
  const planSnap = await tx.get(db.collection("plans").doc(purchasedPlanId));
  const planData = planSnap.data();
  const registerSnap = await tx.get(db.collection("register").doc(uid));
  const durationDays = planData?.durationDays ?? (purchasedPlanId.endsWith("_m") ? 30 : 365);
  const reg = registerSnap?.exists ? (registerSnap.data() ?? {}) : {};
  // Listino del piano attuale, solo se servirà per convertire i giorni residui
  const currentPlanSnap = isPaidPlan(reg.planId) && reg.planId !== purchasedPlanId && isPaidPlan(purchasedPlanId)
    ? await tx.get(db.collection("plans").doc(reg.planId))
    : null;
  
  // Calcolo del valore pagato (ammontare Stripe / 100 o prezzo del piano)
  const paidValue = typeof amountTotal === "number" 
    ? amountTotal / 100 
    : (typeof planData?.price === "number" ? planData.price : 0);

  // 2. Calcola date: chi ha un piano pagato ancora attivo non perde i giorni residui
  //    (stesso piano: si sommano; piano diverso: il loro valore diventa giorni del nuovo piano)
  const now = Timestamp.now();
  const credit = computePlanChangeCredit({
    current: {
      planId: reg.planId,
      provider: reg.provider,
      expireMs: registerExpireMillis(reg),
      paidValue: reg.paidValue,
      paidPlanId: reg.paidPlanId,
      periodDays: reg.periodDays,
    },
    currentPlanPrice: planPriceOf(currentPlanSnap?.data(), String(reg.planId ?? "")),
    purchasedPlanId,
    purchasedPlanPrice: planPriceOf(planData, purchasedPlanId),
    nowMs: now.toMillis(),
  });
  const expire = Timestamp.fromMillis(credit.baseMs + durationDays * 24 * 60 * 60 * 1000);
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
    // Valore del periodo appena acquistato: serve a convertire i giorni residui al prossimo cambio di piano
    paidValue,
    paidPlanId: purchasedPlanId,
    periodDays: durationDays,
    ...(credit.mode === "converted"
      ? { creditedDays: credit.creditedDays, creditedFromPlan: credit.fromPlanId, creditedAt: now }
      : { creditedDays: FieldValue.delete(), creditedFromPlan: FieldValue.delete(), creditedAt: FieldValue.delete() }),
  };

  // Se il coupon è stato processato, aggiungiamo il comando per eliminarlo da register
  if (hasCouponToClear) {
    registerUpdateData.coupon = FieldValue.delete();
  }

  // Scrivi Register (eseguirà sia update dei campi che delete del coupon in un unico passaggio atomico)
  tx.set(db.collection("register").doc(uid), registerUpdateData, { merge: true });

  // 5. Aggiorna utente
  tx.set(db.collection("users").doc(uid), { status: finalUserStatus }, { merge: true });

  return { expireSec, needsTask, credit };
}

function registerExpireMillis(reg: Record<string, any>): number | null {
  if (typeof reg.expire?.toMillis === "function") return reg.expire.toMillis();
  if (typeof reg.expireSec === "number" && Number.isFinite(reg.expireSec)) return reg.expireSec * 1000;
  return null;
}

/** Prezzo di listino e durata di un piano dal documento plans/{id} (durata predefinita: 30 o 365 giorni). */
function planPriceOf(plan: Record<string, any> | undefined, planId: string): PlanPrice | null {
  if (!plan || typeof plan.price !== "number") return null;
  const durationDays = typeof plan.durationDays === "number" ? plan.durationDays : planId.endsWith("_m") ? 30 : 365;
  return { price: plan.price, durationDays };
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