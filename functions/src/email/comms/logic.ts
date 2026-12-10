import {  generateWelcomeEmail, generateRequestEmail } from "./html"; 
import { dispatchMailAndNotification, getAuthEmailAndName, LIFECYCLE_REPLY_TO } from "../_helper"
import { EnqueueEmailArgs, EnqueueEmailArgsContact } from "../_interfaces";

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

export async function enqueueContactEmail({ nome, id, subject, message, email }: EnqueueEmailArgsContact): Promise<void> {
  const oggetto = `Richiesta di assistenza ricevuta – ticket #${id}`;
  const html = generateRequestEmail(nome, id, subject, message);
  
  await dispatchMailAndNotification({
    to: email,
    cc: "contatti@jurio.it",
    subject: oggetto,
    html
  });
}