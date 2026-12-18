import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * public/cookie-consent.js: banner, registro dei consensi e pulsante per riaprire le preferenze.
 */

const ROOT = process.cwd();
const SOURCE = fs.readFileSync(path.join(ROOT, "public/cookie-consent.js"), "utf8");
const STORAGE_KEY = "custom_consent_settings";

type ConsentWindow = Window & {
  JurioCookieConsent?: { open: () => void; get: () => { analytics: boolean; marketing: boolean } | null };
  dataLayer?: unknown[];
};

const win = window as ConsentWindow;

function boot(): void {
  new Function(SOURCE)();
}

function buttonByText(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((b) => b.textContent === text);
  if (!found) throw new Error(`Pulsante "${text}" assente`);
  return found as HTMLButtonElement;
}

function consentCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls
    .filter(([url]) => url === "/consent")
    .map(([, init]) => JSON.parse((init as RequestInit).body as string) as Record<string, unknown>);
}

describe("cookie-consent.js", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    delete win.JurioCookieConsent;
    win.dataLayer = [];
    localStorage.clear();
    document.body.innerHTML = "";
    document.head.querySelectorAll("script, #jc-style").forEach((n) => n.remove());
    fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("al primo accesso mostra Rifiuta tutti, Accetta tutti e Personalizza, senza caricare GTM", () => {
    boot();

    expect(document.getElementById("jc-root")).not.toBeNull();
    const labels = [...document.querySelectorAll(".jc-actions button")].map((b) => b.textContent);
    expect(labels).toEqual(["Rifiuta tutti", "Accetta tutti", "Personalizza"]);
    // Stesso stile per rifiuto e accettazione.
    expect(buttonByText("Rifiuta tutti").className).toBe(buttonByText("Accetta tutti").className);
    expect(document.querySelector('script[src*="googletagmanager"]')).toBeNull();
    expect(document.getElementById("jc-floating")).toBeNull();
  });

  it("le preferenze mostrano solo la categoria statistiche (marketing disattivata)", () => {
    boot();
    buttonByText("Personalizza").click();

    expect(document.getElementById("jc-an")).not.toBeNull();
    expect(document.getElementById("jc-mk")).toBeNull();
  });

  it("Rifiuta tutti salva il rifiuto, lo registra e mostra il pulsante Preferenze cookie", () => {
    boot();
    buttonByText("Rifiuta tutti").click();

    expect(win.JurioCookieConsent?.get()).toMatchObject({ analytics: false, marketing: false });
    expect(document.getElementById("jc-root")).toBeNull();

    const [logged] = consentCalls(fetchMock);
    expect(logged).toMatchObject({
      analytics: false,
      marketing: false,
      action: "reject_all",
      bannerVersion: "2",
      policyVersion: "2.0",
    });
    expect(logged.consentId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(document.getElementById("jc-floating")?.textContent).toBe("Preferenze cookie");
  });

  it("Accetta tutti concede le statistiche ma mai il marketing, e GTM resta spento", () => {
    boot();
    buttonByText("Accetta tutti").click();

    expect(win.JurioCookieConsent?.get()).toMatchObject({ analytics: true, marketing: false });
    expect(consentCalls(fetchMock)[0]).toMatchObject({ action: "accept_all", analytics: true, marketing: false });
    expect(document.querySelector('script[src*="googletagmanager"]')).toBeNull();
    const updates = (win.dataLayer ?? []).filter(
      (e) => (e as IArguments)[0] === "consent" && (e as IArguments)[1] === "update"
    ) as IArguments[];
    expect(updates.at(-1)?.[2]).toMatchObject({ analytics_storage: "granted", ad_storage: "denied" });
  });

  it("la X vale come rifiuto", () => {
    boot();
    (document.querySelector(".jc-close") as HTMLButtonElement).click();

    expect(win.JurioCookieConsent?.get()).toMatchObject({ analytics: false });
    expect(consentCalls(fetchMock)[0]).toMatchObject({ action: "close" });
  });

  it("il pulsante fisso riapre le preferenze e la nuova scelta usa lo stesso ID", () => {
    boot();
    buttonByText("Accetta tutti").click();
    document.getElementById("jc-floating")?.click();

    expect(document.getElementById("jc-an")).not.toBeNull();
    expect(document.querySelector(".jc-consent-id")?.textContent).toContain(
      consentCalls(fetchMock)[0].consentId as string
    );

    (document.getElementById("jc-an") as HTMLInputElement).checked = false;
    buttonByText("Salva preferenze").click();

    const [first, second] = consentCalls(fetchMock);
    expect(second).toMatchObject({ action: "custom", analytics: false });
    expect(second.consentId).toBe(first.consentId);
  });

  it("con una scelta valida non mostra il banner ma il pulsante fisso", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ analytics: false, marketing: false, timestamp: new Date().toISOString(), version: "2" })
    );
    boot();

    expect(document.getElementById("jc-root")).toBeNull();
    expect(document.getElementById("jc-floating")).not.toBeNull();
    expect(consentCalls(fetchMock)).toHaveLength(0);
  });

  it("una scelta della versione precedente (con marketing) viene richiesta di nuovo", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ analytics: true, marketing: true, timestamp: new Date().toISOString(), version: "1" })
    );
    boot();

    expect(win.JurioCookieConsent?.get()).toBeNull();
    expect(document.getElementById("jc-root")).not.toBeNull();
  });

  it("i link con data-cookie-settings riaprono le preferenze", () => {
    boot();
    buttonByText("Rifiuta tutti").click();
    const link = document.createElement("button");
    link.setAttribute("data-cookie-settings", "");
    document.body.appendChild(link);
    link.click();

    expect(document.getElementById("jc-an")).not.toBeNull();
  });
});

describe("coerenza tra banner, policy e app", () => {
  it("la versione della cookie policy nel banner coincide con quella di cookie.html", () => {
    const banner = SOURCE.match(/policyVersion:\s*"([^"]+)"/)?.[1];
    const page = fs
      .readFileSync(path.join(ROOT, "public/cookie.html"), "utf8")
      .match(/document:\s*\{\s*version:\s*"([^"]+)"/)?.[1];

    expect(banner).toBeDefined();
    expect(page).toBe(banner);
  });

  it("nell'app il pulsante fisso è disattivato (il link sta nel footer e nel profilo)", () => {
    const appHtml = fs.readFileSync(path.join(ROOT, "app.html"), "utf8");
    expect(appHtml).toMatch(/<script src="\/cookie-consent\.js" data-floating="false"><\/script>/);
  });

  it("nessuna pagina pubblica carica script o fogli di stile di terze parti", () => {
    const pages = fs
      .readdirSync(path.join(ROOT, "public"), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".html"));

    // Parser HTML invece di togliere i commenti con una regex: i commenti non diventano
    // elementi, quindi si controllano solo le risorse che il browser caricherebbe davvero.
    // Un CMP esterno, GTM o un pixel passerebbero da qui: devono restare fuori dal sito.
    const parser = new DOMParser();
    const selector = [
      "script[src]",
      'link[rel~="stylesheet"]',
      'link[rel~="preconnect"]',
      'link[rel~="preload"]',
      'link[rel~="modulepreload"]',
      "iframe[src]",
    ].join(", ");
    const thirdParty = (url: string) => {
      const { hostname } = new URL(url, "https://jurio.it/");
      return hostname !== "jurio.it" && hostname !== "www.jurio.it";
    };

    for (const page of pages) {
      const doc = parser.parseFromString(fs.readFileSync(path.join(ROOT, "public", page), "utf8"), "text/html");
      const urls = [...doc.querySelectorAll(selector)].map(
        (el) => el.getAttribute("src") ?? el.getAttribute("href") ?? ""
      );
      expect(urls.filter(thirdParty), page).toEqual([]);
    }
  });
});
