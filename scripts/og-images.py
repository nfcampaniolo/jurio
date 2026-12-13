#!/usr/bin/env python3
"""
Genera le immagini di condivisione (Open Graph / Twitter) 1200x630 per blog, tecnologia e casi d'uso.

    python3 scripts/og-images.py            # tutte
    python3 scripts/og-images.py blog/...   # solo le pagine indicate (percorso relativo a public/)

Ogni scheda: a sinistra marchio, sezione, occhiello e titolo (da og:title della pagina);
a destra l'immagine della pagina. Output in public/og/<sezione>/<slug>.jpg, dove slug è
l'ultimo segmento del link canonical. Requisiti: Pillow, font Georgia e Arial (macOS li include).

Lo script aggiorna anche la pagina: meta og:image* e twitter:* (sostituiti in blocco),
og:site_name e og:locale se mancano, e "image" negli Article/TechArticle/CollectionPage del JSON-LD.
Gli articoli del blog sono presi in automatico; per una pagina nuova di tecnologia o casi d'uso
aggiungere una voce a PAGINE. Il test tests/hosting/seo/socialImages.test.ts verifica il risultato.
"""
import html
import json
import os
import re
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC = os.path.join(ROOT, "public")
W, H = 1200, 630

# Stile istituzionale (public/theme-istituzionale.css)
INK = (42, 37, 33)
TAUPE = (56, 51, 46)
ON_TAUPE = (244, 239, 232)
ON_TAUPE_MUTED = (214, 205, 194)
OCHRE = (227, 165, 54)

FONT_DIR = "/System/Library/Fonts/Supplemental"
SERIF_BOLD = os.path.join(FONT_DIR, "Georgia Bold.ttf")
SERIF = os.path.join(FONT_DIR, "Georgia.ttf")
SANS_BOLD = os.path.join(FONT_DIR, "Arial Bold.ttf")
SANS = os.path.join(FONT_DIR, "Arial.ttf")

# pagina (relativa a public/) -> (modo, immagine relativa a public/)
#   poster:   copertina verticale del blog, intera a destra
#   cover:    foto o illustrazione, ritagliata a riempire il pannello destro
#   shot:     schermata dell'app, in una cornice che esce dal bordo; terzo valore facoltativo:
#             punto di ancoraggio del ritaglio (x, y) da 0 a 1, predefinito in alto a sinistra
#   collage:  più poster affiancati (indice del blog)
PAGINE = {
    # Indici
    "blog.html": ("collage", [
        "blog/fideiussioni-bancarie-schema-abi-sezioni-unite-24825-2026.webp",
        "blog/art-103-cpp-avvocato-indagato-sezioni-unite.webp",
        "blog/pas-fotovoltaico-opere-connesse-tar-campania.webp",
    ]),
    "tecnologia.html": ("cover", "images/jurio-word-interface.webp"),
    "casi-studio.html": ("shot", "guida-image/analisi.webp"),
    # Tecnologia
    "tecnologia/intelligenza-artificiale-microsoft-word.html": ("cover", "images/word-addin-hero-cover.webp"),
    "tecnologia/mcp-protocollo-ai-lavoro.html": ("cover", "images/mcp-hero-cover.webp"),
    "tecnologia/orchestrazione-ai.html": ("cover", "images/orchestration-hero-cover.webp"),
    "tecnologia/prompt-engineering-legale.html": ("cover", "images/prompt-engineering-hero-cover.webp"),
    "tecnologia/rag-allucinazioni-ai.html": ("cover", "images/rag-hero-cover.webp"),
    "tecnologia/anonimizzazione-gdpr-server-mcp.html": ("shot", "images/mcp-claude-jurio-integration.webp"),
    # Casi d'uso
    "caso-studio/add-in-word-revisione-contratto.html": ("cover", "images/word-addin-hero-cover.webp"),
    "caso-studio/analisi-consiglio-di-stato-adunanza-plenaria.html": ("shot", "guida-image/consiglio.webp"),
    "caso-studio/analisi-corte-costituzionale.html": ("shot", "guida-image/costituzionale.webp"),
    "caso-studio/come-affinare-ricerca-giurisprudenziale-semantica.html": ("shot", "guida-image/risultati.webp"),
    "caso-studio/configurazione-claude-mcp.html": ("shot", "guida-image/mcp_claude_1.webp"),
    "caso-studio/configurazione-vibe-mcp.html": ("shot", "guida-image/mcp_vibe_1.webp"),
    "caso-studio/consulente-legale-ai.html": ("shot", "guida-image/consulente.webp", (0.5, 0)),
    "caso-studio/massimazione-cassazione-penale.html": ("cover", "images/corte_cassazione.webp"),
    "caso-studio/massimazione-sentenze.html": ("shot", "guida-image/massima.webp"),
    "caso-studio/modelli-analisi-ai-documenti.html": ("shot", "guida-image/prompting.webp"),
    "caso-studio/ricerca-giurisprudenziale-danno-ritardo-pubblica-amministrazione.html": ("shot", "guida-image/ricerca.webp", (0.5, 0)),
    "caso-studio/ricerca-giurisprudenziale-licenziamento-disciplinare-proporzionalita.html": ("shot", "guida-image/analisi_1.webp"),
    "caso-studio/workspace-team.html": ("shot", "guida-image/team.webp"),
    "caso-studio/plugin-jurio-claude.html": ("shot", "guida-image/mcp_claude_3.webp"),
}


def blog_pages():
    """Ogni articolo del blog usa il proprio poster: public/blog/<nome file>.webp."""
    for name in sorted(os.listdir(os.path.join(PUBLIC, "blog"))):
        if name.endswith(".html"):
            PAGINE.setdefault("blog/" + name, ("poster", "blog/" + name[:-5] + ".webp"))


SEZIONI = {"blog": "Blog", "tecnologia": "Tecnologia", "caso-studio": "Casi d'uso",
           "blog.html": "Blog", "tecnologia.html": "Tecnologia", "casi-studio.html": "Casi d'uso"}


def meta(s, prop):
    m = re.search(r'<meta[^>]*(?:property|name)="%s"[^>]*>' % re.escape(prop), s)
    if not m:
        return None
    c = re.search(r'content="([^"]*)"', m.group(0))
    return html.unescape(c.group(1)) if c else None


def canonical(s):
    m = re.search(r'<link[^>]*rel="canonical"[^>]*>', s)
    return re.search(r'href="([^"]+)"', m.group(0)).group(1)


def info(page):
    s = open(os.path.join(PUBLIC, page), encoding="utf-8").read()
    title = meta(s, "og:title") or re.search(r"<title>(.*?)</title>", s, re.S).group(1)
    title = re.sub(r"\s*\|\s*Jurio.*$", "", html.unescape(title)).strip()
    # Toglie il secondo segmento SEO ("Massimazione Sentenze con AI | Ratio ...").
    title = title.split(" | ")[0]
    ey = re.search(r'class="eyebrow"[^>]*>(.*?)</', s, re.S)
    eyebrow = html.unescape(re.sub(r"<[^>]+>|\s+", " ", ey.group(1))).strip() if ey else ""
    eyebrow = re.sub(r"^Case Study\s*/\s*", "", eyebrow)
    sezione = SEZIONI[page.split("/")[0]]
    slug = canonical(s).rstrip("/").rsplit("/", 1)[-1]
    cartella = {"Blog": "blog", "Tecnologia": "tecnologia", "Casi d'uso": "caso-studio"}[sezione]
    if "/" not in page:  # pagine indice
        slug, cartella = "indice", cartella
    return title, eyebrow, sezione, os.path.join("og", cartella, slug + ".jpg")


def font(path, size):
    return ImageFont.truetype(path, size)


def wrap(draw, text, fnt, width):
    words, lines, cur = text.split(), [], ""
    for w in words:
        t = (cur + " " + w).strip()
        if draw.textlength(t, font=fnt) <= width:
            cur = t
        else:
            if cur:
                lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def fit_title(draw, text, width, max_h):
    for size in (52, 48, 44, 40, 36, 33, 30):
        fnt = font(SERIF, size)
        lines = wrap(draw, text, fnt, width)
        lh = int(size * 1.18)
        if len(lines) * lh <= max_h:
            return fnt, lines, lh
    return fnt, lines[: max_h // lh], lh


def ellipsize(draw, text, fnt, width):
    if draw.textlength(text, font=fnt) <= width:
        return text
    while text and draw.textlength(text + "…", font=fnt) > width:
        text = text[:-1]
    return text.rstrip(" ·•/|") + "…"


def cover(img, w, h, anchor=(0.5, 0.5)):
    iw, ih = img.size
    scale = max(w / iw, h / ih)
    img = img.resize((round(iw * scale), round(ih * scale)), Image.LANCZOS)
    x = round((img.width - w) * anchor[0])
    y = round((img.height - h) * anchor[1])
    return img.crop((x, y, x + w, y + h))


def fade_left(canvas, x0, width, color):
    """Sfuma il bordo sinistro del pannello immagine nel fondo."""
    over = Image.new("RGBA", (width, H), color + (0,))
    px = over.load()
    for x in range(width):
        a = int(255 * (1 - x / width) ** 1.6)
        for y in range(H):
            px[x, y] = color + (a,)
    canvas.alpha_composite(over, (x0, 0))


def shadow(canvas, box, radius=28, alpha=140):
    sh = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rectangle(box, fill=(0, 0, 0, alpha))
    canvas.alpha_composite(sh.filter(ImageFilter.GaussianBlur(radius)))


def render(page):
    mode, src, *opz = PAGINE[page]
    title, eyebrow, sezione, out = info(page)
    canvas = Image.new("RGBA", (W, H), INK + (255,))
    d = ImageDraw.Draw(canvas)

    # Pannello immagine a destra; text_right è il limite della colonna di testo.
    if mode == "poster":
        img = Image.open(os.path.join(PUBLIC, src)).convert("RGB")
        img = img.resize((round(img.width * H / img.height), H), Image.LANCZOS)
        x0 = W - img.width
        canvas.paste(img, (x0, 0))
        text_right = x0 - 48
    elif mode == "cover":
        x0 = 640
        canvas.paste(cover(Image.open(os.path.join(PUBLIC, src)).convert("RGB"), W - x0, H), (x0, 0))
        fade_left(canvas, x0, 120, INK)
        text_right = x0 - 24
    elif mode == "shot":
        x0, y0 = 628, 78
        img = Image.open(os.path.join(PUBLIC, src)).convert("RGB")
        fw, fh = W - x0, H - y0
        # Larga 760 px per restare leggibile; esce dal bordo destro. Se è più bassa della
        # cornice, sotto prosegue con il colore di fondo della schermata.
        sw = 760
        img = img.resize((sw, round(img.height * sw / img.width)), Image.LANCZOS)
        if img.height < fh:
            # Colore più frequente nell'ultima riga (ignora barre di stato e simili).
            riga = img.crop((0, img.height - 3, sw, img.height - 2)).getcolors(sw)
            fondo = Image.new("RGB", (sw, fh), max(riga)[1])
            fondo.paste(img, (0, 0))
            img = fondo
        ax, ay = opz[0] if opz else (0, 0)
        cx, cy = round((sw - fw) * ax), round((img.height - fh) * ay)
        img = img.crop((cx, cy, cx + fw, cy + fh))
        panel = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        ImageDraw.Draw(panel).rectangle((x0 - 40, 0, W, H), fill=TAUPE + (255,))
        canvas.alpha_composite(panel)
        shadow(canvas, (x0, y0, W + 40, H + 40))
        canvas.paste(img, (x0, y0))
        d = ImageDraw.Draw(canvas)
        d.rectangle((x0 - 1, y0 - 1, W + 2, H + 2), outline=(110, 101, 92), width=1)
        text_right = x0 - 40 - 44
    elif mode == "collage":
        posters = [Image.open(os.path.join(PUBLIC, p)).convert("RGB") for p in src]
        ph = 470
        for i, p in enumerate(posters):
            p = p.resize((round(p.width * ph / p.height), ph), Image.LANCZOS)
            x, y = 640 + i * 170, 120 - i * 30 + (i == 1) * 40
            shadow(canvas, (x, y, x + p.width, y + ph), radius=18, alpha=170)
            canvas.paste(p, (x, y))
        text_right = 640 - 40
    d = ImageDraw.Draw(canvas)

    x = 64
    # Marchio + sezione
    d.text((x, 54), "Jurio", font=font(SERIF_BOLD, 34), fill=ON_TAUPE)
    wm = d.textlength("Jurio", font=font(SERIF_BOLD, 34))
    d.line((x + wm + 18, 62, x + wm + 18, 88), fill=(110, 101, 92), width=1)
    lab = font(SANS_BOLD, 14)
    sx = x + wm + 36
    for ch in sezione.upper():
        d.text((sx, 68), ch, font=lab, fill=ON_TAUPE_MUTED)
        sx += d.textlength(ch, font=lab) + 2.6

    width = text_right - x
    # Occhiello
    y = 168
    if eyebrow:
        ef = font(SANS_BOLD, 15)
        d.line((x, y + 9, x + 28, y + 9), fill=OCHRE, width=2)
        d.text((x + 40, y), ellipsize(d, eyebrow.upper(), ef, width - 40), font=ef, fill=OCHRE)
        y += 48
    # Titolo
    fnt, lines, lh = fit_title(d, title, width, 520 - y)
    for line in lines:
        d.text((x, y), line, font=fnt, fill=ON_TAUPE)
        y += lh
    # Piede
    d.rectangle((x, 552, x + 44, 554), fill=OCHRE)
    d.text((x, 566), "jurio.it", font=font(SANS, 19), fill=ON_TAUPE_MUTED)

    path = os.path.join(PUBLIC, out)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    canvas.convert("RGB").save(path, "JPEG", quality=84, optimize=True, progressive=True)
    sorgenti = src if isinstance(src, list) else [src]
    aggiorna_pagina(page, SITO + out, title, [SITO + x for x in sorgenti])
    return out, os.path.getsize(path)


SITO = "https://jurio.it/"
META_SOCIAL = re.compile(
    r'[ \t]*<meta\b[^>]*\b(?:property|name)="(?:og:image(?::[a-z_]+)?|twitter:card|twitter:image(?::alt)?)"[^>]*>[ \t]*\n?'
)
TIPI_LD = {"Article", "BlogPosting", "NewsArticle", "TechArticle", "CollectionPage"}


def aggiorna_pagina(page, url, title, immagini):
    path = os.path.join(PUBLIC, page)
    s = open(path, encoding="utf-8").read()
    alt = title.replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;")

    tag = [
        f'<meta property="og:image" content="{url}">',
        '<meta property="og:image:type" content="image/jpeg">',
        '<meta property="og:image:width" content="1200">',
        '<meta property="og:image:height" content="630">',
        f'<meta property="og:image:alt" content="{alt}">',
        '<meta name="twitter:card" content="summary_large_image">',
        f'<meta name="twitter:image" content="{url}">',
        f'<meta name="twitter:image:alt" content="{alt}">',
    ]
    if not re.search(r'property="og:site_name"', s):
        tag.insert(0, '<meta property="og:site_name" content="Jurio">')
    if not re.search(r'property="og:locale"', s):
        tag.insert(0, '<meta property="og:locale" content="it_IT">')

    # Il blocco va dove c'era il primo di questi tag, altrimenti dopo og:url (o og:title).
    primo = META_SOCIAL.search(s)
    if primo:
        pos = primo.start()
    else:
        pos = re.search(r'<meta\b[^>]*property="og:(?:url|title)"[^>]*>[ \t]*\n?', s).end()
    # Head indentato (un tag per riga) o minificato.
    riga = re.search(r'\n([ \t]*)<meta\b[^>]*property="og:', s)
    blocco = "".join(riga.group(1) + t + "\n" for t in tag) if riga else "".join(tag)
    s = s[:pos] + blocco + META_SOCIAL.sub("", s[pos:])

    # JSON-LD: immagine 1200x630 per prima, poi l'immagine originale della pagina.
    def ld(mm):
        testo = mm.group(2)
        try:
            dati = json.loads(testo)
        except ValueError:
            return mm.group(0)

        def visita(o):
            if isinstance(o, dict):
                tipi = o.get("@type")
                tipi = set(tipi) if isinstance(tipi, list) else {tipi}
                if tipi & TIPI_LD:
                    o["image"] = [url] + [i for i in immagini if i != url]
                for v in o.values():
                    visita(v)
            elif isinstance(o, list):
                for v in o:
                    visita(v)

        visita(dati)
        if "\n" in testo.strip():
            # Mantiene il rientro originale del blocco.
            rientro = re.match(r"\s*?\n?([ \t]*)\S", testo).group(1)
            corpo = json.dumps(dati, ensure_ascii=False, indent=2).replace("\n", "\n" + rientro)
            nuovo = "\n" + rientro + corpo + "\n" + rientro
        else:
            nuovo = json.dumps(dati, ensure_ascii=False, separators=(",", ":"))
        return mm.group(1) + nuovo.replace("</", "<\\/") + mm.group(3)

    s = re.sub(r'(<script type="application/ld\+json">)(.*?)(</script>)', ld, s, flags=re.S)
    open(path, "w", encoding="utf-8").write(s)


if __name__ == "__main__":
    blog_pages()
    pages = sys.argv[1:] or sorted(PAGINE)
    for p in pages:
        out, size = render(p)
        print(f"{out}  {size // 1024} KB")
