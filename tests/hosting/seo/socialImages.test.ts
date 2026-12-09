import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Anteprime di condivisione (LinkedIn, WhatsApp, Facebook, X) e dati strutturati
 * delle pagine statiche di blog, tecnologia e casi d'uso.
 * Le immagini si rigenerano con: python3 scripts/og-images.py
 */

const PUBLIC = path.resolve(process.cwd(), "public");
const SITO = "https://jurio.it/";
const MAX_BYTES = 300 * 1024; // oltre ~300 KB WhatsApp non mostra l'anteprima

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

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function leggi(pagina: string): string {
  return fs.readFileSync(path.join(PUBLIC, pagina), "utf8");
}

/** Valori di un meta, con attributi in qualsiasi ordine. */
function meta(html: string, chiave: string): string[] {
  const tag = html.match(/<meta\b[^>]*>/g) ?? [];
  return tag
    .filter((t) => new RegExp(`\\b(?:property|name)="${escapeRegExp(chiave)}"`).test(t))
    .map((t) => (t.match(/\bcontent="([^"]*)"/) ?? [])[1] ?? "");
}

function canonical(html: string): string | undefined {
  const tag = html.match(/<link\b[^>]*rel="canonical"[^>]*>/)?.[0];
  return tag?.match(/href="([^"]+)"/)?.[1];
}

function locale(url: string): string {
  expect(url.startsWith(SITO)).toBe(true);
  return path.join(PUBLIC, decodeURIComponent(url.slice(SITO.length).split("?")[0]));
}

/** Dimensioni di un JPEG dal marker SOF. */
function dimensioniJpeg(buf: Buffer): { width: number; height: number } {
  expect(buf[0]).toBe(0xff);
  expect(buf[1]).toBe(0xd8);
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  throw new Error("SOF non trovato");
}

function jsonLd(html: string): unknown[] {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) =>
    JSON.parse(m[1])
  );
}

const TIPI_ARTICOLO = new Set(["Article", "BlogPosting", "NewsArticle", "TechArticle", "CollectionPage"]);

function oggetti(o: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(o)) o.forEach((v) => oggetti(v, out));
  else if (o && typeof o === "object") {
    out.push(o as Record<string, unknown>);
    Object.values(o).forEach((v) => oggetti(v, out));
  }
  return out;
}

describe("anteprime social delle pagine statiche", () => {
  it("trova tutte le pagine", () => {
    expect(pagine.length).toBeGreaterThanOrEqual(36);
  });

  describe.each(pagine)("%s", (pagina) => {
    const html = leggi(pagina);
    const ogImage = meta(html, "og:image");

    it("il canonical è l'indirizzo reale della pagina ed è nella sitemap", () => {
      // jurio.it ha cleanUrls: blog/x.html si apre su /blog/x; ogni altro percorso serve l'app.
      const reale = SITO + pagina.replace(/\.html$/, "");
      expect(canonical(html)).toBe(reale);
      const percorsi = new Set(
        [...fs.readFileSync(path.resolve(process.cwd(), "scripts/routes.js"), "utf8").matchAll(/path:\s*'([^']+)'/g)].map(
          (m) => m[1]
        )
      );
      expect(percorsi.has("/" + pagina.replace(/\.html$/, ""))).toBe(true);
    });

    it("ha titolo, descrizione e og:url uguale al canonical", () => {
      expect(meta(html, "og:title")[0]?.trim()).toBeTruthy();
      expect(meta(html, "og:description")[0]?.trim()).toBeTruthy();
      expect(meta(html, "og:url")).toEqual([canonical(html)]);
      expect(meta(html, "og:site_name")).toEqual(["Jurio"]);
      expect(meta(html, "og:locale")).toEqual(["it_IT"]);
    });

    it("dichiara una sola og:image 1200x630 in JPEG, con testo alternativo", () => {
      expect(ogImage).toHaveLength(1);
      expect(ogImage[0]).toMatch(/^https:\/\/jurio\.it\/og\/(blog|tecnologia|caso-studio)\/[a-z0-9-]+\.jpg$/);
      expect(meta(html, "og:image:type")).toEqual(["image/jpeg"]);
      expect(meta(html, "og:image:width")).toEqual(["1200"]);
      expect(meta(html, "og:image:height")).toEqual(["630"]);
      expect(meta(html, "og:image:alt")).toHaveLength(1);
      expect(meta(html, "og:image:alt")[0].trim()).toBeTruthy();
    });

    it("usa la scheda grande su X con la stessa immagine", () => {
      expect(meta(html, "twitter:card")).toEqual(["summary_large_image"]);
      expect(meta(html, "twitter:image")).toEqual(ogImage);
      expect(meta(html, "twitter:image:alt")).toEqual(meta(html, "og:image:alt"));
    });

    it("l'immagine esiste, è un JPEG 1200x630 e pesa meno di 300 KB", () => {
      const file = locale(ogImage[0]);
      expect(fs.existsSync(file)).toBe(true);
      const buf = fs.readFileSync(file);
      expect(dimensioniJpeg(buf)).toEqual({ width: 1200, height: 630 });
      expect(buf.length).toBeLessThan(MAX_BYTES);
    });

    it("JSON-LD valido: l'articolo usa la stessa immagine e ogni immagine del sito esiste", () => {
      const tutti = jsonLd(html).flatMap((d) => oggetti(d));
      const articoli = tutti.filter((o) => {
        const t = o["@type"];
        return (Array.isArray(t) ? t : [t]).some((x) => TIPI_ARTICOLO.has(String(x)));
      });
      expect(articoli.length).toBeGreaterThan(0);
      for (const a of articoli) {
        const img = a.image;
        expect(Array.isArray(img) ? img[0] : img).toBe(ogImage[0]);
      }
      const urls = tutti
        .flatMap((o) => [o.image, o.logo, o["@type"] === "ImageObject" ? o.url : undefined])
        .flat()
        .filter((u): u is string => typeof u === "string" && u.startsWith(SITO));
      for (const u of urls) expect(fs.existsSync(locale(u)), u).toBe(true);
    });
  });

  it("ogni immagine in public/og è usata da una pagina", () => {
    const usate = new Set(pagine.map((p) => meta(leggi(p), "og:image")[0]));
    const og = path.join(PUBLIC, "og");
    const file = fs
      .readdirSync(og, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".jpg"))
      .map((f) => SITO + "og/" + f.split(path.sep).join("/"));
    expect(file.filter((f) => !usate.has(f))).toEqual([]);
  });
});

describe("pulsanti di condivisione", () => {
  const articoli = pagine.filter((p) => p.includes("/"));

  it.each(articoli)("%s ha due barre e carica share.js", (pagina) => {
    const html = leggi(pagina);
    expect(html.match(/data-jurio-share/g)).toHaveLength(2);
    expect(html.match(/<script src="\/share\.js\?v=\d+" defer><\/script>/g)).toHaveLength(1);
  });
});
