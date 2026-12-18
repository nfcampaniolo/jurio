import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JurioFeatureType } from "@functions/_constants";

const mocks = vi.hoisted(() => {
  const verifyToken = vi.fn();
  const getAppCheck = vi.fn(() => ({ verifyToken }));
  const verifyIdToken = vi.fn();
  const auth = { verifyIdToken };
  const db = {
    collection: vi.fn(),
    runTransaction: vi.fn(),
  };
  const transaction = {
    get: vi.fn(),
    set: vi.fn(),
  };
  const serverTimestamp = vi.fn(() => "server-timestamp");
  const constants = {
    ALLOWED_ORIGINS: ["https://jurio.example"],
    WORD_ADDIN_PROD_ORIGIN: "https://word.jurio.example",
    WORD_ADDIN_DEV_ORIGIN: "https://localhost:3000",
    WORD_ADDIN_STAGING_ORIGIN: "https://word-dev.example.web.app",
    DEV_PROJECT_IDS: ["jurio-dev"],
    DEV_PREVIEW_ORIGIN_PATTERN: /^https:\/\/jurio-dev--[a-z0-9-]+\.web\.app$/,
    ALLOWED_PLANS: new Set(["prova", "admin", "personale"]),
    JURIO_USAGE_LIMITS: {
      research: { prova: { perMinute: 2, perDay: 5 }, personale: { perMinute: 2, perDay: 5 } },
      legal_agent: { prova: { perMinute: 3, perDay: 7 }, business: { perMinute: 3, perDay: 7 } },
      web: { prova: { perMinute: 1, perDay: 1 }, word: { perMinute: 1, perDay: 1 }, business: { perMinute: 1, perDay: 1 } },
      admin: { admin: { perMinute: 1, perDay: 1 } },
    },
    PLAN_DISPLAY_NAMES: {
      prova: "Prova gratuita",
      personale: "Essential",
      word: "Legal Integration",
      business: "Business",
      admin: "Admin",
    },
    FEATURE_DISPLAY_NAMES: {
      research: "Ricerca giurisprudenziale",
      legal_agent: "Consulente Legale AI",
      web: "Ricerca web certificata",
    },
  };

  return {
    verifyToken,
    getAppCheck,
    verifyIdToken,
    auth,
    db,
    transaction,
    serverTimestamp,
    constants,
    corsOptions: undefined as unknown,
    corsOptionsList: [] as unknown[],
  };
});

vi.mock("../../functions/node_modules/cors/lib/index.js", () => ({
  default: vi.fn((options) => {
    mocks.corsOptions ??= options;
    mocks.corsOptionsList.push(options);
    return (_req: unknown, _res: unknown, next: (error?: unknown) => void) => next();
  }),
}));

vi.mock("../../functions/node_modules/firebase-admin/lib/esm/app-check/index.js", () => ({
  getAppCheck: mocks.getAppCheck,
}));

vi.mock("@functions/_deps", () => ({
  getDb: () => mocks.db,
  getAdminAuth: () => mocks.auth,
}));

vi.mock("@functions/_constants", () => mocks.constants);

import {
  consumeDailyFeature,
  consumeMonthlyFeature,
  consumePerMinuteFeature,
  corsHandlerDomain,
  dayKeyRome,
  getWordAddinOrigins,
  isAllowedWebAppOrigin,
  isDevEnvironment,
  minuteKeyRome,
  monthKeyRome,
  readMonthlyFeatureCount,
  refundDailyFeature,
  requireAppCheck,
  requireUidFromAuthHeader,
  validateUserPlanAndLimits,
  withSecureApiEndpoint,
  apiErrorStatus,
  UnauthorizedError,
  PlanFeatureError,
  planFeatureError,
  planFeatureDeniedReason,
} from "@functions/_utils";
import { createRequire } from "node:module";
import { resolve } from "node:path";

type SecureRequest = Parameters<typeof withSecureApiEndpoint>[0];
type SecureResponse = Parameters<typeof withSecureApiEndpoint>[1];

const functionRequire = createRequire(resolve(process.cwd(), "functions/src/_utils.ts"));
const firestoreModule = functionRequire("firebase-admin/firestore");
vi.spyOn(firestoreModule.FieldValue, "serverTimestamp").mockImplementation(mocks.serverTimestamp);
const originalFunctionsEmulator = process.env.FUNCTIONS_EMULATOR;

afterEach(() => {
  if (originalFunctionsEmulator === undefined) {
    delete process.env.FUNCTIONS_EMULATOR;
  } else {
    process.env.FUNCTIONS_EMULATOR = originalFunctionsEmulator;
  }
});

function responseMock(overrides: Partial<{ headersSent: boolean; writableEnded: boolean }> = {}) {
  const res = Object.assign({
    headersSent: false,
    writableEnded: false,
    status: vi.fn(),
    json: vi.fn(),
    set: vi.fn(),
    send: vi.fn(),
    end: vi.fn(),
  }, overrides);
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  res.set.mockReturnValue(res);
  res.send.mockReturnValue(res);
  res.end.mockReturnValue(res);
  return res;
}

describe("functions/src/_utils", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    process.env.FUNCTIONS_EMULATOR = "true";
    mocks.verifyToken.mockResolvedValue(undefined);
    mocks.verifyIdToken.mockResolvedValue({ uid: "user-1" });
    mocks.transaction.get.mockResolvedValue({ exists: false, data: () => undefined });
    mocks.transaction.set.mockResolvedValue(undefined);
    mocks.db.runTransaction.mockImplementation((work: (tx: typeof mocks.transaction) => unknown) =>
      Promise.resolve(work(mocks.transaction))
    );
    mocks.db.collection.mockImplementation((collection: string) => ({
      doc: (id: string) => ({
        collection: (subcollection: string) => ({
          doc: (key: string) => ({ path: `${collection}/${id}/${subcollection}/${key}` }),
        }),
        get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ planId: "prova" }) }),
      }),
    }));
  });

  describe("App Check and authentication", () => {
    // Richieste parziali, anche con header non validi di proposito: il cast è voluto.
    const fakeRequest = (req: { headers?: unknown }) => req as Parameters<typeof requireAppCheck>[0];

    it("skips App Check in the Functions emulator", async () => {
      // Arrange
      process.env.FUNCTIONS_EMULATOR = "true";

      // Act
      await expect(requireAppCheck(fakeRequest({ headers: {} }))).resolves.toBeUndefined();

      // Assert
      expect(mocks.getAppCheck).not.toHaveBeenCalled();
    });

    it.each([undefined, null, 42])("rejects a missing or non-string App Check token: %s", async (token) => {
      // Arrange
      process.env.FUNCTIONS_EMULATOR = "false";

      // Act
      const result = requireAppCheck(fakeRequest({ headers: { "x-firebase-appcheck": token } }));

      // Assert
      await expect(result).rejects.toThrow("Missing App Check token");
      expect(mocks.getAppCheck).not.toHaveBeenCalled();
    });

    it("verifies a string App Check token outside the emulator", async () => {
      // Arrange
      process.env.FUNCTIONS_EMULATOR = "false";

      // Act
      await requireAppCheck(fakeRequest({ headers: { "x-firebase-appcheck": "valid-token" } }));

      // Assert
      expect(mocks.getAppCheck).toHaveBeenCalledOnce();
      expect(mocks.verifyToken).toHaveBeenCalledWith("valid-token");
    });

    it("converts a failed App Check verification to the public invalid-token error", async () => {
      // Arrange
      process.env.FUNCTIONS_EMULATOR = "false";
      mocks.verifyToken.mockRejectedValueOnce(new Error("verification details"));

      // Act
      const result = requireAppCheck(fakeRequest({ headers: { "x-firebase-appcheck": "bad-token" } }));

      // Assert
      await expect(result).rejects.toThrow("Invalid App Check token");
    });

    it.each([undefined, {}, { authorization: "Basic token" }, { authorization: "bearer token" }])(
      "rejects invalid authorization headers",
      async (headers) => {
        // Arrange / Act
        const result = requireUidFromAuthHeader(fakeRequest({ headers }));

        // Assert
        await expect(result).rejects.toThrow(/Missing Authorization/);
        expect(mocks.verifyIdToken).not.toHaveBeenCalled();
      }
    );

    it("extracts and verifies the bearer token, returning the decoded UID", async () => {
      // Arrange
      mocks.verifyIdToken.mockResolvedValueOnce({ uid: "decoded-user" });

      // Act
      const result = await requireUidFromAuthHeader(fakeRequest({ headers: { authorization: "Bearer abc.def" } }));

      // Assert
      expect(result).toBe("decoded-user");
      expect(mocks.verifyIdToken).toHaveBeenCalledWith("abc.def");
    });

    it("converts Firebase token verification failures to UnauthorizedError, keeping the cause", async () => {
      // Arrange
      const cause = new Error("expired");
      mocks.verifyIdToken.mockRejectedValueOnce(cause);

      // Act
      const result = requireUidFromAuthHeader(fakeRequest({ headers: { authorization: "Bearer expired-token" } }));

      // Assert
      await expect(result).rejects.toBeInstanceOf(UnauthorizedError);
      await expect(result).rejects.toMatchObject({ message: "Invalid ID token", cause });
    });
  });

  describe("Rome time keys", () => {
    it("formats the minute in the Europe/Rome time zone, including the UTC offset", () => {
      // Arrange
      const date = new Date("2025-01-02T03:04:59.000Z");

      // Act
      const result = minuteKeyRome(date);

      // Assert
      expect(result).toBe("2025-01-02T04:04");
    });

    it("formats the calendar day in Europe/Rome across a UTC date boundary", () => {
      // Arrange
      const date = new Date("2025-01-01T23:30:00.000Z");

      // Act
      const result = dayKeyRome(date);

      // Assert
      expect(result).toBe("2025-01-02");
    });
  });

  describe("CORS dell'add-in Word", () => {
    type OriginFn = (origin: string | undefined, cb: (e: Error | null, allow?: boolean) => void) => void;
    const wordOrigin = () => (mocks.corsOptionsList[1] as { origin: OriginFn }).origin;
    const check = (origin: string) => {
      const cb = vi.fn();
      wordOrigin()(origin, cb);
      return cb.mock.calls[0][0] === null && cb.mock.calls[0][1] === true;
    };

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("in produzione ammette web app e sottodominio dell'add-in, non localhost", () => {
      vi.stubEnv("FUNCTIONS_EMULATOR", "");
      vi.stubEnv("GCLOUD_PROJECT", "jurio-prod");
      expect(getWordAddinOrigins()).toEqual(["https://jurio.example", "https://word.jurio.example"]);
      expect(isDevEnvironment()).toBe(false);
      expect(check("https://word.jurio.example")).toBe(true);
      expect(check("https://localhost:3000")).toBe(false);
      expect(check("https://word-dev.example.web.app")).toBe(false);
    });

    it("ammette https://localhost:3000 nell'emulatore", () => {
      vi.stubEnv("FUNCTIONS_EMULATOR", "true");
      expect(check("https://localhost:3000")).toBe(true);
    });

    it("ammette https://localhost:3000 nel progetto dev (anche da FIREBASE_CONFIG)", () => {
      vi.stubEnv("FUNCTIONS_EMULATOR", "");
      vi.stubEnv("GCLOUD_PROJECT", "");
      vi.stubEnv("FIREBASE_CONFIG", JSON.stringify({ projectId: "jurio-dev" }));
      expect(isDevEnvironment()).toBe(true);
      expect(check("https://localhost:3000")).toBe(true);
      expect(check("https://word-dev.example.web.app")).toBe(true);
    });

    it("FIREBASE_CONFIG malformato non è considerato dev", () => {
      vi.stubEnv("FUNCTIONS_EMULATOR", "");
      vi.stubEnv("GCLOUD_PROJECT", "");
      vi.stubEnv("FIREBASE_CONFIG", "{non json");
      expect(isDevEnvironment()).toBe(false);
    });

    it("le anteprime delle PR passano dal CORS della web app solo in dev", () => {
      const preview = "https://jurio-dev--pr-12-ab12cd34.web.app";
      const web = (origin: string) => {
        const cb = vi.fn();
        (mocks.corsOptions as { origin: OriginFn }).origin(origin, cb);
        return cb.mock.calls[0][0] === null && cb.mock.calls[0][1] === true;
      };

      vi.stubEnv("FUNCTIONS_EMULATOR", "");
      vi.stubEnv("GCLOUD_PROJECT", "jurio-prod");
      expect(isAllowedWebAppOrigin(preview)).toBe(false);
      expect(web(preview)).toBe(false);
      expect(web("https://jurio.example")).toBe(true);

      vi.stubEnv("GCLOUD_PROJECT", "jurio-dev");
      expect(isAllowedWebAppOrigin(preview)).toBe(true);
      expect(web(preview)).toBe(true);
      expect(isAllowedWebAppOrigin("https://jurio-dev--pr-1.web.app.evil.example")).toBe(false);
      expect(isAllowedWebAppOrigin("https://altro--pr-1-x.web.app")).toBe(false);
    });

    it("il CORS standard non ammette l'origine dell'add-in", () => {
      const cb = vi.fn();
      (mocks.corsOptions as { origin: OriginFn }).origin("https://word.jurio.example", cb);
      expect(cb).toHaveBeenCalledWith(expect.any(Error));
    });
  });

  describe("CORS and secure endpoint wrapper", () => {
    it("configures CORS methods, headers and origin policy", () => {
      // Arrange
      const options = mocks.corsOptions as {
        methods: string[];
        allowedHeaders: string[];
        origin: (origin: string | undefined, callback: (error: Error | null, allow?: boolean) => void) => void;
      };

      // Act
      const missingOrigin = vi.fn();
      const allowedOrigin = vi.fn();
      const rejectedOrigin = vi.fn();
      options.origin(undefined, missingOrigin);
      options.origin("https://jurio.example", allowedOrigin);
      options.origin("https://evil.example", rejectedOrigin);

      // Assert
      expect(options.methods).toEqual(["POST", "OPTIONS"]);
      expect(options.allowedHeaders).toEqual(["Content-Type", "Authorization", "X-Firebase-AppCheck"]);
      expect(missingOrigin).toHaveBeenCalledWith(null, false);
      expect(allowedOrigin).toHaveBeenCalledWith(null, true);
      expect(rejectedOrigin).toHaveBeenCalledWith(expect.any(Error));
    });

    it("answers OPTIONS without authenticating or calling the handler", async () => {
      // Arrange
      const req = { method: "OPTIONS", headers: {} };
      const res = responseMock();
      const handler = vi.fn<(uid: string) => Promise<void>>();

      // Act
      await withSecureApiEndpoint(req as unknown as SecureRequest, res as unknown as SecureResponse, handler);

      // Assert
      expect(res.status).toHaveBeenCalledWith(204);
      expect(res.end).toHaveBeenCalledOnce();
      expect(handler).not.toHaveBeenCalled();
      expect(mocks.verifyIdToken).not.toHaveBeenCalled();
    });

    it("rejects non-POST methods without authenticating", async () => {
      // Arrange
      const req = { method: "GET", headers: {} };
      const res = responseMock();
      const handler = vi.fn<(uid: string) => Promise<void>>();

      // Act
      await withSecureApiEndpoint(req as unknown as SecureRequest, res as unknown as SecureResponse, handler);

      // Assert
      expect(res.status).toHaveBeenCalledWith(405);
      expect(res.send).toHaveBeenCalledWith("Method Not Allowed");
      expect(handler).not.toHaveBeenCalled();
    });

    it("authenticates a POST request then invokes its handler with the UID", async () => {
      // Arrange
      const req = { method: "POST", headers: { authorization: "Bearer token" } };
      const res = responseMock();
      const handler = vi.fn<(uid: string) => Promise<void>>().mockResolvedValue(undefined);

      // Act
      await withSecureApiEndpoint(req as unknown as SecureRequest, res as unknown as SecureResponse, handler);

      // Assert
      expect(handler).toHaveBeenCalledWith("user-1");
      expect(res.status).not.toHaveBeenCalled();
    });

    it.each([
      ["NOT_FOUND", 404, { error: "Not Found", details: "NOT_FOUND" }],
      ["record not found", 404, { error: "Not Found", details: "record not found" }],
      ["FORBIDDEN", 403, { error: "Forbidden", details: "FORBIDDEN" }],
      ["Accesso alla risorsa negato", 403, { error: "Forbidden", details: "Accesso alla risorsa negato" }],
      ["TOO_MANY_REQUESTS", 429, { error: "Too Many Requests", details: "Limite di utilizzo superato." }],
      ["quota_exceeded", 429, { error: "Too Many Requests", details: "Limite di utilizzo superato." }],
      ["Limite raggiunto", 429, { error: "Too Many Requests", details: "Limite di utilizzo superato." }],
      [
        "AI_TEMPORARILY_UNAVAILABLE: Vertex busy",
        503,
        {
          error: "AI temporarily unavailable",
          details: "Il servizio IA è temporaneamente sovraccarico. Analisi e fonti sono salvate; riprova a generare la sintesi tra poco.",
        },
      ],
      ["ToolLoop exceeded", 422, { error: "ToolLoop", details: "ToolLoop exceeded" }],
      ["other failure", 500, { error: "Process failed", details: "other failure" }],
    ])("maps handler error %s to HTTP %i", async (message, status, body) => {
      // Arrange
      const req = { method: "POST", headers: { authorization: "Bearer token" } };
      const res = responseMock();
      const handler = vi.fn<(uid: string) => Promise<void>>().mockRejectedValue(new Error(message));

      // Act
      await withSecureApiEndpoint(req as unknown as SecureRequest, res as unknown as SecureResponse, handler);

      // Assert
      expect(res.status).toHaveBeenCalledWith(status);
      expect(res.json).toHaveBeenCalledWith(body);
      if (status === 503) {
        expect(res.set).toHaveBeenCalledWith("Retry-After", "10");
      }
      // Stessa mappa usata dal tracciamento d'uso dell'add-in Word.
      expect(apiErrorStatus(new Error(message))).toBe(status);
    });

    it.each([
      ["a missing App Check token", { authorization: "Bearer token" }, (): void => undefined],
      [
        "an invalid ID token",
        { authorization: "Bearer token", "x-firebase-appcheck": "app-check" },
        (): void => {
          mocks.verifyIdToken.mockRejectedValueOnce(new Error("auth/argument-error"));
        },
      ],
      ["a missing Authorization header", { "x-firebase-appcheck": "app-check" }, (): void => undefined],
    ])("answers 401 without details for %s and never calls the handler", async (_case, headers, arrange) => {
      // Arrange
      process.env.FUNCTIONS_EMULATOR = "false";
      arrange();
      const req = { method: "POST", headers };
      const res = responseMock();
      const handler = vi.fn<(uid: string) => Promise<void>>();

      // Act
      await withSecureApiEndpoint(req as unknown as SecureRequest, res as unknown as SecureResponse, handler);

      // Assert
      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({ error: "Unauthorized" });
      expect(handler).not.toHaveBeenCalled();
    });

    it("answers 403 with the plan explanation when the handler hits a feature outside the plan", async () => {
      // Arrange
      const req = { method: "POST", headers: { authorization: "Bearer token" } };
      const res = responseMock();
      const handler = vi.fn<(uid: string) => Promise<void>>().mockRejectedValue(planFeatureError("legal_agent", "personale"));

      // Act
      await withSecureApiEndpoint(req as unknown as SecureRequest, res as unknown as SecureResponse, handler);

      // Assert
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({
        error: "Forbidden",
        code: "PLAN_FEATURE_NOT_INCLUDED",
        details: expect.stringContaining("Il piano Essential non include «Consulente Legale AI»"),
      });
      expect(apiErrorStatus(planFeatureError("legal_agent", "personale"))).toBe(403);
    });

    it("maps UnauthorizedError to 401 for the Word add-in usage tracking", () => {
      expect(apiErrorStatus(new UnauthorizedError("Missing App Check token"))).toBe(401);
    });

    it("returns a generic internal error for non-Error throws", async () => {
      // Arrange
      const req = { method: "POST", headers: { authorization: "Bearer token" } };
      const res = responseMock();
      const handler = vi.fn<(uid: string) => Promise<void>>().mockRejectedValue("secret");

      // Act
      await withSecureApiEndpoint(req as unknown as SecureRequest, res as unknown as SecureResponse, handler);

      // Assert
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: "Process failed", details: "Internal error" });
    });

    it("ends an already-started response instead of writing a second body", async () => {
      // Arrange
      const req = { method: "POST", headers: { authorization: "Bearer token" } };
      const res = responseMock({ headersSent: true, writableEnded: false });
      const handler = vi.fn<(uid: string) => Promise<void>>().mockRejectedValue(new Error("failed"));

      // Act
      await withSecureApiEndpoint(req as unknown as SecureRequest, res as unknown as SecureResponse, handler);

      // Assert
      expect(res.end).toHaveBeenCalledOnce();
      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
    });
  });

  describe("plan validation and usage counters", () => {
    it("loads a user, validates the plan, and consumes both configured feature limits", async () => {
      // Arrange
      const userDoc = vi.fn().mockResolvedValue({ exists: true, data: () => ({ planId: "prova" }) });
      mocks.db.collection.mockImplementation((collection: string) => ({
        doc: (id: string) => ({
          collection: (subcollection: string) => ({
            doc: (key: string) => ({ path: `${collection}/${id}/${subcollection}/${key}` }),
          }),
          get: userDoc,
        }),
      }));

      // Act
      await validateUserPlanAndLimits("user-1", "legal_agent" satisfies JurioFeatureType);

      // Assert
      expect(userDoc).toHaveBeenCalledOnce();
      expect(mocks.db.runTransaction).toHaveBeenCalledTimes(2);
      expect(mocks.transaction.set).toHaveBeenCalledTimes(2);
      expect(mocks.transaction.set).toHaveBeenCalledWith(
        expect.objectContaining({ path: expect.stringContaining("/minutes/") }),
        { count: 1, updatedAt: "server-timestamp" },
        { merge: true }
      );
      expect(mocks.transaction.set).toHaveBeenCalledWith(
        expect.objectContaining({ path: expect.stringContaining("/days/") }),
        { count: 1, updatedAt: "server-timestamp" },
        { merge: true }
      );
    });

    it("uses a preloaded user snapshot without reading the register collection", async () => {
      // Arrange
      const snapshot = { exists: true, data: () => ({ planId: "prova" }) };

      // Act
      await validateUserPlanAndLimits(
        "user-1",
        "research",
        snapshot as unknown as Parameters<typeof validateUserPlanAndLimits>[2]
      );

      // Assert
      expect(mocks.db.collection).not.toHaveBeenCalledWith("register");
      expect(mocks.db.runTransaction).toHaveBeenCalledTimes(2);
    });

    it("throws NOT_FOUND for a missing account before consuming usage", async () => {
      // Arrange
      mocks.db.collection.mockImplementationOnce(() => ({
        doc: () => ({ get: vi.fn().mockResolvedValue({ exists: false }) }),
      }));

      // Act
      const result = validateUserPlanAndLimits("missing", "research");

      // Assert
      await expect(result).rejects.toThrow("NOT_FOUND");
      expect(mocks.db.runTransaction).not.toHaveBeenCalled();
    });

    it("rejects a feature the plan does not include with 403 FORBIDDEN and an explanation, not a rate limit", async () => {
      // Arrange
      const snapshot = { exists: true, data: () => ({ planId: "personale" }) };

      // Act
      const result = validateUserPlanAndLimits(
        "user-1",
        "legal_agent",
        snapshot as unknown as Parameters<typeof validateUserPlanAndLimits>[2]
      );

      // Assert
      await expect(result).rejects.toBeInstanceOf(PlanFeatureError);
      await expect(result).rejects.toMatchObject({
        message: "FORBIDDEN",
        reason:
          "Il piano Essential non include «Consulente Legale AI». È disponibile con il piano Business. " +
          "Puoi attivare o cambiare piano su jurio.it, in Profilo › Piani.",
      });
      expect(mocks.db.runTransaction).not.toHaveBeenCalled();
    });

    it.each([undefined, null, "unknown"])("throws FORBIDDEN for unsupported plans: %s", async (planId) => {
      // Arrange
      const snapshot = { exists: true, data: () => ({ planId }) };

      // Act
      const result = validateUserPlanAndLimits(
        "user-1",
        "research",
        snapshot as unknown as Parameters<typeof validateUserPlanAndLimits>[2]
      );

      // Assert
      await expect(result).rejects.toThrow("FORBIDDEN");
      await expect(result).rejects.toMatchObject({ reason: expect.stringMatching(/^Non hai un piano attivo, necessario per usare «Ricerca giurisprudenziale»\./) });
      expect(mocks.db.runTransaction).not.toHaveBeenCalled();
    });

    it.each([
      ["web", "prova", "Il piano Prova gratuita non include «Ricerca web certificata». È disponibile con i piani Legal Integration e Business."],
      ["admin", "personale", "Il piano Essential non include questa funzione."],
    ] as const)("explains %s denials for plan %s", (feature, planId, expected) => {
      expect(planFeatureDeniedReason(feature, planId).startsWith(expected)).toBe(true);
    });

    it("wraps any rate-limit failure as TOO_MANY_REQUESTS", async () => {
      // Arrange
      mocks.transaction.get.mockResolvedValueOnce({
        exists: true,
        data: () => ({ count: 3 }),
      });
      const snapshot = { exists: true, data: () => ({ planId: "prova" }) };

      // Act
      const result = validateUserPlanAndLimits(
        "user-1",
        "research",
        snapshot as unknown as Parameters<typeof validateUserPlanAndLimits>[2]
      );

      // Assert
      await expect(result).rejects.toThrow("TOO_MANY_REQUESTS");
      expect(mocks.db.runTransaction).toHaveBeenCalled();
    });

    it("increments a minute counter and writes a timestamp on an allowed transaction", async () => {
      // Arrange
      mocks.transaction.get.mockResolvedValueOnce({ exists: true, data: () => ({ count: 1 }) });

      // Act
      await consumePerMinuteFeature("user-1", "research", 2);

      // Assert
      expect(mocks.transaction.get).toHaveBeenCalledWith(
        expect.objectContaining({ path: expect.stringMatching(/^rate\/user-1\/minutes\/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}_research$/) })
      );
      expect(mocks.transaction.set).toHaveBeenCalledWith(
        expect.objectContaining({ path: expect.stringContaining("/minutes/") }),
        { count: 2, updatedAt: "server-timestamp" },
        { merge: true }
      );
    });

    it("rejects a minute transaction above its limit without writing", async () => {
      // Arrange
      mocks.transaction.get.mockResolvedValueOnce({ exists: true, data: () => ({ count: 2 }) });

      // Act
      const result = consumePerMinuteFeature("user-1", "research", 2);

      // Assert
      await expect(result).rejects.toMatchObject({
        message: "rate_limited",
        code: "rate_limited",
        feature: "research",
        prev: 2,
      });
      expect(mocks.transaction.set).not.toHaveBeenCalled();
    });

    it("increments a daily counter and returns the remaining allowance", async () => {
      // Arrange
      mocks.transaction.get.mockResolvedValueOnce({ exists: true, data: () => ({ count: 2 }) });

      // Act
      const result = await consumeDailyFeature("user-1", "research", 5);

      // Assert
      expect(result).toEqual({ remaining: 2 });
      expect(mocks.transaction.get).toHaveBeenCalledWith(
        expect.objectContaining({ path: expect.stringMatching(/^usage\/user-1\/days\/\d{4}-\d{2}-\d{2}_research$/) })
      );
      expect(mocks.transaction.set).toHaveBeenCalledWith(
        expect.objectContaining({ path: expect.stringContaining("/days/") }),
        { count: 3, updatedAt: "server-timestamp" },
        { merge: true }
      );
    });

    it("conta più unità in una volta (blocchi dell'embedding) e rifiuta se superano il limite", async () => {
      mocks.transaction.get.mockResolvedValueOnce({ exists: true, data: () => ({ count: 4900 }) });
      await expect(consumeDailyFeature("user-1", "document_embedding", 5000, 100)).resolves.toEqual({ remaining: 0 });
      expect(mocks.transaction.set).toHaveBeenCalledWith(
        expect.objectContaining({ path: expect.stringMatching(/_document_embedding$/) }),
        { count: 5000, updatedAt: "server-timestamp" },
        { merge: true }
      );

      mocks.transaction.set.mockClear();
      mocks.transaction.get.mockResolvedValueOnce({ exists: true, data: () => ({ count: 4950 }) });
      await expect(consumeDailyFeature("user-1", "document_embedding", 5000, 100)).rejects.toMatchObject({
        code: "quota_exceeded",
        prev: 4950,
      });
      expect(mocks.transaction.set).not.toHaveBeenCalled();
    });

    it("refund: decrementa il contatore del giorno del consumo, senza scendere sotto zero", async () => {
      // Arrange: consumo avvenuto alle 23:59 del 30/11 (ora di Roma)
      const consumedAt = new Date("2026-11-30T22:59:00.000Z");
      mocks.transaction.get.mockResolvedValueOnce({ exists: true, data: () => ({ count: 4 }) });

      // Act
      await refundDailyFeature("user-1", "legal_agent", consumedAt);

      // Assert
      expect(mocks.transaction.get).toHaveBeenCalledWith(
        expect.objectContaining({ path: "usage/user-1/days/2026-11-30_legal_agent" })
      );
      expect(mocks.transaction.set).toHaveBeenCalledWith(
        expect.anything(), { count: 3, updatedAt: "server-timestamp" }, { merge: true }
      );

      mocks.transaction.set.mockClear();
      mocks.transaction.get.mockResolvedValueOnce({ exists: false, data: () => undefined });
      await refundDailyFeature("user-1", "legal_agent", consumedAt);
      expect(mocks.transaction.set).not.toHaveBeenCalled();
    });

    it("monthly counter: chiave usage/{uid}/months/{YYYY-MM}_{feature}, incrementa e restituisce i residui", async () => {
      mocks.transaction.get.mockResolvedValueOnce({ exists: true, data: () => ({ count: 3 }) });
      const result = await consumeMonthlyFeature("user-1", "word_ai", 10);
      expect(result).toEqual({ used: 4, remaining: 6 });
      expect(mocks.transaction.get).toHaveBeenCalledWith(
        expect.objectContaining({ path: expect.stringMatching(/^usage\/user-1\/months\/\d{4}-\d{2}_word_ai$/) })
      );
      expect(mocks.transaction.set).toHaveBeenCalledWith(
        expect.anything(),
        { count: 4, updatedAt: "server-timestamp" },
        { merge: true }
      );
    });

    it("monthly counter: oltre il limite lancia monthly_quota_exceeded senza scrivere", async () => {
      mocks.transaction.get.mockResolvedValueOnce({ exists: true, data: () => ({ count: 10 }) });
      await expect(consumeMonthlyFeature("user-1", "word_ai", 10)).rejects.toMatchObject({
        code: "monthly_quota_exceeded",
        prev: 10,
      });
      expect(mocks.transaction.set).not.toHaveBeenCalled();
    });

    it("monthKeyRome usa il mese di Roma (a cavallo di mezzanotte UTC)", () => {
      expect(monthKeyRome(new Date("2026-11-30T23:30:00Z"))).toBe("2026-12");
      expect(monthKeyRome(new Date("2026-11-30T12:00:00Z"))).toBe("2026-11");
    });

    it("readMonthlyFeatureCount legge il contatore senza transazione", async () => {
      const get = vi.fn().mockResolvedValue({ exists: true, data: () => ({ count: 7 }) });
      mocks.db.collection.mockImplementationOnce(() => ({
        doc: () => ({ collection: () => ({ doc: () => ({ get }) }) }),
      }));
      await expect(readMonthlyFeatureCount("user-1", "word_ai")).resolves.toBe(7);
      expect(mocks.db.runTransaction).not.toHaveBeenCalled();
    });

    it("rejects a daily transaction above its limit without writing", async () => {
      // Arrange
      mocks.transaction.get.mockResolvedValueOnce({ exists: true, data: () => ({ count: 5 }) });

      // Act
      const result = consumeDailyFeature("user-1", "research", 5);

      // Assert
      await expect(result).rejects.toMatchObject({
        message: "quota_exceeded",
        code: "quota_exceeded",
        feature: "research",
        prev: 5,
      });
      expect(mocks.transaction.set).not.toHaveBeenCalled();
    });
  });

  it("exports the CORS middleware created from the configured policy", () => {
    // Arrange / Act
    const result = corsHandlerDomain;

    // Assert
    expect(typeof result).toBe("function");
  });
});
