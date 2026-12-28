import { detectSource, extractComma, extractFirstArticle, extractLetter, normalizeRef } from "../_riferimenti_normativi";

/**
 * Testo ufficiale degli articoli di legge da Normattiva (IPZS), per URN NIR.
 * Prima l'API Open Data (pubblica e gratuita, senza chiave), poi la pagina pubblica dell'articolo su
 * www.normattiva.it per qualunque errore dell'API. Server in Italia, nessun intermediario (niente Tavily né modelli).
 * Specifica API: dati.normattiva.it, "Specifiche API Open Data", par. 1.3.3 (dettaglio atto tramite URN).
 */

export const NORMATTIVA_API = "https://api.normattiva.it";
const DETTAGLIO_URN_PATH = "/t/normattiva.api/bff-opendata/v1/api/v1/atto/dettaglio-atto-urn";

/**
 * Ripiego per qualunque errore dell'API (5xx, 404, 400, rete, blocco del firewall): il 2026-12-28 dava 500 su ogni chiamata.
 * La pagina è la stessa che apre il link mostrato all'utente; ogni uso viene registrato (NORMATTIVA_FALLBACK_PAGINA).
 */
export const NORMATTIVA_SITO = "https://www.normattiva.it";

const TIMEOUT_MS = 10_000;
/** La pagina del codice civile pesa ~2,6 MB (contiene l'indice di tutto il codice). */
const TIMEOUT_PAGINA_MS = 15_000;
const USER_AGENT = "Jurio/1.0 (+https://jurio.it)";
const MAX_TESTO = 20_000;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX = 200;

/** Link pubblico alla norma su normattiva.it: l'utente verifica il testo sulla fonte. */
export function linkNormattiva(urn: string): string {
  return `${NORMATTIVA_SITO}/uri-res/N2Ls?${urn}`;
}

// ---------------------------------------------------------------------------
// Riferimento → URN NIR
// ---------------------------------------------------------------------------

/**
 * Codici e testi unici: URN dell'atto (con l'allegato che contiene gli articoli), verificate sull'API il 2026-12-28.
 * Il codice civile, le preleggi, il c.p., il c.p.c. e le disp. att. c.p.c. sono allegati dei regi decreti di approvazione.
 */
const URN_CODICI: Record<string, { urn: string; nome: string }> = {
  cc: { urn: "urn:nir:stato:regio.decreto:1942-03-16;262:2", nome: "Codice civile" },
  preleggi: { urn: "urn:nir:stato:regio.decreto:1942-03-16;262:1", nome: "Disposizioni sulla legge in generale (preleggi)" },
  cp: { urn: "urn:nir:stato:regio.decreto:1930-10-19;1398:1", nome: "Codice penale" },
  cpc: { urn: "urn:nir:stato:regio.decreto:1940-10-28;1443:1", nome: "Codice di procedura civile" },
  cpp: { urn: "urn:nir:stato:decreto.del.presidente.della.repubblica:1988-09-22;447", nome: "Codice di procedura penale" },
  dispatt_cpc: { urn: "urn:nir:stato:regio.decreto:1941-12-18;1368:1", nome: "Disposizioni di attuazione del c.p.c." },
  dispatt_cpp: { urn: "urn:nir:stato:decreto.legislativo:1989-07-28;271", nome: "Norme di attuazione del c.p.p." },
  tub: { urn: "urn:nir:stato:decreto.legislativo:1993-09-01;385", nome: "Testo unico bancario" },
  tuf: { urn: "urn:nir:stato:decreto.legislativo:1998-02-24;58", nome: "Testo unico della finanza" },
  tuel: { urn: "urn:nir:stato:decreto.legislativo:2000-08-18;267", nome: "Testo unico degli enti locali" },
  ordpen: { urn: "urn:nir:stato:legge:1975-07-26;354", nome: "Ordinamento penitenziario" },
  lf: { urn: "urn:nir:stato:regio.decreto:1942-03-16;267", nome: "Legge fallimentare" },
  costituzione: { urn: "urn:nir:stato:costituzione:1947-12-27", nome: "Costituzione" },
};

/** Tipo di atto nella URN NIR (autorità:denominazione). */
const URN_TIPI_ATTO = {
  l: "stato:legge",
  dl: "stato:decreto.legge",
  dlgs: "stato:decreto.legislativo",
  dpr: "stato:decreto.del.presidente.della.repubblica",
  rd: "stato:regio.decreto",
} as const;
type TipoAtto = keyof typeof URN_TIPI_ATTO;

// L'ordine conta: le forme più lunghe prima ("decreto legislativo" prima di "decreto").
const TIPI_ATTO: Array<[RegExp, TipoAtto]> = [
  [/\bd\.?\s*lgs\.?|\bdecreto\s+legislativo\b|\bdlgs\b/, "dlgs"],
  [/\bd\.?\s*p\.?\s*r\.?|\bdecreto\s+del\s+presidente\s+della\s+repubblica\b/, "dpr"],
  [/\bd\.?\s*l\.(?!\s*gs)|\bdecreto[\s-]+legge\b/, "dl"],
  [/\br\.?\s*d\.?(?=\s|\d)|\bregio\s+decreto\b/, "rd"],
  [/\blegge\b|\bl\.(?=\s*(?:n\.?\s*)?\d)/, "l"],
];

const MESI = "gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre";

/** Numero e anno dell'atto: "241/1990", "n. 241 del 1990", "7 agosto 1990, n. 241". */
function estremiAtto(t: string): { numero: string; anno: string } | null {
  const data = t.match(new RegExp(`\\b\\d{1,2}\\s+(?:${MESI})\\s+(\\d{4})\\s*,?\\s*n\\.?\\s*(\\d+)`));
  if (data) return { numero: data[2], anno: data[1] };
  const del = t.match(/\bn\.?\s*(\d+)\s+del(?:l['’])?\s+(\d{4})\b/);
  if (del) return { numero: del[1], anno: del[2] };
  const barra = t.match(/\b(\d+)\s*\/\s*(\d{4})\b/);
  if (barra) return { numero: barra[1], anno: barra[2] };
  return null;
}

/** "13-bis", "13 bis", "2051" → "13bis", "2051": la forma dell'URN (con il trattino l'API risponde 400). */
export function normalizzaArticolo(articolo: string): string {
  return articolo.toLowerCase().replace(/[^0-9a-z]/g, "");
}

export type NormaRichiesta =
  | { ok: true; urn: string; atto: string; articolo?: string; comma?: string; lettera?: string }
  | { ok: false; errore: string };

const URN_DIRETTA = /^urn:nir:[a-z.]+:[a-z.]+:[0-9a-z.;:~-]+(?:[!@][a-z0-9=.-]+)?$/i;

/**
 * Traduce un riferimento ("art. 2051 c.c.", "art. 3 l. 241/1990", "art. 3 Cost.") nella URN NIR dell'articolo.
 * Accetta anche una URN già pronta. Non aggiunge la vigenza: ci pensa urnConVigenza.
 */
export function urnDaRiferimento(riferimento: string): NormaRichiesta {
  const raw = normalizeRef(riferimento);
  if (/^urn:nir:/i.test(raw)) {
    return URN_DIRETTA.test(raw) && raw.length <= 200
      ? { ok: true, urn: raw, atto: raw }
      : { ok: false, errore: `URN non valida: '${raw}'. Formato atteso: urn:nir:stato:legge:1990-08-07;241~art3` };
  }

  const t = raw.toLowerCase();
  const articoloGrezzo = extractFirstArticle(raw);
  const articolo = articoloGrezzo ? normalizzaArticolo(articoloGrezzo) : undefined;
  const dettagli = { comma: extractComma(raw), lettera: extractLetter(raw) };
  if (!articolo) {
    return { ok: false, errore: `Indica l'articolo da recuperare (es. 'art. 2051 c.c.' o 'art. 3 l. 241/1990'): '${raw}'.` };
  }

  // Sigle puntate che il parser condiviso non riconosce ("t.u.e.l.", "t.u.f.").
  const testoUnico = /\bt\.\s*u\.\s*e\.\s*l\.?/.test(t) ? "tuel" : /\bt\.\s*u\.\s*f\.?(?![a-z])/.test(t) ? "tuf" : null;
  if (testoUnico) {
    const codice = URN_CODICI[testoUnico];
    return { ok: true, urn: `${codice.urn}~art${articolo}`, atto: codice.nome, articolo, ...dettagli };
  }

  const source = detectSource(raw);
  if (source.kind === "eu" || source.kind === "cedu" || source.kind === "prot_cedu") {
    return {
      ok: false,
      errore: "Normattiva contiene solo la normativa italiana: regolamenti e direttive UE e la CEDU non sono disponibili con questo strumento.",
    };
  }
  if (source.kind === "code" || source.kind === "lf") {
    const codice = URN_CODICI[source.kind === "lf" ? "lf" : source.code];
    return { ok: true, urn: `${codice.urn}~art${articolo}`, atto: codice.nome, articolo, ...dettagli };
  }
  if (/\bcost(?:ituzione|\.)/.test(t)) {
    const cost = URN_CODICI.costituzione;
    return { ok: true, urn: `${cost.urn}~art${articolo}`, atto: cost.nome, articolo, ...dettagli };
  }

  const tipo = TIPI_ATTO.find(([pattern]) => pattern.test(t))?.[1];
  const estremi = estremiAtto(t);
  if (tipo && estremi) {
    // Solo anno e numero: la specifica lo ammette e il modello non deve conoscere la data esatta dell'atto.
    const urn = `urn:nir:${URN_TIPI_ATTO[tipo]}:${estremi.anno};${estremi.numero}~art${articolo}`;
    return { ok: true, urn, atto: `${tipo} ${estremi.numero}/${estremi.anno}`, articolo, ...dettagli };
  }
  if (tipo || source.kind === "act") {
    return { ok: false, errore: `Indica numero e anno dell'atto (es. 'art. 3 l. 241/1990' o 'art. 2 d.lgs. 196/2003'): '${raw}'.` };
  }
  return {
    ok: false,
    errore:
      `Riferimento non riconosciuto: '${raw}'. Usa la forma 'art. [numero] [atto]': c.c., c.p., c.p.c., c.p.p., Cost., ` +
      "preleggi, t.u.b., t.u.f., t.u.e.l., ord. pen., l. fall., oppure l./d.l./d.lgs./d.p.r./r.d. numero/anno. " +
      "Per gli altri codici cita il decreto che li approva (es. codice della strada = d.lgs. 285/1992).",
  };
}

/** Aggiunge la vigenza alla URN (se non ne ha già una): senza, l'API restituisce l'ultima versione anche non ancora in vigore. */
export function urnConVigenza(urn: string, dataVigenza: string): string {
  return /[!@]/.test(urn) ? urn : `${urn}!vig=${dataVigenza}`;
}

/** Oggi in ora italiana, nel formato AAAA-MM-GG. */
export function oggiRoma(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;

export function dataIsoValida(s: string): boolean {
  if (!DATA_ISO.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** URN da interrogare: testo vigente alla data, oppure testo originale della Gazzetta Ufficiale. */
export function urnDaLeggere(urn: string, dataVigenza: string, versioneOriginale = false): string {
  return versioneOriginale ? `${urn.replace(/[!@].*$/, "")}@originale` : urnConVigenza(urn, dataVigenza);
}

/** Spiegazione di un esito negativo, per il modello e per l'utente. */
export function messaggioErroreNorma(motivo: "non_trovato" | "richiesta_non_valida" | "non_disponibile", riferimento: string, urn: string): string {
  switch (motivo) {
    case "non_trovato":
      return `Normattiva non ha trovato ${riferimento} (URN ${urn}). Controlla numero dell'articolo e estremi dell'atto; ` +
        "se la data di vigenza è anteriore all'atto o l'articolo non esisteva ancora, prova senza data.";
    case "richiesta_non_valida":
      return `Normattiva non riconosce l'URN ${urn} generata da '${riferimento}'. Controlla tipo, numero e anno dell'atto.`;
    case "non_disponibile":
      return `Normattiva non risponde in questo momento. Riprova tra poco; intanto il testo è consultabile su ${linkNormattiva(urn)}`;
  }
}

// ---------------------------------------------------------------------------
// HTML dell'articolo → testo
// ---------------------------------------------------------------------------

const ENTITA: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ",
  agrave: "à", egrave: "è", eacute: "é", igrave: "ì", ograve: "ò", ugrave: "ù", oacute: "ó", uacute: "ú", iacute: "í",
  Agrave: "À", Egrave: "È", Eacute: "É", Igrave: "Ì", Ograve: "Ò", Ugrave: "Ù",
  ccedil: "ç", laquo: "«", raquo: "»", deg: "°", ordm: "º", ordf: "ª", sect: "§", euro: "€",
  ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", hellip: "…", middot: "·",
};

export function decodificaEntita(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTITA[e] ?? match;
  });
}

/**
 * Toglie i tag ripetendo finché il testo non cambia più, così la rimozione non ricostruisce tag ("<scr<b>ipt>"),
 * poi le parentesi angolari rimaste. Le entità (&lt; nel testo di legge) si decodificano dopo.
 */
export function rimuoviTag(html: string, sostituto = ""): string {
  let precedente: string;
  let corrente = html;
  do {
    precedente = corrente;
    corrente = corrente.replace(/<[^<>]*>/g, sostituto);
  } while (corrente !== precedente);
  return corrente.replace(/[<>]/g, "");
}

/** Testo dell'articolo: senza il preambolo dell'atto (formula di promulgazione), a capo tra commi e lettere. */
export function testoDaHtml(html: string): string {
  const inizio = html.search(/<h2[^>]*class="[^"]*article-num-akn/);
  const corpo = inizio > 0 ? html.slice(inizio) : html;
  const testo = rimuoviTag(corpo.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:div|p|h\d|li|tr)>/gi, "\n"));
  return decodificaEntita(testo)
    .split("\n")
    .map((riga) => riga.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------------------------------------------------------------------------
// Chiamata all'API
// ---------------------------------------------------------------------------

type AttoApi = {
  titolo?: string;
  sottoTitolo?: string;
  articoloHtml?: string;
  articoloDataInizioVigenza?: string;
  articoloDataFineVigenza?: string;
};

export type ArticoloNormattiva = {
  titolo: string;
  sottotitolo: string;
  testo: string;
  troncato: boolean;
  inizioVigenza: string | null;
  fineVigenza: string | null;
  /** Altri atti con gli stessi estremi (ripubblicazioni, rettifiche): l'API ne restituisce una lista. */
  alternative: number;
  host: string;
};

export type EsitoNormattiva =
  | { ok: true; articolo: ArticoloNormattiva }
  | { ok: false; motivo: "non_trovato" | "richiesta_non_valida" | "non_disponibile" };

/** "20020101" → "01/01/2002"; null se assente o "senza fine" (99999999, 0). */
export function dataNormattiva(value: unknown): string | null {
  const s = typeof value === "string" || typeof value === "number" ? String(value) : "";
  const m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m || s === "99999999") return null;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/** Con più atti per gli stessi estremi si preferisce il testo, non la sua ripubblicazione o rettifica. */
export function scegliAtto(data: { atto?: AttoApi | null; lista?: AttoApi[] | null } | undefined): { atto: AttoApi; alternative: number } | null {
  if (data?.atto) return { atto: data.atto, alternative: 0 };
  const lista = (data?.lista ?? []).filter((a) => a && typeof a.articoloHtml === "string");
  if (lista.length === 0) return null;
  const principale = lista.find((a) => !/ripubblicazione|rettifica|errata[\s-]corrige/i.test(a.sottoTitolo ?? "")) ?? lista[0];
  return { atto: principale, alternative: lista.length - 1 };
}

function daAtto(atto: AttoApi, alternative: number, host: string): ArticoloNormattiva {
  const completo = testoDaHtml(atto.articoloHtml ?? "");
  const troncato = completo.length > MAX_TESTO;
  return {
    titolo: (atto.titolo ?? "").trim(),
    sottotitolo: (atto.sottoTitolo ?? "").replace(/\s+/g, " ").trim(),
    testo: troncato ? completo.slice(0, MAX_TESTO) : completo,
    troncato,
    inizioVigenza: dataNormattiva(atto.articoloDataInizioVigenza),
    fineVigenza: dataNormattiva(atto.articoloDataFineVigenza),
    alternative,
    host,
  };
}

const cache = new Map<string, { at: number; esito: EsitoNormattiva }>();

/** Solo per i test. */
export function svuotaCacheNormattiva(): void {
  cache.clear();
}

/**
 * Articolo per URN (con vigenza). Gli esiti certi (testo, articolo inesistente) restano in cache per qualche ora
 * nell'istanza: in una conversazione si rilegge spesso lo stesso articolo.
 */
export async function articoloNormattiva(urn: string, now: number = Date.now()): Promise<EsitoNormattiva> {
  const inCache = cache.get(urn);
  if (inCache && now - inCache.at < CACHE_TTL_MS) return inCache.esito;

  const esito = await testoApiOPagina(urn);
  if (esito.ok || esito.motivo === "non_trovato") {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(urn, { at: now, esito });
  }
  return esito;
}

/**
 * Qualunque errore dell'API (anche 404, 400 o risposta vuota) fa leggere la pagina pubblica: l'API è meno affidabile
 * del sito. Se nemmeno la pagina ha l'articolo, vale la risposta certa dell'API (404, 400) se c'era.
 */
async function testoApiOPagina(urn: string): Promise<EsitoNormattiva> {
  const api = await chiamaApi(urn);
  if (api.ok) return api;
  const pagina = await paginaPubblica(urn);
  if (pagina.ok || api.motivo === "non_disponibile") return pagina;
  return api;
}

async function chiamaApi(urn: string): Promise<EsitoNormattiva> {
  const startedAt = Date.now();
  let status: number | undefined;
  let esito: EsitoNormattiva = { ok: false, motivo: "non_disponibile" };
  try {
    const response = await fetch(`${NORMATTIVA_API}${DETTAGLIO_URN_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": USER_AGENT },
      body: JSON.stringify({ urn }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = response.status;
    if (status === 404) esito = { ok: false, motivo: "non_trovato" };
    else if (status === 400) esito = { ok: false, motivo: "richiesta_non_valida" };
    else if (response.ok) {
      const body = (await response.json().catch(() => null)) as { data?: { atto?: AttoApi | null; lista?: AttoApi[] | null } } | null;
      const scelto = scegliAtto(body?.data);
      if (scelto) return { ok: true, articolo: daAtto(scelto.atto, scelto.alternative, NORMATTIVA_API) };
      esito = { ok: false, motivo: "non_trovato" };
    }
  } catch {
    // rete o timeout
  }
  console.warn("NORMATTIVA_CALL_FAILED", { status, motivo: esito.motivo, durationMs: Date.now() - startedAt });
  return esito;
}

// ---------------------------------------------------------------------------
// Pagina pubblica dell'articolo (ripiego)
// ---------------------------------------------------------------------------

/** Contenuto del primo <div> con la classe indicata, con i <div> annidati bilanciati. */
export function divConClasse(html: string, classe: string): string | null {
  const inizio = html.search(new RegExp(`<div\\b[^>]*class="${classe}"`));
  if (inizio < 0) return null;
  const tag = /<div\b[^>]*>|<\/div\s*>/gi;
  tag.lastIndex = inizio;
  let profondita = 0;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    profondita += m[0][1] === "/" ? -1 : 1;
    if (profondita === 0) return html.slice(inizio, m.index + m[0].length);
  }
  return html.slice(inizio);
}

/** "8-3-2005" (date di vigenza della pagina) → "08/03/2005". */
export function dataPagina(value: string | undefined): string | null {
  const m = decodificaEntita(value ?? "").trim().match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  return m ? `${m[1].padStart(2, "0")}/${m[2].padStart(2, "0")}/${m[3]}` : null;
}

/** Articolo chiesto nella URN ("~art13bis!vig=…" → "13bis"), se c'è. */
function articoloDellaUrn(urn: string): string | null {
  return urn.match(/~art([0-9a-z]+)/i)?.[1].toLowerCase() ?? null;
}

/**
 * La prima riga del testo deve essere l'articolo chiesto ("Art. 3", "Art. 2051.", "Articolo 107", "Art. 13-bis"):
 * per un articolo inesistente la pagina mostra il preambolo dell'atto invece di un errore.
 */
export function eArticoloChiesto(testo: string, articolo: string): boolean {
  const intestazione = testo.split("\n", 1)[0].toLowerCase();
  const m = intestazione.match(/^art(?:icolo|\.)?\s*([0-9]+(?:[\s-]*(?:bis|ter|quater|[a-z]*ies)\b)?|[a-z]+)/);
  return !!m && normalizzaArticolo(m[1]) === articolo;
}

export type PaginaNormattiva =
  | { ok: true; articolo: ArticoloNormattiva }
  | { ok: false; motivo: "errore" | "senza_testo" | "articolo_diverso"; intestazione?: string };

/** Testo, titolo e vigenza dall'HTML della pagina www.normattiva.it/uri-res/N2Ls?<urn>. */
export function articoloDaPagina(html: string, articolo: string | null): PaginaNormattiva {
  if (/<title>\s*Normattiva\s*-\s*Errore\s*<\/title>/i.test(html)) return { ok: false, motivo: "errore" };
  const corpo = divConClasse(html, "bodyTesto");
  const completo = corpo ? testoDaHtml(corpo) : "";
  if (!completo) return { ok: false, motivo: "senza_testo" };
  if (articolo && !eArticoloChiesto(completo, articolo)) {
    return { ok: false, motivo: "articolo_diverso", intestazione: completo.split("\n", 1)[0].slice(0, 80) };
  }
  const pulisci = (s: string | undefined) => decodificaEntita(rimuoviTag(s ?? "", " ")).replace(/\s+/g, " ").trim();
  const titolo = pulisci(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1]).replace(/\s*-\s*Normattiva$/i, "");
  // Senza il codice redazionale della Gazzetta in coda ("… Codice civile. (042U0262)").
  const sottotitolo = pulisci(html.match(/id="titoloAtto"[\s\S]*?<h3[^>]*>([\s\S]*?)<\/h3>/i)?.[1]).replace(/\s*\(\d{3}[A-Z]\d{4}\)$/, "");
  const troncato = completo.length > MAX_TESTO;
  return {
    ok: true,
    articolo: {
      titolo,
      sottotitolo,
      testo: troncato ? completo.slice(0, MAX_TESTO) : completo,
      troncato,
      inizioVigenza: dataPagina(html.match(/id="artInizio"[^>]*>([^<]*)/)?.[1]),
      fineVigenza: dataPagina(html.match(/id="artFine"[^>]*>([^<]*)/)?.[1]),
      alternative: 0,
      host: NORMATTIVA_SITO,
    },
  };
}

async function paginaPubblica(urn: string): Promise<EsitoNormattiva> {
  const startedAt = Date.now();
  let status: number | undefined;
  try {
    const response = await fetch(linkNormattiva(urn), {
      headers: { Accept: "text/html", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_PAGINA_MS),
    });
    status = response.status;
    if (response.ok) {
      const pagina = articoloDaPagina(await response.text(), articoloDellaUrn(urn));
      const durationMs = Date.now() - startedAt;
      if (pagina.ok) {
        console.warn("NORMATTIVA_FALLBACK_PAGINA", { durationMs });
        return pagina;
      }
      console.warn("NORMATTIVA_PAGINA_SENZA_ARTICOLO", { urn, motivo: pagina.motivo, intestazione: pagina.intestazione, durationMs });
      // Senza il riquadro del testo la pagina è cambiata o è un blocco: non si può dire che l'articolo manchi.
      return { ok: false, motivo: pagina.motivo === "senza_testo" ? "non_disponibile" : "non_trovato" };
    }
    if (status === 404) return { ok: false, motivo: "non_trovato" };
  } catch {
    // rete o timeout
  }
  console.warn("NORMATTIVA_PAGINA_FAILED", { status, durationMs: Date.now() - startedAt });
  return { ok: false, motivo: "non_disponibile" };
}
