import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(() => ({})),
  verifyPlanAndLimits: vi.fn(),
}));
vi.mock("@functions/_deps", () => ({ getDb: mocks.getDb }));
vi.mock("@functions/mpc/helpers", () => ({ verifyPlanAndLimits: mocks.verifyPlanAndLimits }));

import { registerTestoNorma } from "@functions/mpc/tools/testoNorma";
import { svuotaCacheNormattiva } from "@functions/mpc/normattiva";

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

function setup() {
  let handler: (args: Record<string, unknown>) => Promise<ToolResult> = async () => ({ content: [] });
  const server = {
    registerTool: vi.fn((_name: string, _config: unknown, cb: typeof handler) => { handler = cb; }),
  };
  registerTestoNorma(server as never, "Bearer t");
  return { server, call: (args: Record<string, unknown>) => handler(args) };
}

const ART_HTML = '<h2 class="article-num-akn">Art. 2051.</h2><div>(Danno cagionato da cosa in custodia).</div><div>Ciascuno &egrave; responsabile.</div>';
const atto = {
  titolo: "REGIO DECRETO 16 marzo 1942, n. 262",
  sottoTitolo: "Approvazione del testo del Codice civile.",
  articoloHtml: ART_HTML,
  articoloDataInizioVigenza: "19420421",
  articoloDataFineVigenza: "99999999",
};

describe("testoNorma", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    svuotaCacheNormattiva();
    mocks.verifyPlanAndLimits.mockResolvedValue({ ok: true, isError: false, text: "ok" });
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: { atto } }) });
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-28T10:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const urnChiesta = () => JSON.parse(fetchMock.mock.calls[0][1].body).urn as string;

  it("is registered as a read-only tool that points away from case-law search", () => {
    const { server } = setup();
    const [name, config] = server.registerTool.mock.calls[0] as unknown as [string, { description: string; annotations: unknown }];
    expect(name).toBe("testoNorma");
    expect(config.description).toContain("'ricercaNormativa' trova le SENTENZE");
    expect(config.annotations).toMatchObject({ readOnlyHint: true });
  });

  it("returns today's text with source, in-force period, link and caveats", async () => {
    const { call } = setup();

    const result = await call({ riferimento: "art. 2051 c.c., comma 1" });

    expect(urnChiesta()).toBe("urn:nir:stato:regio.decreto:1942-03-16;262:2~art2051!vig=2026-12-28");
    const text = result.content[0].text;
    expect(result.isError).toBeUndefined();
    expect(text).toContain("FONTE: Normattiva (Istituto Poligrafico e Zecca dello Stato) — REGIO DECRETO 16 marzo 1942, n. 262");
    expect(text).toContain("VIGENZA: testo vigente al 28/12/2026 (questa formulazione è in vigore dal 21/04/1942)");
    expect(text).toContain("URL: https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1942-03-16;262:2~art2051!vig=2026-12-28");
    expect(text).toContain("il riferimento indica comma 1; il testo riporta l'intero articolo");
    expect(text).toContain("fa fede la Gazzetta Ufficiale");
    expect(text).toContain("TESTO:\nArt. 2051.\n(Danno cagionato da cosa in custodia).\nCiascuno è responsabile.");
  });

  it("reads the text in force at a past date", async () => {
    const { call } = setup();
    await call({ riferimento: "art. 3 l. 241/1990", dataVigenza: "2004-06-30" });
    expect(urnChiesta()).toBe("urn:nir:stato:legge:1990;241~art3!vig=2004-06-30");
  });

  it("asks for the original version instead of a date", async () => {
    const { call } = setup();
    const result = await call({ riferimento: "art. 3 l. 241/1990", dataVigenza: "2004-06-30", versioneOriginale: true });
    expect(urnChiesta()).toBe("urn:nir:stato:legge:1990;241~art3@originale");
    expect(result.content[0].text).toContain("VERSIONE: testo originale");
  });

  it("passes plan denials through without calling Normattiva", async () => {
    mocks.verifyPlanAndLimits.mockResolvedValueOnce({ ok: false, isError: false, text: "PIANO JURIO NON ATTIVO" });
    const { call } = setup();

    const result = await call({ riferimento: "art. 2051 c.c." });

    expect(result).toEqual({ content: [{ type: "text", text: "PIANO JURIO NON ATTIVO" }], isError: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [{ riferimento: "art. 2051 c.c.", dataVigenza: "2026-02-30" }, "Data di vigenza non valida"],
    [{ riferimento: "art. 6 reg. UE 2016/679" }, "solo la normativa italiana"],
  ])("rejects invalid input before calling Normattiva", async (args, messaggio) => {
    const { call } = setup();
    const result = await call(args);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(messaggio);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says when the article does not exist, without flagging a tool error", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
    const { call } = setup();
    const result = await call({ riferimento: "art. 3000 c.c." });
    expect(result.isError).toBe(false);
    expect(result.content[0].text).toContain("Normattiva non ha trovato art. 3000 c.c.");
  });

  it("gives the public link when Normattiva is down", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    const { call } = setup();
    const result = await call({ riferimento: "art. 2051 c.c." });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Normattiva non risponde");
    expect(result.content[0].text).toContain("https://www.normattiva.it/uri-res/N2Ls?");
  });
});
