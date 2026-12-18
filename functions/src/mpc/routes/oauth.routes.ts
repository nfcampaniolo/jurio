import { Router } from "express";
import { randomBytes, createHash } from "crypto";
import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { getDb } from "../../_deps";
import { logSafeError } from "../../_logging";
import { normalizeUsageKey } from "../usage";
import { MCP_SCOPE } from "../constants";
import { JURIO_USAGE_LIMITS } from "../../_constants";
import { approveRateLimit, authorizeRateLimit, registerRateLimit, tokenRateLimit } from "../rateLimits";

const db = getDb();
export const oauthRouter = Router();
const MCP_RESOURCE = "https://jurio.it/mcp";
const OAUTH_LOGIN_URL = "https://jurio.it/oauth-login";
const AUTH_CODE_TTL_MS = 10 * 60 * 1000;
const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI_LENGTH = 2048;
const MAX_STATE_LENGTH = 2048;
const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
// RFC 7636 §4.1: code_verifier di 43-128 caratteri "unreserved".
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * redirect_uri ammessi alla registrazione: https, oppure http solo su loopback (client desktop, RFC 8252 §7.3).
 * Niente credenziali nell'URL né fragment (RFC 6749 §3.1.2).
 */
export function isAllowedRedirectUri(uri: unknown): uri is string {
  if (typeof uri !== "string" || uri.length > MAX_REDIRECT_URI_LENGTH) return false;
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.hash) return false;
  if (parsed.protocol === "https:") return true;
  return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname);
}

export type AuthorizationParams = {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  state?: string;
};

type ParamsResult =
  | { ok: true; params: AuthorizationParams }
  | { ok: false; status: number; message: string; oauthError?: string };

/** Controlli comuni a /authorize (redirect alla pagina di login) e /authorize/approve (emissione del codice). */
export function validateAuthorizationParams(input: Record<string, unknown>): ParamsResult {
  const { client_id, redirect_uri, state, code_challenge, code_challenge_method, resource } = input;

  if (typeof client_id !== "string" || !client_id || typeof redirect_uri !== "string" || !redirect_uri) {
    return { ok: false, status: 400, message: "Parametri client_id e redirect_uri obbligatori." };
  }
  if (typeof code_challenge !== "string" || !code_challenge) {
    return { ok: false, status: 400, message: "Parametro code_challenge obbligatorio." };
  }
  if (typeof code_challenge_method !== "string" || code_challenge_method !== "S256") {
    return { ok: false, status: 400, message: "code_challenge_method deve essere 'S256'." };
  }
  if (!CODE_CHALLENGE_PATTERN.test(code_challenge)) {
    return { ok: false, status: 400, message: "code_challenge non valido." };
  }
  if (resource !== undefined && resource !== null && resource !== MCP_RESOURCE) {
    return { ok: false, status: 400, message: "La risorsa richiesta non è supportata.", oauthError: "invalid_target" };
  }
  if (state !== undefined && state !== null && (typeof state !== "string" || state.length > MAX_STATE_LENGTH)) {
    return { ok: false, status: 400, message: "Parametro state non valido." };
  }

  return {
    ok: true,
    params: {
      client_id,
      redirect_uri,
      code_challenge,
      ...(typeof state === "string" ? { state } : {}),
    },
  };
}

/** Il redirect_uri deve essere uno di quelli registrati dal client: è l'unica destinazione a cui può arrivare un codice. */
async function checkRegisteredRedirect(
  clientId: string,
  redirectUri: string
): Promise<{ ok: true } | { ok: false; message: string }> {
  const clientSnap = await db.collection("oauth_clients").doc(clientId).get();
  if (!clientSnap.exists) {
    return { ok: false, message: "client_id non valido o non registrato." };
  }
  const clientData = clientSnap.data();
  if (!clientData) {
    return { ok: false, message: "Registrazione client non valida." };
  }
  const registeredUris = Array.isArray(clientData.redirect_uris)
    ? clientData.redirect_uris.filter((uri: unknown): uri is string => typeof uri === "string")
    : [];
  if (!registeredUris.includes(redirectUri)) {
    return { ok: false, message: "redirect_uri non autorizzato per questo client." };
  }
  return { ok: true };
}

// Dynamic Client Registration (RFC 7591)
oauthRouter.post("/register", registerRateLimit, async (req, res) => {
  const redirectUris = req.body?.redirect_uris;

  const isValidUriArray =
    Array.isArray(redirectUris) &&
    redirectUris.length > 0 &&
    redirectUris.length <= MAX_REDIRECT_URIS &&
    redirectUris.every(isAllowedRedirectUri);

  if (!isValidUriArray) {
    res.status(400).json({
      error: "invalid_redirect_uri",
      error_description:
        "redirect_uris deve essere un array di URL validi (https, oppure http solo su localhost).",
    });
    return;
  }

  const clientId = "client_" + randomBytes(16).toString("hex");
  const clientSecret = randomBytes(32).toString("hex");

  try {
    await db.collection("oauth_clients").doc(clientId).set({
      client_secret: clientSecret,
      redirect_uris: redirectUris,
      // Nome dichiarato dal client (es. "Claude"): serve solo a ripartire le statistiche d'uso MCP.
      client_name: normalizeUsageKey(req.body?.client_name),
      createdAt: FieldValue.serverTimestamp(),
    });

    res.status(201).json({
      client_id: clientId,
      client_secret: clientSecret,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_secret_expires_at: 0,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      redirect_uris: redirectUris,
      token_endpoint_auth_method: "client_secret_post",
      scope: MCP_SCOPE,
    });
  } catch (err) {
    logSafeError("MCP_CLIENT_REGISTRATION_FAILED", err);
    res.status(500).json({ error: "server_error" });
  }
});

// OAuth Authorize: verifica client e redirect_uri, poi manda l'utente alla pagina di login/consenso di jurio.it.
oauthRouter.get("/authorize", authorizeRateLimit, async (req, res) => {
  if (req.query.response_type !== "code") {
    res.status(400).send("Unsupported response_type. Must be 'code'.");
    return;
  }

  const validation = validateAuthorizationParams(req.query as Record<string, unknown>);
  if (!validation.ok) {
    if (validation.oauthError) {
      res.status(validation.status).json({ error: validation.oauthError, error_description: validation.message });
    } else {
      res.status(validation.status).send(validation.message);
    }
    return;
  }
  const { params } = validation;

  try {
    const registered = await checkRegisteredRedirect(params.client_id, params.redirect_uri);
    if (!registered.ok) {
      res.status(400).send(registered.message);
      return;
    }

    const loginUrl = new URL(OAUTH_LOGIN_URL);
    loginUrl.searchParams.set("client_id", params.client_id);
    loginUrl.searchParams.set("redirect_uri", params.redirect_uri);
    loginUrl.searchParams.set("code_challenge", params.code_challenge);
    loginUrl.searchParams.set("code_challenge_method", "S256");
    loginUrl.searchParams.set("resource", MCP_RESOURCE);
    if (params.state !== undefined) {
      loginUrl.searchParams.set("state", params.state);
    }

    res.redirect(302, loginUrl.toString());
  } catch (err) {
    logSafeError("MCP_AUTHORIZATION_FAILED", err);
    if (!res.headersSent) {
      res.status(500).send("Internal server error");
    }
  }
});

/**
 * Consenso dell'utente dalla pagina /oauth-login di jurio.it (stessa origine, rewrite /mcp/**).
 * Il codice di autorizzazione nasce solo qui, lato server: utente dall'ID token Firebase, scadenza fissata dal server,
 * redirect_uri ricontrollato sulla registrazione del client. Il client web non può scrivere oauth_codes.
 */
oauthRouter.post("/authorize/approve", approveRateLimit, async (req, res) => {
  const validation = validateAuthorizationParams((req.body ?? {}) as Record<string, unknown>);
  if (!validation.ok) {
    res.status(validation.status).json({
      error: validation.oauthError ?? "invalid_request",
      error_description: validation.message,
    });
    return;
  }
  const { params } = validation;

  let uid: string;
  const { requireAppCheck, requireUidFromAuthHeader, consumePerMinuteFeature } = await import("../../_utils.js");
  try {
    await requireAppCheck(req);
    uid = await requireUidFromAuthHeader(req);
  } catch {
    res.status(401).json({ error: "unauthorized", error_description: "Accesso non valido: effettua di nuovo il login." });
    return;
  }

  // Limite per utente, su Firestore: vale su tutte le istanze Cloud Run. Un collegamento normale è 1 clic;
  // oltre la soglia qualcuno sta generando codici in serie con un account valido.
  try {
    await consumePerMinuteFeature(uid, "mcp_authorize", JURIO_USAGE_LIMITS.mcp_authorize.global.perMinute);
  } catch (err) {
    if ((err as { code?: unknown })?.code === "rate_limited") {
      res.set("Retry-After", "60");
      res.status(429).json({ error: "rate_limited", error_description: "Troppi tentativi di collegamento: riprova tra un minuto." });
      return;
    }
    logSafeError("MCP_AUTHORIZATION_RATE_LIMIT_FAILED", err);
    res.status(500).json({ error: "server_error" });
    return;
  }

  try {
    const registered = await checkRegisteredRedirect(params.client_id, params.redirect_uri);
    if (!registered.ok) {
      res.status(400).json({ error: "invalid_request", error_description: registered.message });
      return;
    }

    const code = randomBytes(32).toString("hex");
    await db.collection("oauth_codes").doc(code).create({
      user: uid,
      client_id: params.client_id,
      redirect_uri: params.redirect_uri,
      code_challenge: params.code_challenge,
      code_challenge_method: "S256",
      resource: MCP_RESOURCE,
      createdAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + AUTH_CODE_TTL_MS),
    });

    const redirectUrl = new URL(params.redirect_uri);
    redirectUrl.searchParams.set("code", code);
    if (params.state !== undefined) {
      redirectUrl.searchParams.set("state", params.state);
    }

    res.status(200).json({ redirect_url: redirectUrl.toString() });
  } catch (err) {
    logSafeError("MCP_AUTHORIZATION_APPROVAL_FAILED", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "server_error" });
    }
  }
});

// OAuth Token Exchange
oauthRouter.post("/token", tokenRateLimit, async (req, res) => {
  const { grant_type, code, client_id, code_verifier, redirect_uri, resource } = req.body || {};

  if (grant_type !== "authorization_code" || typeof code !== "string" || !code) {
    res.status(400).json({
      error: "unsupported_grant_type",
      error_description: "Richiesto grant_type=authorization_code e parametro code",
    });
    return;
  }

  if (resource !== undefined && (typeof resource !== "string" || resource !== MCP_RESOURCE)) {
    res.status(400).json({
      error: "invalid_target",
      error_description: "La risorsa richiesta non è supportata.",
    });
    return;
  }

  try {
    const codeRef = db.collection("oauth_codes").doc(String(code));
    const codeSnap = await codeRef.get();

    if (!codeSnap.exists) {
      res.status(401).json({
        error: "invalid_grant",
        error_description: "Codice non valido o gia' utilizzato",
      });
      return;
    }

    const codeData = codeSnap.data();
    if (!codeData) {
      res.status(401).json({
        error: "invalid_grant",
        error_description: "Dati del codice non validi",
      });
      return;
    }

    if (codeData.resource && resource && String(codeData.resource) !== resource) {
      res.status(401).json({
        error: "invalid_grant",
        error_description: "La risorsa non corrisponde al codice di autorizzazione.",
      });
      return;
    }

    if (!client_id || !codeData.client_id || String(client_id) !== String(codeData.client_id)) {
      res.status(401).json({
        error: "invalid_grant",
        error_description: "client_id non corrisponde al codice",
      });
      return;
    }

    if (!codeData.expiresAt || typeof codeData.expiresAt.toDate !== "function") {
      res.status(401).json({
        error: "invalid_grant",
        error_description: "Scadenza del codice non valida",
      });
      return;
    }

    if (codeData.expiresAt.toDate() <= new Date()) {
      await codeRef.delete().catch(() => {});
      res.status(401).json({
        error: "invalid_grant",
        error_description: "Codice di autorizzazione scaduto",
      });
      return;
    }

    // Un codice vale una volta sola: la cancellazione con precondizione fallisce se un'altra richiesta l'ha già consumato.
    try {
      await codeRef.delete({ exists: true });
    } catch {
      res.status(401).json({
        error: "invalid_grant",
        error_description: "Codice non valido o gia' utilizzato",
      });
      return;
    }

    // Se il client manda redirect_uri deve coincidere con quello dell'autorizzazione (RFC 6749 §4.1.3).
    if (redirect_uri !== undefined && String(redirect_uri) !== String(codeData.redirect_uri ?? "")) {
      res.status(400).json({
        error: "invalid_grant",
        error_description: "redirect_uri non corrisponde al codice",
      });
      return;
    }

    // PKCE obbligatorio: un codice senza code_challenge non viene più emesso e non è accettato.
    if (typeof codeData.code_challenge !== "string" || !CODE_CHALLENGE_PATTERN.test(codeData.code_challenge)) {
      res.status(400).json({
        error: "invalid_grant",
        error_description: "Codice di autorizzazione senza PKCE",
      });
      return;
    }

    if (typeof code_verifier !== "string" || !code_verifier) {
      res.status(400).json({
        error: "invalid_request",
        error_description: "code_verifier mancante",
      });
      return;
    }

    const computedChallenge = CODE_VERIFIER_PATTERN.test(code_verifier)
      ? createHash("sha256").update(code_verifier).digest("base64url")
      : "";

    if (computedChallenge !== codeData.code_challenge) {
      res.status(400).json({
        error: "invalid_grant",
        error_description: "Verifica PKCE fallita",
      });
      return;
    }

    const accessToken = randomBytes(32).toString("hex");
    const expireDate = new Date();
    expireDate.setDate(expireDate.getDate() + 30);
    const expiresInSeconds = 30 * 24 * 60 * 60;

    // Il nome del client viene copiato sul token, così le chiamate MCP non devono rileggerlo.
    const clientSnap = await db.collection("oauth_clients").doc(String(codeData.client_id)).get().catch(() => null);
    const clientName = normalizeUsageKey(clientSnap?.exists ? clientSnap.data()?.client_name : undefined);

    await db.collection("oauth_tokens").doc(accessToken).set({
      user: codeData.user,
      createdAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromDate(expireDate),
      client_id: String(codeData.client_id),
      client_name: clientName,
      resource: codeData.resource || resource || MCP_RESOURCE,
    });

    // Primo collegamento dell'utente: email "Jurio è collegato". Caricata solo qui per non
    // appesantire l'avvio del server MCP; non lancia mai, quindi non può far fallire il login.
    const { recordFirstMcpConnection } = await import("../../schedules/trialJourney.logic.js");
    await recordFirstMcpConnection(String(codeData.user), clientName);

    res.status(200).json({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: expiresInSeconds,
      // Lo scope richiesto in /authorize non viene ristretto: il token vale sempre per l'unico scope del server.
      scope: MCP_SCOPE,
    });
  } catch (err) {
    logSafeError("MCP_TOKEN_EXCHANGE_FAILED", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "server_error" });
    }
  }
});
