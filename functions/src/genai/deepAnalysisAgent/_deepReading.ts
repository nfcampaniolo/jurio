import { logSafeError } from "../../_logging";
import {
  articoloNormattiva, linkNormattiva, oggiRoma, urnDaLeggere, urnDaRiferimento,
} from "../../mpc/normattiva";
import { getMaskedSentenceText } from "../../support/maskedSentenceText";
import type { ResearchSource } from "./_schema";
import { normalizeText } from "./_utils";

/**
 * Lettura in profondità dopo la ricerca: motivazione delle decisioni principali, testo vigente delle norme e
 * precedenti richiamati. Ogni lettura è facoltativa: se fallisce, la mappa si basa su ciò che c'è.
 */

const MAX_FULL_TEXTS = 4;
const MAX_NORMS = 4;
const READ_TIMEOUT_MS = 25_000;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_PASSAGE_CHARS = 1_200;
const MAX_PASSAGES_CHARS = 5_000;
const MAX_NORM_CHARS = 4_000;

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("READ_TIMEOUT")), READ_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

/* ---------- Motivazione ---------- */

type Block = { type: "heading" | "paragraph"; text: string };

const REASONING_HEADING = /\b(?:RAGIONI|MOTIVI)\s+(?:DELLA|IN)\s+(?:DECISIONE|DIRITTO)\b|\bCONSIDERATO\b|^\s*(?:IN\s+)?DIRITTO\s*$/i;
/** Il giudice riassume le tesi delle parti: non è la motivazione della Corte. */
const PARTY_ARGUMENT = /^(?:\d+(?:\.\d+)*[.)]?\s*)?(?:Con\s+(?:il|la|l['’]|un)[^.]{0,60}(?:motivo|censura)|(?:Il|La|L['’])\s*(?:ricorrente|controricorrente|appellante|resistente)\b)/i;
const COURT_PRINCIPLE = /principio\s+di\s+diritto|va\s+(?:quindi\s+|pertanto\s+)?affermato|(?:questa|la)\s+Corte\s+(?:ha|ritiene)|Sezioni\s+Unite|deve\s+(?:quindi\s+|pertanto\s+)?ritenersi/i;

const stemsOf = (text: string) =>
  new Set((text.toLowerCase().match(/[a-zàèéìòù]{5,}/g) ?? []).map((word) => word.slice(0, 6)));

/** Divide un paragrafo lungo a fine frase, senza cambiare il testo. */
function splitParagraph(text: string): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > MAX_PASSAGE_CHARS) {
    const slice = rest.slice(0, MAX_PASSAGE_CHARS);
    const end = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf("; "));
    const cut = end > MAX_PASSAGE_CHARS / 3 ? end + 1 : MAX_PASSAGE_CHARS;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** I passaggi della motivazione più vicini al quesito, alla lettera e nell'ordine del provvedimento. */
export function selectPassages(blocks: Block[], question: string): string[] {
  const start = blocks.findIndex((block) => REASONING_HEADING.test(block.text) && block.text.length < 120);
  const stems = stemsOf(question);
  const scored = blocks
    .slice(start + 1)
    .filter((block) => block.type === "paragraph")
    .flatMap((block) => splitParagraph(block.text))
    .map((text, order) => {
      const found = stemsOf(text);
      const hits = Array.from(stems).filter((stem) => found.has(stem)).length;
      const score = hits + (hits > 0 && COURT_PRINCIPLE.test(text) ? 3 : 0) - (PARTY_ARGUMENT.test(text) ? 4 : 0);
      return { text, order, score };
    })
    .filter(({ text, score }) => text.length >= 80 && score >= 2)
    .sort((a, b) => b.score - a.score || a.order - b.order);

  const chosen: typeof scored = [];
  let total = 0;
  for (const item of scored) {
    if (total + item.text.length > MAX_PASSAGES_CHARS) continue;
    chosen.push(item);
    total += item.text.length;
  }
  return chosen.sort((a, b) => a.order - b.order).map(({ text }) => text);
}

/** Le prime decisioni in graduatoria, con almeno una trovata dalla ricerca di tesi contrarie se c'è. */
export function decisionsToRead(sources: ResearchSource[]): ResearchSource[] {
  const decisions = sources.filter((source) => source.kind === "provvedimento");
  const chosen = decisions.slice(0, MAX_FULL_TEXTS);
  const isContrary = (source: ResearchSource) => Boolean(source.metadata.ricerche?.includes("contraria"));
  const contrary = decisions.find(isContrary);
  if (contrary && !chosen.some(isContrary)) chosen[chosen.length - 1] = contrary;
  return chosen;
}

/** Aggiunge `metadata.passaggi` alle decisioni principali. Restituisce quante ne ha lette. */
export async function readReasoning(sources: ResearchSource[], question: string): Promise<number> {
  const read = await Promise.all(decisionsToRead(sources).map(async (source) => {
    try {
      const { blocks } = await withTimeout(getMaskedSentenceText(source.sourceId, { maxPdfBytes: MAX_PDF_BYTES }));
      const passaggi = selectPassages(blocks, question);
      if (passaggi.length === 0) return false;
      source.metadata.passaggi = passaggi;
      return true;
    } catch (error) {
      // PDF assente o troppo grande: caso previsto, resta la massima.
      const code = error instanceof Error ? error.message : "";
      if (code !== "FILE_NOT_FOUND" && code !== "FILE_TOO_LARGE") logSafeError("DEEP_ANALYSIS_FULL_TEXT_FAILED", error);
      return false;
    }
  }));
  return read.filter(Boolean).length;
}

/* ---------- Norme ---------- */

export interface NormaLetta {
  riferimento: string;
  testo: string;
  url: string;
  vigenteAl: string;
}

/** Testo vigente oggi degli articoli indicati, da Normattiva. Gli atti non trovati si saltano. */
export async function readNorms(references: string[]): Promise<NormaLetta[]> {
  const today = oggiRoma();
  const urns = new Map<string, string>();
  for (const reference of references) {
    const riferimento = normalizeText(reference);
    if (!riferimento) continue;
    const request = urnDaRiferimento(riferimento);
    if (request.ok && !urns.has(request.urn)) urns.set(request.urn, riferimento);
    if (urns.size >= MAX_NORMS) break;
  }
  const read = await Promise.all(Array.from(urns, async ([base, riferimento]): Promise<NormaLetta | null> => {
    try {
      const urn = urnDaLeggere(base, today);
      const result = await withTimeout(articoloNormattiva(urn));
      if (!result.ok || !result.articolo.testo.trim()) return null;
      return {
        riferimento,
        testo: result.articolo.testo.slice(0, MAX_NORM_CHARS),
        url: linkNormattiva(urn),
        vigenteAl: today.split("-").reverse().join("/"),
      };
    } catch (error) {
      logSafeError("DEEP_ANALYSIS_NORM_FAILED", error);
      return null;
    }
  }));
  return read.filter((norm): norm is NormaLetta => norm !== null);
}

/* ---------- Precedenti richiamati ---------- */

export interface DecisioneRichiamata {
  numero: string;
  anno: number;
  organo: "CORTE DI CASSAZIONE" | "CONSIGLIO DI STATO" | "CORTE COSTITUZIONALE";
  sezioniUnite: boolean;
  penale: boolean | null;
}

/** "Cass. civ., Sez. Un., 15 marzo 2022, n. 8500" o "Cass. Civ. 28985/2019". Null se manca un dato. */
export function parseCitedDecision(citation: string): DecisioneRichiamata | null {
  const upper = citation.toUpperCase();
  const organo = /\bCASS/.test(upper) ? "CORTE DI CASSAZIONE"
    : /\bCONS\w*\.?\s*(?:DI\s+)?ST/.test(upper) ? "CONSIGLIO DI STATO"
      : /\bCOST/.test(upper) ? "CORTE COSTITUZIONALE" : null;
  if (!organo) return null;
  const short = citation.match(/(\d{1,6})\s*\/\s*((?:19|20)\d{2})\b/);
  const years = citation.match(/\b(?:19|20)\d{2}\b/g);
  const number = short?.[1] ?? citation.match(/\bn(?:um)?\.\s*(\d{1,6})\b/i)?.[1];
  const year = short?.[2] ?? years?.[years.length - 1];
  if (!number || !year) return null;
  return {
    numero: String(Number(number)),
    anno: Number(year),
    organo,
    sezioniUnite: /SEZ(?:IONI|\.)?\s*UN|\bS\.?\s?U\.?\b|\bSS\.?\s?UU/.test(upper),
    penale: /\bPEN/.test(upper) ? true : /\bCIV/.test(upper) ? false : null,
  };
}

/** Le decisioni più richiamate dai provvedimenti trovati e non ancora tra le fonti, Sezioni Unite per prime. */
export function mostCited(sources: ResearchSource[], max: number): DecisioneRichiamata[] {
  const known = new Set(sources.map((source) => String(source.metadata.numero_sentenza ?? "").replace(/^0+/, "")));
  const cited = new Map<string, { decision: DecisioneRichiamata; count: number }>();
  for (const source of sources) {
    if (source.kind !== "provvedimento") continue;
    const seen = new Set<string>();
    for (const citation of source.precedentiRichiamati ?? []) {
      const decision = parseCitedDecision(citation);
      if (!decision) continue;
      // Numerazione distinta tra civile e penale: se la citazione non lo dice, vale il ramo di chi cita.
      decision.penale ??= /PENAL/i.test(String(source.metadata.sezione ?? ""));
      const number = `${decision.numero}/${decision.anno}`;
      const key = `${decision.organo}|${decision.penale}|${number}`;
      if (known.has(number) || seen.has(key)) continue;
      seen.add(key);
      const entry = cited.get(key);
      if (entry) entry.count += 1;
      else cited.set(key, { decision, count: 1 });
    }
  }
  return Array.from(cited.values())
    // Un richiamo isolato di una sezione semplice non dice che la decisione conta per il quesito.
    .filter(({ decision, count }) => decision.sezioniUnite || count >= 2)
    .sort((a, b) => Number(b.decision.sezioniUnite) - Number(a.decision.sezioniUnite) || b.count - a.count)
    .slice(0, max)
    .map(({ decision }) => decision);
}

/** Il risultato della ricerca per numero che corrisponde davvero alla decisione richiamata, se è uno solo. */
export function matchCited<T extends { court?: string; sezione?: string }>(decision: DecisioneRichiamata, items: T[]): T | null {
  const matching = items.filter((item) => {
    const sezione = String(item.sezione ?? "").toUpperCase();
    if (String(item.court ?? "").toUpperCase() !== decision.organo) return false;
    if (decision.organo !== "CORTE DI CASSAZIONE") return true;
    if (decision.sezioniUnite && !sezione.includes("SEZIONI UNITE")) return false;
    return decision.penale ? sezione.includes("PENAL") : sezione.includes("CIVIL");
  });
  return matching.length === 1 ? matching[0] : null;
}
