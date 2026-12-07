import { AREE } from "../../_constants";
import { formatSentenceDate } from "./_utils";

/**
 * Criteri di ricerca espressi dall'utente nel testo della richiesta, comuni ad agente e Deep Analysis.
 *
 * - Intervallo di date ("ante 2021", "dal 2015 al 2020"): filtro su dataSentenza.
 * - Giurisdizione esplicita ("giurisprudenza civile", "c.p.c.", "Consiglio di Stato"): filtro su organo e materia.
 * - Esclusioni ("non considerare la giurisprudenza in materia di famiglia, sanitaria..."): aree scartate
 *   dopo la ricerca, e frase rimossa dalla query vettoriale, dove avvicinerebbe proprio le materie escluse.
 */

export type Jurisdiction = "civile" | "penale" | "amministrativa";

export interface RequestFilters {
  /** Prima data ammessa, inclusa (AAAA-MM-GG). */
  dateFrom?: string;
  /** Prima data esclusa (AAAA-MM-GG): "ante 2021" → 2021-01-01. */
  dateBefore?: string;
  jurisdiction?: Jurisdiction;
  /** Valori del campo `area` da scartare. */
  excludedAreas: string[];
}

const YEAR = String.raw`((?:19|20)\d{2})`;
const RANGE = new RegExp(String.raw`\b(?:tra\s+il|fra\s+il|dal)\s+${YEAR}\s+(?:e\s+il|al)\s+${YEAR}\b`, "i");
const BEFORE = new RegExp(String.raw`\b(?:ante|prima\s+del|anterior[ie]\s+al|antecedent[ie]\s+al|precedent[ie]\s+al)\s+${YEAR}\b`, "i");
const UNTIL = new RegExp(String.raw`\b(?:fino\s+al|entro\s+il)\s+${YEAR}\b`, "i");
const AFTER = new RegExp(String.raw`\b(?:post|dopo\s+il|successiv[ie]\s+al)\s+${YEAR}\b`, "i");
const FROM = new RegExp(String.raw`\b(?:a\s+partire\s+dal|dal)\s+${YEAR}\b(?!\s+al\b)`, "i");

/** Frase di esclusione fino alla fine del periodo. */
const EXCLUSION_CLAUSE =
  /\b(?:non\s+(?:considerare|includere|citare|usare|prendere\s+in\s+considerazione)|escludi(?:endo)?|ad\s+esclusione\s+d(?:ella|el|ei|egli|i)|tranne|eccetto)\b[^.;\n]*/gi;

const AREA = (id: keyof typeof AREE) => AREE[id];
/** Parole delle esclusioni → aree da scartare. */
const EXCLUSION_TOPICS: Array<[RegExp, string[]]> = [
  [/famigli|minor|affidament|separazion|divorzi|matrimon/i, [AREA(5)]],
  [/sanitari|medic|farmac|ospedal/i, [AREA(24)]],
  [/\breat[oi]\b|penal/i, [AREA(2), AREA(3), AREA(4)]],
  [/penitenziar|41.?bis/i, [AREA(4)]],
  [/immigrazion|asilo|cittadinanz|stranier/i, [AREA(25)]],
  [/tributari|fiscal|impost/i, [AREA(22), AREA(23)]],
  [/lavor|previdenz/i, [AREA(14), AREA(15)]],
  [/amministrativ|appalt|urbanistic|ediliz/i, [AREA(16), AREA(17), AREA(18), AREA(19)]],
  [/bancari|finanziari|assicurativ/i, [AREA(13)]],
  [/successori|eredit/i, [AREA(6)]],
  [/privacy|dati\s+personali/i, [AREA(26)]],
];

const JURISDICTION_CUES: Array<[Jurisdiction, RegExp]> = [
  ["civile", /\b(?:giurisprudenza|ambito|materia|cassazione|sezion[ei]|sede|diritto|giudice)\s+civil[ei]\b|\bcivilist[ai]\b|\bc\.\s?p\.\s?c\.|codice\s+di\s+procedura\s+civile|\bcomparsa\b|\baffidament\w*[^.;\n]{0,60}\b(?:minor\w*|figli\w*)|\bcollocatari[oa]\b|responsabilità\s+genitoriale|\bdivorzi/i],
  ["penale", /\b(?:giurisprudenza|ambito|materia|cassazione|sezion[ei]|sede|diritto|giudice)\s+penal[ei]\b|\bc\.\s?p\.\s?p\.|codice\s+di\s+procedura\s+penale/i],
  ["amministrativa", /\b(?:giurisprudenza|giustizia|ambito|sede|giudice)\s+amministrativ[ao]\b|\bc\.\s?p\.\s?a\.|consiglio\s+di\s+stato|\bt\.?a\.?r\.?\b/i],
];

/** La query vettoriale senza le frasi di esclusione. */
export function stripExclusionClauses(text: string): string {
  return text
    .replace(EXCLUSION_CLAUSE, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;])/g, "$1")
    .replace(/([.,;])[.,;]+/g, "$1")
    .trim();
}

export function extractRequestFilters(text: string): RequestFilters {
  const filters: RequestFilters = { excludedAreas: [] };
  const yearStart = (year: number) => `${year}-01-01`;

  const range = text.match(RANGE);
  if (range) {
    const [from, to] = [Number(range[1]), Number(range[2])].sort((a, b) => a - b);
    filters.dateFrom = yearStart(from);
    filters.dateBefore = yearStart(to + 1);
  } else {
    const before = text.match(BEFORE);
    const until = text.match(UNTIL);
    const after = text.match(AFTER);
    const from = text.match(FROM);
    if (before) filters.dateBefore = yearStart(Number(before[1]));
    else if (until) filters.dateBefore = yearStart(Number(until[1]) + 1);
    if (after) filters.dateFrom = yearStart(Number(after[1]) + 1);
    else if (from) filters.dateFrom = yearStart(Number(from[1]));
  }

  const excluded = new Set<string>();
  for (const clause of text.match(EXCLUSION_CLAUSE) ?? []) {
    for (const [pattern, areas] of EXCLUSION_TOPICS) {
      if (pattern.test(clause)) areas.forEach((area) => excluded.add(area));
    }
  }
  filters.excludedAreas = Array.from(excluded);

  // Giurisdizione solo se indicata in modo univoco, fuori dalle frasi di esclusione.
  const positive = stripExclusionClauses(text);
  const matched = JURISDICTION_CUES.filter(([, pattern]) => pattern.test(positive)).map(([name]) => name);
  if (matched.length === 1) filters.jurisdiction = matched[0];

  return filters;
}

/**
 * Criteri del turno: date solo dalla richiesta corrente; giurisdizione ed esclusioni anche dai messaggi
 * precedenti dell'utente ("nel caso l'erede non si costituisce" segue una comparsa civile).
 */
export function extractConversationFilters(request: string, previousUserMessages: string[]): RequestFilters {
  const previous = extractRequestFilters(previousUserMessages.join("\n"));
  return mergeRequestFilters(extractRequestFilters(request), {
    excludedAreas: previous.excludedAreas,
    jurisdiction: previous.jurisdiction,
  });
}

export function mergeRequestFilters(...items: Array<RequestFilters | undefined>): RequestFilters {
  const merged: RequestFilters = { excludedAreas: [] };
  const areas = new Set<string>();
  for (const item of items) {
    if (!item) continue;
    if (item.dateFrom && (!merged.dateFrom || item.dateFrom > merged.dateFrom)) merged.dateFrom = item.dateFrom;
    if (item.dateBefore && (!merged.dateBefore || item.dateBefore < merged.dateBefore)) merged.dateBefore = item.dateBefore;
    if (item.jurisdiction) merged.jurisdiction = merged.jurisdiction && merged.jurisdiction !== item.jurisdiction ? undefined : item.jurisdiction;
    item.excludedAreas.forEach((area) => areas.add(area));
  }
  merged.excludedAreas = Array.from(areas);
  return merged;
}

export function hasRequestFilters(filters: RequestFilters): boolean {
  return Boolean(filters.dateFrom || filters.dateBefore || filters.jurisdiction || filters.excludedAreas.length > 0);
}

/** Inizio della giornata italiana (1° gennaio: ora solare, +01:00) per i filtri su Timestamp. */
export function romeDayStart(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00+01:00`);
}

function dateKey(value: unknown): string | null {
  const formatted = formatSentenceDate(value);
  if (!formatted) return null;
  const [day, month, year] = formatted.split("/");
  return `${year}-${month}-${day}`;
}

/** Vero se il provvedimento rispetta i criteri della richiesta. Con un filtro di date, la data deve essere nota. */
export function passesRequestFilters(data: Record<string, unknown>, filters: RequestFilters): boolean {
  if (filters.dateFrom || filters.dateBefore) {
    const date = dateKey(data.dataSentenza);
    if (!date) return false;
    if (filters.dateFrom && date < filters.dateFrom) return false;
    if (filters.dateBefore && date >= filters.dateBefore) return false;
  }

  if (typeof data.area === "string" && filters.excludedAreas.includes(data.area)) return false;

  const organo = typeof data.organo_giudicante === "string" ? data.organo_giudicante.toUpperCase() : "";
  const materia = typeof data.materia === "string" ? data.materia : "";
  switch (filters.jurisdiction) {
    case "civile":
      if (organo === "CONSIGLIO DI STATO" || ["Penale", "Amministrativo", "Contabile"].includes(materia)) return false;
      break;
    case "penale":
      if (organo === "CONSIGLIO DI STATO" || (materia !== "" && materia !== "Penale")) return false;
      break;
    case "amministrativa":
      if (organo !== "CONSIGLIO DI STATO" && materia !== "Amministrativo") return false;
      break;
    default:
      break;
  }
  return true;
}

/** Descrizione dei criteri per i messaggi all'utente e al modello. */
export function describeRequestFilters(filters: RequestFilters): string {
  const parts: string[] = [];
  const year = (iso: string) => Number(iso.slice(0, 4));
  if (filters.dateFrom && filters.dateBefore) parts.push(`dal ${year(filters.dateFrom)} al ${year(filters.dateBefore) - 1}`);
  else if (filters.dateBefore) parts.push(`anteriori al ${year(filters.dateBefore)}`);
  else if (filters.dateFrom) parts.push(`dal ${year(filters.dateFrom)}`);
  if (filters.jurisdiction) parts.push(`giurisdizione ${filters.jurisdiction}`);
  if (filters.excludedAreas.length > 0) parts.push(`escluse: ${filters.excludedAreas.join("; ")}`);
  return parts.join(", ");
}
