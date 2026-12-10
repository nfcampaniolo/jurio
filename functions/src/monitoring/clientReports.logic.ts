import { Request, Response } from "express";
import { write as writeLog } from "firebase-functions/logger";
import { ALLOWED_ORIGINS } from "../_constants";

/**
 * Segnalazioni dal browser, servite su jurio.it tramite rewrite di Hosting (stessa origine):
 *
 * - POST /client-error: errori JavaScript della web app (src/infrastructure/errorReporting.ts).
 *   Scritti come ReportedErrorEvent, quindi raggruppati da Google Cloud Error Reporting.
 * - POST /csp-report: violazioni della Content-Security-Policy (report-uri in firebase.json).
 *
 * Endpoint pubblici senza autenticazione (gli errori capitano anche prima del login): corpo
 * limitato, campi troncati, dati personali rimossi (compilance/logging/05), nessun dato salvato
 * oltre ai log. Cloud Logging li conserva secondo il bucket _Default.
 */

export const MAX_REPORT_BYTES = 16 * 1024;
const MAX_MESSAGE_CHARS = 500;
const MAX_STACK_CHARS = 4000;
const WEB_APP_SERVICE = "web-app";

export type ClientErrorKind = "error" | "unhandledrejection" | "render" | "chunk_load";
const CLIENT_ERROR_KINDS: readonly ClientErrorKind[] = ["error", "unhandledrejection", "render", "chunk_load"];

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const CODICE_FISCALE_RE = /\b[A-Z]{6}\d{2}[A-EHLMPRST]\d{2}[A-Z]\d{3}[A-Z]\b/gi;
const LONG_NUMBER_RE = /\b\d{9,}\b/g;
const URL_QUERY_RE = /(https?:\/\/[^\s?#)"']+)[?#][^\s)"']*/g;

/** Rimuove dati personali e segreti riconoscibili, poi tronca. */
export function scrubText(value: unknown, maxChars: number): string {
  if (typeof value !== "string") return "";
  return value
    .replace(URL_QUERY_RE, "$1")
    .replace(JWT_RE, "[token]")
    .replace(BEARER_RE, "Bearer [token]")
    .replace(EMAIL_RE, "[email]")
    .replace(CODICE_FISCALE_RE, "[cf]")
    .replace(LONG_NUMBER_RE, "[numero]")
    .slice(0, maxChars);
}

/** Solo il percorso, senza query né frammento (possono contenere termini di ricerca o token). */
export function pathOnly(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  try {
    return new URL(value, "https://jurio.it").pathname.slice(0, 200);
  } catch {
    return "";
  }
}

/** Origine dell'URL bloccato, o la parola chiave CSP (inline, eval, data, blob...). */
export function blockedResource(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "wss:") return url.origin;
    return url.protocol.replace(/:$/, "");
  } catch {
    return value.replace(/[^a-z-]/gi, "").slice(0, 40);
  }
}

/** Destinazione dei log (sostituibile nei test: il logger tiene un riferimento alla console originale). */
export const clientReportSink = {
  write(entry: Record<string, unknown>): void {
    writeLog(entry as Parameters<typeof writeLog>[0]);
  },
};

const EXTENSION_RE = /^(chrome|moz|safari|safari-web)-extension:|^webkit-masked-url:/i;

function parseBody(req: Request): unknown {
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  if (raw && raw.length > 0) {
    return JSON.parse(raw.toString("utf8"));
  }
  return req.body;
}

function bodySize(req: Request): number {
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  if (raw) return raw.length;
  return Number(req.headers["content-length"] ?? 0);
}

function userAgent(req: Request): string {
  const ua = req.headers["user-agent"];
  return typeof ua === "string" ? ua.slice(0, 200) : "";
}

export function buildClientErrorLog(body: Record<string, unknown>, ua: string): Record<string, unknown> | null {
  const kind = CLIENT_ERROR_KINDS.includes(body.kind as ClientErrorKind) ? (body.kind as ClientErrorKind) : "error";
  const name = scrubText(body.name, 80).replace(/[^A-Za-z0-9_$]/g, "") || "Error";
  const message = scrubText(body.message, MAX_MESSAGE_CHARS);
  const stack = scrubText(body.stack, MAX_STACK_CHARS);
  const componentStack = scrubText(body.componentStack, 1500);
  const path = pathOnly(body.path);
  const release = scrubText(body.release, 40).replace(/[^A-Za-z0-9._:-]/g, "") || "unknown";

  if (!message && !stack) return null;

  // Error Reporting raggruppa per stack trace: deve iniziare con "Nome: messaggio".
  // Chrome lo include già nello stack; Firefox e Safari no.
  const header = `${name}: ${message}`;
  const trace = stack ? (stack.startsWith(header) || stack.startsWith(name) ? stack : `${header}\n${stack}`) : header;

  const entry: Record<string, unknown> = {
    severity: kind === "chunk_load" ? "WARNING" : "ERROR",
    "@type": "type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent",
    message: componentStack ? `${trace}\n\nComponent stack:${componentStack}` : trace,
    serviceContext: { service: WEB_APP_SERVICE, version: release },
    context: {
      httpRequest: { method: "GET", url: path, userAgent: ua },
      ...(stack ? {} : { reportLocation: { filePath: path || "/", lineNumber: 0, functionName: kind } }),
    },
    event: "CLIENT_ERROR",
    kind,
  };
  return entry;
}

export function buildCspViolationLog(body: unknown, ua: string): Record<string, unknown> | null {
  const report = (body as { "csp-report"?: Record<string, unknown> } | null)?.["csp-report"];
  if (!report || typeof report !== "object") return null;

  const blockedUri = typeof report["blocked-uri"] === "string" ? report["blocked-uri"] : "";
  const sourceFile = typeof report["source-file"] === "string" ? report["source-file"] : "";
  // Le estensioni del browser generano violazioni che non dipendono dal sito.
  if (EXTENSION_RE.test(blockedUri) || EXTENSION_RE.test(sourceFile)) return null;

  const directive = String(report["effective-directive"] ?? report["violated-directive"] ?? "")
    .split(" ")[0]
    .replace(/[^a-z-]/gi, "")
    .slice(0, 40);

  return {
    severity: "WARNING",
    message: `CSP_VIOLATION ${directive} ${blockedResource(blockedUri)}`,
    event: "CSP_VIOLATION",
    directive,
    blocked: blockedResource(blockedUri),
    documentPath: pathOnly(report["document-uri"]),
    sourceFile: blockedResource(sourceFile),
    line: typeof report["line-number"] === "number" ? report["line-number"] : null,
    disposition: report.disposition === "enforce" ? "enforce" : "report",
    userAgent: ua,
  };
}

export async function executeClientReports(req: Request, res: Response): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).send("Method Not Allowed");
    return;
  }
  if (bodySize(req) > MAX_REPORT_BYTES) {
    res.status(413).end();
    return;
  }

  const isCsp = req.path.endsWith("/csp-report");

  // Gli errori arrivano da fetch() della web app, che invia sempre Origin.
  if (!isCsp) {
    const origin = req.headers.origin;
    if (typeof origin !== "string" || !ALLOWED_ORIGINS.includes(origin)) {
      res.status(403).end();
      return;
    }
  }

  let body: unknown;
  try {
    body = parseBody(req);
  } catch {
    res.status(400).end();
    return;
  }

  const ua = userAgent(req);
  const entry = isCsp
    ? buildCspViolationLog(body, ua)
    : body && typeof body === "object"
      ? buildClientErrorLog(body as Record<string, unknown>, ua)
      : null;

  if (entry) clientReportSink.write(entry);
  res.status(204).end();
}
