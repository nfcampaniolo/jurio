import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const mocks = vi.hoisted(() => {
  const tokenGet = vi.fn();
  const userGet = vi.fn();
  const collection = vi.fn((name: string) => ({
    doc: vi.fn(() => ({ get: name === "oauth_tokens" ? tokenGet : userGet })),
  }));
  return { tokenGet, userGet, collection, db: { collection } };
});

vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db }));
vi.mock("@functions/_utils", () => ({
  consumePerMinuteFeature: vi.fn(),
  consumeDailyFeature: vi.fn(),
}));

// Client MCP reale dal pacchetto delle functions: verifica ciò che vede l'host (tools/list, resources/read, tools/call).
const functionRequire = createRequire(resolve(process.cwd(), "functions/src/mpc/server.ts"));
const { Client } = functionRequire("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = functionRequire("@modelcontextprotocol/sdk/inMemory.js");
const { McpServer } = functionRequire("@modelcontextprotocol/sdk/server/mcp.js");

import { registerPianiJurio } from "@functions/mpc/tools/pianiJurio";
import { MCP_APP_MIME_TYPE, SCHEDA_PIANO_URI } from "@functions/mpc/ui/schedaPiano";
import { MCP_MANAGE_PLAN_URL, MCP_PLAN_REQUIRED_URL } from "@functions/mpc/pianoRichiesto";

const validToken = { exists: true, data: () => ({ user: "user-1", expiresAt: { toDate: () => new Date(Date.now() + 60_000) } }) };
const userWithPlan = (planId?: string) => ({ exists: true, data: () => (planId === undefined ? {} : { planId }) });

async function connect(authHeader = "Bearer token") {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  registerPianiJurio(server, authHeader);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "host", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

describe("pianiJurio", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tokenGet.mockResolvedValue(validToken);
    mocks.userGet.mockResolvedValue(userWithPlan("nessuno"));
  });

  it("links the tool to the plans card with both the current and the legacy MCP Apps keys", async () => {
    const client = await connect();

    const { tools } = await client.listTools();
    const tool = tools.find((t: { name: string }) => t.name === "pianiJurio");

    expect(tool._meta).toEqual({ ui: { resourceUri: SCHEDA_PIANO_URI }, "ui/resourceUri": SCHEDA_PIANO_URI });
    expect(tool.annotations).toMatchObject({ readOnlyHint: true });
    expect(tool.description).toContain("manca un piano attivo");
  });

  it("serves the card as an MCP App resource, self-contained and linking to pricing", async () => {
    const client = await connect();

    const { resources } = await client.listResources();
    expect(resources).toContainEqual(expect.objectContaining({ uri: SCHEDA_PIANO_URI, mimeType: MCP_APP_MIME_TYPE }));

    const { contents } = await client.readResource({ uri: SCHEDA_PIANO_URI });
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri: SCHEDA_PIANO_URI, mimeType: MCP_APP_MIME_TYPE, _meta: { ui: { prefersBorder: false } } });
    const html = contents[0].text as string;
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain(MCP_PLAN_REQUIRED_URL);
    // Nessuna risorsa esterna: la CSP predefinita dell'host la bloccherebbe.
    expect(html).not.toMatch(/<(script|link|img)[^>]+(src|href)=/);
    expect(html).not.toMatch(/@import|url\(/);
  });

  it("returns the no-plan state, with the pricing link for clients without the card", async () => {
    const client = await connect();

    const result = await client.callTool({ name: "pianiJurio", arguments: {} });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      stato: "nessun_piano",
      piano: null,
      urlPrezzi: MCP_PLAN_REQUIRED_URL,
      urlGestione: MCP_MANAGE_PLAN_URL,
    });
    expect(result.content[0].text).toContain(`[Scopri i piani Jurio](${MCP_PLAN_REQUIRED_URL})`);
    expect(result.content[0].text).toContain("Non ripetere la ricerca");
  });

  it.each([
    ["business_m", "Business"],
    ["personale", "Essential"],
    ["word", "Legal Integration"],
    ["prova", "Prova gratuita"],
  ])("shows plan %s as active with its commercial name", async (planId, nome) => {
    mocks.userGet.mockResolvedValue(userWithPlan(planId));
    const client = await connect();

    const result = await client.callTool({ name: "pianiJurio", arguments: {} });

    expect(result.structuredContent).toMatchObject({ stato: "attivo", piano: nome });
    expect(result.content[0].text).toContain(`il piano Jurio ${nome} attivo`);
  });

  it("treats a missing or unknown plan as no plan", async () => {
    mocks.userGet.mockResolvedValue(userWithPlan(undefined));
    const client = await connect();

    const result = await client.callTool({ name: "pianiJurio", arguments: {} });

    expect(result.structuredContent).toMatchObject({ stato: "nessun_piano", piano: null });
  });

  it("reports an expired connection as an error instead of a plan card", async () => {
    mocks.tokenGet.mockResolvedValue({ exists: true, data: () => ({ user: "user-1", expiresAt: { toDate: () => new Date(0) } }) });
    const client = await connect();

    const result = await client.callTool({ name: "pianiJurio", arguments: {} });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Ricollega il connettore");
    expect(mocks.userGet).not.toHaveBeenCalled();
  });
});
