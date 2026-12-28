import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NORMATTIVA_API,
  NORMATTIVA_SITO,
  articoloDaPagina,
  articoloNormattiva,
  dataNormattiva,
  dataPagina,
  decodificaEntita,
  divConClasse,
  eArticoloChiesto,
  linkNormattiva,
  normalizzaArticolo,
  oggiRoma,
  rimuoviTag,
  scegliAtto,
  svuotaCacheNormattiva,
  testoDaHtml,
  urnConVigenza,
  urnDaRiferimento,
} from "@functions/mpc/normattiva";

const HTML_ART = `<div class="bodyTesto">\n <h2 class="preamble-title-akn">IL PRESIDENTE DELLA REPUBBLICA</h2>\n` +
  ` <h2 class="article-num-akn" id="art_3">Art. 3</h2>\n <div class="article-heading-akn">(Motivazione)</div>\n` +
  ` <div class="art-comma-div-akn"><span class="comma-num-akn">1. </span><span>Ogni provvedimento &egrave; motivato.<br>Segue&nbsp;testo &#8220;citato&#8221;.</span></div></div>`;

/** Pagina pubblica www.normattiva.it/uri-res/N2Ls?<urn>, ridotta alla struttura reale (2026-12-28). */
const paginaPubblica = (corpo: string, vigenza = `<span id="artInizio"\n class="rosso">&nbsp;8-3-2005\n</span>`) =>
  `<html><head><title>LEGGE 7 agosto 1990, n. 241 - Normattiva</title></head><body>\n` +
  `<div id="titoloAtto" class="data_info"> <h2> LEGGE 7 agosto 1990, n. 241 </h2> </div>\n` +
  `<h3 style="font-size: 18px;">  Nuove norme in materia di procedimento\namministrativo.\n</h3>\n` +
  `<div class="vigore my-5"><span>Testo in vigore dal:</span> ${vigenza}</div>\n` +
  `${corpo}\n<div class="footer"><div>Fuori dal testo</div></div></body></html>`;
const PAGINA_ART = paginaPubblica(HTML_ART);
const PAGINA_ERRORE = "<html><head><title>Normattiva - Errore</title></head><body>Pagina non trovata</body></html>";

const okResponse = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data, success: true }) });
const statusResponse = (status: number) => ({ ok: false, status, json: async () => ({}), text: async () => "" });
const htmlResponse = (html: string) => ({ ok: true, status: 200, text: async () => html });

describe("urnDaRiferimento", () => {
  it.each([
    ["art. 2051 c.c.", "urn:nir:stato:regio.decreto:1942-03-16;262:2~art2051"],
    ["art. 12 preleggi", "urn:nir:stato:regio.decreto:1942-03-16;262:1~art12"],
    ["art. 52 c.p.", "urn:nir:stato:regio.decreto:1930-10-19;1398:1~art52"],
    ["art. 183 c.p.c.", "urn:nir:stato:regio.decreto:1940-10-28;1443:1~art183"],
    ["art. 405 c.p.p.", "urn:nir:stato:decreto.del.presidente.della.repubblica:1988-09-22;447~art405"],
    ["art. 118 disp. att. cod. proc. civ.", "urn:nir:stato:regio.decreto:1941-12-18;1368:1~art118"],
    ["art. 3 Cost.", "urn:nir:stato:costituzione:1947-12-27~art3"],
    ["art. 3 della Costituzione", "urn:nir:stato:costituzione:1947-12-27~art3"],
    ["art. 107 t.u.e.l.", "urn:nir:stato:decreto.legislativo:2000-08-18;267~art107"],
    ["art. 21 t.u.f.", "urn:nir:stato:decreto.legislativo:1998-02-24;58~art21"],
    ["art. 117 t.u.b.", "urn:nir:stato:decreto.legislativo:1993-09-01;385~art117"],
    ["art. 67 l. fall.", "urn:nir:stato:regio.decreto:1942-03-16;267~art67"],
    ["art. 3 l. 241/1990", "urn:nir:stato:legge:1990;241~art3"],
    ["art. 3 legge 7 agosto 1990, n. 241", "urn:nir:stato:legge:1990;241~art3"],
    ["art. 3 della legge n. 241 del 1990", "urn:nir:stato:legge:1990;241~art3"],
    ["art. 2 d.l. 180/2008", "urn:nir:stato:decreto.legge:2008;180~art2"],
    ["art. 2 decreto-legge 10 novembre 2008, n. 180", "urn:nir:stato:decreto.legge:2008;180~art2"],
    ["art. 1 d.lgs. 196/2003", "urn:nir:stato:decreto.legislativo:2003;196~art1"],
    ["art. 186 d.lgs. 285/1992", "urn:nir:stato:decreto.legislativo:1992;285~art186"],
    ["art. 3 d.p.r. 380/2001", "urn:nir:stato:decreto.del.presidente.della.repubblica:2001;380~art3"],
    ["art. 1 r.d. 267/1942", "urn:nir:stato:regio.decreto:1942;267~art1"],
    ["art. 13-bis l. 400/1988", "urn:nir:stato:legge:1988;400~art13bis"],
  ])("%s → %s", (riferimento, urn) => {
    expect(urnDaRiferimento(riferimento)).toMatchObject({ ok: true, urn });
  });

  it("keeps comma and letter so the answer can point to them", () => {
    expect(urnDaRiferimento("art. 3, comma 2, lett. b), l. 241/1990")).toMatchObject({ ok: true, comma: "2", lettera: "b" });
  });

  it("accepts a ready URN and rejects malformed ones", () => {
    expect(urnDaRiferimento("urn:nir:stato:legge:1990-08-07;241~art3!vig=2020-01-01")).toMatchObject({
      ok: true, urn: "urn:nir:stato:legge:1990-08-07;241~art3!vig=2020-01-01",
    });
    expect(urnDaRiferimento("urn:nir:stato:legge:<script>")).toMatchObject({ ok: false });
  });

  it.each([
    ["c.c.", "Indica l'articolo"],
    ["art. 3 l. 241", "numero e anno"],
    ["art. 6 reg. UE 2016/679", "solo la normativa italiana"],
    ["art. 8 CEDU", "solo la normativa italiana"],
    ["art. 3 statuto dei lavoratori", "Riferimento non riconosciuto"],
  ])("explains what is missing for %s", (riferimento, messaggio) => {
    const result = urnDaRiferimento(riferimento);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errore).toContain(messaggio);
  });
});

describe("URN helpers", () => {
  it("adds the in-force date only when the URN has no version", () => {
    expect(urnConVigenza("urn:nir:stato:legge:1990;241~art3", "2026-12-28")).toBe("urn:nir:stato:legge:1990;241~art3!vig=2026-12-28");
    expect(urnConVigenza("urn:nir:stato:legge:1990;241~art3!vig=2000-01-01", "2026-12-28")).toBe("urn:nir:stato:legge:1990;241~art3!vig=2000-01-01");
    expect(urnConVigenza("urn:nir:stato:legge:1990;241~art3@originale", "2026-12-28")).toBe("urn:nir:stato:legge:1990;241~art3@originale");
  });

  it("uses the Italian calendar day for today", () => {
    expect(oggiRoma(new Date("2026-12-31T23:30:00Z"))).toBe("2027-01-01");
  });

  it("normalizes article suffixes to the URN form", () => {
    expect(normalizzaArticolo("13-bis")).toBe("13bis");
    expect(normalizzaArticolo("2 Ter")).toBe("2ter");
  });

  it("links the public Normattiva resolver", () => {
    expect(linkNormattiva("urn:nir:stato:legge:1990;241~art3")).toBe("https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990;241~art3");
  });
});

describe("testo dell'articolo", () => {
  it("drops the act preamble and keeps headings, commas and line breaks", () => {
    expect(testoDaHtml(HTML_ART)).toBe("Art. 3\n\n(Motivazione)\n\n1. Ogni provvedimento è motivato.\nSegue testo “citato”.");
  });

  it("strips tags until none can be rebuilt, keeping escaped brackets as text", () => {
    expect(rimuoviTag("<scr<b>ipt>alert(1)</scr</i>ipt>")).toBe("alert(1)");
    expect(rimuoviTag("a <b>b</b> c", " ")).toBe("a  b  c");
    expect(rimuoviTag("x < y > z")).toBe("x  z");
    expect(rimuoviTag("x < y")).toBe("x  y");
    expect(testoDaHtml("<p>se a &lt; b</p><<b>script>")).toBe("se a < b");
  });

  it("decodes named and numeric entities and leaves unknown ones", () => {
    expect(decodificaEntita("&agrave;&Egrave;&#232;&#xE9;&laquo;x&raquo;&foo;")).toBe("àÈèé«x»&foo;");
  });

  it("formats Normattiva dates and treats 99999999 as open-ended", () => {
    expect(dataNormattiva("20020101")).toBe("01/01/2002");
    expect(dataNormattiva("99999999")).toBeNull();
    expect(dataNormattiva("0")).toBeNull();
    expect(dataNormattiva(undefined)).toBeNull();
  });

  it("prefers the act over its republication when the API returns a list", () => {
    const testo = { sottoTitolo: "Testo unico", articoloHtml: "<p>a</p>" };
    const ripubblicazione = { sottoTitolo: "Ripubblicazione del testo", articoloHtml: "<p>b</p>" };
    expect(scegliAtto({ lista: [ripubblicazione, testo] })).toEqual({ atto: testo, alternative: 1 });
    expect(scegliAtto({ atto: testo })).toEqual({ atto: testo, alternative: 0 });
    expect(scegliAtto({ atto: null, lista: [] })).toBeNull();
  });
});

describe("pagina pubblica", () => {
  it("takes only the balanced bodyTesto block", () => {
    const html = `<div class="a"><div class="bodyTesto"><div>uno</div><div><div>due</div></div></div><div>fuori</div></div>`;
    expect(divConClasse(html, "bodyTesto")).toBe(`<div class="bodyTesto"><div>uno</div><div><div>due</div></div></div>`);
    expect(divConClasse(html, "assente")).toBeNull();
  });

  it("formats the in-force dates shown on the page", () => {
    expect(dataPagina("&nbsp;8-3-2005\n")).toBe("08/03/2005");
    expect(dataPagina("19-4-1942")).toBe("19/04/1942");
    expect(dataPagina(undefined)).toBeNull();
    expect(dataPagina("in vigore")).toBeNull();
  });

  it.each([
    ["Art. 3", "3", true],
    ["Art. 2051.", "2051", true],
    ["Articolo 107", "107", true],
    ["Art. 13-bis", "13bis", true],
    ["Art. 2 Disposizioni generali", "2", true],
    ["Art. 3", "30", false],
    ["Art. 30", "3", false],
    ["Art. 13-bis", "13", false],
    ["REGIO DECRETO 16 marzo 1942, n. 262.", "9999", false],
  ])("checks that '%s' is article %s", (testo, articolo, atteso) => {
    expect(eArticoloChiesto(`${testo}\n\n1. Testo.`, articolo)).toBe(atteso);
  });

  it("reads text, title, subtitle and in-force period", () => {
    const pagina = articoloDaPagina(
      paginaPubblica(HTML_ART, `<span id="artInizio" class="rosso">&nbsp;2-9-1990 </span> al: <span id="artFine"\n class="rosso">7-3-2005</span>`),
      "3",
    );
    expect(pagina).toEqual({
      ok: true,
      articolo: {
        titolo: "LEGGE 7 agosto 1990, n. 241",
        sottotitolo: "Nuove norme in materia di procedimento amministrativo.",
        testo: "Art. 3\n\n(Motivazione)\n\n1. Ogni provvedimento è motivato.\nSegue testo “citato”.",
        troncato: false,
        inizioVigenza: "02/09/1990",
        fineVigenza: "07/03/2005",
        alternative: 0,
        host: NORMATTIVA_SITO,
      },
    });
  });

  it("drops the Gazzetta editorial code from the subtitle", () => {
    const html = PAGINA_ART.replace("amministrativo.\n</h3>", "amministrativo. (090G0294)\n</h3>");
    expect(articoloDaPagina(html, "3")).toMatchObject({ ok: true, articolo: { sottotitolo: "Nuove norme in materia di procedimento amministrativo." } });
  });

  it("recognizes the error page, a missing text block and a different article", () => {
    expect(articoloDaPagina(PAGINA_ERRORE, "3")).toEqual({ ok: false, motivo: "errore" });
    expect(articoloDaPagina("<html><title>Accesso negato</title></html>", "3")).toEqual({ ok: false, motivo: "senza_testo" });
    expect(articoloDaPagina(PAGINA_ART, "9999")).toEqual({ ok: false, motivo: "articolo_diverso", intestazione: "Art. 3" });
  });

  it("skips the article check when the URN names no article", () => {
    expect(articoloDaPagina(PAGINA_ART, null)).toMatchObject({ ok: true });
  });
});

describe("articoloNormattiva", () => {
  const urn = "urn:nir:stato:legge:1990;241~art3!vig=2026-12-28";
  let fetchMock: ReturnType<typeof vi.fn>;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    svuotaCacheNormattiva();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    warn.mockRestore();
  });

  it("asks the API first with the URN, and returns the cleaned article", async () => {
    fetchMock.mockResolvedValueOnce(okResponse({
      atto: { titolo: "LEGGE 7 agosto 1990, n. 241", sottoTitolo: " Nuove norme\r\n", articoloHtml: HTML_ART, articoloDataInizioVigenza: "20050308", articoloDataFineVigenza: "99999999" },
    }));

    const result = await articoloNormattiva(urn);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${NORMATTIVA_API}/t/normattiva.api/bff-opendata/v1/api/v1/atto/dettaglio-atto-urn`);
    expect(init).toMatchObject({ method: "POST", body: JSON.stringify({ urn }) });
    expect(result).toEqual({
      ok: true,
      articolo: expect.objectContaining({
        titolo: "LEGGE 7 agosto 1990, n. 241", sottotitolo: "Nuove norme", inizioVigenza: "08/03/2005", fineVigenza: null,
        alternative: 0, troncato: false, host: NORMATTIVA_API, testo: expect.stringContaining("Ogni provvedimento è motivato."),
      }),
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("reads the public page when the API fails, and logs it", async () => {
    fetchMock.mockResolvedValueOnce(statusResponse(500)).mockResolvedValueOnce(htmlResponse(PAGINA_ART));

    const result = await articoloNormattiva(urn);

    expect(fetchMock.mock.calls[1][0]).toBe(linkNormattiva(urn));
    expect(fetchMock.mock.calls[1][1]).not.toHaveProperty("method");
    expect(result).toMatchObject({
      ok: true,
      articolo: { host: NORMATTIVA_SITO, titolo: "LEGGE 7 agosto 1990, n. 241", inizioVigenza: "08/03/2005", testo: expect.stringMatching(/^Art\. 3\n/) },
    });
    expect(warn).toHaveBeenCalledWith("NORMATTIVA_CALL_FAILED", expect.objectContaining({ status: 500 }));
    expect(warn).toHaveBeenCalledWith("NORMATTIVA_FALLBACK_PAGINA", expect.objectContaining({ durationMs: expect.any(Number) }));
  });

  it("reads the public page on network errors too", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ECONNRESET")).mockResolvedValueOnce(htmlResponse(PAGINA_ART));
    await expect(articoloNormattiva(urn)).resolves.toMatchObject({ ok: true, articolo: { host: NORMATTIVA_SITO } });
  });

  it("does not pass off another article of the page as the one asked for", async () => {
    const urn9999 = "urn:nir:stato:legge:1990;241~art9999!vig=2026-12-28";
    fetchMock.mockResolvedValueOnce(statusResponse(500)).mockResolvedValueOnce(htmlResponse(PAGINA_ART));
    await expect(articoloNormattiva(urn9999)).resolves.toEqual({ ok: false, motivo: "non_trovato" });
    expect(warn).toHaveBeenCalledWith("NORMATTIVA_PAGINA_SENZA_ARTICOLO", expect.objectContaining({ motivo: "articolo_diverso" }));
  });

  it("treats the site's error page as a missing article", async () => {
    fetchMock.mockResolvedValueOnce(statusResponse(502)).mockResolvedValueOnce(htmlResponse(PAGINA_ERRORE));
    await expect(articoloNormattiva(urn)).resolves.toEqual({ ok: false, motivo: "non_trovato" });
  });

  it("does not claim the article is missing when the page has no text block", async () => {
    fetchMock.mockResolvedValueOnce(statusResponse(500)).mockResolvedValueOnce(htmlResponse("<html><body>Verifica di sicurezza</body></html>"));
    await expect(articoloNormattiva(urn)).resolves.toEqual({ ok: false, motivo: "non_disponibile" });
  });

  it.each([404, 400])("reads the public page after a %i from the API too", async (status) => {
    fetchMock.mockResolvedValueOnce(statusResponse(status)).mockResolvedValueOnce(htmlResponse(PAGINA_ART));
    await expect(articoloNormattiva(urn)).resolves.toMatchObject({ ok: true, articolo: { host: NORMATTIVA_SITO } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reads the public page when the API answers without the article", async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ lista: [] })).mockResolvedValueOnce(htmlResponse(PAGINA_ART));
    await expect(articoloNormattiva(urn)).resolves.toMatchObject({ ok: true, articolo: { host: NORMATTIVA_SITO } });
  });

  it.each([
    [404, "non_trovato"],
    [400, "richiesta_non_valida"],
  ])("keeps the API's %i answer when the page has no article either", async (status, motivo) => {
    fetchMock.mockResolvedValueOnce(statusResponse(status)).mockResolvedValueOnce(htmlResponse(PAGINA_ERRORE));
    await expect(articoloNormattiva(urn)).resolves.toEqual({ ok: false, motivo });
  });

  it("keeps the API's 404 when the page does not respond", async () => {
    fetchMock.mockResolvedValueOnce(statusResponse(404)).mockRejectedValueOnce(new Error("timeout"));
    await expect(articoloNormattiva(urn)).resolves.toEqual({ ok: false, motivo: "non_trovato" });
  });

  it("reports the service as unavailable when API and page both fail, without caching it", async () => {
    fetchMock.mockResolvedValue(statusResponse(503));
    await expect(articoloNormattiva(urn)).resolves.toEqual({ ok: false, motivo: "non_disponibile" });
    await articoloNormattiva(urn);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(warn).toHaveBeenCalledWith("NORMATTIVA_PAGINA_FAILED", expect.objectContaining({ status: 503 }));
  });

  it("caches answers for a few hours", async () => {
    fetchMock.mockResolvedValue(okResponse({ atto: { articoloHtml: HTML_ART } }));
    const t0 = Date.UTC(2026, 11, 28, 9);

    await articoloNormattiva(urn, t0);
    await articoloNormattiva(urn, t0 + 60 * 60 * 1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await articoloNormattiva(urn, t0 + 7 * 60 * 60 * 1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("truncates very long articles", async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ atto: { articoloHtml: `<p>${"a".repeat(25_000)}</p>` } }));
    const result = await articoloNormattiva(urn);
    expect(result).toMatchObject({ ok: true, articolo: { troncato: true } });
    expect(result.ok && result.articolo.testo).toHaveLength(20_000);
  });
});
