import { dispatchMailAndNotification, getAuthEmailAndName, LIFECYCLE_REPLY_TO } from "../_helper";
import type { EnqueueMarketingArgs } from "../_interfaces";
import { emailLinkSecret, listUnsubscribeHeaders, unsubscribeUrl } from "../_unsubscribe";
import { planLabel } from "../../subscriptions/_catalog";
import {
  generateWinbackCustomerEmail,
  generateWinbackTrialEmail,
  generateWordUpsellEmail,
  WINBACK_CUSTOMER_SUBJECT,
  WINBACK_TRIAL_SUBJECT,
  wordUpsellSubject,
} from "./html";

/**
 * Accoda un'email promozionale. Il consenso va verificato prima (lo fa il cron).
 * Niente notifica in app: è una proposta commerciale, non un avviso sull'account.
 * Restituisce true se l'email è stata accodata (false: utente senza email).
 */
export async function enqueueMarketingEmail(args: EnqueueMarketingArgs): Promise<boolean> {
  const user = await getAuthEmailAndName(args.uid, "MARKETING");
  if (!user) return false;

  const url = unsubscribeUrl(args.uid, emailLinkSecret());
  let subject: string;
  let html: string;

  switch (args.step) {
    case "word_upsell":
      subject = wordUpsellSubject(args.used, args.limit);
      html = generateWordUpsellEmail({ nome: user.name, used: args.used, limit: args.limit, unsubscribeUrl: url });
      break;
    case "winback_customer":
      subject = WINBACK_CUSTOMER_SUBJECT;
      html = generateWinbackCustomerEmail({ nome: user.name, planName: planLabel(args.previousPlanId), unsubscribeUrl: url });
      break;
    case "winback_trial":
      subject = WINBACK_TRIAL_SUBJECT;
      html = generateWinbackTrialEmail({ nome: user.name, unsubscribeUrl: url });
      break;
  }

  await dispatchMailAndNotification({
    to: user.email,
    replyTo: LIFECYCLE_REPLY_TO,
    headers: listUnsubscribeHeaders(url),
    subject,
    html,
  });
  return true;
}
