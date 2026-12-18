import { generateWelcomeEmail, generateRequestEmail, generateContactNotificationEmail } from "./html";
import { dispatchMailAndNotification, getAuthEmailAndName, LIFECYCLE_REPLY_TO } from "../_helper"
import { EnqueueEmailArgs, EnqueueEmailArgsContact } from "../_interfaces";
import { claimContactEmails, ContactEmailClaim } from "./contactLimits";
import { logSafeWarning } from "../../_logging";

export const CONTACT_INBOX = "contatti@jurio.it";

/** ID automatico di Firestore (20 caratteri alfanumerici): un ID scelto dal client non finisce nelle email. */
const AUTO_ID = /^[A-Za-z0-9]{20}$/;

/** Oggetto su una riga: niente a capo o tabulazioni dal testo inserito nel modulo. */
const oneLine = (value: string, max: number) => value.replace(/[\r\n\t]+/g, " ").trim().slice(0, max);

export async function enqueueWelcomeEmail({ uid }: EnqueueEmailArgs): Promise<void> {
  const user = await getAuthEmailAndName(uid, "WELCOME");
  if (!user) return;

  // Un'unica email di benvenuto, con la prova e il collegamento MCP (prima erano due email contemporanee)
  const subject = "Benvenuto in Jurio: la tua prova di 7 giorni è attiva";
  const html = generateWelcomeEmail(user.name);

  await dispatchMailAndNotification({
    to: user.email,
    replyTo: LIFECYCLE_REPLY_TO,
    subject,
    html,
    notifications: {
      user: uid,
      title: "Benvenuto su Jurio!",
      message: "La tua prova di 7 giorni è attiva. Collega Jurio al tuo assistente AI per cercare la giurisprudenza direttamente in chat.",
      type: "account",
      link: "/profilo"
    }
  });
}

/**
 * Modulo contatti: notifica interna con il contenuto a contatti@jurio.it e conferma generica a chi ha scritto,
 * entrambe entro i limiti di `claimContactEmails`. Oltre i limiti il messaggio resta solo in `contacts`.
 */
export async function enqueueContactEmail({ nome, id, subject, message, email }: EnqueueEmailArgsContact): Promise<ContactEmailClaim> {
  const claim = await claimContactEmails(email);

  if (claim.notification) {
    await dispatchMailAndNotification({
      to: CONTACT_INBOX,
      replyTo: email,
      subject: `Nuova richiesta #${id}: ${oneLine(subject, 120)}`,
      html: generateContactNotificationEmail(nome, email, id, subject, message),
    });
  }

  const confirmation = claim.confirmation && AUTO_ID.test(id);
  if (confirmation) {
    await dispatchMailAndNotification({
      to: email,
      subject: `Richiesta di assistenza ricevuta – ticket #${id}`,
      html: generateRequestEmail(id),
    });
  }

  if (!claim.notification || !confirmation) {
    logSafeWarning("CONTACT_EMAIL_LIMITED", Object.assign(new Error("contact_email_limited"), {
      notification: claim.notification,
      confirmation,
    }));
  }
  return { notification: claim.notification, confirmation };
}