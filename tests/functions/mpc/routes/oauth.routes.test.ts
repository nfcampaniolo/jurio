import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const mocks = vi.hoisted(() => {
  const collection = vi.fn();
  const db = { collection };
  const codeGet = vi.fn();
  const codeDelete = vi.fn();
  const codeCreate = vi.fn();
  const requireAppCheck = vi.fn();
  const requireUidFromAuthHeader = vi.fn();
  const consumePerMinuteFeature = vi.fn();
  const clientGet = vi.fn();
  const clientSet = vi.fn();
  const tokenSet = vi.fn();
  const recordFirstMcpConnection = vi.fn().mockResolvedValue("sent");
  return {
    collection, db, codeGet, codeDelete, codeCreate, clientGet, clientSet, tokenSet, recordFirstMcpConnection,
    requireAppCheck, requireUidFromAuthHeader, consumePerMinuteFeature,
  };
});

vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db }));
vi.mock("@functions/_utils", () => ({
  requireAppCheck: mocks.requireAppCheck,
  requireUidFromAuthHeader: mocks.requireUidFromAuthHeader,
  consumePerMinuteFeature: mocks.consumePerMinuteFeature,
}));
vi.mock("@functions/schedules/trialJourney.logic", () => ({
  recordFirstMcpConnection: mocks.recordFirstMcpConnection,
}));
const functionRequire = createRequire(resolve(process.cwd(), "functions/src/mpc/routes/oauth.routes.ts"));
const firestoreModule = functionRequire("firebase-admin/firestore");
let oauthRouter: typeof import("@functions/mpc/routes/oauth.routes").oauthRouter;
let rateLimits: typeof import("@functions/mpc/rateLimits");

type RouteLayer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } };
const routeStack = (path: string) =>
  (oauthRouter as unknown as { stack: RouteLayer[] }).stack.find(({ route }) => route?.path === path)?.route?.stack ?? [];

const postHandler = (path: string) =>
  (oauthRouter as unknown as {
    stack: Array<{ route?: { path: string; stack: Array<{ handle: (req: unknown, res: unknown) => unknown }> } }>;
  })
    .stack.find(({ route }) => route?.path === path)?.route?.stack.at(-1)?.handle as
    (req: { body?: unknown; headers?: Record<string, string> }, res: ReturnType<typeof makeResponse>) => Promise<void>;
const getHandler = (path: string) =>
  (oauthRouter as unknown as {
    stack: Array<{ route?: { path: string; stack: Array<{ handle: (req: unknown, res: unknown) => unknown }> } }>;
  })
    .stack.find(({ route }) => route?.path === path)?.route?.stack.at(-1)?.handle as
    (req: { query?: Record<string, unknown> }, res: ReturnType<typeof makeResponse>) => Promise<void>;

function makeResponse() {
  return {
    headersSent: false,
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
    send: vi.fn(),
    redirect: vi.fn(),
    set: vi.fn().mockReturnThis(),
  };
}

const futureExpiration = () => ({ toDate: () => new Date(Date.now() + 60_000) });
const expiredExpiration = () => ({ toDate: () => new Date(Date.now() - 60_000) });

function configureCollections() {
  const clientRef = { get: mocks.clientGet, set: mocks.clientSet };
  const codeRef = { get: mocks.codeGet, delete: mocks.codeDelete, create: mocks.codeCreate };
  const tokenRef = { set: mocks.tokenSet };
  mocks.collection.mockImplementation((name: string) => {
    if (name === "oauth_clients") return { doc: vi.fn(() => clientRef) };
    if (name === "oauth_codes") return { doc: vi.fn(() => codeRef) };
    if (name === "oauth_tokens") return { doc: vi.fn(() => tokenRef) };
    return { doc: vi.fn() };
  });
  return { clientRef, codeRef, tokenRef };
}

describe("oauthRouter", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    configureCollections();
    mocks.clientSet.mockResolvedValue(undefined);
    mocks.codeDelete.mockResolvedValue(undefined);
    mocks.codeCreate.mockResolvedValue(undefined);
    mocks.requireAppCheck.mockResolvedValue(undefined);
    mocks.requireUidFromAuthHeader.mockResolvedValue("user-1");
    mocks.consumePerMinuteFeature.mockResolvedValue(undefined);
    mocks.tokenSet.mockResolvedValue(undefined);
    vi.resetModules();
    vi.spyOn(firestoreModule.FieldValue, "serverTimestamp").mockReturnValue("server-timestamp" as never);
    vi.spyOn(firestoreModule.Timestamp, "fromDate").mockReturnValue({
      toDate: () => new Date(),
    } as never);
    vi.spyOn(firestoreModule.Timestamp, "fromMillis").mockImplementation(((ms: number) => ({ millis: ms })) as never);
    ({ oauthRouter } = await import("@functions/mpc/routes/oauth.routes"));
    rateLimits = await import("@functions/mpc/rateLimits");
  });

  it("puts a rate limiter in front of every OAuth route", () => {
    expect(routeStack("/register").map((l) => l.handle)[0]).toBe(rateLimits.registerRateLimit);
    expect(routeStack("/authorize").map((l) => l.handle)[0]).toBe(rateLimits.authorizeRateLimit);
    expect(routeStack("/authorize/approve").map((l) => l.handle)[0]).toBe(rateLimits.approveRateLimit);
    expect(routeStack("/token").map((l) => l.handle)[0]).toBe(rateLimits.tokenRateLimit);
    for (const path of ["/register", "/authorize", "/authorize/approve", "/token"]) {
      expect(routeStack(path)).toHaveLength(2);
    }
  });

  describe("dynamic client registration", () => {
    it("rejects missing, empty, malformed or unsafe redirect URI arrays", async () => {
      const handler = postHandler("/register");
      for (const redirect_uris of [
        undefined,
        [],
        ["not a URL"],
        ["javascript:alert(1)"],
        ["http://client.example/callback"],
        ["https://user:pass@client.example/callback"],
        ["https://client.example/callback#frag"],
        Array.from({ length: 11 }, (_, i) => `https://client.example/cb${i}`),
      ]) {
        const res = makeResponse();
        await handler({ body: { redirect_uris } }, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
          error: "invalid_redirect_uri",
          error_description: expect.stringContaining("redirect_uris deve essere un array di URL validi"),
        });
      }
      expect(mocks.collection).not.toHaveBeenCalled();
    });

    it("accepts http only on loopback for desktop clients", async () => {
      const res = makeResponse();
      await postHandler("/register")({
        body: { redirect_uris: ["http://127.0.0.1:33418/callback", "http://localhost:8080/cb"] },
      }, res);
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it("stores a new client and returns OAuth registration details", async () => {
      const res = makeResponse();

      await postHandler("/register")({
        body: { redirect_uris: ["https://client.example/callback"], client_name: "Claude Desktop" },
      }, res);

      expect(mocks.collection).toHaveBeenCalledWith("oauth_clients");
      expect(mocks.clientSet).toHaveBeenCalledWith(expect.objectContaining({
        client_secret: expect.stringMatching(/^[a-f0-9]{64}$/),
        redirect_uris: ["https://client.example/callback"],
        client_name: "claude_desktop",
        createdAt: "server-timestamp",
      }));
      const [status, result] = res.status.mock.calls[0];
      expect(status).toBe(201);
      expect(result).toBeUndefined();
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        client_id: expect.stringMatching(/^client_[a-f0-9]{32}$/),
        client_secret: expect.stringMatching(/^[a-f0-9]{64}$/),
        grant_types: ["authorization_code"],
        response_types: ["code"],
      }));
    });

    it("returns a server error when client persistence fails", async () => {
      mocks.clientSet.mockRejectedValueOnce(new Error("write failed"));
      const res = makeResponse();
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

      await postHandler("/register")({ body: { redirect_uris: ["https://client.example/callback"] } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: "server_error" });
      expect(consoleError).toHaveBeenCalledOnce();
    });
  });

  describe("authorization endpoint", () => {
    const validQuery = {
      response_type: "code",
      client_id: "client-1",
      redirect_uri: "https://client.example/callback",
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
    };

    it.each([
      [{ ...validQuery, response_type: "token" }, "Unsupported response_type"],
      [{ ...validQuery, client_id: undefined }, "Parametri client_id"],
      [{ ...validQuery, code_challenge: undefined }, "Parametro code_challenge"],
      [{ ...validQuery, code_challenge_method: "plain" }, "code_challenge_method"],
      [{ ...validQuery, code_challenge: "bad" }, "code_challenge non valido"],
      [{ ...validQuery, state: "x".repeat(2049) }, "Parametro state non valido"],
    ])("rejects invalid authorization parameters with a descriptive response", async (query, message) => {
      const res = makeResponse();

      await getHandler("/authorize")({ query }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith(expect.stringContaining(message));
      expect(mocks.clientGet).not.toHaveBeenCalled();
    });

    it("rejects unknown clients and unregistered redirect URIs", async () => {
      const invalidClient = makeResponse();
      mocks.clientGet.mockResolvedValueOnce({ exists: false });
      await getHandler("/authorize")({ query: validQuery }, invalidClient);
      expect(invalidClient.send).toHaveBeenCalledWith("client_id non valido o non registrato.");

      const wrongRedirect = makeResponse();
      mocks.clientGet.mockResolvedValueOnce({
        exists: true,
        data: () => ({ redirect_uris: ["https://other.example/callback"] }),
      });
      await getHandler("/authorize")({ query: validQuery }, wrongRedirect);
      expect(wrongRedirect.send).toHaveBeenCalledWith("redirect_uri non autorizzato per questo client.");
    });

    it("redirects registered clients to login with PKCE and optional state", async () => {
      const res = makeResponse();
      mocks.clientGet.mockResolvedValue({
        exists: true,
        data: () => ({ redirect_uris: [validQuery.redirect_uri] }),
      });

      await getHandler("/authorize")({ query: { ...validQuery, state: "state value" } }, res);

      expect(res.redirect).toHaveBeenCalledWith(302, expect.stringContaining("https://jurio.it/oauth-login?"));
      const location = new URL(res.redirect.mock.calls[0][1]);
      expect(location.searchParams.get("client_id")).toBe("client-1");
      expect(location.searchParams.get("redirect_uri")).toBe(validQuery.redirect_uri);
      expect(location.searchParams.get("code_challenge")).toBe(validQuery.code_challenge);
      expect(location.searchParams.get("code_challenge_method")).toBe("S256");
      expect(location.searchParams.get("state")).toBe("state value");
    });

    it("returns an internal error if client lookup fails", async () => {
      const res = makeResponse();
      mocks.clientGet.mockRejectedValueOnce(new Error("read failed"));
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

      await getHandler("/authorize")({ query: validQuery }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith("Internal server error");
      expect(consoleError).toHaveBeenCalledOnce();
    });
  });

  describe("authorization approval", () => {
    const validBody = {
      client_id: "client-1",
      redirect_uri: "https://client.example/callback",
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
      resource: "https://jurio.it/mcp",
      state: "st",
    };
    const headers = { authorization: "Bearer id-token", "x-firebase-appcheck": "app-check" };

    it("rejects invalid parameters before authenticating", async () => {
      const res = makeResponse();
      await postHandler("/authorize/approve")({ body: { ...validBody, code_challenge: "bad" }, headers }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "invalid_request" }));
      expect(mocks.codeCreate).not.toHaveBeenCalled();
    });

    it("requires App Check and a valid Firebase ID token", async () => {
      const noAppCheck = makeResponse();
      mocks.requireAppCheck.mockRejectedValueOnce(new Error("Missing App Check token"));
      await postHandler("/authorize/approve")({ body: validBody, headers }, noAppCheck);
      expect(noAppCheck.status).toHaveBeenCalledWith(401);

      const noUser = makeResponse();
      mocks.requireUidFromAuthHeader.mockRejectedValueOnce(new Error("Invalid ID token"));
      await postHandler("/authorize/approve")({ body: validBody, headers }, noUser);
      expect(noUser.status).toHaveBeenCalledWith(401);
      expect(mocks.codeCreate).not.toHaveBeenCalled();
    });

    it("limits approvals per user across instances and answers 429 with Retry-After", async () => {
      const res = makeResponse();
      mocks.consumePerMinuteFeature.mockRejectedValueOnce(Object.assign(new Error("rate_limited"), { code: "rate_limited" }));
      await postHandler("/authorize/approve")({ body: validBody, headers }, res);

      expect(mocks.consumePerMinuteFeature).toHaveBeenCalledWith("user-1", "mcp_authorize", 10);
      expect(res.set).toHaveBeenCalledWith("Retry-After", "60");
      expect(res.status).toHaveBeenCalledWith(429);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "rate_limited" }));
      expect(mocks.codeCreate).not.toHaveBeenCalled();
    });

    it("fails closed when the per-user limit cannot be checked", async () => {
      const res = makeResponse();
      mocks.consumePerMinuteFeature.mockRejectedValueOnce(new Error("firestore unavailable"));
      await postHandler("/authorize/approve")({ body: validBody, headers }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(mocks.codeCreate).not.toHaveBeenCalled();
    });

    it("checks the per-user limit only after authentication", async () => {
      mocks.requireUidFromAuthHeader.mockRejectedValueOnce(new Error("Invalid ID token"));
      await postHandler("/authorize/approve")({ body: validBody, headers }, makeResponse());
      expect(mocks.consumePerMinuteFeature).not.toHaveBeenCalled();
    });

    it("never issues a code for an unregistered redirect_uri", async () => {
      const res = makeResponse();
      mocks.clientGet.mockResolvedValueOnce({
        exists: true,
        data: () => ({ redirect_uris: ["https://other.example/callback"] }),
      });
      await postHandler("/authorize/approve")({ body: validBody, headers }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        error_description: "redirect_uri non autorizzato per questo client.",
      }));
      expect(mocks.codeCreate).not.toHaveBeenCalled();
    });

    it("issues a server-side code bound to the user with a 10-minute expiry and returns the redirect", async () => {
      const res = makeResponse();
      mocks.clientGet.mockResolvedValueOnce({
        exists: true,
        data: () => ({ redirect_uris: [validBody.redirect_uri] }),
      });
      const before = Date.now();

      await postHandler("/authorize/approve")({ body: validBody, headers }, res);

      expect(mocks.codeCreate).toHaveBeenCalledWith(expect.objectContaining({
        user: "user-1",
        client_id: "client-1",
        redirect_uri: validBody.redirect_uri,
        code_challenge: validBody.code_challenge,
        code_challenge_method: "S256",
        resource: "https://jurio.it/mcp",
      }));
      const { expiresAt } = mocks.codeCreate.mock.calls[0][0] as { expiresAt: { millis: number } };
      expect(expiresAt.millis - before).toBeGreaterThanOrEqual(10 * 60 * 1000);
      expect(expiresAt.millis - before).toBeLessThan(10 * 60 * 1000 + 5_000);

      expect(res.status).toHaveBeenCalledWith(200);
      const { redirect_url } = res.json.mock.calls[0][0] as { redirect_url: string };
      const target = new URL(redirect_url);
      expect(target.origin + target.pathname).toBe(validBody.redirect_uri);
      expect(target.searchParams.get("code")).toMatch(/^[a-f0-9]{64}$/);
      expect(target.searchParams.get("state")).toBe("st");
    });
  });

  describe("token exchange", () => {
    const VERIFIER = "v".repeat(43);
    const validCodeData = (overrides: Record<string, unknown> = {}) => ({
      user: "user-1",
      client_id: "client-1",
      redirect_uri: "https://client.example/callback",
      expiresAt: futureExpiration(),
      code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
      ...overrides,
    });

    it("rejects unsupported grant types or missing authorization codes", async () => {
      const res = makeResponse();

      await postHandler("/token")({ body: { grant_type: "client_credentials" } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "unsupported_grant_type" }));
      expect(mocks.codeGet).not.toHaveBeenCalled();
    });

    it("rejects nonexistent codes, invalid records, and client mismatches", async () => {
      const missing = makeResponse();
      mocks.codeGet.mockResolvedValueOnce({ exists: false });
      await postHandler("/token")({ body: { grant_type: "authorization_code", code: "missing", client_id: "client-1" } }, missing);
      expect(missing.status).toHaveBeenCalledWith(401);
      expect(missing.json).toHaveBeenCalledWith(expect.objectContaining({ error: "invalid_grant" }));

      const emptyData = makeResponse();
      mocks.codeGet.mockResolvedValueOnce({ exists: true, data: () => undefined });
      await postHandler("/token")({ body: { grant_type: "authorization_code", code: "empty", client_id: "client-1" } }, emptyData);
      expect(emptyData.json).toHaveBeenCalledWith(expect.objectContaining({ error_description: "Dati del codice non validi" }));

      const mismatch = makeResponse();
      mocks.codeGet.mockResolvedValueOnce({ exists: true, data: () => validCodeData() });
      await postHandler("/token")({ body: { grant_type: "authorization_code", code: "code", client_id: "wrong" } }, mismatch);
      expect(mismatch.json).toHaveBeenCalledWith(expect.objectContaining({ error_description: "client_id non corrisponde al codice" }));
    });

    it("rejects malformed or expired code expirations and deletes expired codes", async () => {
      const malformed = makeResponse();
      mocks.codeGet.mockResolvedValueOnce({ exists: true, data: () => validCodeData({ expiresAt: {} }) });
      await postHandler("/token")({ body: { grant_type: "authorization_code", code: "bad-date", client_id: "client-1" } }, malformed);
      expect(malformed.json).toHaveBeenCalledWith(expect.objectContaining({ error_description: "Scadenza del codice non valida" }));

      const expired = makeResponse();
      mocks.codeGet.mockResolvedValueOnce({ exists: true, data: () => validCodeData({ expiresAt: expiredExpiration() }) });
      await postHandler("/token")({ body: { grant_type: "authorization_code", code: "expired", client_id: "client-1" } }, expired);
      expect(mocks.codeDelete).toHaveBeenCalledOnce();
      expect(expired.json).toHaveBeenCalledWith(expect.objectContaining({ error_description: "Codice di autorizzazione scaduto" }));
    });

    it("requires and verifies the PKCE code verifier after consuming the code", async () => {
      const missingVerifier = makeResponse();
      mocks.codeGet.mockResolvedValueOnce({ exists: true, data: () => validCodeData() });
      await postHandler("/token")({ body: { grant_type: "authorization_code", code: "one", client_id: "client-1" } }, missingVerifier);
      expect(mocks.codeDelete).toHaveBeenCalledWith({ exists: true });
      expect(missingVerifier.status).toHaveBeenCalledWith(400);
      expect(missingVerifier.json).toHaveBeenCalledWith(expect.objectContaining({ error_description: "code_verifier mancante" }));

      const badVerifier = makeResponse();
      mocks.codeGet.mockResolvedValueOnce({ exists: true, data: () => validCodeData() });
      await postHandler("/token")({
        body: { grant_type: "authorization_code", code: "two", client_id: "client-1", code_verifier: "w".repeat(43) },
      }, badVerifier);
      expect(badVerifier.json).toHaveBeenCalledWith(expect.objectContaining({ error_description: "Verifica PKCE fallita" }));
    });

    it("deletes a valid code and persists a 30-day access token after successful PKCE", async () => {
      const res = makeResponse();
      mocks.codeGet.mockResolvedValue({ exists: true, data: () => validCodeData() });
      mocks.clientGet.mockResolvedValueOnce({ exists: true, data: () => ({ client_name: "claude" }) });

      await postHandler("/token")({
        body: { grant_type: "authorization_code", code: "valid-code", client_id: "client-1", code_verifier: VERIFIER },
      }, res);

      expect(mocks.codeDelete).toHaveBeenCalledWith({ exists: true });
      expect(mocks.tokenSet).toHaveBeenCalledWith(expect.objectContaining({
        user: "user-1",
        createdAt: "server-timestamp",
        expiresAt: expect.objectContaining({ toDate: expect.any(Function) }),
        client_id: "client-1",
        client_name: "claude",
      }));
      const token = res.json.mock.calls[0][0];
      expect(res.status).toHaveBeenCalledWith(200);
      expect(token).toMatchObject({ token_type: "Bearer", expires_in: 30 * 24 * 60 * 60, scope: "mcp" });
      expect(token.access_token).toMatch(/^[a-f0-9]{64}$/);
      // Dopo il salvataggio del token, prima della risposta: registra il primo collegamento
      expect(mocks.recordFirstMcpConnection).toHaveBeenCalledWith("user-1", "claude");
      expect(mocks.recordFirstMcpConnection.mock.invocationCallOrder[0])
        .toBeGreaterThan(mocks.tokenSet.mock.invocationCallOrder[0]);
    });

    it("rejects codes without PKCE, reused codes and redirect_uri mismatches, and reports persistence errors", async () => {
      const legacy = makeResponse();
      mocks.codeGet.mockResolvedValueOnce({
        exists: true,
        data: () => validCodeData({ code_challenge: undefined }),
      });
      await postHandler("/token")({
        body: { grant_type: "authorization_code", code: "legacy", client_id: "client-1" },
      }, legacy);
      expect(legacy.status).toHaveBeenCalledWith(400);
      expect(legacy.json).toHaveBeenCalledWith(expect.objectContaining({ error_description: "Codice di autorizzazione senza PKCE" }));

      const reused = makeResponse();
      mocks.codeGet.mockResolvedValueOnce({ exists: true, data: () => validCodeData() });
      mocks.codeDelete.mockRejectedValueOnce(Object.assign(new Error("not found"), { code: 5 }));
      await postHandler("/token")({
        body: { grant_type: "authorization_code", code: "reused", client_id: "client-1", code_verifier: VERIFIER },
      }, reused);
      expect(reused.status).toHaveBeenCalledWith(401);
      expect(reused.json).toHaveBeenCalledWith(expect.objectContaining({ error: "invalid_grant" }));

      const wrongRedirect = makeResponse();
      mocks.codeGet.mockResolvedValueOnce({ exists: true, data: () => validCodeData() });
      await postHandler("/token")({
        body: {
          grant_type: "authorization_code", code: "redir", client_id: "client-1",
          code_verifier: VERIFIER, redirect_uri: "https://evil.example/callback",
        },
      }, wrongRedirect);
      expect(wrongRedirect.json).toHaveBeenCalledWith(expect.objectContaining({ error_description: "redirect_uri non corrisponde al codice" }));
      expect(mocks.tokenSet).not.toHaveBeenCalled();

      const failure = makeResponse();
      mocks.codeGet.mockResolvedValueOnce({ exists: true, data: () => validCodeData() });
      mocks.tokenSet.mockRejectedValueOnce(new Error("write failed"));
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      await postHandler("/token")({
        body: { grant_type: "authorization_code", code: "failure", client_id: "client-1", code_verifier: VERIFIER },
      }, failure);
      expect(failure.status).toHaveBeenCalledWith(500);
      expect(failure.json).toHaveBeenCalledWith({ error: "server_error" });
      expect(consoleError).toHaveBeenCalledOnce();
      // Se il token non viene salvato non si registra nessun collegamento
      expect(mocks.recordFirstMcpConnection).not.toHaveBeenCalled();
    });
  });
});
