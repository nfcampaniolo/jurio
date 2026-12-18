import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  allowConsentRequest,
  CONSENT_RATE_LIMIT,
  consentStore,
  executeConsentLog,
  MAX_CONSENT_BYTES,
  parseConsentRecord,
  resetConsentRateLimit,
} from "@functions/privacy/consentLog.logic";

const ID = "3f1c2a7e-5b4d-4e8f-9a1b-2c3d4e5f6a7b";

const valid = {
  consentId: ID,
  analytics: true,
  marketing: false,
  action: "accept_all",
  bannerVersion: "2",
  policyVersion: "2.0",
  path: "/prezzi",
};

function request(overrides: Record<string, unknown> = {}) {
  const body = overrides.body ?? valid;
  return {
    method: "POST",
    path: "/consent",
    headers: { origin: "https://jurio.it", "x-forwarded-for": "203.0.113.7, 10.0.0.1" },
    rawBody: Buffer.from(JSON.stringify(body)),
    body,
    ...overrides,
  };
}

function response() {
  const res = { status: vi.fn(), end: vi.fn(), send: vi.fn() };
  res.status.mockReturnValue(res);
  return res;
}

describe("registro dei consensi cookie", () => {
  let store: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetConsentRateLimit();
    store = vi.spyOn(consentStore, "add").mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("parseConsentRecord", () => {
    it("salva scelte, azione, versioni e solo il percorso della pagina", () => {
      const record = parseConsentRecord({ ...valid, path: "/reset?oobCode=segreto#x" });

      expect(record).toEqual({
        consentId: ID,
        choices: { necessary: true, analytics: true, marketing: false },
        action: "accept_all",
        bannerVersion: "2",
        policyVersion: "2.0",
        path: "/reset",
      });
    });

    it("non conserva campi in più (IP, email, user agent)", () => {
      const record = parseConsentRecord({ ...valid, email: "a@b.it", ip: "1.2.3.4", userAgent: "x" });

      expect(Object.keys(record ?? {})).toEqual([
        "consentId",
        "choices",
        "action",
        "bannerVersion",
        "policyVersion",
        "path",
      ]);
    });

    it.each([
      ["ID non UUID v4", { consentId: "abc" }],
      ["analytics non booleano", { analytics: "true" }],
      ["marketing mancante", { marketing: undefined }],
      ["azione sconosciuta", { action: "maybe" }],
      ["versione con caratteri non ammessi", { bannerVersion: "<script>" }],
      ["versione policy troppo lunga", { policyVersion: "1".repeat(17) }],
      ["rifiuto con consenso", { action: "reject_all", analytics: true }],
      ["chiusura con consenso", { action: "close", marketing: true }],
    ])("scarta: %s", (_name, patch) => {
      expect(parseConsentRecord({ ...valid, ...patch })).toBeNull();
    });

    it("scarta corpi che non sono oggetti", () => {
      expect(parseConsentRecord(null)).toBeNull();
      expect(parseConsentRecord([valid])).toBeNull();
      expect(parseConsentRecord("x")).toBeNull();
    });
  });

  describe("executeConsentLog", () => {
    it("registra la scelta e risponde 204", async () => {
      const res = response();
      await executeConsentLog(request() as never, res as never);

      expect(res.status).toHaveBeenCalledWith(204);
      expect(store).toHaveBeenCalledTimes(1);
      expect(store.mock.calls[0][0]).toMatchObject({ consentId: ID, action: "accept_all" });
    });

    it("accetta solo POST", async () => {
      const res = response();
      await executeConsentLog(request({ method: "GET" }) as never, res as never);
      expect(res.status).toHaveBeenCalledWith(405);
      expect(store).not.toHaveBeenCalled();
    });

    it("rifiuta origini non ammesse o assenti", async () => {
      for (const headers of [{ origin: "https://evil.example" }, {}]) {
        const res = response();
        await executeConsentLog(request({ headers }) as never, res as never);
        expect(res.status).toHaveBeenCalledWith(403);
      }
      expect(store).not.toHaveBeenCalled();
    });

    it("rifiuta corpi troppo grandi", async () => {
      const res = response();
      await executeConsentLog(
        request({ rawBody: Buffer.alloc(MAX_CONSENT_BYTES + 1, "a") }) as never,
        res as never
      );
      expect(res.status).toHaveBeenCalledWith(413);
    });

    it("risponde 400 a JSON non valido o campi non conformi", async () => {
      const broken = response();
      await executeConsentLog(request({ rawBody: Buffer.from("{non json") }) as never, broken as never);
      expect(broken.status).toHaveBeenCalledWith(400);

      const invalid = response();
      await executeConsentLog(request({ body: { ...valid, consentId: "x" } }) as never, invalid as never);
      expect(invalid.status).toHaveBeenCalledWith(400);
      expect(store).not.toHaveBeenCalled();
    });

    it("limita le richieste ripetute dallo stesso client", async () => {
      for (let i = 0; i < CONSENT_RATE_LIMIT.maxPerWindow; i++) {
        await executeConsentLog(request() as never, response() as never);
      }
      const res = response();
      await executeConsentLog(request() as never, res as never);

      expect(res.status).toHaveBeenCalledWith(429);
      expect(store).toHaveBeenCalledTimes(CONSENT_RATE_LIMIT.maxPerWindow);
    });
  });

  describe("allowConsentRequest", () => {
    it("riparte dopo la finestra", () => {
      const t0 = 1_000_000;
      for (let i = 0; i < CONSENT_RATE_LIMIT.maxPerWindow; i++) expect(allowConsentRequest("c", t0)).toBe(true);
      expect(allowConsentRequest("c", t0)).toBe(false);
      expect(allowConsentRequest("c", t0 + CONSENT_RATE_LIMIT.windowMs)).toBe(true);
      expect(allowConsentRequest("altro", t0)).toBe(true);
    });
  });
});
