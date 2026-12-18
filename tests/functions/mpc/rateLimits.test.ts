import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const functionRequire = createRequire(resolve(process.cwd(), "functions/src/mpc/rateLimits.ts"));
const express = functionRequire("express") as typeof import("express");

let rateLimits: typeof import("@functions/mpc/rateLimits");
let server: Server | undefined;
let baseUrl = "";

// Server Express vero: i limitatori sono middleware e vanno provati con richieste HTTP reali.
async function start() {
  const app = express();
  app.use(express.json());
  const ok = (_req: unknown, res: { json: (body: unknown) => void }) => res.json({ ok: true });
  app.post("/register", rateLimits.registerRateLimit, ok);
  app.get("/authorize", rateLimits.authorizeRateLimit, ok);
  app.post("/approve", rateLimits.approveRateLimit, ok);
  app.post("/token", rateLimits.tokenRateLimit, ok);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function hit(times: number, request: () => Promise<Response>): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < times; i++) statuses.push((await request()).status);
  return statuses;
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${baseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("MCP OAuth rate limits", () => {
  beforeEach(async () => {
    vi.resetModules();
    rateLimits = await import("@functions/mpc/rateLimits");
    await start();
  });

  afterEach(async () => {
    if (server) await new Promise<void>((done) => server!.close(() => done()));
    server = undefined;
  });

  it("limits approvals per login session, whatever X-Forwarded-For says", async () => {
    const { approve } = rateLimits.RATE_LIMITS;
    const statuses = await hit(approve + 1, () =>
      post("/approve", {}, { authorization: "Bearer session-a", "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 250)}` })
    );
    expect(statuses.slice(0, approve).every((s) => s === 200)).toBe(true);
    expect(statuses.at(-1)).toBe(429);

    const blocked = await post("/approve", {}, { authorization: "Bearer session-a" });
    expect(await blocked.json()).toEqual(expect.objectContaining({ error: "rate_limited" }));
    expect(blocked.headers.get("retry-after")).toBeTruthy();

    // Un'altra sessione ha il suo contatore.
    expect((await post("/approve", {}, { authorization: "Bearer session-b" })).status).toBe(200);
  });

  it("limits authorization and token requests per OAuth client", async () => {
    const { authorize, token } = rateLimits.RATE_LIMITS;
    const authorizeStatuses = await hit(authorize + 1, () => fetch(`${baseUrl}/authorize?client_id=client_a`));
    expect(authorizeStatuses.at(-2)).toBe(200);
    expect(authorizeStatuses.at(-1)).toBe(429);
    expect((await fetch(`${baseUrl}/authorize?client_id=client_b`)).status).toBe(200);

    const tokenStatuses = await hit(token + 1, () => post("/token", { client_id: "client_a" }));
    expect(tokenStatuses.at(-2)).toBe(200);
    expect(tokenStatuses.at(-1)).toBe(429);
    expect((await post("/token", { client_id: "client_b" })).status).toBe(200);
  });

  it("caps client registrations overall", async () => {
    const { register } = rateLimits.RATE_LIMITS;
    const statuses = await hit(register + 1, () => post("/register", { redirect_uris: ["https://claude.ai/cb"] }));
    expect(statuses.at(-2)).toBe(200);
    expect(statuses.at(-1)).toBe(429);
  });
});
