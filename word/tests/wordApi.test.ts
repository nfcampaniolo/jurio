import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetchWithSecurity: vi.fn() }));
vi.mock("@word/firebase/functions", () => ({ fetchWithSecurity: mocks.fetchWithSecurity }));

import { officePlatform, postWordAgent, startWordAgentStream } from "@word/api/wordApi";

const g = globalThis as unknown as { Office: { context: Record<string, unknown> } };

/** Tracciamento d'uso lato server (word_usage): il pannello invia solo la piattaforma Office. */
describe("wordApi – piattaforma Office per il tracciamento d'uso", () => {
  beforeEach(() => {
    mocks.fetchWithSecurity.mockReset();
    mocks.fetchWithSecurity.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });

  it("aggiunge client alle chiamate JSON e agli stream quando Office la conosce", async () => {
    g.Office.context = { ...g.Office.context, diagnostics: { platform: "Mac" } };
    await postWordAgent({ action: "usage" });
    await startWordAgentStream({ action: "ask", domanda: "x" });
    expect(mocks.fetchWithSecurity.mock.calls.map((c) => c[1])).toEqual([
      { action: "usage", client: "Mac" },
      { action: "ask", domanda: "x", client: "Mac" },
    ]);
  });

  it("senza diagnostica di Office il corpo resta invariato (nessun client)", async () => {
    expect(officePlatform()).toBeUndefined();
    await postWordAgent({ action: "usage" });
    expect(mocks.fetchWithSecurity.mock.calls[0][1]).toStrictEqual({ action: "usage" });
  });

  it("Office non caricato: nessun errore", () => {
    const saved = g.Office;
    delete (globalThis as { Office?: unknown }).Office;
    try {
      expect(officePlatform()).toBeUndefined();
    } finally {
      g.Office = saved;
    }
  });
});
