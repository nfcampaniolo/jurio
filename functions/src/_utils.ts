import cors from "cors";
import * as admin from "firebase-admin";
import { getAppCheck } from "firebase-admin/app-check";
import { FieldValue } from "firebase-admin/firestore";
import { getDb, getAdminAuth} from "./_deps";
import { Request, Response } from "express";
import {
  JurioFeatureType,
  ALLOWED_ORIGINS,
  ALLOWED_PLANS,
  JURIO_USAGE_LIMITS,
  FEATURE_DISPLAY_NAMES,
  PLAN_DISPLAY_NAMES,
  WORD_ADDIN_PROD_ORIGIN,
  WORD_ADDIN_DEV_ORIGIN,
  WORD_ADDIN_STAGING_ORIGIN,
  DEV_PROJECT_IDS,
  DEV_PREVIEW_ORIGIN_PATTERN,
} from "./_constants";
import { logSafeError, logSafeWarning } from "./_logging";
import { PlanFeatureError } from "./_errors";
import { withPseudonymization } from "./privacy/pseudonymization";

const db = getDb();
const auth = getAdminAuth();

// ============================================================================
// CORS E APP CHECK
// ============================================================================

function createCorsHandler(isAllowed: (origin: string) => boolean) {
  return cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, false);
      if (isAllowed(origin)) {
        return callback(null, true);
      }
      console.error("[CORS] Origine non autorizzata");
      return callback(new Error(`Not allowed by CORS: ${origin}`));
    },
    methods: ["POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Firebase-AppCheck"],
  });
}

/** Origini della web app; in ambiente dev anche le anteprime delle PR su Firebase Hosting. */
export function isAllowedWebAppOrigin(origin: string): boolean {
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  return isDevEnvironment() && DEV_PREVIEW_ORIGIN_PATTERN.test(origin);
}

export const corsHandlerDomain = createCorsHandler(isAllowedWebAppOrigin);

function currentProjectId(): string {
  if (process.env.GCLOUD_PROJECT) return process.env.GCLOUD_PROJECT;
  try {
    return String(JSON.parse(process.env.FIREBASE_CONFIG ?? "{}").projectId ?? "");
  } catch {
    return "";
  }
}

/** true nell'emulatore locale o nel progetto Firebase di sviluppo; mai in produzione. */
export function isDevEnvironment(): boolean {
  return process.env.FUNCTIONS_EMULATOR === "true" || DEV_PROJECT_IDS.includes(currentProjectId());
}

/**
 * Origini ammesse dagli endpoint dell'add-in Word: quelle della web app + il sottodominio
 * di produzione dell'add-in; in ambiente dev anche il dev server locale e il sito Hosting di dev.
 */
export function getWordAddinOrigins(): string[] {
  const origins = [...ALLOWED_ORIGINS, WORD_ADDIN_PROD_ORIGIN];
  if (isDevEnvironment()) origins.push(WORD_ADDIN_DEV_ORIGIN, WORD_ADDIN_STAGING_ORIGIN);
  return origins;
}

export const corsHandlerWordAddin = createCorsHandler((origin) => getWordAddinOrigins().includes(origin));

/** Dove l'utente cambia piano: vale per webapp, add-in Word e MCP. */
const CHANGE_PLAN_HINT = "Puoi attivare o cambiare piano su jurio.it, in Profilo › Piani.";
/** Ordine in cui elencare i piani che includono una funzione (dal più economico). */
const PAID_PLAN_ORDER = ["Essential", "Legal Integration", "Business"];

export { PlanFeatureError };

/** Diniego di piano con la spiegazione per l'utente. */
export function planFeatureError(feature: JurioFeatureType, planId: string): PlanFeatureError {
  return new PlanFeatureError(feature, planId, planFeatureDeniedReason(feature, planId));
}

/** Spiegazione per l'utente: quale funzione, perché il piano non la include, con quali piani è disponibile. */
export function planFeatureDeniedReason(feature: JurioFeatureType, planId: string): string {
  const label = FEATURE_DISPLAY_NAMES[feature];
  const what = label ? `«${label}»` : "questa funzione";
  const limits = JURIO_USAGE_LIMITS[feature] as Record<string, unknown> | undefined;
  const includedIn = PAID_PLAN_ORDER.filter((name) =>
    Object.keys(limits ?? {}).some((plan) => PLAN_DISPLAY_NAMES[plan] === name)
  );
  const availability = includedIn.length === 0
    ? ""
    : includedIn.length === 1
      ? ` È disponibile con il piano ${includedIn[0]}.`
      : ` È disponibile con i piani ${includedIn.slice(0, -1).join(", ")} e ${includedIn[includedIn.length - 1]}.`;

  const planName = PLAN_DISPLAY_NAMES[planId];
  if (!planName) {
    return `Non hai un piano attivo, necessario per usare ${what}.${availability} ${CHANGE_PLAN_HINT}`;
  }
  if (includedIn.length === 0) {
    return `Il piano ${planName} non include ${what}.`;
  }
  return `Il piano ${planName} non include ${what}.${availability} ${CHANGE_PLAN_HINT}`;
}

/** Richiesta senza token App Check o ID token validi: handleApiError risponde 401 senza dettagli. */
export class UnauthorizedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "UnauthorizedError";
  }
}

export async function requireAppCheck(req: Request): Promise<void> {
  // Ignora il controllo se le funzioni girano nell'emulatore locale
  if (process.env.FUNCTIONS_EMULATOR === "true") return;
  const appCheckToken = req.headers["x-firebase-appcheck"];
  if (!appCheckToken || typeof appCheckToken !== "string") {
    throw new UnauthorizedError("Missing App Check token");
  }
  try {
    await getAppCheck().verifyToken(appCheckToken);
  } catch (err) {
    throw new UnauthorizedError("Invalid App Check token", { cause: err });
  }
}

export async function requireUidFromAuthHeader(req: Request): Promise<string> {
  const h = req.headers?.authorization;
  if (!h || typeof h !== "string" || !h.startsWith("Bearer ")) {
    throw new UnauthorizedError("Missing Authorization Bearer token");
  }
  const token = h.slice("Bearer ".length);
  try {
    const decoded = await auth.verifyIdToken(token);
    return decoded.uid;
  } catch (err) {
    throw new UnauthorizedError("Invalid ID token", { cause: err });
  }
}

// ============================================================================
// UTILS
// ============================================================================


export function minuteKeyRome(d = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);

  const y = parts.find(p => p.type === "year")?.value ?? "1970";
  const m = parts.find(p => p.type === "month")?.value ?? "01";
  const day = parts.find(p => p.type === "day")?.value ?? "01";
  const h = parts.find(p => p.type === "hour")?.value ?? "00";
  const min = parts.find(p => p.type === "minute")?.value ?? "00";
  return `${y}-${m}-${day}T${h}:${min}`;
}

export function dayKeyRome(d = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);

  const y = parts.find(p => p.type === "year")?.value ?? "1970";
  const m = parts.find(p => p.type === "month")?.value ?? "01";
  const day = parts.find(p => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${day}`;
}

// ============================================================================
// USAGE TRAKING
// ============================================================================

/** Status HTTP con cui handleApiError risponde a un errore (usato anche dal tracciamento d'uso dell'add-in Word). */
export function apiErrorStatus(err: unknown): number {
  if (err instanceof UnauthorizedError) return 401;
  const msg = err instanceof Error ? err.message : "Internal error";
  if (msg === "NOT_FOUND" || msg.includes("not found")) return 404;
  if (msg === "FORBIDDEN" || msg.includes("Accesso alla") || msg.includes("negato")) return 403;
  if (msg === "TOO_MANY_REQUESTS" || msg.includes("quota_exceeded") || msg === "rate_limited" || msg.includes("Limite")) return 429;
  if (msg.includes("AI_TEMPORARILY_UNAVAILABLE")) return 503;
  if (msg.includes("ToolLoop")) return 422;
  return 500;
}

function handleApiError(res: Response, err: unknown): void {
  const msg = err instanceof Error ? err.message : "Internal error";
  const status = apiErrorStatus(err);
  // Le richieste senza credenziali (spesso scanner automatici) e le funzioni fuori piano non sono errori del server.
  if (status === 401) logSafeWarning("API_UNAUTHORIZED", err);
  else if (err instanceof PlanFeatureError) logSafeWarning("PLAN_FEATURE_DENIED", err);
  else logSafeError("API_REQUEST_FAILED", err);

  if (res.headersSent && !res.writableEnded) {
    try {
      res.end();
    } catch {
      // La risposta potrebbe essere già stata chiusa dal client.
    }
    return;
  }

  switch (status) {
    case 401:
      res.status(401).json({ error: "Unauthorized" });
      return;
    case 404:
      res.status(404).json({ error: "Not Found", details: msg });
      return;
    case 403:
      if (err instanceof PlanFeatureError) {
        res.status(403).json({ error: "Forbidden", code: "PLAN_FEATURE_NOT_INCLUDED", details: err.reason });
        return;
      }
      res.status(403).json({ error: "Forbidden", details: msg });
      return;
    case 429:
      res.status(429).json({ error: "Too Many Requests", details: "Limite di utilizzo superato." });
      return;
    case 503:
      res.set("Retry-After", "10");
      res.status(503).json({
        error: "AI temporarily unavailable",
        details:
          "Il servizio IA è temporaneamente sovraccarico. Analisi e fonti sono salvate; riprova a generare la sintesi tra poco.",
      });
      return;
    case 422:
      res.status(422).json({ error: "ToolLoop", details: msg });
      return;
    default:
      res.status(500).json({ error: "Process failed", details: msg });
  }
}

export async function withSecureApiEndpoint(
  req: Request,
  res: Response,
  handler: (uid: string) => Promise<void>,
  corsHandler: typeof corsHandlerDomain = corsHandlerDomain
): Promise<void> {
  return corsHandler(req, res, async (): Promise<void> => {
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    if (req.method !== "POST") {
      res.status(405).send("Method Not Allowed");
      return;
    }

    try {
      await requireAppCheck(req);
      const uid = await requireUidFromAuthHeader(req);
      await withPseudonymization(req.body, () => handler(uid));
    } catch (err) {
      handleApiError(res, err);
    }
  });
}

export async function validateUserPlanAndLimits(
  uid: string, 
  type: JurioFeatureType, 
  preloadedUserSnap?: admin.firestore.DocumentSnapshot
): Promise<void> {
  // Evita una lettura duplicata se lo snapshot è già disponibile
  const userSnap = preloadedUserSnap ?? await db.collection("register").doc(uid).get();

  if (!userSnap.exists) {
    throw new Error("NOT_FOUND");
  }

  const planId = String(userSnap.data()?.planId ?? "");
  if (!ALLOWED_PLANS.has(planId)) {
    throw planFeatureError(type, planId);
  }

  // Usa la chiave dinamica basata sul feature type (es. "legal_agent") anziché "research".
  // Le feature trasversali definiscono solo il limite "global"; per le altre, un piano senza limite esplicito
  // non include la funzione: 403 con la spiegazione, non 429 (non è un limite di utilizzo raggiunto).
  const featureLimits = JURIO_USAGE_LIMITS?.[type] as Record<string, { perMinute: number; perDay: number }> | undefined;
  const limits = featureLimits?.[planId] ?? featureLimits?.global;
  if (!limits) {
    throw planFeatureError(type, planId);
  }

  const consumedAt = new Date();
  const [perMinute, perDay] = await Promise.allSettled([
    consumePerMinuteFeature(uid, type, limits.perMinute),
    consumeDailyFeature(uid, type, limits.perDay),
  ]);
  if (perMinute.status === "rejected" || perDay.status === "rejected") {
    // Il limite al minuto blocca la richiesta: il consumo giornaliero appena registrato non va contato (task 9).
    if (perDay.status === "fulfilled") {
      await refundDailyFeature(uid, type, consumedAt).catch((error) => logSafeError("USAGE_REFUND_FAILED", error));
    }
    console.warn(`[${type}] Rate limit superato`, JSON.stringify({
      limite: perMinute.status === "rejected" ? (perDay.status === "rejected" ? "minuto_e_giorno" : "minuto") : "giorno",
    }));
    throw new Error("TOO_MANY_REQUESTS");
  }
}

/** Mese corrente nel fuso di Roma, es. "2026-11". */
export function monthKeyRome(d = new Date()): string {
  return dayKeyRome(d).slice(0, 7);
}

function monthlyUsageRef(uid: string, feature: string, d = new Date()) {
  return db.collection("usage").doc(uid).collection("months").doc(`${monthKeyRome(d)}_${feature}`);
}

/** Utilizzi del mese corrente per una feature (sola lettura, non consuma quota). */
export async function readMonthlyFeatureCount(uid: string, feature: string): Promise<number> {
  const snap = await monthlyUsageRef(uid, feature).get();
  return snap.exists ? Number(snap.data()?.count ?? 0) : 0;
}

/**
 * Consuma una unità del contatore mensile. Lancia `monthly_quota_exceeded` oltre il limite.
 * Il documento ha la stessa forma dei contatori giornalieri (count, updatedAt).
 */
export async function consumeMonthlyFeature(uid: string, feature: string, limit: number): Promise<{ used: number; remaining: number }> {
  const ref = monthlyUsageRef(uid, feature);
  return await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const prev = snap.exists ? Number(snap.data()?.count ?? 0) : 0;
    const next = prev + 1;
    if (next > limit) {
      throw Object.assign(new Error("monthly_quota_exceeded"), { code: "monthly_quota_exceeded", feature, prev });
    }
    tx.set(ref, { count: next, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { used: next, remaining: limit - next };
  });
}

export async function consumePerMinuteFeature(uid: string, feature: JurioFeatureType, limit: number): Promise<void> {
  // Isoliamo il contatore dei minuti unendo la chiave temporale alla feature
  const key = `${minuteKeyRome()}_${feature}`;
  const ref = db.collection("rate").doc(uid).collection("minutes").doc(key);

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const prev = snap.exists ? Number(snap.data()?.count ?? 0) : 0;
    const next = prev + 1;

    if (next > limit) {
      throw Object.assign(new Error("rate_limited"), { code: "rate_limited", feature, prev });
    }

    tx.set(ref, { count: next, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
}

/**
 * Restituisce un utilizzo giornaliero già scalato, quando la richiesta non ha prodotto un risultato.
 * `consumedAt` è l'istante del consumo: identifica il contatore giusto anche se la richiesta scavalca la mezzanotte.
 */
export async function refundDailyFeature(uid: string, feature: JurioFeatureType, consumedAt: Date): Promise<void> {
  const ref = db.collection("usage").doc(uid).collection("days").doc(`${dayKeyRome(consumedAt)}_${feature}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const prev = snap.exists ? Number(snap.data()?.count ?? 0) : 0;
    if (prev <= 0) return;
    tx.set(ref, { count: prev - 1, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
}

export async function consumeDailyFeature(
  uid: string,
  feature: JurioFeatureType,
  limit: number,
  amount = 1,
): Promise<{ remaining: number }> {
  // Isoliamo il contatore giornaliero unendo la chiave temporale alla feature
  const key = `${dayKeyRome()}_${feature}`;
  const ref = db.collection("usage").doc(uid).collection("days").doc(key);

  return await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const prev = snap.exists ? Number(snap.data()?.count ?? 0) : 0;
    // amount > 1: risorse contate a unità (es. blocchi di testo per l'embedding), non a richieste.
    const next = prev + amount;

    if (next > limit) {
      throw Object.assign(new Error("quota_exceeded"), { code: "quota_exceeded", feature, prev });
    }

    tx.set(ref, { count: next, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { remaining: limit - next };
  });
}
