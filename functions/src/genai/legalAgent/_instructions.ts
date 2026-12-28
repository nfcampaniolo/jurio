import { JURIO_USAGE_LIMITS } from "../../_constants";
import { stripExclusionClauses } from "../tools/_retrieval";

/**
 * Istruzioni esplicite dell'utente che la risposta deve rispettare o dichiarare non eseguite (task 7).
 *
 * L'elenco è estratto dal codice, non dal modello: ogni voce produce un controllo deterministico dopo
 * la bozza (fonti reperite, testo della risposta) e, se non è soddisfatta, una dichiarazione in apertura.
 * Le istruzioni fuori da questo elenco (stile, formato) non sono verificate.
 */
export type InstructionKind =
  | "drive"
  | "ricerca_approfondita"
  | "dottrina"
  | "merito"
  | "fonti_primarie"
  | "domande"
  | "prompt";

const INSTRUCTION_PATTERNS: Array<[InstructionKind, RegExp]> = [
  // "collegati con drive avv.cofano" (5924), "dal mio Google Drive", "su OneDrive".
  ["drive", /\b(?:google\s+drive|one\s?drive|dropbox|icloud)\b|\b(?:collega\w*|accedi\w*|apri\w*|leggi\w*|prendi\w*|recupera\w*|cerca\w*|consulta\w*|dal|sul|nel|al|con|il|mio)\s+(?:(?:al|con|il|nel|sul|dal|in|a)\s+)?(?:mio\s+)?drive\b/i],
  // "Avvia una ricerca approfondita" (5924), "avvia una ricerca approfondita (deep research)" (653c).
  ["ricerca_approfondita", /\bricerca\s+approfondita\b|\bdeep\s+research\b/i],
  ["dottrina", /\bdottrin\w*/i],
  // "giurisprudenza di legittimità e di merito" (5924).
  ["merito", /\bgiurisprudenza\b[^.;\n]{0,40}\bdi\s+merito\b|\b(?:sentenz|pronunc|precedent|decision|ordinanz)\w*\s+(?:\w+\s+){0,3}di\s+merito\b|\bgiudic[ei]\s+di\s+merito\b/i],
  // "Citare fonti primarie" (ca0c, 7175).
  ["fonti_primarie", /\bfonti\s+primari\w*/i],
  // "fammi tutte le domande necessarie", "fammi una o più domande di chiarimento" (653c).
  ["domande", /\b(?:fammi|fai(?:mi)?|poni(?:mi)?|chiedimi|formula(?:mi)?|rivolgimi)\s+(?:tutte\s+)?(?:le\s+|delle\s+|alcune\s+|una\s+o\s+più\s+|qualche\s+)?domand\w*/i],
  // "crea il prompt migliore possibile" (653c).
  ["prompt", /\b(?:crea|scrivi|genera|elabora|prepara|redigi|proponi)(?:mi)?\s+(?:il|un|uno|del)\s+(?:\w+\s+){0,3}prompt\b/i],
];

/** Istruzioni esplicite della richiesta, nell'ordine di INSTRUCTION_PATTERNS; le frasi di esclusione non contano. */
export function extractUserInstructions(request: string): InstructionKind[] {
  const positive = stripExclusionClauses(request);
  return INSTRUCTION_PATTERNS.filter(([, pattern]) => pattern.test(positive)).map(([kind]) => kind);
}

/** Promemoria per il modello, in coda alla richiesta: cosa fare per ogni voce e cosa non affermare. */
export function buildInstructionChecklist(kinds: InstructionKind[]): string {
  const lines: string[] = [];
  for (const kind of kinds) {
    switch (kind) {
      case "drive":
        lines.push("- Archivi cloud (Drive): non hai accesso. Non affermare di averli consultati; usa solo i documenti allegati alla chat.");
        break;
      case "ricerca_approfondita":
        lines.push("- Ricerca approfondita: in chat esegui la ricerca ordinaria. Non affermare di aver svolto una ricerca approfondita.");
        break;
      case "dottrina":
        lines.push("- Dottrina: cita solo i contributi dottrinali presenti nei dati reperiti; se non ce ne sono, non citarne.");
        break;
      case "merito":
        lines.push("- Giurisprudenza di merito: cita come tale solo pronunce di tribunali o corti d'appello presenti nei dati reperiti; non presentare la Cassazione come giurisprudenza di merito.");
        break;
      case "fonti_primarie":
        lines.push("- Fonti primarie: per ogni dato normativo (articolo, termine, importo, decorrenza) indica la fonte reperita da cui risulta; se il dato non risulta da una fonte reperita, scrivi che non è verificato.");
        break;
      case "domande":
        lines.push("- Domande: chiudi la risposta con la sezione \"Domande per completare le informazioni\", con le domande numerate, ognuna terminata dal punto interrogativo.");
        break;
      case "prompt":
        lines.push("- Prompt: includi la sezione \"Prompt proposto\" con il testo completo del prompt richiesto.");
        break;
    }
  }
  if (lines.length === 0) return "";
  return `\n\n[ISTRUZIONI ESPLICITE DELL'UTENTE - DA RISPETTARE TUTTE]\n${lines.join("\n")}\nNon scrivere in apertura frasi sui limiti della risposta: le aggiunge il sistema.`;
}

/** Piani che includono il Deep Analysis ("Approfondimento Giurisprudenziale"). */
export function planIncludesDeepAnalysis(planId: string): boolean {
  return Object.prototype.hasOwnProperty.call(JURIO_USAGE_LIMITS.deep_analysis, planId);
}

const MERIT_COURT = /\bTRIBUNALE\b|\bAPPELLO\b|\bGIUDICE\s+DI\s+PACE\b|\bT\.?A\.?R\.?\b|\bCORTE\s+D.?ASSISE\b|\bGIUSTIZIA\s+TRIBUTARIA\b|\bCOMMISSIONE\s+TRIBUTARIA\b/i;

function hostnameOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function flattenItems(outputs: unknown[]): Array<Record<string, unknown>> {
  const items: Array<Record<string, unknown>> = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") items.push(value as Record<string, unknown>);
  };
  outputs.forEach(visit);
  return items;
}

/** Vero se l'URL è su uno dei domini delle fonti primarie (testi di legge, atti degli enti). */
export function isPrimarySourceUrl(url: unknown, primaryDomains: readonly string[]): boolean {
  const host = hostnameOf(url);
  return host !== null && primaryDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export interface TurnEvidence {
  doctrine: boolean;
  merit: boolean;
  primary: boolean;
}

/** Cosa contengono le fonti del turno rispetto alle istruzioni: dottrina, pronunce di merito, fonti primarie. */
export function collectTurnEvidence(outputs: unknown[], primaryDomains: readonly string[]): TurnEvidence {
  const items = flattenItems(outputs);
  return {
    doctrine: items.some((item) => item.sourceType === "doctrine"),
    merit: items.some((item) => {
      const court = item.court ?? item.organo_giudicante;
      return typeof court === "string" && MERIT_COURT.test(court);
    }),
    primary: items.some((item) => isPrimarySourceUrl(item.url ?? item.link, primaryDomains)),
  };
}

export interface InstructionAssessment {
  /** Frasi della riga di apertura, nell'ordine delle istruzioni. */
  limits: string[];
  /** Voce → esito, per i log (nessun contenuto dell'utente). */
  outcome: Partial<Record<InstructionKind, "eseguita" | "non_eseguibile" | "non_trovata" | "non_eseguita">>;
}

const hasQuestion = (answer: string): boolean =>
  answer.split("\n").some((line) => /\?\s*$/.test(line.replace(/[*_`]+/g, "").trim()));

/**
 * Secondo controllo, dopo la bozza: per ogni istruzione verifica fonti reperite e testo della risposta.
 * `doctrineSearchFailed`: la ricerca di dottrina è terminata con un errore (non con zero risultati).
 */
export function assessInstructions(
  kinds: InstructionKind[],
  options: {
    evidence: TurnEvidence; answer: string; planId?: string; doctrineSearchFailed?: boolean;
    /** Falso se la banca dati di dottrina non è stata interrogata: non si può dire di non aver trovato nulla. */
    doctrineSearched?: boolean;
  }
): InstructionAssessment {
  const { evidence, answer, planId } = options;
  const limits: string[] = [];
  const outcome: InstructionAssessment["outcome"] = {};
  for (const kind of kinds) {
    switch (kind) {
      case "drive":
        outcome.drive = "non_eseguibile";
        limits.push("non posso accedere al Drive né ad altri archivi cloud dalla chat: per usarne i documenti, scaricali e allegali a questa conversazione");
        break;
      case "ricerca_approfondita":
        outcome.ricerca_approfondita = "non_eseguibile";
        limits.push(planId !== undefined && !planIncludesDeepAnalysis(planId)
          ? "la ricerca approfondita non è inclusa nel tuo piano (è disponibile con il piano Business): questa risposta si basa sulla ricerca ordinaria"
          : "la ricerca approfondita non si avvia dalla chat: questa risposta si basa sulla ricerca ordinaria; per avviarla apri la sezione «Approfondimento Giurisprudenziale»");
        break;
      case "dottrina":
        outcome.dottrina = evidence.doctrine ? "eseguita" : "non_trovata";
        if (!evidence.doctrine) {
          limits.push(options.doctrineSearched === false
            ? "non ho consultato la banca dati di dottrina: la risposta non contiene dottrina"
            : options.doctrineSearchFailed
            ? "la ricerca nella banca dati di dottrina non è riuscita: la risposta non contiene dottrina"
            : "nella banca dati di dottrina non ho trovato contributi pertinenti: la risposta non contiene dottrina");
        }
        break;
      case "merito":
        outcome.merito = evidence.merit ? "eseguita" : "non_trovata";
        if (!evidence.merit) limits.push("tra le fonti reperite non c'è giurisprudenza di merito (tribunali, corti d'appello)");
        break;
      case "fonti_primarie":
        outcome.fonti_primarie = evidence.primary ? "eseguita" : "non_trovata";
        if (!evidence.primary) {
          limits.push("non ho reperito il testo ufficiale delle norme o degli atti richiesti (fonti primarie): i riferimenti normativi della risposta non sono verificati su quelle fonti e vanno controllati");
        }
        break;
      case "domande":
        outcome.domande = hasQuestion(answer) ? "eseguita" : "non_eseguita";
        if (outcome.domande === "non_eseguita") limits.push("non ho formulato le domande di chiarimento richieste");
        break;
      case "prompt":
        // Serve una sezione intitolata al prompt, non una frase che lo nomina ("non posso creare il prompt").
        outcome.prompt = /^\s*(?:#{1,6}\s+|\*\*)[^\n]*\bprompt\b/im.test(answer) ? "eseguita" : "non_eseguita";
        if (outcome.prompt === "non_eseguita") limits.push("non ho redatto il prompt richiesto");
        break;
    }
  }
  return { limits, outcome };
}

export const LIMITS_LABEL = "**Limiti di questa risposta:**";

/** Riga di apertura con le istruzioni non eseguite; vuota se non ce ne sono. */
export function buildLimitsLine(limits: string[]): string {
  if (limits.length === 0) return "";
  const text = limits.join("; ");
  return `${LIMITS_LABEL} ${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

// --- Segnaposto nei testi redatti ---------------------------------------------------------------

const PLACEHOLDER = /\[([^[\]\n]{2,80})\](?!\()/g;
const PLACEHOLDER_VERB = /^(?:inserire|indicare|specificare|completare|aggiungere)\s+/i;
const PLACEHOLDER_WORDS = /^(?:luogo|data|firma|foro|nome|cognome|indirizzo|codice\s+fiscale|c\.\s?f\.|partita\s+iva|numero|importo|città|comune|tribunale|giudice|avvocato|r\.\s?g\.)\b/i;

export interface Placeholder {
  label: string;
  count: number;
}

/** Segnaposto da compilare ("[Inserire Foro]", "[Luogo, Data]"), con il numero di occorrenze. */
export function listPlaceholders(text: string): Placeholder[] {
  const found = new Map<string, Placeholder>();
  for (const match of text.matchAll(PLACEHOLDER)) {
    const raw = match[1].trim();
    if (!PLACEHOLDER_VERB.test(raw) && !PLACEHOLDER_WORDS.test(raw)) continue;
    const label = raw.replace(PLACEHOLDER_VERB, "").trim();
    if (!label) continue;
    const key = label.toLowerCase();
    const current = found.get(key);
    if (current) current.count += 1;
    else found.set(key, { label: label.charAt(0).toUpperCase() + label.slice(1), count: 1 });
  }
  return Array.from(found.values());
}

export const PLACEHOLDER_SECTION_TITLE = "**Informazioni da fornire per completare il testo:**";

/**
 * Elenco in fondo delle informazioni mancanti, se il testo contiene segnaposto.
 * `before`: parte della risposta già consegnata (per un "Continua"), da cui contare anche i segnaposto precedenti.
 */
export function appendPlaceholderList(text: string, before = ""): string {
  const placeholders = listPlaceholders(before ? `${before}\n${text}` : text);
  if (placeholders.length === 0 || text.includes(PLACEHOLDER_SECTION_TITLE) || before.includes(PLACEHOLDER_SECTION_TITLE)) return text;
  const items = placeholders.map((item) => `- ${item.label}${item.count > 1 ? ` (${item.count} occorrenze)` : ""}`);
  return `${text.trimEnd()}\n\n---\n${PLACEHOLDER_SECTION_TITLE}\n${items.join("\n")}`;
}

// --- Concordanza nei titoli ---------------------------------------------------------------------

/** Nomi femminili singolari di atti e documenti (esclusi gli invariabili come "analisi", "sintesi"). */
const FEMININE_SINGULAR = "istanza|comparsa|memoria|citazione|diffida|querela|denuncia|relazione|nota|domanda|richiesta|opposizione|bozza|lettera|proposta|conclusione|eccezione|comunicazione|dichiarazione|procura|sentenza|ordinanza|massima";
/** Nomi maschili singolari di atti e documenti. */
const MASCULINE_SINGULAR = "ricorso|atto|parere|reclamo|appello|decreto|esposto|contratto|accordo|verbale|precetto";

// Participio passato in -ate/-ite/-ute (-ati/-iti/-uti) dopo un nome singolare: "Istanza Motivate" → "Istanza Motivata".
// Escluso se il nome segue "e" o una virgola ("Istanza e Memoria Depositate" concorda con due nomi).
const FEMININE_AGREEMENT = new RegExp(String.raw`(?<!\be\s)(?<!,\s)\b(${FEMININE_SINGULAR})(\s+)(\p{L}+?[aiu]t)([ei])\b`, "giu");
const MASCULINE_AGREEMENT = new RegExp(String.raw`(?<!\be\s)(?<!,\s)\b(${MASCULINE_SINGULAR})(\s+)(\p{L}+?[aiu]t)([aei])\b`, "giu");

const isHeading = (line: string): boolean => /^\s*#{1,6}\s/.test(line) || /^\s*\*\*[^*]+\*\*\s*$/.test(line);

function fixAgreement(line: string): string {
  const withCase = (ending: string, original: string) => (original === original.toUpperCase() ? ending.toUpperCase() : ending);
  return line
    .replace(FEMININE_AGREEMENT, (_m, noun: string, space: string, stem: string, ending: string) => `${noun}${space}${stem}${withCase("a", ending)}`)
    .replace(MASCULINE_AGREEMENT, (_m, noun: string, space: string, stem: string, ending: string) => `${noun}${space}${stem}${withCase("o", ending)}`);
}

/**
 * Corregge nei titoli (righe "#" o interamente in grassetto) l'accordo del participio con il nome dell'atto.
 * Non è un correttore ortografico: copre solo questo errore, il refuso osservato in 5924.
 */
export function fixHeadingAgreement(text: string): string {
  return text.split("\n").map((line) => (isHeading(line) ? fixAgreement(line) : line)).join("\n");
}

/** Lo stesso controllo per un titolo su una riga (titolo della chat). */
export function fixTitleAgreement(title: string): string {
  return fixAgreement(title);
}
