import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { schedaPianoHtml } from "@functions/mpc/ui/schedaPiano";
import { MCP_MANAGE_PLAN_URL, MCP_PLAN_REQUIRED_URL } from "@functions/mpc/pianoRichiesto";

// jsdom è già fra le dipendenze di sviluppo ma senza tipi: basta la forma usata qui.
type JsdomWindow = Window & typeof globalThis;
const { JSDOM } = createRequire(resolve(process.cwd(), "package.json"))("jsdom") as {
  JSDOM: new (html: string, options: { runScripts: "dangerously"; beforeParse: (window: JsdomWindow) => void }) => { window: JsdomWindow };
};

type RpcMessage = { jsonrpc: string; id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };

/**
 * Carica la scheda come farebbe l'host MCP Apps: window.parent è l'host, che riceve i postMessage
 * e risponde con eventi "message" provenienti da sé.
 */
function mountCard() {
  const sent: RpcMessage[] = [];
  const host = { postMessage: vi.fn((message: RpcMessage) => sent.push(message)) };
  const opened: string[] = [];
  const dom = new JSDOM(schedaPianoHtml(), {
    runScripts: "dangerously",
    beforeParse(window: JsdomWindow) {
      Object.defineProperty(window, "parent", { value: host });
      window.open = ((url: string) => { opened.push(url); return null; }) as typeof window.open;
    },
  });
  const { window } = dom;
  const fromHost = (data: RpcMessage) => {
    const event = new window.Event("message");
    Object.defineProperty(event, "data", { value: data });
    Object.defineProperty(event, "source", { value: host });
    window.dispatchEvent(event);
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const text = (id: string) => window.document.getElementById(id)?.textContent;
  return { window, document: window.document, sent, fromHost, flush, text, opened };
}

async function connected(hostContext: Record<string, unknown> = {}) {
  const card = mountCard();
  const init = card.sent.find((m) => m.method === "ui/initialize");
  card.fromHost({ jsonrpc: "2.0", id: init?.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "host", version: "1" }, hostCapabilities: {}, hostContext } });
  await card.flush();
  return card;
}

describe("scheda piani (MCP Apps)", () => {
  it("opens the handshake with ui/initialize and confirms with ui/notifications/initialized", async () => {
    const card = mountCard();

    expect(card.sent[0]).toMatchObject({
      jsonrpc: "2.0",
      method: "ui/initialize",
      params: { protocolVersion: "2026-01-26", appInfo: { name: "jurio-piani" }, appCapabilities: {} },
    });

    card.fromHost({ jsonrpc: "2.0", id: card.sent[0].id, result: { hostContext: { theme: "dark" } } });
    await card.flush();

    expect(card.sent.map((m) => m.method)).toContain("ui/notifications/initialized");
    expect(card.document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("shows the no-plan state by default with the pricing link", () => {
    const card = mountCard();

    expect(card.text("pill")).toBe("Nessun piano attivo");
    expect(card.document.getElementById("cta")?.getAttribute("href")).toBe(MCP_PLAN_REQUIRED_URL);
    expect(card.document.getElementById("secondario")?.hidden).toBe(true);
  });

  it("switches to the active state from the tool result", async () => {
    const card = await connected();

    card.fromHost({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { content: [], structuredContent: { stato: "attivo", piano: "Business", urlPrezzi: MCP_PLAN_REQUIRED_URL, urlGestione: MCP_MANAGE_PLAN_URL } },
    });

    expect(card.document.getElementById("card")?.getAttribute("data-stato")).toBe("attivo");
    expect(card.text("titolo")).toBe("Il tuo piano Business è attivo");
    expect(card.text("cta-testo")).toBe("Gestisci il piano");
    expect(card.document.getElementById("cta")?.getAttribute("href")).toBe(MCP_MANAGE_PLAN_URL);
    expect(card.document.getElementById("secondario")?.hidden).toBe(false);
  });

  it("renders plan names as text and ignores links outside jurio.it", async () => {
    const card = await connected();

    card.fromHost({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { structuredContent: { stato: "attivo", piano: "<img src=x onerror=alert(1)>", urlGestione: "https://evil.example/" } },
    });

    expect(card.document.querySelector("img")).toBeNull();
    expect(card.document.getElementById("cta")?.getAttribute("href")).toBe(MCP_MANAGE_PLAN_URL);
  });

  it("ignores messages that do not come from the host", async () => {
    const card = await connected();
    const event = new card.window.Event("message");
    Object.defineProperty(event, "data", { value: { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { stato: "attivo", piano: "X" } } } });
    Object.defineProperty(event, "source", { value: {} });
    card.window.dispatchEvent(event);

    expect(card.text("pill")).toBe("Nessun piano attivo");
  });

  it("asks the host to open the link and falls back to window.open only if the host refuses", async () => {
    const card = await connected();

    card.document.getElementById("cta")?.dispatchEvent(new card.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    const openLink = card.sent.find((m) => m.method === "ui/open-link");
    expect(openLink?.params).toEqual({ url: MCP_PLAN_REQUIRED_URL });
    expect(card.opened).toEqual([]);

    card.fromHost({ jsonrpc: "2.0", id: openLink?.id, result: { isError: true } });
    await card.flush();
    expect(card.opened).toEqual([MCP_PLAN_REQUIRED_URL]);
  });

  it("answers host requests: ping and teardown succeed, unknown methods get method-not-found", async () => {
    const card = await connected();

    card.fromHost({ jsonrpc: "2.0", id: 90, method: "ui/resource-teardown", params: {} });
    card.fromHost({ jsonrpc: "2.0", id: 91, method: "ui/qualcosa" });

    expect(card.sent).toContainEqual({ jsonrpc: "2.0", id: 90, result: {} });
    expect(card.sent).toContainEqual(expect.objectContaining({ id: 91, error: expect.objectContaining({ code: -32601 }) }));
  });
});
