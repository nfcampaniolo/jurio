/**
 * Verifica delle citazioni prodotte dal modello: nel report restano solo gli identificativi delle fonti
 * reperite e, tra virgolette, solo passaggi presenti alla lettera nel testo letto.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_IN_TEXT = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const GROUP = /\(([^()]*)\)|\[([^[\]]*)\]/g;
/** Il punto e virgola senza spazio fa parte degli URL di Normattiva ("1942-03-16;262"). */
const SEPARATOR = /,\s*|;\s+|\s+e\s+/;
const LABEL_PREFIX = /^(?:id|fonte|fonti|cfr\.?|v\.?|vedi)\s*:?\s+/i;

export const NO_SOURCE_NOTE = "(affermazione senza fonte verificata)";

/** Vero per ciò che può essere solo l'identificativo di una fonte: mai per "art. 545-bis c.p.p.". */
export function looksLikeSourceId(token: string): boolean {
  if (/^https?:\/\/\S+$/i.test(token) || UUID.test(token)) return true;
  if (/^(?:prov|doctrine|web|document|norma)_[0-9a-f]+$/i.test(token)) return true;
  return /^[A-Za-z0-9_-]{16,}$/.test(token) && /\d/.test(token) && /[A-Za-z]/.test(token);
}

export interface CitationSources {
  /** Identificativi e URL citabili. */
  ids: Set<string>;
  /** Id del nodo della mappa → id della fonte. */
  nodeToSource?: Map<string, string>;
}

/** Toglie dal testo gli identificativi sconosciuti; quelli noti restano, tra parentesi quadre. */
export function cleanCitations(text: string, sources: CitationSources): { text: string; valid: number; removed: number } {
  let valid = 0;
  let removed = 0;
  const resolve = (token: string) => sources.nodeToSource?.get(token) ?? token;

  const cleaned = text.replace(GROUP, (match: string, round?: string, square?: string) => {
    const tokens = (round ?? square ?? "").split(SEPARATOR).map((token) => token.trim()).filter(Boolean);
    const parsed = tokens.map((token) => {
      const id = resolve(token.replace(LABEL_PREFIX, ""));
      return { token, id, isCitation: sources.ids.has(id) || looksLikeSourceId(id) };
    });
    if (!parsed.some((item) => item.isCitation)) return match;
    const known = parsed.filter((item) => item.isCitation && sources.ids.has(item.id)).map((item) => item.id);
    const other = parsed.filter((item) => !item.isCitation).map((item) => item.token);
    valid += known.length;
    removed += parsed.filter((item) => item.isCitation).length - known.length;
    return [other.length ? `(${other.join(", ")})` : "", known.length ? `[${known.join(", ")}]` : ""].filter(Boolean).join(" ");
  })
    // Identificativi scritti fuori dalle parentesi.
    .replace(UUID_IN_TEXT, (id: string) => {
      if (sources.ids.has(id)) return id;
      removed += 1;
      return "";
    });

  return {
    text: removed > 0 ? cleaned.replace(/\s+([.,;:])/g, "$1").replace(/ {2,}/g, " ").trim() : cleaned,
    valid,
    removed,
  };
}

/** Decisione citata per estremi: "Cass. n. 1234/2020", "Sezioni Unite 41994/2021", "sentenza n. 12 del 2024". */
const DECISION =
  /\b(?:Cass(?:azione|\.)|Sezioni\s+Unite|Sez\.\s*Un\.|S\.?U\.?|Consiglio\s+di\s+Stato|Cons\.\s*(?:di\s+)?St(?:ato|\.)|Corte\s+cost(?:ituzionale|\.)|sentenz[ae]|ordinanz[ae])(?:(?!\bd\.?\s?lgs|\blegge\b|\bd\.?\s?l\.|\bart\.)[^;()[\]\n]){0,60}?\b(\d{1,6})\s*(?:\/|\s+del\s+)\s*((?:19|20)\d{2})\b/gi;

/** Estremi di decisioni citate nel testo ma assenti dai dati della ricerca (possibile citazione a memoria). */
export function findUnverifiedDecisions(texts: string[], evidence: string): string[] {
  const known = new Set(
    Array.from(evidence.matchAll(/(\d{1,6})\s*(?:\/|\s+del\s+)\s*((?:19|20)\d{2})/g), (match) => `${Number(match[1])}/${match[2]}`)
  );
  // Citazione estesa del database: "Cass. civ., Sez. Un., 15 marzo 2022, n. 8500".
  for (const match of evidence.matchAll(/((?:19|20)\d{2}),?\s*n\.\s*(\d{1,6})/g)) known.add(`${Number(match[2])}/${match[1]}`);
  const missing = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(DECISION)) {
      const key = `${Number(match[1])}/${match[2]}`;
      if (!known.has(key)) missing.add(key);
    }
  }
  return Array.from(missing);
}

const comparable = (text: string) =>
  text.replace(/[«»“”"]/g, "").replace(/[’‘`]/g, "'").replace(/\s+/g, " ").replace(/^[\s.…]+|[\s.…]+$/g, "").trim();

const MIN_QUOTE_CHARS = 30;

export interface PassaggioChiave {
  fonteId: string;
  testo: string;
}

/** Solo i passaggi presenti alla lettera tra quelli letti per quella fonte. */
export function verifyQuotes(
  quotes: PassaggioChiave[] | null | undefined,
  sources: Array<{ sourceId: string; nodeId: string; metadata?: Record<string, unknown> }>
): PassaggioChiave[] {
  const seen = new Set<string>();
  return (quotes ?? []).flatMap((quote) => {
    const source = sources.find((item) => item.sourceId === quote.fonteId || item.nodeId === quote.fonteId);
    const testo = comparable(quote.testo ?? "");
    const passaggi = Array.isArray(source?.metadata?.passaggi) ? (source.metadata.passaggi as unknown[]) : [];
    if (!source || testo.length < MIN_QUOTE_CHARS || seen.has(testo)) return [];
    if (!passaggi.some((passaggio) => typeof passaggio === "string" && comparable(passaggio).includes(testo))) return [];
    seen.add(testo);
    return [{ fonteId: source.sourceId, testo }];
  });
}
