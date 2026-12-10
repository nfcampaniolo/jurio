import { createHmac, timingSafeEqual } from "node:crypto";
import { SITE_URL } from "./_layout";
import { INTERNAL_TEAM_EMAIL } from "./_helper";

/**
 * Disiscrizione dalle email di marketing senza login: il link porta l'uid firmato con HMAC.
 * Il segreto si crea una volta per progetto: firebase functions:secrets:set EMAIL_LINK_SECRET
 * e va dichiarato (secrets) nelle funzioni che generano o verificano i link.
 */
export const EMAIL_LINK_SECRET_NAME = "EMAIL_LINK_SECRET";

export const UNSUBSCRIBE_PATH = "/email/disiscrizione";

export function emailLinkSecret(): string {
  const secret = process.env[EMAIL_LINK_SECRET_NAME];
  if (!secret) throw new Error(`Missing ${EMAIL_LINK_SECRET_NAME}`);
  return secret;
}

/** Sito che serve l'endpoint: in sviluppo i link devono restare sul progetto di sviluppo. */
export function emailLinkBaseUrl(project: string | undefined = process.env.GCLOUD_PROJECT): string {
  return project === "jurio-it-dev" ? "https://jurio-it-dev.web.app" : SITE_URL;
}

export function signUid(uid: string, secret: string): string {
  if (!secret) throw new Error(`Missing ${EMAIL_LINK_SECRET_NAME}`);
  return createHmac("sha256", secret).update(`unsubscribe:${uid}`).digest("base64url").slice(0, 32);
}

export function verifyUidSignature(uid: unknown, token: unknown, secret: string): uid is string {
  if (typeof uid !== "string" || typeof token !== "string" || !uid || uid.length > 128 || !secret) return false;
  const expected = Buffer.from(signUid(uid, secret));
  const received = Buffer.from(token);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export function unsubscribeUrl(uid: string, secret: string, baseUrl: string = emailLinkBaseUrl()): string {
  return `${baseUrl}${UNSUBSCRIBE_PATH}?u=${encodeURIComponent(uid)}&t=${signUid(uid, secret)}`;
}

/** Header standard (RFC 2369 e RFC 8058): Gmail e gli altri client mostrano "Annulla iscrizione". */
export function listUnsubscribeHeaders(url: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${url}>, <mailto:${INTERNAL_TEAM_EMAIL}?subject=disiscrizione>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}
