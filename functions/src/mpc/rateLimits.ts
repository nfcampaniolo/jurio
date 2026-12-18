import { createHash } from "crypto";
import type { Request, Response } from "express";
import rateLimit from "express-rate-limit";

/**
 * Limiti di frequenza delle route OAuth del server MCP (in memoria, per istanza Cloud Run).
 *
 * Le chiavi non usano l'IP: dietro Firebase Hosting il server vede gli indirizzi dei proxy Google, condivisi
 * da tutti gli utenti, e l'IP del client in X-Forwarded-For è falsificabile. Si usano invece il client OAuth,
 * l'impronta del token di login o un tetto complessivo. Il consenso ha anche un limite per utente su
 * Firestore, valido su tutte le istanze (vedi /authorize/approve).
 */

const ONE_MINUTE_MS = 60_000;

export const RATE_LIMITS = {
  register: 30,
  authorize: 60,
  approve: 10,
  token: 60,
} as const;

/** Parametro della richiesta (query per GET, body per POST), troncato: serve solo come chiave. */
function requestParam(req: Request, name: string): string {
  const source = (req.method === "GET" ? req.query : req.body) as Record<string, unknown> | undefined;
  const value = source?.[name];
  return typeof value === "string" && value ? value.slice(0, 128) : "-";
}

/** Impronta dell'header Authorization: identifica la sessione senza tenere il token in memoria. */
function authFingerprint(req: Request): string {
  const header = req.headers.authorization;
  return header ? createHash("sha256").update(header).digest("base64url") : "-";
}

function oauthRateLimit(name: keyof typeof RATE_LIMITS, keyOf: (req: Request) => string) {
  return rateLimit({
    windowMs: ONE_MINUTE_MS,
    limit: RATE_LIMITS[name],
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => `${name}:${keyOf(req)}`,
    // Nessuna chiave usa l'IP: il controllo sugli header dei proxy non serve e segnalerebbe un falso errore.
    validate: { xForwardedForHeader: false },
    handler: (_req: Request, res: Response) => {
      res.status(429).json({ error: "rate_limited", error_description: "Troppe richieste: riprova tra un minuto." });
    },
  });
}

/** Registrazione dei client: aperta a tutti, quindi un tetto complessivo. */
export const registerRateLimit = oauthRateLimit("register", () => "all");
export const authorizeRateLimit = oauthRateLimit("authorize", (req) => requestParam(req, "client_id"));
export const approveRateLimit = oauthRateLimit("approve", authFingerprint);
export const tokenRateLimit = oauthRateLimit("token", (req) => requestParam(req, "client_id"));
