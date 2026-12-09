import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Immagini e collegamenti interni delle pagine statiche di blog, tecnologia e casi d'uso.
 * I link esterni non sono verificati qui (richiedono la rete).
 */

const ROOT = process.cwd();
const PUBLIC = path.join(ROOT, "public");

const pagine = [
  ...["blog", "tecnologia", "caso-studio"].flatMap((dir) =>
    fs
      .readdirSync(path.join(PUBLIC, dir))
      .filter((f) => f.endsWith(".html"))
      .map((f) => `${dir}/${f}`)
  ),
  "blog.html",
  "tecnologia.html",
  "casi-studio.html",
];

// Rotte dell'app React (src/routes/routes.tsx): ":param" diventa un segmento qualsiasi, "?" opzionale.
const rotteApp = [...fs.readFileSync(path.join(ROOT, "src/routes/routes.tsx"), "utf8").matchAll(/path:\s*"([^"]+)"/g)]
  .map((m) => m[1])
  .filter((p) => p !== "*")
  .map((p) => new RegExp("^" + p.replace(/\/:\w+\?/g, "(/[^/]+)?").replace(/:\w+/g, "[^/]+") + "$"));

const guida = new Set(
  [...fs.readFileSync(path.join(ROOT, "src/features/guide/hooks/guideConfig.ts"), "utf8").matchAll(/href:\s*"([^"]+)"/g)].map(
    (m) => m[1]
  )
);

const redirect = (
  JSON.parse(fs.readFileSync(path.join(ROOT, "firebase.json"), "utf8")).hosting as {
    target?: string;
    redirects?: { source: string }[];
  }[]
)
  .find((h) => h.target === "app")!
  .redirects!.map((r) => new RegExp("^" + r.source.replace(/[.]/g, "\\.").replace(/\?\(\\\.html\)/, "(\\.html)?") + "$"));

/** File servito per un percorso, con cleanUrls; null se è una rotta dell'app; undefined se non esiste. */
function risolvi(p: string): string | null | undefined {
  const f = path.join(PUBLIC, decodeURIComponent(p));
  if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
  if (fs.existsSync(f + ".html")) return f + ".html";
  if (guida.has(p) || rotteApp.some((r) => r.test(p)) || redirect.some((r) => r.test(p))) return null;
  return undefined;
}

const idCache = new Map<string, Set<string>>();
function ids(file: string): Set<string> {
  if (!idCache.has(file)) {
    idCache.set(file, new Set([...fs.readFileSync(file, "utf8").matchAll(/\bid="([^"]+)"/g)].map((m) => m[1])));
  }
  return idCache.get(file)!;
}

/** HTML senza script eseguibili (restano i JSON-LD). */
function corpo(pagina: string): string {
  return fs
    .readFileSync(path.join(PUBLIC, pagina), "utf8")
    .replace(/<script\b(?![^>]*ld\+json)[^>]*>[\s\S]*?<\/script>/g, "");
}

describe.each(pagine)("%s", (pagina) => {
  const html = corpo(pagina);
  const file = path.join(PUBLIC, pagina);

  it("ogni immagine ha un testo alternativo e, se locale, il file esiste", () => {
    for (const tag of html.match(/<img\b[^>]*>/g) ?? []) {
      expect(tag, "alt mancante").toMatch(/\balt="[^"]*\S[^"]*"/);
      const src = tag.match(/\bsrc="([^"]+)"/)?.[1] ?? "";
      const locale = src.match(/^(?:https:\/\/jurio\.it)?(\/[^?#]*)/)?.[1];
      if (locale) expect(fs.existsSync(path.join(PUBLIC, locale)), src).toBe(true);
    }
  });

  it("ogni link interno porta a una pagina esistente, con l'ancora presente", () => {
    for (const [, href] of html.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)) {
      if (/^(mailto:|tel:|javascript:)/.test(href)) continue;
      if (href.startsWith("#")) {
        if (href.length > 1) expect(ids(file).has(href.slice(1)), `${href} senza id`).toBe(true);
        continue;
      }
      if (/^https?:\/\//.test(href) && !/^https:\/\/jurio\.it(\/|$)/.test(href)) continue;
      expect(href, "link relativo: usare un percorso che inizia con /").toMatch(/^(\/|https:\/\/jurio\.it)/);
      const url = new URL(href, "https://jurio.it");
      const destinazione = risolvi(url.pathname === "/" ? "/" : url.pathname.replace(/\/$/, ""));
      expect(destinazione, `${href} non esiste`).not.toBe(undefined);
      if (url.hash && destinazione && destinazione.endsWith(".html")) {
        expect(ids(destinazione).has(url.hash.slice(1)), `${href}: ancora mancante`).toBe(true);
      }
    }
  });
});
