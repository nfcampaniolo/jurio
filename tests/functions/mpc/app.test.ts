import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  metadataRouter: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  oauthRouter: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  mcpRouter: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
}));

vi.mock("@functions/mpc/config/cors", () => ({ corsOptions: { credentials: true } }));
vi.mock("@functions/mpc/routes/metadata.routes", () => ({ metadataRouter: mocks.metadataRouter }));
vi.mock("@functions/mpc/routes/oauth.routes", () => ({ oauthRouter: mocks.oauthRouter }));
vi.mock("@functions/mpc/routes/mcp.routes", () => ({ mcpRouter: mocks.mcpRouter }));

import { app, isBrowserNavigation, MCP_GUIDE_URL } from "@functions/mpc/app";

describe("MPC Express app", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("constructs an Express app and installs the hardening and route middleware", () => {
    const stack = app.router.stack.map((layer: { handle: unknown }) => layer.handle);

    expect(typeof app).toBe("function");
    expect(stack.length).toBeGreaterThanOrEqual(7);
    expect(stack[0]).toEqual(expect.any(Function));
    expect(stack[1]).toEqual(expect.any(Function));
    expect(stack[2]).toEqual(expect.any(Function));
    expect(stack).toContain(mocks.metadataRouter);
    expect(stack).toContain(mocks.oauthRouter);
    expect(stack).toContain(mocks.mcpRouter);
  });

  it("normalizes the /mcp prefix and calls next for downstream route matching", () => {
    // Helmet, JSON, URL-encoded parsing and CORS are registered before normalization.
    const normalize = app.router.stack[4].handle;
    const next = vi.fn();
    const slashRoute = { url: "/mcp/tools?x=1" };
    const rootRoute = { url: "/mcp" };

    (normalize as (req: typeof slashRoute, res: unknown, next: () => void) => void)(slashRoute, {}, next);
    (normalize as (req: typeof rootRoute, res: unknown, next: () => void) => void)(rootRoute, {}, next);

    expect(slashRoute.url).toBe("/tools?x=1");
    expect(rootRoute.url).toBe("/");
    expect(next).toHaveBeenCalledTimes(2);
  });

  it("returns the JSON 404 response from the final fallback", () => {
    const fallback = app.router.stack.map((layer: { handle: unknown }) => layer.handle)
      .find((middleware: unknown) => typeof middleware === "function" && (middleware as { length: number }).length === 2);
    const res: { status: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn> } = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };

    (fallback as (req: unknown, response: { status: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn> }) => void)({}, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: "not_found", message: "Endpoint non trovato." });
  });

  describe("rimando alla guida per chi apre l'indirizzo nel browser", () => {
    const browserAccept = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
    const redirectMiddleware = () => app.router.stack[5].handle as unknown as (
      req: unknown,
      res: { redirect: ReturnType<typeof vi.fn> },
      next: () => void,
    ) => void;

    it("riconosce la navigazione del browser sulla radice", () => {
      // Act + Assert
      expect(isBrowserNavigation({ method: "GET", path: "/", headers: { accept: browserAccept } })).toBe(true);
    });

    it.each([
      ["un POST JSON-RPC", { method: "POST", path: "/", headers: { accept: browserAccept } }],
      ["il GET dello stream SSE", { method: "GET", path: "/", headers: { accept: "text/event-stream" } }],
      ["un client che accetta sia HTML sia SSE", { method: "GET", path: "/", headers: { accept: `text/event-stream, ${browserAccept}` } }],
      ["una richiesta autenticata", { method: "GET", path: "/", headers: { accept: browserAccept, authorization: "Bearer x" } }],
      ["un'altra rotta", { method: "GET", path: "/authorize", headers: { accept: browserAccept } }],
      ["una richiesta senza Accept", { method: "GET", path: "/", headers: {} }],
    ])("non interviene per %s", (_label, req) => {
      // Act + Assert
      expect(isBrowserNavigation(req as never)).toBe(false);
    });

    it("reindirizza il browser alla guida al collegamento", () => {
      // Arrange
      const res = { redirect: vi.fn() };
      const next = vi.fn();

      // Act
      redirectMiddleware()({ method: "GET", path: "/", headers: { accept: browserAccept } }, res, next);

      // Assert
      expect(res.redirect).toHaveBeenCalledWith(302, `${MCP_GUIDE_URL}?utm_source=mcp_endpoint&utm_medium=redirect`);
      expect(next).not.toHaveBeenCalled();
    });

    it("lascia passare le richieste dei client MCP", () => {
      // Arrange
      const res = { redirect: vi.fn() };
      const next = vi.fn();

      // Act
      redirectMiddleware()({ method: "POST", path: "/", headers: { accept: "application/json, text/event-stream" } }, res, next);

      // Assert
      expect(res.redirect).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledOnce();
    });
  });
});
