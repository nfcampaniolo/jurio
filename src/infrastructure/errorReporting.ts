/**
 * Segnalazione degli errori del browser a /client-error (Cloud Function clientReports,
 * functions/src/monitoring/clientReports.logic.ts), che li scrive in Cloud Logging per
 * Google Cloud Error Reporting. Nessun fornitore esterno, nessun cookie.
 *
 * Il server rimuove i dati personali; qui si limita il volume: al massimo
 * MAX_REPORTS_PER_PAGE segnalazioni per caricamento di pagina, una per messaggio.
 */

export const CLIENT_ERROR_ENDPOINT = "/client-error";
export const MAX_REPORTS_PER_PAGE = 5;
const CHUNK_RELOAD_KEY = "jurio:chunk-reload-at";
const CHUNK_RELOAD_WINDOW_MS = 60_000;

export type ClientErrorKind = "error" | "unhandledrejection" | "render" | "chunk_load";

const sentMessages = new Set<string>();

/** Solo nelle build (dev e prod su Hosting): nel dev server locale la rewrite non esiste. */
function reportingEnabled(): boolean {
  return import.meta.env.PROD;
}

function release(): string {
  return typeof __APP_RELEASE__ === "string" ? __APP_RELEASE__ : "unknown";
}

function toError(value: unknown): { name: string; message: string; stack: string } {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack ?? "" };
  }
  if (typeof value === "string") return { name: "Error", message: value, stack: "" };
  try {
    return { name: "NonError", message: JSON.stringify(value)?.slice(0, 300) ?? String(value), stack: "" };
  } catch {
    return { name: "NonError", message: String(value), stack: "" };
  }
}

/**
 * Errori di caricamento dei chunk: dopo un deploy i file con l'hash vecchio non esistono più
 * e chi ha ancora la pagina precedente aperta non riesce a navigare.
 */
export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading chunk \S+ failed/i.test(
    message
  );
}

/**
 * Ricarica la pagina per prendere la versione nuova, al massimo una volta al minuto
 * (evita il ciclo se il file manca davvero). Restituisce true se ha ricaricato.
 */
export function reloadOnceForStaleChunks(): boolean {
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) ?? 0);
    if (Date.now() - last < CHUNK_RELOAD_WINDOW_MS) return false;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/** Rumore che non dipende dal codice di Jurio. */
export function shouldIgnore(message: string, filename = ""): boolean {
  if (/^(chrome|moz|safari|safari-web)-extension:/i.test(filename)) return true;
  if (/^Script error\.?$/i.test(message)) return true; // script di terze parti senza dettagli
  if (/ResizeObserver loop/i.test(message)) return true;
  if (/^AbortError|The (user|operation) aborted/i.test(message)) return true;
  return false;
}

export function reportClientError(
  error: unknown,
  kind: ClientErrorKind,
  extra: { componentStack?: string } = {}
): void {
  const { name, message, stack } = toError(error);
  if (shouldIgnore(message)) return;

  const key = `${kind}:${name}:${message}`;
  if (sentMessages.has(key) || sentMessages.size >= MAX_REPORTS_PER_PAGE) return;
  sentMessages.add(key);

  if (!reportingEnabled()) {
    console.error(`[errorReporting] ${kind}`, error);
    return;
  }

  try {
    void fetch(CLIENT_ERROR_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({
        kind,
        name,
        message: message.slice(0, 1000),
        stack: stack.slice(0, 6000),
        componentStack: extra.componentStack?.slice(0, 2000),
        path: window.location.pathname,
        release: release(),
      }),
    }).catch(() => undefined);
  } catch {
    // La segnalazione non deve mai generare a sua volta un errore.
  }
}

let uninstall: (() => void) | null = null;

/**
 * Errori non gestiti, promise rifiutate e chunk mancanti dopo un deploy.
 * Restituisce la funzione che rimuove i listener (usata nei test).
 */
export function installGlobalErrorHandlers(): () => void {
  if (uninstall) return uninstall;
  if (typeof window === "undefined") return () => undefined;

  const onError = (event: ErrorEvent) => {
    // Errori di caricamento di risorse (img, script) non hanno message: li ignora.
    if (!event.message && !event.error) return;
    if (shouldIgnore(event.message ?? "", event.filename ?? "")) return;
    reportClientError(event.error ?? event.message, "error");
  };

  const onRejection = (event: PromiseRejectionEvent) => {
    if (isChunkLoadError(event.reason)) return; // gestito da vite:preloadError o dall'ErrorBoundary
    reportClientError(event.reason, "unhandledrejection");
  };

  // Emesso da Vite quando il preload di un chunk fallisce.
  const onPreloadError = (event: Event) => {
    if (reloadOnceForStaleChunks()) {
      event.preventDefault();
      return;
    }
    reportClientError((event as Event & { payload?: unknown }).payload ?? "vite:preloadError", "chunk_load");
  };

  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  window.addEventListener("vite:preloadError", onPreloadError);

  uninstall = () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    window.removeEventListener("vite:preloadError", onPreloadError);
    uninstall = null;
  };
  return uninstall;
}

/** Solo per i test. */
export function __resetErrorReportingForTests(): void {
  sentMessages.clear();
  uninstall?.();
}
