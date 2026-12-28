import { normalizeForMatch } from "./_review";

/**
 * Ancoraggio delle citazioni giurisprudenziali alle fonti del turno.
 *
 * Due stati per ogni provvedimento reperito:
 * - "integrale": il testo è stato estratto dal PDF (readFullText) e può essere citato tra virgolette;
 * - "snippet": il modello ha visto solo sintesi/massima generate in fase di caricamento, che non sono
 *   il testo del provvedimento né una massima ufficiale; si possono solo riassumere, senza virgolette.
 *
 * Dopo la generazione il codice verifica che ogni provvedimento citato per numero sia tra le fonti
 * e che ogni passaggio virgolettato presentato come massima provenga da un testo letto per intero.
 */

export const UNVERIFIED_CITATION_MARK = "[non verificata nelle fonti]";
export const NON_LITERAL_LABEL = "Sintesi non letterale (testo integrale non letto)";
const NON_LITERAL_NOTE = "_(sintesi non letterale: testo integrale non letto)_";

export type ReadingStatus = "integrale" | "snippet";

/** "03131/2024" e "3131/2024" sono lo stesso provvedimento. */
export function decisionKey(number: string | number, year: string | number): string {
  return `${Number(number)}/${Number(year)}`;
}

export function decisionKeyFromCaseNumber(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = value.match(/(\d{1,6})\s*\/\s*((?:19|20)\d{2})/);
  return match ? decisionKey(match[1], match[2]) : null;
}

export interface TurnCitationSources {
  /** Provvedimenti reperiti nel turno, con lo stato di lettura. */
  decisions: Map<string, { status: ReadingStatus; label: string }>;
  /** Testi citabili alla lettera: testo integrale dei provvedimenti e documenti dell'utente. */
  literalTexts: string[];
}

type SourceItem = Record<string, unknown>;

function itemsOf(output: unknown): SourceItem[] {
  if (!output) return [];
  if (Array.isArray(output)) return output.filter((item): item is SourceItem => Boolean(item) && typeof item === "object");
  if (typeof output !== "object") return [];
  const record = output as Record<string, unknown>;
  const nested = record.topMatches ?? record.risultati ?? record.results;
  return Array.isArray(nested) ? itemsOf(nested) : [record];
}

/** Raccoglie i provvedimenti e i testi citabili dalle uscite degli strumenti del turno. */
export function collectTurnCitationSources(outputs: unknown[]): TurnCitationSources {
  const decisions = new Map<string, { status: ReadingStatus; label: string }>();
  const literalTexts: string[] = [];

  for (const item of outputs.flatMap(itemsOf)) {
    if (item.error) continue;
    const fullText = typeof item.fullText === "string" ? item.fullText : "";
    const isFullRead = item.lettura === "integrale" && fullText.trim().length > 0;
    if (isFullRead) literalTexts.push(fullText);
    if (item._type === "document_chunk" && typeof item.paragraphText === "string") literalTexts.push(item.paragraphText);

    const key = decisionKeyFromCaseNumber(item.caseNumber ?? item.numero_sentenza);
    if (!key) continue;
    const court = typeof (item.court ?? item.organo_giudicante) === "string" ? String(item.court ?? item.organo_giudicante) : "";
    const previous = decisions.get(key);
    decisions.set(key, {
      status: isFullRead || previous?.status === "integrale" ? "integrale" : "snippet",
      label: `${court ? `${court} ` : ""}n. ${key}`.trim(),
    });
  }
  return { decisions, literalTexts };
}

/**
 * Precedenti richiamati nel testo integrale di un provvedimento letto nel turno: la loro fonte è quel testo.
 * Non vale per i documenti dell'utente né per il web, che possono citare pronunce inesistenti.
 */
export function decisionsCitedInFullTexts(outputs: unknown[]): Set<string> {
  const keys = new Set<string>();
  for (const item of outputs.flatMap(itemsOf)) {
    if (item.error || item.lettura !== "integrale" || item.sourceType !== "case_law" || typeof item.fullText !== "string") continue;
    for (const ref of findDecisionReferences(item.fullText)) ref.keys.forEach((key) => keys.add(key));
  }
  return keys;
}

/** Regole di citazione per la sintesi, con l'elenco dei provvedimenti e del loro stato di lettura. */
export function buildCitationRules(sources: TurnCitationSources): string {
  const entries = Array.from(sources.decisions.values());
  const list = entries.length > 0
    ? entries.map((entry) => `- ${entry.label}: ${entry.status === "integrale" ? "LETTA PER INTERO" : "SOLO SNIPPET (sintesi)"}`).join("\n")
    : "- nessun provvedimento reperito in questo turno";
  return `

[REGOLE DI CITAZIONE - VINCOLANTI]
Provvedimenti reperiti in questo turno:
${list}
- Cita per numero SOLO i provvedimenti di questo elenco. Non citare provvedimenti a memoria e non attribuire principi a un "orientamento consolidato" senza indicare un provvedimento dell'elenco.
- Tra virgolette, in corsivo o come "Massima" / "Principio di diritto" puoi riportare SOLO testo copiato da un provvedimento LETTO PER INTERO.
- Per i provvedimenti SOLO SNIPPET scrivi "Dallo snippet reperito risulta che..." e riassumi senza virgolette, senza aggiungere fatti, parti o circostanze che lo snippet non riporta. La sintesi e la massima degli snippet sono generate automaticamente: non presentarle come massime ufficiali.
- Se l'utente vuole il testo esatto di un principio, indica che può chiedere la lettura integrale del provvedimento.`;
}

const MONTHS = "gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre";
const SLASH_REFERENCE = /(?<![\d/])(\d{1,6})\s*\/\s*((?:19|20)\d{2})(?![\d/])/g;
const DEL_REFERENCE = new RegExp(
  String.raw`\bn(?:\.|um\.?|r\.?)?\s*(\d{1,6})\s+del(?:l['’]\s*|\s+)(?:(\d{1,2})°?\s+(?:${MONTHS})\s+|\d{1,2}[./-]\d{1,2}[./-])?((?:19|20)\d{2})\b`,
  "gi"
);
/** Parole che introducono un provvedimento giurisdizionale nelle righe precedenti il numero. */
const DECISION_CONTEXT =
  /\b(?:sent(?:enz[ae])?|ord(?:inanz[ae])?|cass(?:azione)?|sez(?:ion[ei])?|s\.\s?u|sezioni\s+unite|consiglio\s+di\s+stato|cons\.\s*st(?:ato)?|t\.a\.r|tar|corte|tribunale|trib|pronunc[ei]a?|decision[ei]|rv)\b/i;
/**
 * Contesto immediatamente precedente che indica una norma, un atto o un numero di ruolo, non una
 * pronuncia: "legge n. 241/1990", "D.Lgs. 50/2016", "Reg. (UE) 2016/679", "R.G. 1234/2020".
 */
const NORM_BEFORE =
  /(?:\b(?:legge|l|d\.?\s*lgs|d\.?\s*l|d\.?\s*p\.?\s*r|d\.?\s*m|d\.?\s*p\.?\s*c\.?\s*m|dpcm|decreto(?:\s+(?:legislativo|legge|ministeriale))?|regolamento|reg|direttiva|dir|circolare|delibera(?:zione)?|t\.?\s*u|r\.?\s*g(?:\.?\s*n\.?\s*r)?|rgnr|ruolo|proc|p\.?\s*p|fattura|prot(?:ocollo)?)\.?\s*(?:\([^)]{1,12}\)\s*)?(?:n(?:r|um)?\.?\s*)?)$/i;

export interface DecisionReference {
  start: number;
  end: number;
  /** Chiavi accettate: "numero/anno" e, per "n. X del <data>", anche l'anno successivo (deposito). */
  keys: string[];
  raw: string;
}

/** Riferimenti a provvedimenti giurisdizionali (numero/anno), escluse norme e numeri di ruolo. */
export function findDecisionReferences(text: string): DecisionReference[] {
  const references: DecisionReference[] = [];
  const accept = (start: number, end: number, keys: string[]) => {
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    const before = text.slice(Math.max(lineStart, start - 40), start);
    if (NORM_BEFORE.test(before)) return;
    if (!DECISION_CONTEXT.test(text.slice(Math.max(lineStart, start - 90), start))) return;
    if (references.some((ref) => start < ref.end && end > ref.start)) return;
    references.push({ start, end, keys, raw: text.slice(start, end) });
  };

  for (const match of text.matchAll(DEL_REFERENCE)) {
    const start = match.index ?? 0;
    const year = Number(match[3]);
    const keys = [decisionKey(match[1], year)];
    if (match[2] !== undefined || /\d[./-]\d/.test(match[0])) keys.push(decisionKey(match[1], year + 1));
    accept(start, start + match[0].length, keys);
  }
  for (const match of text.matchAll(SLASH_REFERENCE)) {
    const start = match.index ?? 0;
    accept(start, start + match[0].length, [decisionKey(match[1], match[2])]);
  }
  return references.sort((a, b) => a.start - b.start);
}

/**
 * Provvedimenti già verificati nella conversazione: citati nelle risposte precedenti senza il marcatore di
 * citazione non verificata, oppure presenti tra le fonti salvate di quelle risposte (campo `decisioni`).
 * Senza le fonti, un "Continua" che cita un provvedimento del turno precedente lo marcherebbe come non verificato.
 */
export function decisionsFromHistory(history: Array<Record<string, unknown>> | undefined): Set<string> {
  const keys = new Set<string>();
  for (const message of history ?? []) {
    if (message.role !== "model") continue;
    if (Array.isArray(message.decisioni)) {
      for (const value of message.decisioni) {
        const key = decisionKeyFromCaseNumber(value);
        if (key) keys.add(key);
      }
    }
    if (typeof message.content !== "string") continue;
    const content = message.content;
    for (const ref of findDecisionReferences(content)) {
      if (content.slice(ref.end, ref.end + UNVERIFIED_CITATION_MARK.length + 2).includes(UNVERIFIED_CITATION_MARK)) continue;
      ref.keys.forEach((key) => keys.add(key));
    }
  }
  return keys;
}

const QUOTED = /(\*{1,2}|_)?(?:"([^"\n]{20,})"|“([^”\n]{20,})”|«([^»\n]{20,})»)\1?/g;
const MASSIMA_CONTEXT =
  /massim[ae]|principio\s+di\s+diritto|orientament|(?:la\s+)?(?:suprema\s+)?corte\s+ha\s+(?:affermato|statuito|chiarito|ribadito|precisato)|secondo\s+cui/i;
const MASSIMA_LABEL = /(?:massima(?:\s*\/\s*principio\s+di\s+diritto)?|principio\s+di\s+diritto)/i;
const ELLIPSIS = /\s*(?:\[\s*(?:\.\.\.|…)\s*\]|\(\s*(?:\.\.\.|…)\s*\)|\.\.\.|…)\s*/;
const MIN_QUOTE_WORDS = 12;

export interface CitationCheckResult {
  text: string;
  /** Riferimenti trovati nelle fonti del turno o nelle risposte precedenti. */
  verified: string[];
  /** Riferimenti assenti dalle fonti, marcati nel testo. */
  unverified: string[];
  /** Passaggi virgolettati come massima senza testo integrale letto, resi come sintesi. */
  dequoted: number;
}

/**
 * Applica le regole di citazione al testo finale:
 * 1. un passaggio virgolettato di almeno 12 parole, in un contesto di massima o accanto a un provvedimento,
 *    resta citazione solo se compare in un testo letto per intero; altrimenti perde le virgolette e
 *    l'etichetta "Massima" diventa "Sintesi non letterale";
 * 2. ogni provvedimento citato per numero/anno assente dalle fonti riceve il marcatore "[non verificata nelle fonti]".
 */
export function anchorCitations(
  text: string,
  options: { knownDecisions: Set<string>; literalTexts: string[] }
): CitationCheckResult {
  const literal = options.literalTexts.map((t) => normalizeForMatch(t)).join("\n");
  const isLiteral = (passage: string) => {
    if (!literal) return false;
    const fragments = normalizeForMatch(passage).split(ELLIPSIS).map((f) => f.trim()).filter(Boolean);
    return fragments.length > 0 && fragments.every((fragment) => literal.includes(fragment));
  };

  let dequoted = 0;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const context = lines.slice(Math.max(0, i - 2), i + 1).join("\n");
    const inMassimaContext = MASSIMA_CONTEXT.test(context) || findDecisionReferences(context).length > 0;
    if (!inMassimaContext) continue;

    let changed = false;
    const line = lines[i].replace(QUOTED, (whole, _wrap, straight, curly, guillemet) => {
      const inner: string = straight ?? curly ?? guillemet ?? "";
      if (inner.trim().split(/\s+/).length < MIN_QUOTE_WORDS || isLiteral(inner)) return whole;
      changed = true;
      dequoted += 1;
      return inner.trim();
    });
    if (!changed) continue;
    lines[i] = MASSIMA_LABEL.test(line) ? line.replace(MASSIMA_LABEL, NON_LITERAL_LABEL) : `${line} ${NON_LITERAL_NOTE}`;
  }

  let result = lines.join("\n");
  const verified = new Set<string>();
  const unverified = new Set<string>();
  const references = findDecisionReferences(result);
  for (let r = references.length - 1; r >= 0; r--) {
    const ref = references[r];
    const known = ref.keys.find((key) => options.knownDecisions.has(key));
    if (known) {
      verified.add(known);
      continue;
    }
    unverified.add(ref.keys[0]);
    if (result.slice(ref.end, ref.end + UNVERIFIED_CITATION_MARK.length + 2).includes(UNVERIFIED_CITATION_MARK)) continue;
    result = `${result.slice(0, ref.end)} ${UNVERIFIED_CITATION_MARK}${result.slice(ref.end)}`;
  }

  return { text: result, verified: Array.from(verified), unverified: Array.from(unverified), dequoted };
}
