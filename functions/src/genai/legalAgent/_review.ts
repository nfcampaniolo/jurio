import { z } from "zod";
import { formatTodayForPrompt } from "./_prompts";

/**
 * Revisione di un atto allegato ("analizza il documento e dimmi se vi sono errori").
 *
 * Il modello restituisce i rilievi in forma strutturata; il codice li verifica sul testo estratto
 * e li impagina in tre livelli. Un "errore" resta tale solo con due citazioni letterali, presenti
 * nel testo e diverse nella sostanza: un errore dichiarato con sicurezza e non vero è peggio di
 * nessuna segnalazione.
 */

const REVIEW_TARGET =
  /\b(?:error[ei]|refus[oi]|incongruenz[ae]|discordanz[ae]|inesattezz[ae]|imprecision[ei]|contraddizion[ei])\b/i;
const REVIEW_CUE =
  /\b(?:dimmi|indica(?:mi)?|segnala(?:mi)?|trova(?:mi)?|individua|evidenzia|verifica|controlla|ci\s+sono|vi\s+sono|sono\s+presenti|contiene|presenta)\b/i;
const REVIEW_VERB =
  /\b(?:revisiona|rivedi|correggi|controlla|verifica)(?:re|mi)?\s+(?:(?:l['’]|il|lo|la|questo|questa|quest['’])\s*)?(?:atto|document\w*|allegat\w*|contratto|ricorso|comparsa|citazione|pignoramento|precetto|bozza)\b/i;

/** Vero per una richiesta di controllo degli errori di un documento (da usare solo con allegati). */
export function detectDocumentReviewRequest(text: string): boolean {
  return (REVIEW_TARGET.test(text) && REVIEW_CUE.test(text)) || REVIEW_VERB.test(text);
}

export const REVIEW_LEVELS = ["errore", "sospetto", "formale"] as const;

export const ReviewOutputSchema = z.object({
  rilievi: z.array(
    z.object({
      livello: z.enum(REVIEW_LEVELS),
      titolo: z.string(),
      descrizione: z.string(),
      citazioneA: z.string().optional(),
      citazioneB: z.string().optional(),
      conseguenza: z.string().optional(),
    })
  ),
});

export type ReviewOutput = z.infer<typeof ReviewOutputSchema>;
export type ReviewFinding = ReviewOutput["rilievi"][number];

export function buildReviewInstruction(truncated: boolean): string {
  return [
    "[REVISIONE DELL'ATTO] Esamina il testo dei documenti allegati riportato sopra e restituisci solo l'oggetto JSON richiesto, con un elemento di 'rilievi' per ogni problema.",
    "Livelli:",
    "- \"errore\": un contrasto interno al testo dimostrato da due passaggi. In 'citazioneA' e 'citazioneB' copia, carattere per carattere e così come compaiono (segnaposto compresi), due citazioni brevi (al massimo 15 parole ciascuna) che mostrano il punto in cui i passaggi divergono. Le due citazioni devono essere diverse. Senza due citazioni non è un errore.",
    "- \"sospetto\": un elemento che potrebbe essere sbagliato ma non è dimostrabile dal solo testo (es. un dato da riscontrare su altri atti). Indica cosa verificare; non attribuire conseguenze giuridiche (nullità, inammissibilità, difetto di rappresentanza) e lascia vuota 'conseguenza'.",
    "- \"formale\": refusi, spaziature, maiuscole, numerazione, forme diverse dello stesso nome.",
    "Nomi: lo stesso nome scritto in ordine diverso (nome e cognome o cognome e nome), con maiuscole, apostrofi o titoli diversi (Sig., Sig.ra, Avv.) indica la stessa persona: è al massimo un rilievo \"formale\", mai un errore né un soggetto diverso. I segnaposto con lo stesso numero ({NOME_n}, {COGNOME_n}) indicano la stessa persona.",
    "Date: confrontale con la data odierna indicata nel contesto. Una data è futura solo se successiva a oggi.",
    "'conseguenza' solo per gli errori, in una frase, senza esagerarne la gravità. Riporta solo ciò che risulta dal testo; se non trovi problemi restituisci un elenco vuoto.",
    truncated
      ? "Il testo fornito è parziale per limiti di lunghezza: non trarre conclusioni su parti che non compaiono."
      : "",
  ].filter(Boolean).join("\n");
}

const APOSTROPHES = /[’‘ʼ`´]/g;
const DOUBLE_QUOTES = /[«»“”„"]/g;
const ELLIPSIS = /\s*(?:\[\s*(?:\.\.\.|…)\s*\]|\(\s*(?:\.\.\.|…)\s*\)|\.\.\.|…)\s*/;

/** Confronto letterale tollerante: maiuscole, apostrofi, virgolette, spazi, enfasi markdown. */
export function normalizeForMatch(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/­/g, "")
    .replace(/\*\*|__|\*/g, "")
    .replace(APOSTROPHES, "'")
    .replace(DOUBLE_QUOTES, "\"")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function stripWrapping(quote: string | undefined): string {
  return (quote ?? "").trim().replace(/^["'«“”‘’*]+|["'»”“’‘*]+$/g, "").trim();
}

/** Parole che non distinguono due persone o due dati: articoli, preposizioni articolate elise, titoli. */
const FORM_ONLY_WORDS = new Set(
  ("il lo la i gli le l un una uno del della dello dei degli delle dal dalla dall dell all nell sull di da a al alla " +
    "sig sigra ra signor signora sigr avv avvocato dott dottssa ssa dottoressa")
    .split(" ")
);

/** Parole significative in ordine alfabetico: due testi con la stessa "borsa" differiscono solo nella forma. */
function wordBag(text: string): string {
  return normalizeForMatch(text)
    .replace(/'/g, " ")
    .replace(/[^\p{L}\p{N}{}_ ]+/gu, " ")
    .split(/\s+/)
    .filter((word) => word && !FORM_ONLY_WORDS.has(word))
    .sort((left, right) => left.localeCompare(right))
    .join(" ");
}

const NUMERIC_DATE = /\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/g;
const FUTURE_CLAIM = /\bfutur[aeio]\b|anacronis|successiv[ae]\s+(?:a\s+oggi|alla\s+data\s+odierna)|non\s+ancora\s+(?:avvenut|scadut|trascors)/i;

function dateKeys(text: string): number[] {
  return Array.from(text.matchAll(NUMERIC_DATE), (m) => Number(m[3]) * 10_000 + Number(m[2]) * 100 + Number(m[1]))
    .filter((key) => key % 100 >= 1 && key % 100 <= 31 && Math.floor(key / 100) % 100 >= 1 && Math.floor(key / 100) % 100 <= 12);
}

function todayKey(now: Date): number {
  const [day, month, year] = formatTodayForPrompt(now).short.split("/").map(Number);
  return year * 10_000 + month * 100 + day;
}

export type ReviewDiscardReason =
  | "citazioni_mancanti"
  | "citazione_non_trovata"
  | "citazioni_identiche"
  | "data_non_futura";

export interface CheckedFinding {
  titolo: string;
  descrizione: string;
  citazioneA?: string;
  citazioneB?: string;
  conseguenza?: string;
}

export interface ReviewCheck {
  errori: CheckedFinding[];
  sospetti: CheckedFinding[];
  formali: CheckedFinding[];
  scartati: Array<{ titolo: string; livello: ReviewFinding["livello"]; motivo: ReviewDiscardReason }>;
  /** Errori dichiarati dal modello ma con citazioni che differiscono solo nella forma. */
  declassati: number;
}

export interface ReviewCheckOptions {
  /** Testo estratto dei documenti, lo stesso fornito al modello. */
  sourceText: string;
  /** Data della richiesta: una data non successiva a questa non è "futura". */
  now: Date;
  /**
   * Forma canonica applicata a testo e citazioni prima del confronto. Nel flow è la pseudonimizzazione
   * della richiesta: le varianti dello stesso nome diventano lo stesso segnaposto.
   */
  canonical?: (text: string) => string;
}

/** Verifica i rilievi sul testo: scarta gli errori non dimostrati, declassa le varianti di forma. */
export function checkReviewFindings(findings: ReviewFinding[], options: ReviewCheckOptions): ReviewCheck {
  const canonical = options.canonical ?? ((text: string) => text);
  const source = normalizeForMatch(canonical(options.sourceText));
  const today = todayKey(options.now);
  const canon = (text: string) => normalizeForMatch(canonical(text));
  const found = (quote: string) => {
    const fragments = canon(quote).split(ELLIPSIS).map((f) => f.trim()).filter(Boolean);
    return fragments.join("").length >= 3 && fragments.every((fragment) => source.includes(fragment));
  };

  const result: ReviewCheck = { errori: [], sospetti: [], formali: [], scartati: [], declassati: 0 };

  for (const finding of findings) {
    const titolo = finding.titolo.trim();
    const descrizione = finding.descrizione.trim();
    if (!titolo && !descrizione) continue;
    const quoteA = stripWrapping(finding.citazioneA);
    const quoteB = stripWrapping(finding.citazioneB);
    const discard = (motivo: ReviewDiscardReason) => result.scartati.push({ titolo, livello: finding.livello, motivo });

    // "Data futura" smentita dalla data odierna (es. 31.07.2026 in una chat del 26/11/2026).
    const claimText = [titolo, descrizione, finding.conseguenza ?? ""].join(" ");
    if (FUTURE_CLAIM.test(claimText)) {
      const dates = dateKeys([claimText, quoteA, quoteB].join(" "));
      if (dates.length > 0 && dates.every((key) => key <= today)) {
        discard("data_non_futura");
        continue;
      }
    }

    const verifiedA = quoteA && found(quoteA) ? quoteA : undefined;
    const verifiedB = quoteB && found(quoteB) ? quoteB : undefined;
    const formOnly = Boolean(verifiedA && verifiedB && wordBag(canonical(verifiedA)) === wordBag(canonical(verifiedB)));

    if (finding.livello === "errore") {
      if (!quoteA || !quoteB) {
        discard("citazioni_mancanti");
        continue;
      }
      if (!verifiedA || !verifiedB) {
        discard("citazione_non_trovata");
        continue;
      }
      if (canon(verifiedA) === canon(verifiedB)) {
        discard("citazioni_identiche");
        continue;
      }
      if (formOnly) {
        result.declassati += 1;
        result.formali.push({ titolo, descrizione, citazioneA: verifiedA, citazioneB: verifiedB });
        continue;
      }
      const conseguenza = finding.conseguenza?.trim();
      result.errori.push({ titolo, descrizione, citazioneA: verifiedA, citazioneB: verifiedB, ...(conseguenza ? { conseguenza } : {}) });
      continue;
    }

    // Sospetti e osservazioni: nessuna conseguenza giuridica, solo citazioni ritrovate nel testo.
    const target = finding.livello === "sospetto" && !formOnly ? result.sospetti : result.formali;
    target.push({
      titolo,
      descrizione,
      ...(verifiedA ? { citazioneA: verifiedA } : {}),
      ...(verifiedB ? { citazioneB: verifiedB } : {}),
    });
  }

  return result;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function renderSection(title: string, items: CheckedFinding[], emptyText: string): string {
  if (items.length === 0) return `### ${title}\n${emptyText}`;
  const lines = items.map((item, index) => {
    const head = `${index + 1}. **${oneLine(item.titolo || "Rilievo")}**${item.descrizione ? ` — ${oneLine(item.descrizione)}` : ""}`;
    const details = [
      item.citazioneA ? `   - Passaggio${item.citazioneB ? " A" : ""}: «${oneLine(item.citazioneA)}»` : "",
      item.citazioneB ? `   - Passaggio B: «${oneLine(item.citazioneB)}»` : "",
      item.conseguenza ? `   - Possibili conseguenze: ${oneLine(item.conseguenza)}` : "",
    ].filter(Boolean);
    return [head, ...details].join("\n");
  });
  return `### ${title}\n${lines.join("\n")}`;
}

/** Testo della risposta: riepilogo deterministico (il modello non può contraddire i controlli) e tre livelli. */
export function renderReview(check: ReviewCheck, options: { truncated: boolean; maxChars: number }): string {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const summary =
    `Revisione del testo allegato: ${count(check.errori.length, "errore certo", "errori certi")}, ` +
    `${count(check.sospetti.length, "punto da verificare", "punti da verificare")}, ` +
    `${count(check.formali.length, "osservazione formale", "osservazioni formali")}. ` +
    "Ogni errore certo è riportato con i due passaggi del testo che lo dimostrano.";

  const notes: string[] = [];
  if (options.truncated) {
    notes.push(`Il documento supera i ${options.maxChars.toLocaleString("it-IT")} caratteri esaminabili: le parti successive non sono state controllate.`);
  }
  if (check.declassati > 0) {
    notes.push(`${count(check.declassati, "discordanza segnalata riguarda", "discordanze segnalate riguardano")} solo la forma (ordine delle parole, maiuscole, apostrofi, titoli) ed è stata classificata come osservazione formale.`);
  }
  if (check.scartati.length > 0) {
    notes.push(`${count(check.scartati.length, "rilievo non è stato riportato", "rilievi non sono stati riportati")} perché non dimostrato da due passaggi distinti del testo o smentito dalla data odierna.`);
  }

  return [
    summary,
    renderSection("Errori certi", check.errori, "Nessun errore dimostrato da due passaggi del testo."),
    renderSection("Sospetti da verificare", check.sospetti, "Nessuno."),
    renderSection("Osservazioni formali", check.formali, "Nessuna."),
    notes.length > 0 ? `_${notes.join(" ")}_` : "",
  ].filter(Boolean).join("\n\n");
}

/** Rilievi dalla risposta del modello: output strutturato di Genkit o, in alternativa, JSON nel testo. */
export function parseReviewOutput(response: { output?: unknown; text?: unknown } | null | undefined): ReviewOutput | null {
  const candidates: unknown[] = [response?.output];
  if (typeof response?.text === "string" && response.text.trim()) {
    const raw = response.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    try {
      candidates.push(JSON.parse(raw));
    } catch {
      // testo non JSON: nessun rilievo leggibile
    }
  }
  for (const candidate of candidates) {
    const parsed = ReviewOutputSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  return null;
}
