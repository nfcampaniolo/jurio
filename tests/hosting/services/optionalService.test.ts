import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import type { Analytics } from "firebase/analytics";
import type { FirebasePerformance } from "firebase/performance";

/**
 * Firebase Analytics e Performance partono solo con il consenso "Statistiche" del banner
 * dei cookie (public/cookie-consent.js → window.JurioCookieConsent).
 */

type ConsentState = { analytics?: boolean };
type ConsentListener = (state: ConsentState) => void;
type ConsentWindow = Window & {
  JurioCookieConsent?: {
    get: () => ConsentState | null;
    onChange: (callback: ConsentListener) => () => void;
  };
};

const win = window as ConsentWindow;

/** Banner finto: scelta iniziale (null = nessuna scelta) e funzione per simulare un clic. */
function installBanner(initial: ConsentState | null) {
  let state = initial;
  const listeners: ConsentListener[] = [];

  win.JurioCookieConsent = {
    get: () => state,
    onChange: (callback) => {
      listeners.push(callback);
      return () => {
        const index = listeners.indexOf(callback);
        if (index !== -1) listeners.splice(index, 1);
      };
    },
  };

  return {
    choose(analytics: boolean) {
      state = { analytics };
      listeners.slice().forEach((listener) => listener({ analytics }));
    },
    listeners,
  };
}

/* ---------- hoisted mocks ---------- */
const {
  mockFirebaseApp,
  mockInitializeAnalytics,
  mockIsSupported,
  mockSetAnalyticsCollectionEnabled,
  mockGetPerformance,
} = vi.hoisted(() => ({
  mockFirebaseApp: { name: "[FIREBASE_APP]" },
  mockInitializeAnalytics: vi.fn(),
  mockIsSupported: vi.fn(),
  mockSetAnalyticsCollectionEnabled: vi.fn(),
  mockGetPerformance: vi.fn(),
}));

/* ---------- mock modules ---------- */
vi.mock("@/infrastructure/firebase", () => ({
  __esModule: true,
  firebaseApp: mockFirebaseApp,
}));

vi.mock("firebase/analytics", () => ({
  __esModule: true,
  initializeAnalytics: mockInitializeAnalytics,
  isSupported: mockIsSupported,
  setAnalyticsCollectionEnabled: mockSetAnalyticsCollectionEnabled,
}));

vi.mock("firebase/performance", () => ({
  __esModule: true,
  getPerformance: mockGetPerformance,
}));

const analyticsInit = { config: expect.objectContaining({ send_page_view: false }) };

describe("Servizi facoltativi (Analytics e Performance) e consenso del banner", () => {
  const fakeAnalytics = { app: mockFirebaseApp } as unknown as Analytics;
  const fakePerformance = { app: mockFirebaseApp } as unknown as FirebasePerformance;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    mockIsSupported.mockResolvedValue(true);
    mockInitializeAnalytics.mockReturnValue(fakeAnalytics);
    mockGetPerformance.mockReturnValue(fakePerformance);
    fakePerformance.instrumentationEnabled = false;
    fakePerformance.dataCollectionEnabled = false;

    delete win.JurioCookieConsent;
  });

  afterEach(() => {
    delete win.JurioCookieConsent;
  });

  /* -------------------------------------------------------------------------- */
  /* SSR                                                                        */
  /* -------------------------------------------------------------------------- */
  describe("Ambiente Server-Side (SSR)", () => {
    test("non attiva alcun servizio se window non esiste", async () => {
      const originalWindow = globalThis.window;
      // @ts-expect-error simulazione SSR
      delete globalThis.window;

      try {
        const { initializeOptionalServices, getAnalyticsInstance, getPerf } =
          await import("@/infrastructure/optionalService");

        await initializeOptionalServices();

        expect(getAnalyticsInstance()).toBeNull();
        expect(getPerf()).toBeNull();
        expect(mockGetPerformance).not.toHaveBeenCalled();
        expect(mockInitializeAnalytics).not.toHaveBeenCalled();
      } finally {
        globalThis.window = originalWindow;
      }
    });
  });

  /* -------------------------------------------------------------------------- */
  /* CONSENSO                                                                   */
  /* -------------------------------------------------------------------------- */
  describe("Consenso", () => {
    test("senza banner non c'è consenso: nessun servizio attivo", async () => {
      const { initializeOptionalServices, getAnalyticsInstance, getPerf } =
        await import("@/infrastructure/optionalService");

      await initializeOptionalServices();

      expect(mockInitializeAnalytics).not.toHaveBeenCalled();
      expect(mockGetPerformance).not.toHaveBeenCalled();
      expect(getAnalyticsInstance()).toBeNull();
      expect(getPerf()).toBeNull();
    });

    test("con la scelta salvata Statistiche = sì attiva Analytics (senza page_view automatica) e Performance", async () => {
      installBanner({ analytics: true });
      const { initializeOptionalServices, getAnalyticsInstance, getPerf } =
        await import("@/infrastructure/optionalService");

      await initializeOptionalServices();

      await vi.waitFor(() => {
        expect(mockIsSupported).toHaveBeenCalled();
        expect(mockInitializeAnalytics).toHaveBeenCalledWith(mockFirebaseApp, analyticsInit);
        expect(getAnalyticsInstance()).toBe(fakeAnalytics);
        expect(getPerf()).toBe(fakePerformance);
      });
      expect(mockSetAnalyticsCollectionEnabled).toHaveBeenLastCalledWith(fakeAnalytics, true);
    });

    test("con Statistiche = no non attiva nulla", async () => {
      installBanner({ analytics: false });
      const { initializeOptionalServices, getAnalyticsInstance } = await import(
        "@/infrastructure/optionalService"
      );

      await initializeOptionalServices();

      expect(mockIsSupported).not.toHaveBeenCalled();
      expect(mockInitializeAnalytics).not.toHaveBeenCalled();
      expect(mockGetPerformance).not.toHaveBeenCalled();
      expect(getAnalyticsInstance()).toBeNull();
    });

    test("senza una scelta attende il clic sul banner", async () => {
      const banner = installBanner(null);
      const { initializeOptionalServices, getAnalyticsInstance } = await import(
        "@/infrastructure/optionalService"
      );

      await initializeOptionalServices();
      expect(getAnalyticsInstance()).toBeNull();
      expect(banner.listeners).toHaveLength(1);

      banner.choose(true);

      await vi.waitFor(() => {
        expect(mockInitializeAnalytics).toHaveBeenCalledWith(mockFirebaseApp, analyticsInit);
        expect(getAnalyticsInstance()).toBe(fakeAnalytics);
      });
    });

    test("si registra al banner una sola volta anche con più inizializzazioni", async () => {
      const banner = installBanner(null);
      const { initializeOptionalServices } = await import("@/infrastructure/optionalService");

      await initializeOptionalServices();
      await initializeOptionalServices();

      expect(banner.listeners).toHaveLength(1);
    });

    test("la revoca disattiva la raccolta di Analytics e Performance", async () => {
      const banner = installBanner({ analytics: true });
      const { initializeOptionalServices, getAnalyticsInstance, getPerf } =
        await import("@/infrastructure/optionalService");

      await initializeOptionalServices();
      await vi.waitFor(() => {
        expect(getAnalyticsInstance()).toBe(fakeAnalytics);
        expect(getPerf()).toBe(fakePerformance);
      });
      expect(fakePerformance.dataCollectionEnabled).toBe(true);
      expect(fakePerformance.instrumentationEnabled).toBe(true);

      banner.choose(false);

      expect(getAnalyticsInstance()).toBeNull();
      expect(getPerf()).toBeNull();
      expect(fakePerformance.dataCollectionEnabled).toBe(false);
      expect(fakePerformance.instrumentationEnabled).toBe(false);
      expect(mockSetAnalyticsCollectionEnabled).toHaveBeenLastCalledWith(fakeAnalytics, false);
    });

    test("se il consenso torna dopo una revoca la raccolta riparte, senza reinizializzare", async () => {
      const banner = installBanner({ analytics: true });
      const { initializeOptionalServices, getAnalyticsInstance, getPerf } =
        await import("@/infrastructure/optionalService");

      await initializeOptionalServices();
      await vi.waitFor(() => expect(getAnalyticsInstance()).toBe(fakeAnalytics));

      banner.choose(false);
      banner.choose(true);

      await vi.waitFor(() => {
        expect(getAnalyticsInstance()).toBe(fakeAnalytics);
        expect(getPerf()).toBe(fakePerformance);
      });
      expect(mockInitializeAnalytics).toHaveBeenCalledTimes(1);
      expect(mockSetAnalyticsCollectionEnabled).toHaveBeenLastCalledWith(fakeAnalytics, true);
      expect(fakePerformance.dataCollectionEnabled).toBe(true);
      expect(fakePerformance.instrumentationEnabled).toBe(true);
    });
  });

  /* -------------------------------------------------------------------------- */
  /* ERRORI E CASI LIMITE                                                       */
  /* -------------------------------------------------------------------------- */
  describe("Errori e casi limite", () => {
    test("non inizializza Analytics se isSupported() restituisce false", async () => {
      installBanner({ analytics: true });
      mockIsSupported.mockResolvedValueOnce(false);

      const { initializeOptionalServices, getAnalyticsInstance } = await import(
        "@/infrastructure/optionalService"
      );

      await initializeOptionalServices();

      await vi.waitFor(() => expect(mockIsSupported).toHaveBeenCalled());
      expect(mockInitializeAnalytics).not.toHaveBeenCalled();
      expect(getAnalyticsInstance()).toBeNull();
    });

    test("un errore di inizializzazione di Analytics finisce in console.error", async () => {
      installBanner({ analytics: true });
      mockInitializeAnalytics.mockImplementationOnce(() => {
        throw new Error("IndexedDB bloccato dal browser");
      });

      const { initializeOptionalServices, getAnalyticsInstance } = await import(
        "@/infrastructure/optionalService"
      );

      await initializeOptionalServices();

      await vi.waitFor(() => {
        expect(console.error).toHaveBeenCalledWith(
          "Errore durante l'inizializzazione di Analytics:",
          expect.any(Error)
        );
        expect(getAnalyticsInstance()).toBeNull();
      });
    });

    test("un errore di inizializzazione di Performance finisce in console.error", async () => {
      installBanner({ analytics: true });
      mockGetPerformance.mockImplementationOnce(() => {
        throw new Error("Performance non supportato");
      });

      const { initializeOptionalServices, getPerf } = await import(
        "@/infrastructure/optionalService"
      );

      await initializeOptionalServices();

      await vi.waitFor(() => {
        expect(console.error).toHaveBeenCalledWith(
          "Errore durante l'inizializzazione di Performance:",
          expect.any(Error)
        );
        expect(getPerf()).toBeNull();
      });
    });

    test("evita inizializzazioni multiple consecutive", async () => {
      installBanner({ analytics: true });
      const { initializeOptionalServices } = await import("@/infrastructure/optionalService");

      await initializeOptionalServices();
      await initializeOptionalServices();

      await vi.waitFor(() => {
        expect(mockGetPerformance).toHaveBeenCalledTimes(1);
        expect(mockInitializeAnalytics).toHaveBeenCalledTimes(1);
      });
    });
  });
});
