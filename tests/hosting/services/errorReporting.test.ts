import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  __resetErrorReportingForTests,
  CLIENT_ERROR_ENDPOINT,
  installGlobalErrorHandlers,
  isChunkLoadError,
  MAX_REPORTS_PER_PAGE,
  reloadOnceForStaleChunks,
  reportClientError,
  shouldIgnore,
} from "@/infrastructure/errorReporting";

describe("errorReporting", () => {
  const originalLocation = window.location;
  const fetchMock = vi.fn();
  const reloadMock = vi.fn();

  beforeEach(() => {
    __resetErrorReportingForTests();
    sessionStorage.clear();
    fetchMock.mockReset().mockResolvedValue({ ok: true });
    reloadMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("PROD", true);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, pathname: "/ricerca", reload: reloadMock },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
  });

  const sentBodies = () => fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string));

  test("invia l'errore a /client-error con percorso, versione e stack", () => {
    const error = new TypeError("x is undefined");

    reportClientError(error, "render", { componentStack: "\n    at Foo" });

    expect(fetchMock).toHaveBeenCalledWith(
      CLIENT_ERROR_ENDPOINT,
      expect.objectContaining({ method: "POST", keepalive: true })
    );
    expect(sentBodies()[0]).toMatchObject({
      kind: "render",
      name: "TypeError",
      message: "x is undefined",
      path: "/ricerca",
      componentStack: "\n    at Foo",
    });
    expect(typeof sentBodies()[0].release).toBe("string");
  });

  test("non invia due volte lo stesso errore e si ferma dopo il limite per pagina", () => {
    reportClientError(new Error("uguale"), "error");
    reportClientError(new Error("uguale"), "error");
    for (let i = 0; i < MAX_REPORTS_PER_PAGE + 3; i++) reportClientError(new Error(`errore ${i}`), "error");

    expect(fetchMock).toHaveBeenCalledTimes(MAX_REPORTS_PER_PAGE);
  });

  test("nel dev server locale scrive in console invece di inviare", () => {
    vi.stubEnv("PROD", false);

    reportClientError(new Error("locale"), "error");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });

  test("converte in errore anche valori che non sono Error", () => {
    reportClientError({ code: "permission-denied" }, "unhandledrejection");

    expect(sentBodies()[0]).toMatchObject({ name: "NonError", message: '{"code":"permission-denied"}' });
  });

  test("ignora il rumore che non dipende dal codice di Jurio", () => {
    expect(shouldIgnore("Script error.")).toBe(true);
    expect(shouldIgnore("ResizeObserver loop completed with undelivered notifications.")).toBe(true);
    expect(shouldIgnore("boom", "chrome-extension://abc/content.js")).toBe(true);
    expect(shouldIgnore("AbortError: The user aborted a request.")).toBe(true);
    expect(shouldIgnore("TypeError: x is undefined")).toBe(false);

    reportClientError("Script error.", "error");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("riconosce gli errori di caricamento dei chunk nei vari browser", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://jurio.it/assets/Chat-abc.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("altro"))).toBe(false);
  });

  test("ricarica una sola volta al minuto per i chunk mancanti", () => {
    expect(reloadOnceForStaleChunks()).toBe(true);
    expect(reloadOnceForStaleChunks()).toBe(false);
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  describe("installGlobalErrorHandlers", () => {
    test("segnala errori non gestiti e promise rifiutate, ignorando i chunk mancanti", () => {
      installGlobalErrorHandlers();

      window.dispatchEvent(new ErrorEvent("error", { message: "boom", error: new Error("boom") }));
      const rejection = new Event("unhandledrejection") as PromiseRejectionEvent;
      Object.defineProperty(rejection, "reason", { value: new Error("rifiutata") });
      window.dispatchEvent(rejection);
      const chunk = new Event("unhandledrejection") as PromiseRejectionEvent;
      Object.defineProperty(chunk, "reason", { value: new TypeError("Failed to fetch dynamically imported module: x") });
      window.dispatchEvent(chunk);

      expect(sentBodies().map((b) => [b.kind, b.message])).toEqual([
        ["error", "boom"],
        ["unhandledrejection", "rifiutata"],
      ]);
    });

    test("al vite:preloadError ricarica la pagina invece di segnalare", () => {
      installGlobalErrorHandlers();
      const event = new Event("vite:preloadError", { cancelable: true });

      window.dispatchEvent(event);

      expect(reloadMock).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
