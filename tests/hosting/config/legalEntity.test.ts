import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { LEGAL_ENTITY as APP_ENTITY, legalEntityDetails as appDetails } from "@/config/legalEntity";
import { LEGAL_ENTITY as EMAIL_ENTITY, legalEntityDetails as emailDetails } from "@functions/legalEntity";

/**
 * Dati del fornitore e titolare del trattamento: oggi solo "Jurio", pronti per la società.
 * Le tre copie (pagine statiche, app, email) devono coincidere, e le pagine che li mostrano devono caricare
 * public/legal-entity.js.
 */

const ROOT = process.cwd();
const SOURCE = fs.readFileSync(path.join(ROOT, "public/legal-entity.js"), "utf8");

type Entity = typeof APP_ENTITY;
type EntityWindow = Window & {
  JurioLegalEntity?: { data: Entity; details: (e?: Entity) => string; apply: (root: ParentNode) => void };
};
const win = window as EntityWindow;

const COMPANY: Entity = {
  name: "Jurio S.r.l.",
  address: "Via Roma 1, 10121 Torino",
  email: "contatti@jurio.it",
  pec: "jurio@pec.it",
  vatNumber: "12345678901",
  taxCode: "",
  rea: "TO-1234567",
  shareCapital: "10.000,00 i.v.",
};

function boot() {
  new Function(SOURCE)();
  return win.JurioLegalEntity!;
}

const LEGAL_PAGE = `
  <p>Titolare: <span data-entity="name">Jurio</span><span data-entity-if="details" hidden> (<span data-entity-details></span>)</span></p>
  <a data-entity-email="email" href="#"></a>
  <li data-entity-if="vatNumber" hidden>P.IVA: <span data-entity="vatNumber"></span></li>
  <div id="footer"></div>`;

describe("dati del fornitore", () => {
  beforeEach(() => {
    delete win.JurioLegalEntity;
    document.body.innerHTML = LEGAL_PAGE;
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("pagine statiche, app ed email usano gli stessi valori", () => {
    const page = boot();
    expect(page.data).toEqual(APP_ENTITY);
    expect(EMAIL_ENTITY).toEqual(APP_ENTITY);
  });

  it("le tre copie compongono la riga legale allo stesso modo", () => {
    const page = boot();
    for (const entity of [APP_ENTITY, COMPANY, { ...COMPANY, taxCode: "98765432109" }, { ...COMPANY, taxCode: COMPANY.vatNumber }]) {
      expect(page.details(entity)).toBe(appDetails(entity));
      expect(emailDetails(entity)).toBe(appDetails(entity));
    }
    expect(appDetails(COMPANY)).toBe(
      "Jurio S.r.l. · Sede legale: Via Roma 1, 10121 Torino · P.IVA 12345678901 · REA TO-1234567 · Capitale sociale € 10.000,00 i.v. · PEC jurio@pec.it",
    );
  });

  it("oggi si indica solo Jurio: nessun dato societario e righe legali nascoste", () => {
    expect(APP_ENTITY.name).toBe("Jurio");
    expect(appDetails()).toBe("");

    boot();
    expect(document.querySelector('[data-entity="name"]')?.textContent).toBe("Jurio");
    expect(document.querySelector("a[data-entity-email]")?.getAttribute("href")).toBe("mailto:contatti@jurio.it");
    document.querySelectorAll("[data-entity-if]").forEach((el) => expect(el.hasAttribute("hidden")).toBe(true));
  });

  it("con i dati della società compaiono denominazione, P.IVA e riga legale", () => {
    const page = boot();
    Object.assign(page.data, COMPANY);
    page.apply(document);

    expect(document.querySelector('[data-entity="name"]')?.textContent).toBe("Jurio S.r.l.");
    expect(document.querySelector('[data-entity-if="vatNumber"]')?.hasAttribute("hidden")).toBe(false);
    expect(document.querySelector("[data-entity-details]")?.textContent).toContain("P.IVA 12345678901");
  });

  it("completa il footer caricato dopo l'avvio", async () => {
    boot();
    document.getElementById("footer")!.innerHTML = fs.readFileSync(path.join(ROOT, "public/footer.html"), "utf8");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const name = document.querySelector('#footer [data-entity="name"]');
    expect(name?.textContent).toBe("Jurio");
    expect(document.querySelector('#footer [data-entity-if="details"]')?.hasAttribute("hidden")).toBe(true);
  });
});

describe("pagine che mostrano i dati del fornitore", () => {
  const pages = fs
    .readdirSync(path.join(ROOT, "public"), { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".html") && file !== "footer.html")
    .map((file) => ({ file, html: fs.readFileSync(path.join(ROOT, "public", file), "utf8") }));

  it("caricano public/legal-entity.js se usano i campi o il footer condiviso", () => {
    const missing = pages
      .filter(({ html }) => html.includes("data-entity") || html.includes("/footer.html"))
      .filter(({ html }) => !html.includes('<script src="/legal-entity.js" defer></script>'))
      .map(({ file }) => file);
    expect(missing).toEqual([]);
  });

  it("le pagine legali leggono il nome del fornitore dalla scheda", () => {
    for (const file of ["privacy.html", "gdpr.html", "termini.html", "cookie.html"]) {
      const html = pages.find((p) => p.file === file)!.html;
      expect(html, file).toContain('data-entity="name"');
      expect(html, file).not.toMatch(/(provider|controller):\s*\{\s*name:/);
    }
  });
});
