import { Request, Response } from "express";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { ALLOWED_ORIGINS } from "../_constants";
import { getDb } from "../_deps";
import { pathOnly } from "../monitoring/clientReports.logic";

/**
 * Registro dei consensi cookie: POST /consent (rewrite di Hosting, stessa origine), chiamato da
 * public/cookie-consent.js a ogni scelta dell'utente (accetta, rifiuta, personalizza, chiude).
 *
 * Serve a dimostrare il consenso (art. 7.1 GDPR): quale scelta, quando, con quale versione del banner
 * e della cookie policy. Minimizzazione: solo un ID casuale generato dal browser, nessun IP, user agent,
 * uid o email. L'IP serve solo al limite di richieste, in memoria, e non viene salvato.
 *
 * Conservazione: 24 mesi, poi la policy TTL di Firestore su `expireAt` cancella il documento
 * (gcloud firestore fields ttls update expireAt --collection-group=consentLog --enable-ttl).
 * Lettura e scrittura solo lato server (firestore.rules).
 */

export const CONSENT_COLLECTION = "consentLog";
export const CONSENT_RETENTION_DAYS = 730;
export const MAX_CONSENT_BYTES = 2 * 1024;

export const CONSENT_RATE_LIMIT = {
  windowMs: 10 * 60 * 1000,
  maxPerWindow: 20,
  maxTrackedClients: 5000,
} as const;

export type ConsentAction = "accept_all" | "reject_all" | "custom" | "close";
const CONSENT_ACTIONS: readonly ConsentAction[] = ["accept_all", "reject_all", "custom", "close"];

const CONSENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION_RE = /^[A-Za-z0-9._-]{1,16}$/;

export interface ConsentRecord {
  consentId: string;
  choices: { necessary: true; analytics: boolean; marketing: boolean };
  action: ConsentAction;
  bannerVersion: string;
  policyVersion: string;
  path: string;
}

/** Valida il corpo inviato dal banner; null se manca o non è conforme un campo. */
export function parseConsentRecord(body: unknown): ConsentRecord | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;

  if (typeof b.consentId !== "string" || !CONSENT_ID_RE.test(b.consentId)) return null;
  if (typeof b.analytics !== "boolean" || typeof b.marketing !== "boolean") return null;
  if (!CONSENT_ACTIONS.includes(b.action as ConsentAction)) return null;
  if (typeof b.bannerVersion !== "string" || !VERSION_RE.test(b.bannerVersion)) return null;
  if (typeof b.policyVersion !== "string" || !VERSION_RE.test(b.policyVersion)) return null;

  const action = b.action as ConsentAction;
  // Rifiuto e chiusura non possono registrare un consenso.
  const rejects = action === "reject_all" || action === "close";
  if (rejects && (b.analytics || b.marketing)) return null;

  return {
    consentId: b.consentId,
    choices: { necessary: true, analytics: b.analytics, marketing: b.marketing },
    action,
    bannerVersion: b.bannerVersion,
    policyVersion: b.policyVersion,
    path: pathOnly(b.path) || "/",
  };
}

/** Destinazione dei record (sostituibile nei test). */
export const consentStore = {
  async add(record: ConsentRecord, now: number): Promise<void> {
    await getDb()
      .collection(CONSENT_COLLECTION)
      .add({
        ...record,
        createdAt: FieldValue.serverTimestamp(),
        expireAt: Timestamp.fromMillis(now + CONSENT_RETENTION_DAYS * 24 * 60 * 60 * 1000),
      });
  },
};

/** Limite per client e per istanza: basta a fermare un ciclo di invii, non a contare con precisione. */
const recentByClient = new Map<string, { count: number; resetAt: number }>();

export function allowConsentRequest(clientKey: string, now: number): boolean {
  const current = recentByClient.get(clientKey);
  if (!current || current.resetAt <= now) {
    if (recentByClient.size >= CONSENT_RATE_LIMIT.maxTrackedClients) recentByClient.clear();
    recentByClient.set(clientKey, { count: 1, resetAt: now + CONSENT_RATE_LIMIT.windowMs });
    return true;
  }
  current.count += 1;
  return current.count <= CONSENT_RATE_LIMIT.maxPerWindow;
}

export function resetConsentRateLimit(): void {
  recentByClient.clear();
}

function clientKey(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
  return first || req.ip || "unknown";
}

function parseBody(req: Request): unknown {
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  if (raw && raw.length > 0) return JSON.parse(raw.toString("utf8"));
  return req.body;
}

function bodySize(req: Request): number {
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  if (raw) return raw.length;
  return Number(req.headers["content-length"] ?? 0);
}

export async function executeConsentLog(req: Request, res: Response): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).send("Method Not Allowed");
    return;
  }
  if (bodySize(req) > MAX_CONSENT_BYTES) {
    res.status(413).end();
    return;
  }

  // fetch() del banner invia sempre Origin sulle POST.
  const origin = req.headers.origin;
  if (typeof origin !== "string" || !ALLOWED_ORIGINS.includes(origin)) {
    res.status(403).end();
    return;
  }

  const now = Date.now();
  if (!allowConsentRequest(clientKey(req), now)) {
    res.status(429).end();
    return;
  }

  let record: ConsentRecord | null;
  try {
    record = parseConsentRecord(parseBody(req));
  } catch {
    res.status(400).end();
    return;
  }
  if (!record) {
    res.status(400).end();
    return;
  }

  await consentStore.add(record, now);
  res.status(204).end();
}
