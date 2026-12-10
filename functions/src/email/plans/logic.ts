import {  generatePurchaseEmail, generateDowngradeEmail, generateMonthlyReportEmail, generateInternalPurchaseNotificationEmail, generateRenewalReminderEmail, renewalReminderSubject } from "./html"; 
import { formatTimeSaved, formatRomeDate, daysUntil } from "./time";
import { planLabel } from "../../subscriptions/_catalog";
import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { getDb, getAdminAuth } from "../../_deps";
import { EnqueuePurchaseEmailArgs, NotificationPayload, QueuePurchaseStripeArgs, EnqueueMonthlyUsageEmailArgs, EnqueueDowngradeEmailArgs, EnqueueRenewalReminderArgs } from "../_interfaces"
import { dispatchMailAndNotification, fmtRome, getAuthEmailAndName, INTERNAL_TEAM_EMAIL, LIFECYCLE_REPLY_TO } from "../_helper";
import { logSafeError } from "../../_logging";

const db = getDb();
export const INTERNAL_PURCHASE_NOTIFICATION_EMAIL = INTERNAL_TEAM_EMAIL;
export { LIFECYCLE_REPLY_TO };

async function enqueuePurchaseEmailGeneric(args: EnqueuePurchaseEmailArgs): Promise<void> {
  const userRecord = await getAdminAuth().getUser(args.uid);
  const email = userRecord.email ?? null;

  const regSnap = await db.collection("register").doc(args.uid).get();
  const reg = regSnap.exists ? (regSnap.data() as any) : null;

  const planId = String(reg?.planId ?? "");
  const startTs: Timestamp | null = reg?.start instanceof Timestamp ? reg.start : null;
  const expireTs: Timestamp | null = reg?.expire instanceof Timestamp ? reg.expire : null;

  const dataAcquisto = startTs ? fmtRome(startTs) : "";
  const dataScadenza = expireTs ? fmtRome(expireTs) : "";

  const amountLabel = `${args.paidValue.toFixed(2)} ${args.paidCurrency}`;
  const credit = args.credit && args.credit.days > 0
    ? { days: args.credit.days, fromPlan: planLabel(args.credit.fromPlanId) }
    : undefined;

  if (email) {
    const subject = `Conferma d'ordine Jurio n. ${args.orderId}`;
    const html = credit
      ? generatePurchaseEmail(email, planId, amountLabel, dataAcquisto, dataScadenza, args.orderId,
        undefined, undefined, undefined, undefined, credit)
      : generatePurchaseEmail(email, planId, amountLabel, dataAcquisto, dataScadenza, args.orderId);

    await dispatchMailAndNotification({
      to: email,
      subject,
      html,
      notifications: {
        user: args.uid,
        title: "Acquisto Confermato",
        message: `Grazie! Il tuo ordine ${args.orderId} è andato a buon fine.`,
        type: "billing",
        link: "/profilo/piani"
      }
    });
  }

  // Notifica interna: indipendente dalla mail al cliente, un suo errore non blocca il flusso
  try {
    await dispatchMailAndNotification({
      to: INTERNAL_PURCHASE_NOTIFICATION_EMAIL,
      subject: `Nuovo acquisto Jurio - ${planId || "piano"} - ${amountLabel}`,
      html: generateInternalPurchaseNotificationEmail({
        customerEmail: email ?? "",
        uid: args.uid,
        planId,
        amountLabel,
        provider: args.provider,
        orderId: args.orderId,
        dataAcquisto,
        dataScadenza,
      }),
    });
  } catch (e) {
    logSafeError("INTERNAL_PURCHASE_NOTIFICATION_FAILED", e);
  }
}

export async function queuePurchaseEmailOnceStripe(args: QueuePurchaseStripeArgs): Promise<void> {
  try {
    const sessionRef = db.collection("stripeSessions").doc(args.sessionId);

    const claimed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(sessionRef);
      if (!snap.exists) return false; 
      const data = snap.data() as any;
      if (data?.purchaseEmailQueuedAt) return false;

      tx.set(sessionRef, { purchaseEmailQueuedAt: FieldValue.serverTimestamp() }, { merge: true });
      return {
        creditedDays: typeof data?.creditedDays === "number" ? data.creditedDays : 0,
        creditedFromPlan: typeof data?.creditedFromPlan === "string" ? data.creditedFromPlan : "",
      };
    });

    if (!claimed) return;

    await enqueuePurchaseEmailGeneric({
      uid: args.uid,
      provider: "stripe",
      orderId: args.sessionId,
      paidValue: args.paidValue,
      paidCurrency: args.paidCurrency,
      ...(claimed.creditedDays > 0 && claimed.creditedFromPlan
        ? { credit: { days: claimed.creditedDays, fromPlanId: claimed.creditedFromPlan } }
        : {}),
    });

    await sessionRef.set({ purchaseEmailSentAt: FieldValue.serverTimestamp() }, { merge: true });
  } catch (e) {
    logSafeError("STRIPE_PURCHASE_EMAIL_ENQUEUE_FAILED", e);
  }
}

export async function enqueueDowngradeEmail({ uid, previousPlanId }: EnqueueDowngradeEmailArgs): Promise<void> {
  const user = await getAuthEmailAndName(uid, "DOWNGRADE");
  if (!user) return;

  const isTrial = previousPlanId === "prova";
  const subject = isTrial ? "La tua prova di Jurio è terminata" : "Il tuo piano Jurio è scaduto";
  const html = generateDowngradeEmail(user.name, isTrial
    ? { kind: "trial" }
    : { kind: "plan", planName: previousPlanId ? planLabel(previousPlanId) : undefined });

  await dispatchMailAndNotification({
    to: user.email,
    replyTo: LIFECYCLE_REPLY_TO,
    subject,
    html,
    notifications: {
      user: uid,
      title: isTrial ? "Prova terminata" : "Piano Scaduto",
      message: isTrial
        ? "Il periodo di prova è terminato. Scegli un piano per continuare a usare Jurio, anche dal tuo assistente AI."
        : "Il tuo abbonamento è scaduto. Controlla il tuo piano per continuare a utilizzare le funzionalità avanzate.",
      type: "billing",
      link: "/profilo/piani"
    }
  });
}

export async function enqueueRenewalReminderEmail({
  uid,
  step,
  planId,
  expireMs,
  mcpCalls30d,
}: EnqueueRenewalReminderArgs, nowMs: number = Date.now()): Promise<boolean> {
  const user = await getAuthEmailAndName(uid, "RENEWAL");
  if (!user) return false;

  const data = {
    nome: user.name,
    step,
    planName: planLabel(planId),
    expireLabel: formatRomeDate(expireMs),
    daysLeft: daysUntil(expireMs, nowMs),
    mcpCalls30d,
  };

  await dispatchMailAndNotification({
    to: user.email,
    replyTo: LIFECYCLE_REPLY_TO,
    subject: renewalReminderSubject(data),
    html: generateRenewalReminderEmail(data),
    notifications: {
      user: uid,
      title: step === "after_7" ? "Accesso sospeso" : "Rinnovo del piano",
      message: step === "after_7"
        ? `Il tuo piano ${data.planName} è scaduto il ${data.expireLabel}. Puoi riattivarlo quando vuoi.`
        : `Il tuo piano ${data.planName} scade il ${data.expireLabel}. Rinnovando ora i giorni residui non vanno persi.`,
      type: "billing",
      link: "/profilo/piani"
    }
  });
  return true;
}

export async function enqueueMonthlyUsageEmail({ 
  email, 
  reportData 
}: EnqueueMonthlyUsageEmailArgs): Promise<void> {
  
  if (!email || (Array.isArray(email) && email.length === 0)) return;

  const emailsArray = Array.isArray(email) ? email : [email];

  const subject = reportData.totalTimeSavedMinutes > 0
    ? `Il tuo resoconto mensile Jurio: ${formatTimeSaved(reportData.totalTimeSavedMinutes)} di lavoro risparmiato`
    : `Il tuo resoconto mensile Jurio`;

  const html = generateMonthlyReportEmail(reportData);

  // Recupera gli UID in parallelo per mandare anche la notifica in-app
  const notifications: NotificationPayload[] = [];
  await Promise.all(emailsArray.map(async (em) => {
    try {
      const userRecord = await getAdminAuth().getUserByEmail(em);
      notifications.push({
        user: userRecord.uid,
        title: "Nuovo Report Mensile",
        message: `Il resoconto sull'utilizzo di Jurio di ${reportData.mese} è disponibile.`,
        type: "report",
        link: "/profilo/utilizzi" // Aggiusta la route se applicabile
      });
    } catch (e) { /* ignore */ }
  }));

  await dispatchMailAndNotification({
    to: emailsArray, // O usare bcc se sono molti per non esporre le email
    subject,
    html,
    notifications: notifications.length > 0 ? notifications : undefined
  });
}
