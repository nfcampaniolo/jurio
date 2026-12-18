import type { Analytics } from "firebase/analytics";
import type { FirebasePerformance } from "firebase/performance";
import { firebaseApp } from "@/infrastructure/firebase";
import { currentPageParams } from "@/infrastructure/pageContext";

interface CookieConsentState {
  analytics?: boolean;
}

interface JurioCookieConsentApi {
  get: () => CookieConsentState | null;
  onChange: (
    callback: (state: CookieConsentState) => void
  ) => () => void;
}

interface IubendaPreferences {
  purposes?: Record<number, boolean>;
}

interface IubendaCallbacks {
  onPreferenceExpressedOrNotNeeded?: (
    preference: IubendaPreferences
  ) => void;
}

interface IubendaCSConfiguration {
  callback?: IubendaCallbacks;
}

interface IubendaCSApi {
  getPreferences: () => IubendaPreferences;
}

interface IubendaObject {
  cs?: {
    api?: IubendaCSApi;
  };
  csConfiguration?: IubendaCSConfiguration;
}

declare global {
  interface Window {
    JurioCookieConsent?: JurioCookieConsentApi;
    _iub?: IubendaObject;
  }
}

let analyticsInstance: Analytics | null = null;
let performanceInstance: FirebasePerformance | null = null;
let measurementConsent = false;
let consentRevision = 0;
let analyticsInitRevision: number | null = null;
let performanceInitRevision: number | null = null;
let analyticsInitPromise: Promise<void> | null = null;
let performanceInitPromise: Promise<void> | null = null;
let analyticsCollectionSetter:
  | typeof import("firebase/analytics").setAnalyticsCollectionEnabled
  | null = null;
let registeredCallback: IubendaCallbacks | null = null;
let registeredJurioConsentApi: JurioCookieConsentApi | null = null;
let jurioConsentUnsubscribe: (() => void) | null = null;

async function initAnalytics(): Promise<void> {
  if (!measurementConsent) return;

  // Consenso ridato dopo una revoca: l'istanza esiste già, va solo riattivata.
  if (analyticsInstance) {
    analyticsCollectionSetter?.(analyticsInstance, true);
    return;
  }

  if (analyticsInitPromise) {
    await analyticsInitPromise;
    if (
      measurementConsent &&
      !analyticsInstance &&
      analyticsInitRevision !== consentRevision
    ) {
      await initAnalytics();
    }
    return;
  }

  if (analyticsInitRevision === consentRevision) return;

  const requestedRevision = consentRevision;
  analyticsInitRevision = requestedRevision;
  const initialization = (async () => {
    try {
      const {
        initializeAnalytics,
        isSupported,
        setAnalyticsCollectionEnabled,
      } = await import("firebase/analytics");

      analyticsCollectionSetter = setAnalyticsCollectionEnabled;

      if (
        !measurementConsent ||
        consentRevision !== requestedRevision ||
        !(await isSupported()) ||
        !measurementConsent ||
        consentRevision !== requestedRevision
      ) {
        return;
      }

      // Niente page_view automatica (invierebbe l'indirizzo completo, con parametri e ID):
      // le pagine viste le invia analytics.trackPageView con il modello della rotta.
      analyticsInstance = initializeAnalytics(firebaseApp, {
        config: { send_page_view: false, ...currentPageParams() },
      });
      setAnalyticsCollectionEnabled(analyticsInstance, true);
      console.log("🔥 Firebase Analytics inizializzato");
    } catch (error) {
      console.error(
        "Errore durante l'inizializzazione di Analytics:",
        error
      );
    }
  })();

  analyticsInitPromise = initialization;
  try {
    await initialization;
  } finally {
    if (analyticsInitPromise === initialization) {
      analyticsInitPromise = null;
    }
  }

  if (
    measurementConsent &&
    !analyticsInstance &&
    consentRevision !== requestedRevision
  ) {
    await initAnalytics();
  }
}

async function initPerformance(): Promise<void> {
  if (!measurementConsent) return;

  if (performanceInstance) {
    performanceInstance.instrumentationEnabled = true;
    performanceInstance.dataCollectionEnabled = true;
    return;
  }

  if (performanceInitPromise) {
    await performanceInitPromise;
    if (
      measurementConsent &&
      !performanceInstance &&
      performanceInitRevision !== consentRevision
    ) {
      await initPerformance();
    }
    return;
  }

  if (performanceInitRevision === consentRevision) return;

  const requestedRevision = consentRevision;
  performanceInitRevision = requestedRevision;
  const initialization = (async () => {
    try {
      const { getPerformance } = await import("firebase/performance");

      if (
        !measurementConsent ||
        consentRevision !== requestedRevision
      ) {
        return;
      }

      performanceInstance = getPerformance(firebaseApp);
      performanceInstance.instrumentationEnabled = true;
      performanceInstance.dataCollectionEnabled = true;
      console.log("⚡ Firebase Performance inizializzato");
    } catch (error) {
      console.error(
        "Errore durante l'inizializzazione di Performance:",
        error
      );
    }
  })();

  performanceInitPromise = initialization;
  try {
    await initialization;
  } finally {
    if (performanceInitPromise === initialization) {
      performanceInitPromise = null;
    }
  }

  if (
    measurementConsent &&
    !performanceInstance &&
    consentRevision !== requestedRevision
  ) {
    await initPerformance();
  }
}

async function applyMeasurementConsent(
  hasMeasurementConsent: boolean
): Promise<void> {

  if (measurementConsent !== hasMeasurementConsent) {
    measurementConsent = hasMeasurementConsent;
    consentRevision += 1;
    analyticsInitRevision = null;
    performanceInitRevision = null;
  }

  if (!measurementConsent) {
    if (analyticsInstance && analyticsCollectionSetter) {
      analyticsCollectionSetter(analyticsInstance, false);
    }
    if (performanceInstance) {
      performanceInstance.instrumentationEnabled = false;
      performanceInstance.dataCollectionEnabled = false;
    }
    return;
  }

  await Promise.all([initAnalytics(), initPerformance()]);
}

async function applyIubendaMeasurementPreferences(
  preferences?: IubendaPreferences
): Promise<void> {
  const hasMeasurementConsent = preferences?.purposes?.[4] === true;
  await applyMeasurementConsent(hasMeasurementConsent);
}

function registerConsentCallback(callbacks: IubendaCallbacks): void {
  if (registeredCallback === callbacks) return;

  const originalCallback =
    callbacks.onPreferenceExpressedOrNotNeeded;

  callbacks.onPreferenceExpressedOrNotNeeded = (preferences) => {
    const currentPreferences =
      preferences ?? window._iub?.cs?.api?.getPreferences();
    void applyIubendaMeasurementPreferences(currentPreferences);
    originalCallback?.(preferences);
  };

  registeredCallback = callbacks;
}

function registerJurioConsent(
  consentApi: JurioCookieConsentApi
): void {
  if (registeredJurioConsentApi === consentApi) return;

  jurioConsentUnsubscribe?.();

  jurioConsentUnsubscribe = consentApi.onChange((state) => {
    void applyMeasurementConsent(state.analytics === true);
  });

  registeredJurioConsentApi = consentApi;
}

export async function initializeOptionalServices(): Promise<void> {
  if (typeof window === "undefined") return;

  const consentApi = window.JurioCookieConsent;

  if (consentApi) {
    registerJurioConsent(consentApi);
    const consentState = consentApi.get();
    await applyMeasurementConsent(
      consentState?.analytics === true
    );
    return;
  }

  window._iub = window._iub ?? {};
  window._iub.csConfiguration =
    window._iub.csConfiguration ?? {};
  window._iub.csConfiguration.callback =
    window._iub.csConfiguration.callback ?? {};

  registerConsentCallback(
    window._iub.csConfiguration.callback
  );

  const preferences = window._iub.cs?.api?.getPreferences();
  await applyIubendaMeasurementPreferences(preferences);
}

export function getAnalyticsInstance(): Analytics | null {
  return measurementConsent ? analyticsInstance : null;
}

export function getPerf(): FirebasePerformance | null {
  return measurementConsent ? performanceInstance : null;
}
