import type { Request, Response } from "express";
import { FieldValue } from "firebase-admin/firestore";
import { getDb } from "../_deps";
import { logSafeError } from "../_logging";
import { escapeHtml, SITE_URL } from "./_layout";
import { emailLinkSecret, UNSUBSCRIBE_PATH, verifyUidSignature } from "./_unsubscribe";

/**
 * Endpoint /email/disiscrizione (rewrite di hosting verso la funzione emailUnsubscribe).
 *
 *  - GET:  pagina di conferma con un pulsante. Non disiscrive: i filtri antispam e le anteprime
 *          dei client aprono i link da soli.
 *  - POST: disiscrive (pulsante della pagina o "one-click" del client, RFC 8058): consents.marketing = false.
 *
 * Il link porta l'uid firmato (u, t): niente login. Le comunicazioni di servizio non cambiano.
 */

type Page = { status: number; title: string; body: string };

function renderPage({ title, body }: Page): string {
  return `<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex" />
  <title>${escapeHtml(title)} · Jurio</title>
  <style>
    body { margin:0; background:#f6f3ee; font-family:Inter,Arial,sans-serif; color:#1f2328; }
    main { max-width:520px; margin:64px auto; padding:36px 32px; background:#fff; border:1px solid #e5ded3; border-radius:14px; border-top:4px solid #e3a536; }
    .brand { font-family:Georgia,serif; font-weight:700; font-size:22px; margin:0 0 24px 0; }
    h1 { font-family:Georgia,serif; font-size:24px; margin:0 0 16px 0; }
    p { font-size:15px; line-height:1.6; margin:0 0 14px 0; }
    button { background:#1f2328; color:#fff; border:0; border-radius:8px; padding:12px 20px; font-size:15px; font-weight:600; cursor:pointer; }
    a { color:#9a6a12; }
  </style>
</head>
<body>
  <main>
    <p class="brand">Jurio</p>
    <h1>${escapeHtml(title)}</h1>
    ${body}
  </main>
</body>
</html>`;
}

function send(res: Response, page: Page): void {
  res.set("Cache-Control", "no-store");
  res.set("X-Robots-Tag", "noindex");
  res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.set("Referrer-Policy", "no-referrer");
  res.status(page.status).type("html").send(renderPage(page));
}

const INVALID: Page = {
  status: 400,
  title: "Link non valido",
  body: `<p>Il link di disiscrizione non è valido o è incompleto. Puoi gestire le email dalle
    <a href="${SITE_URL}/profilo/modifica">preferenze del profilo</a> oppure scriverci a
    <a href="mailto:contatti@jurio.it">contatti@jurio.it</a>.</p>`,
};

const DONE: Page = {
  status: 200,
  title: "Disiscrizione completata",
  body: `<p>Non riceverai più email promozionali da Jurio. Continuerai a ricevere solo le comunicazioni
    necessarie sul tuo account (pagamenti, scadenze, sicurezza).</p>
    <p>Puoi cambiare idea in qualsiasi momento dalle <a href="${SITE_URL}/profilo/modifica">preferenze del profilo</a>.</p>`,
};

const ERROR: Page = {
  status: 500,
  title: "Qualcosa non ha funzionato",
  body: `<p>Non siamo riusciti a registrare la richiesta. Riprova tra qualche minuto oppure scrivici a
    <a href="mailto:contatti@jurio.it">contatti@jurio.it</a>: ti disiscriviamo noi.</p>`,
};

function confirmPage(u: string, t: string): Page {
  const action = `${UNSUBSCRIBE_PATH}?u=${encodeURIComponent(u)}&t=${encodeURIComponent(t)}`;
  return {
    status: 200,
    title: "Disiscriviti dalle email promozionali",
    body: `<p>Confermi di non voler più ricevere email promozionali da Jurio (novità, offerte, proposte di piano)?</p>
    <p>Le comunicazioni necessarie sul tuo account (pagamenti, scadenze, sicurezza) continueranno ad arrivare.</p>
    <form method="POST" action="${escapeHtml(action)}"><button type="submit">Conferma la disiscrizione</button></form>`,
  };
}

const firstString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : Array.isArray(value) && typeof value[0] === "string" ? value[0] : undefined;

/** Disattiva il consenso marketing. Restituisce false se l'utente non esiste (la risposta resta uguale). */
export async function unsubscribeFromMarketing(uid: string): Promise<boolean> {
  const ref = getDb().collection("users").doc(uid);
  const snap = await ref.get();
  if (!snap.exists) return false;
  await ref.set({
    consents: { marketing: false },
    marketingUnsubscribedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  return true;
}

export async function executeEmailUnsubscribe(req: Request, res: Response): Promise<void> {
  if (req.method !== "GET" && req.method !== "POST") {
    res.set("Allow", "GET, POST");
    res.status(405).send("Method Not Allowed");
    return;
  }

  const u = firstString(req.query.u);
  const t = firstString(req.query.t);

  let valid = false;
  try {
    valid = verifyUidSignature(u, t, emailLinkSecret());
  } catch (error) {
    logSafeError("EMAIL_UNSUBSCRIBE_SECRET_MISSING", error);
    send(res, ERROR);
    return;
  }
  if (!valid || !u || !t) {
    send(res, INVALID);
    return;
  }

  if (req.method === "GET") {
    send(res, confirmPage(u, t));
    return;
  }

  try {
    await unsubscribeFromMarketing(u);
    send(res, DONE);
  } catch (error) {
    logSafeError("EMAIL_UNSUBSCRIBE_FAILED", error);
    send(res, ERROR);
  }
}
