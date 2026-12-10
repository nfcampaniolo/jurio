import { dispatchMailAndNotification, getAuthEmailAndName, LIFECYCLE_REPLY_TO } from "../_helper";
import type { EnqueueEmailArgs, EnqueueMcpConnectedArgs, EnqueueTrialEndingArgs } from "../_interfaces";
import { daysUntil, formatRomeDate } from "../plans/time";
import {
  generateMcpConnectedEmail,
  generateTrialConnectEmail,
  generateTrialEndingEmail,
  mcpClientLabel,
  trialEndingSubject,
} from "./html";

/** Ogni funzione restituisce true se l'email è stata accodata (false: utente senza email). */

export async function enqueueTrialConnectEmail({ uid }: EnqueueEmailArgs): Promise<boolean> {
  const user = await getAuthEmailAndName(uid, "TRIAL_CONNECT");
  if (!user) return false;

  await dispatchMailAndNotification({
    to: user.email,
    replyTo: LIFECYCLE_REPLY_TO,
    subject: "Collega Jurio al tuo assistente AI in 2 minuti",
    html: generateTrialConnectEmail(user.name),
    notifications: {
      user: uid,
      title: "Collega Jurio al tuo assistente AI",
      message: "Usa Jurio dentro Claude, ChatGPT o Mistral Vibe: bastano l'indirizzo https://jurio.it/mcp e l'accesso al tuo account.",
      type: "account",
      link: "/guida",
    },
  });
  return true;
}

export async function enqueueMcpConnectedEmail({ uid, client, trialExpireMs }: EnqueueMcpConnectedArgs): Promise<boolean> {
  const user = await getAuthEmailAndName(uid, "MCP_CONNECTED");
  if (!user) return false;

  const clientLabel = mcpClientLabel(client);
  const subjectClient = clientLabel === "il tuo assistente AI" ? "al tuo assistente AI" : `a ${clientLabel}`;

  await dispatchMailAndNotification({
    to: user.email,
    replyTo: LIFECYCLE_REPLY_TO,
    subject: `Jurio è collegato ${subjectClient}: 3 ricerche da provare`,
    html: generateMcpConnectedEmail({
      nome: user.name,
      clientLabel,
      trialEndLabel: trialExpireMs ? formatRomeDate(trialExpireMs) : null,
    }),
    notifications: {
      user: uid,
      title: "Jurio è collegato",
      message: `Il collegamento ${subjectClient} è attivo: nomina Jurio nelle tue richieste per cercare la giurisprudenza in chat.`,
      type: "account",
      link: "/guida",
    },
  });
  return true;
}

export async function enqueueTrialEndingEmail(
  { uid, expireMs, mcpCalls, mcpConnected }: EnqueueTrialEndingArgs,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const user = await getAuthEmailAndName(uid, "TRIAL_ENDING");
  if (!user) return false;

  const daysLeft = Math.max(1, daysUntil(expireMs, nowMs));
  const endLabel = formatRomeDate(expireMs);

  await dispatchMailAndNotification({
    to: user.email,
    replyTo: LIFECYCLE_REPLY_TO,
    subject: trialEndingSubject(daysLeft),
    html: generateTrialEndingEmail({ nome: user.name, daysLeft, endLabel, mcpCalls, mcpConnected }),
    notifications: {
      user: uid,
      title: "La prova sta per terminare",
      message: `La tua prova termina il ${endLabel}. Scegli un piano per continuare a usare Jurio, anche dal tuo assistente AI.`,
      type: "billing",
      link: "/profilo/piani",
    },
  });
  return true;
}
