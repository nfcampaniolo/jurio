import { getDb, getAdminStorage } from "../_deps";
import { logSafeError } from "../_logging";
import { mentionsAttachment } from "../genai/deepAnalysisAgent/_attachments";
import { RELEVANCE } from "../genai/_relevance";
import { pseudonymizeActivityReport } from "../privacy/reportPrivacy";
import {
  annotateAnswers, computeConversationSignals, looksInterrupted, type ConversationSignals, type ReportMessage,
} from "./_conversationSignals";

export {
  answerAnomalies, computeConversationSignals, isEmptyAnswer, LEGACY_EMPTY_ANSWER_PLACEHOLDER, looksInterrupted,
} from "./_conversationSignals";

/**
 * Report mensili di attività per il controllo qualità dell'applicativo.
 * Contengono i contenuti degli utenti, con i dati personali pseudonimizzati (privacy/reportPrivacy.ts):
 * vengono salvati in reports/ (leggibili solo dagli admin), scadono dopo RETENTION.activityReportDays e
 * alla cancellazione dell'account l'utente viene tolto anche dai report esistenti.
 *
 * - reports/conversations/monthly/{YYYY_MM}.json → chat e fascicoli (thread + messaggi)
 * - reports/deep_analysis/monthly/{YYYY_MM}.json → deep_analysis_sessions
 */

const MAX_TEXT_CHARS = 6000;
const READ_CONCURRENCY = 10;
const STUCK_JOB_MS = 30 * 60 * 1000;
const RELEVANCE_PERCENT = Math.round(RELEVANCE.confidentScore * 100);

type Plain = string | number | boolean | null | Plain[] | { [key: string]: Plain };

export interface MonthRange {
  start: Date;
  end: Date;
  meseId: string;
  meseDescrittivo: string;
}

export function getPreviousMonthRange(now: Date = new Date()): MonthRange {
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const end = new Date(now.getFullYear(), now.getMonth(), 1);
  const meseId = `${start.getFullYear()}_${String(start.getMonth() + 1).padStart(2, "0")}`;
  const raw = new Intl.DateTimeFormat("it-IT", { month: "long", year: "numeric" }).format(start);
  return { start, end, meseId, meseDescrittivo: raw.charAt(0).toUpperCase() + raw.slice(1) };
}

// ----------------------------------------------------------------------------
// Utility di normalizzazione
// ----------------------------------------------------------------------------

function toMillis(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (value && typeof (value as { toMillis?: unknown }).toMillis === "function") {
    return (value as { toMillis: () => number }).toMillis();
  }
  return null;
}

export function toIso(value: unknown): string | null {
  const ms = toMillis(value);
  return ms === null ? null : new Date(ms).toISOString();
}

/** Converte ricorsivamente un valore Firestore in JSON leggibile (Timestamp → ISO, undefined rimossi). */
export function toPlain(value: unknown): Plain {
  if (value === undefined || value === null) return null;
  const ms = toMillis(value);
  if (ms !== null) return new Date(ms).toISOString();
  if (Array.isArray(value)) return value.map(toPlain);
  if (typeof value === "object") {
    const out: Record<string, Plain> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (inner !== undefined) out[key] = toPlain(inner);
    }
    return out;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  return String(value);
}

function truncateText(value: unknown): { testo: string; troncato?: true; lunghezza_originale?: number } {
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  if (text.length <= MAX_TEXT_CHARS) return { testo: text };
  return { testo: `${text.slice(0, MAX_TEXT_CHARS)}…`, troncato: true, lunghezza_originale: text.length };
}

function secondsBetween(from: unknown, to: unknown): number | null {
  const a = toMillis(from);
  const b = toMillis(to);
  return a === null || b === null ? null : Math.round((b - a) / 1000);
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function getUserPlans(uids: string[]): Promise<Record<string, string | null>> {
  const db = getDb();
  const entries = await mapWithConcurrency(uids, READ_CONCURRENCY, async (uid) => {
    const snap = await db.collection("register").doc(uid).get();
    return [uid, snap.exists ? (snap.data()?.planId ?? null) : null] as const;
  });
  return Object.fromEntries(entries);
}

async function saveReport(path: string, report: unknown): Promise<void> {
  await getAdminStorage().bucket().file(path).save(JSON.stringify(report, null, 2), {
    contentType: "application/json",
    metadata: { cacheControl: "private, no-store" },
  });
}

// ----------------------------------------------------------------------------
// Report 1: chat e fascicoli
// ----------------------------------------------------------------------------

function summarizeSource(source: unknown): Plain {
  if (!source || typeof source !== "object") return toPlain(source);
  const s = source as Record<string, unknown>;
  return toPlain({
    tipo: s._type ?? null,
    identificativo: s.identificativo ?? s.titolo ?? s.title ?? null,
    numero_sentenza: s.numero_sentenza ?? null,
    documento_id: s.documento_id ?? null,
    organo_giudicante: s.organo_giudicante ?? null,
    data_pubblicazione: s.data_pubblicazione ?? null,
    match_percentage: s.match_percentage ?? null,
    lettura: s.lettura ?? null,
    // Solo le fonti web e le ricerche puntuali (URN) hanno un indirizzo: per l'archivio interno vale documento_id.
    url: s.url_riferimento ?? s.url ?? s.link ?? null,
  });
}

function mapMessage(doc: FirebaseFirestore.QueryDocumentSnapshot): ReportMessage {
  const data = doc.data();
  const role = String(data.role ?? "user");
  const message: ReportMessage = {
    id: doc.id,
    ora: toIso(data.timestamp ?? data.createdAt),
    ruolo: role === "model" ? "assistente" : role === "user" ? "utente" : role,
    ...truncateText(data.content),
  };
  if (data.migrated) message.migrato = true;
  if (role === "model") {
    message.fonti = (Array.isArray(data.sources) ? data.sources.map(summarizeSource) : []) as ReportMessage["fonti"];
    if (typeof data.finishReason === "string") message.motivo_fine = data.finishReason;
    // Sul testo completo, non su quello troncato per il report.
    if (data.incomplete === true || looksInterrupted(String(data.content ?? ""))) message.interrotta = true;
    if (data.telemetry && typeof data.telemetry === "object") message.telemetria = toPlain(data.telemetry) as ReportMessage["telemetria"];
    const feedback = (data.feedback ?? null) as { voto?: unknown; motivo?: unknown; aggiornatoIl?: unknown } | null;
    if (feedback && (feedback.voto === "su" || feedback.voto === "giu")) {
      message.feedback = { voto: feedback.voto, motivo: typeof feedback.motivo === "string" ? feedback.motivo : null, ora: toIso(feedback.aggiornatoIl) };
    }
  }
  return message;
}

async function readMessagesInRange(
  ref: FirebaseFirestore.CollectionReference,
  range: MonthRange
): Promise<ReportMessage[]> {
  const snap = await ref
    .where("timestamp", ">=", range.start)
    .where("timestamp", "<", range.end)
    .orderBy("timestamp", "asc")
    .get();
  return annotateAnswers(snap.docs.map(mapMessage));
}

/**
 * Data di creazione: `createdAt` dal dicembre 2026 (task 9); per chat e thread precedenti, che non l'hanno mai avuto,
 * l'ora del primo messaggio. `origine` dice quale delle due.
 */
async function creationTime(
  data: FirebaseFirestore.DocumentData,
  messages: FirebaseFirestore.CollectionReference | null
): Promise<{ ora: string | null; origine: "createdAt" | "primo_messaggio" | null }> {
  const created = toIso(data.createdAt);
  if (created) return { ora: created, origine: "createdAt" };
  if (!messages) return { ora: null, origine: null };
  const first = await messages.orderBy("timestamp", "asc").limit(1).get();
  const ora = first.empty ? null : toIso(first.docs[0].data().timestamp);
  return { ora, origine: ora ? "primo_messaggio" : null };
}

interface UserConversations {
  chat: Record<string, Plain>[];
  fascicoli: Record<string, Plain>[];
}

/** Piano che individua l'amministratore: i suoi utilizzi (test e manutenzione) falsano le statistiche. */
export const ADMIN_PLAN = "admin";

/** Giorno (AAAA-MM-GG) nel fuso di Roma: è la chiave dei contatori giornalieri di utilizzo. */
export function romeDay(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(iso));
}

export interface ConversationTotals {
  utenti: number;
  chat: number;
  fascicoli: number;
  thread: number;
  messaggi: number;
  risposte: number;
  risposte_vuote: number;
  risposte_interrotte: number;
  risposte_senza_fonti: number;
  domande_senza_risposta: number;
  per_anomalia: Record<string, number>;
  feedback: { su: number; giu: number; con_motivo: number };
  /** Solo risposte con telemetria (da dicembre 2026). */
  telemetria: { risposte: number; durata_media_ms: number | null; token_ingresso: number; token_uscita: number };
}

interface UserSummary {
  uid: string;
  piano: string | null;
  chat: number;
  fascicoli: number;
  thread: number;
  signals: ConversationSignals[];
  risposte: ReportMessage[];
}

function emptyTotals(): ConversationTotals {
  return {
    utenti: 0, chat: 0, fascicoli: 0, thread: 0, messaggi: 0, risposte: 0, risposte_vuote: 0, risposte_interrotte: 0,
    risposte_senza_fonti: 0, domande_senza_risposta: 0, per_anomalia: {}, feedback: { su: 0, giu: 0, con_motivo: 0 },
    telemetria: { risposte: 0, durata_media_ms: null, token_ingresso: 0, token_uscita: 0 },
  };
}

/** Somma i riepiloghi degli utenti indicati (tutti, senza admin, per piano). */
export function sumConversationTotals(users: UserSummary[]): ConversationTotals {
  const totals = emptyTotals();
  let durationSum = 0;
  for (const user of users) {
    totals.utenti += 1;
    totals.chat += user.chat;
    totals.fascicoli += user.fascicoli;
    totals.thread += user.thread;
    for (const s of user.signals) {
      totals.messaggi += s.messaggi_utente + s.messaggi_modello;
      totals.risposte += s.messaggi_modello;
      totals.risposte_vuote += s.risposte_vuote;
      totals.risposte_interrotte += s.risposte_interrotte;
      totals.risposte_senza_fonti += s.risposte_senza_fonti;
      totals.domande_senza_risposta += s.domande_senza_risposta;
      for (const [name, count] of Object.entries(s.per_anomalia)) totals.per_anomalia[name] = (totals.per_anomalia[name] ?? 0) + count;
    }
    for (const answer of user.risposte) {
      if (answer.feedback?.voto === "su") totals.feedback.su += 1;
      if (answer.feedback?.voto === "giu") totals.feedback.giu += 1;
      if (answer.feedback?.motivo) totals.feedback.con_motivo += 1;
      const t = answer.telemetria;
      if (t && typeof t.durata_ms === "number") {
        totals.telemetria.risposte += 1;
        durationSum += t.durata_ms;
        totals.telemetria.token_ingresso += t.token_ingresso ?? 0;
        totals.telemetria.token_uscita += t.token_uscita ?? 0;
      }
    }
  }
  totals.telemetria.durata_media_ms = totals.telemetria.risposte ? Math.round(durationSum / totals.telemetria.risposte) : null;
  return totals;
}

/** Totali complessivi, senza l'amministratore e per piano (piano attuale dell'utente). */
export function buildConversationSummary(users: UserSummary[]) {
  const perPiano: Record<string, ConversationTotals> = {};
  const plans = Array.from(new Set(users.map((u) => u.piano ?? "sconosciuto"))).sort((a, b) => a.localeCompare(b));
  for (const plan of plans) perPiano[plan] = sumConversationTotals(users.filter((u) => (u.piano ?? "sconosciuto") === plan));
  return {
    ...sumConversationTotals(users),
    senza_admin: sumConversationTotals(users.filter((u) => u.piano !== ADMIN_PLAN)),
    per_piano: perPiano,
  };
}

export interface UsageDay { uid: string; giorno: string; utilizzi: number }

/**
 * Confronta, per utente e giorno, gli utilizzi di legal_agent (contatori usage/{uid}/days, come nel report di utilizzo)
 * con le risposte salvate. Ogni differenza è una richiesta contata senza risposta nelle conversazioni (o viceversa).
 */
export function reconcileLegalAgentUsage(usage: UsageDay[], answers: Array<{ uid: string; ora: string | null }>) {
  const key = (uid: string, giorno: string) => `${uid}|${giorno}`;
  const rows = new Map<string, { uid: string; giorno: string; utilizzi: number; risposte: number }>();
  const row = (uid: string, giorno: string) => {
    const k = key(uid, giorno);
    if (!rows.has(k)) rows.set(k, { uid, giorno, utilizzi: 0, risposte: 0 });
    return rows.get(k)!;
  };
  for (const u of usage) row(u.uid, u.giorno).utilizzi += u.utilizzi;
  for (const a of answers) row(a.uid, a.ora ? romeDay(a.ora) : "sconosciuto").risposte += 1;
  const all = Array.from(rows.values()).sort((a, b) => a.giorno.localeCompare(b.giorno) || a.uid.localeCompare(b.uid));
  const utilizzi = all.reduce((sum, r) => sum + r.utilizzi, 0);
  const risposte = all.reduce((sum, r) => sum + r.risposte, 0);
  return { utilizzi, risposte, differenza: utilizzi - risposte, differenze: all.filter((r) => r.utilizzi !== r.risposte) };
}

/** Contatori giornalieri di legal_agent aggiornati nel periodo (stessa selezione del report di utilizzo). */
async function readLegalAgentUsage(range: MonthRange): Promise<UsageDay[]> {
  const snap = await getDb().collectionGroup("days")
    .where("updatedAt", ">=", range.start)
    .where("updatedAt", "<", range.end)
    .get();
  return snap.docs
    .filter((doc) => doc.ref.path.startsWith("usage/") && doc.id.endsWith("_legal_agent"))
    .map((doc) => ({
      uid: doc.ref.parent.parent?.id ?? "sconosciuto",
      giorno: doc.id.slice(0, doc.id.indexOf("_")),
      utilizzi: typeof doc.data().count === "number" ? doc.data().count : 0,
    }))
    .filter((u) => u.utilizzi > 0);
}

export async function buildConversationsReport(range: MonthRange) {
  const db = getDb();

  // updatedAt >= inizio mese (senza limite superiore): un'attività successiva non deve escludere quella del mese
  const [chatSnap, fascicoliSnap] = await Promise.all([
    db.collection("chats").where("updatedAt", ">=", range.start).get(),
    db.collection("fascicoli").where("updatedAt", ">=", range.start).get(),
  ]);

  const byUser: Record<string, UserConversations> = {};
  const answersByUser: Record<string, ReportMessage[]> = {};
  const bucketFor = (uid: string) => (byUser[uid] ??= { chat: [], fascicoli: [] });
  const collectAnswers = (uid: string, messages: ReportMessage[]) =>
    (answersByUser[uid] ??= []).push(...messages.filter((m) => m.ruolo === "assistente"));

  const chats = await mapWithConcurrency(chatSnap.docs, READ_CONCURRENCY, async (chatDoc) => {
    const data = chatDoc.data();
    const messagesRef = chatDoc.ref.collection("messages");
    const messaggi = await readMessagesInRange(messagesRef, range);
    const creata = messaggi.length > 0 ? await creationTime(data, messagesRef) : { ora: null, origine: null };
    return { uid: String(data.user ?? "sconosciuto"), data, id: chatDoc.id, messaggi, creata };
  });

  for (const chat of chats) {
    if (chat.messaggi.length === 0) continue;
    collectAnswers(chat.uid, chat.messaggi);
    bucketFor(chat.uid).chat.push({
      id: chat.id,
      titolo: toPlain(chat.data.title ?? null),
      creata_il: chat.creata.ora,
      creata_il_origine: chat.creata.origine,
      aggiornata_il: toIso(chat.data.updatedAt),
      segnali: toPlain(computeConversationSignals(chat.messaggi)),
      messaggi: toPlain(chat.messaggi),
    });
  }

  const fascicoli = await mapWithConcurrency(fascicoliSnap.docs, READ_CONCURRENCY, async (fascicoloDoc) => {
    const data = fascicoloDoc.data();
    const threadsSnap = await fascicoloDoc.ref.collection("threads").get();
    const threads = await mapWithConcurrency(threadsSnap.docs, READ_CONCURRENCY, async (threadDoc) => {
      const threadData = threadDoc.data();
      const messagesRef = threadDoc.ref.collection("messages");
      const messaggi = await readMessagesInRange(messagesRef, range);
      const creato = messaggi.length > 0 ? await creationTime(threadData, messagesRef) : { ora: null, origine: null };
      return { id: threadDoc.id, data: threadData, messaggi, creato };
    });
    // Fascicolo senza createdAt: il primo messaggio dei suoi thread.
    const creato = await creationTime(data, null);
    if (!creato.ora) {
      const firsts = threads.map((t) => t.creato.ora).filter((o): o is string => Boolean(o)).sort((a, b) => a.localeCompare(b));
      if (firsts[0]) Object.assign(creato, { ora: firsts[0], origine: "primo_messaggio" });
    }
    return { uid: String(data.user ?? "sconosciuto"), id: fascicoloDoc.id, data, threads, creato };
  });

  for (const fascicolo of fascicoli) {
    const activeThreads = fascicolo.threads
      .filter((t) => t.messaggi.length > 0)
      .sort((a, b) => (a.messaggi[0].ora ?? "").localeCompare(b.messaggi[0].ora ?? ""));
    const updatedInMonth = (toMillis(fascicolo.data.updatedAt) ?? 0) < range.end.getTime();
    // Senza messaggi nel mese il fascicolo resta solo se modificato nel mese (es. metadati o titolo)
    if (activeThreads.length === 0 && !updatedInMonth) continue;

    for (const t of activeThreads) collectAnswers(fascicolo.uid, t.messaggi);
    bucketFor(fascicolo.uid).fascicoli.push({
      id: fascicolo.id,
      titolo: toPlain(fascicolo.data.title ?? null),
      creato_il: fascicolo.creato.ora,
      creato_il_origine: fascicolo.creato.origine,
      aggiornato_il: toIso(fascicolo.data.updatedAt),
      condiviso_con_utenti: Array.isArray(fascicolo.data.visibleTo) ? fascicolo.data.visibleTo.length : 0,
      metadati: toPlain(fascicolo.data.metadati ?? {}),
      metadati_controllati_il: toIso(fascicolo.data.metadatiCheckedAt),
      thread_totali: fascicolo.threads.length,
      thread: activeThreads.map((t) => ({
        id: t.id,
        titolo: toPlain(t.data.title ?? null),
        creato_il: t.creato.ora,
        creato_il_origine: t.creato.origine,
        aggiornato_il: toIso(t.data.updatedAt),
        segnali: toPlain(computeConversationSignals(t.messaggi)),
        messaggi: toPlain(t.messaggi),
      })),
    });
  }

  const uids = Object.keys(byUser).sort((a, b) => a.localeCompare(b));
  const [plans, usage] = await Promise.all([
    getUserPlans(uids),
    readLegalAgentUsage(range).catch((error) => {
      logSafeError("MONTHLY_CONVERSATIONS_USAGE_READ_FAILED", error);
      return null;
    }),
  ]);
  const firstMessageTime = (entry: Record<string, Plain>) => {
    const msgs = (entry.messaggi ?? (entry.thread as Record<string, Plain>[] | undefined)?.[0]?.messaggi) as
      | Array<{ ora: string | null }>
      | undefined;
    return msgs?.[0]?.ora ?? String(entry.aggiornato_il ?? "");
  };

  const summaries: UserSummary[] = [];
  const utenti = uids.map((uid) => {
    const entry = byUser[uid];
    entry.chat.sort((a, b) => firstMessageTime(a).localeCompare(firstMessageTime(b)));
    entry.fascicoli.sort((a, b) => firstMessageTime(a).localeCompare(firstMessageTime(b)));

    const signals = [
      ...entry.chat.map((c) => c.segnali),
      ...entry.fascicoli.flatMap((f) => (f.thread as Record<string, Plain>[]).map((t) => t.segnali)),
    ] as unknown as ConversationSignals[];
    const messaggi = signals.reduce((sum, s) => sum + s.messaggi_utente + s.messaggi_modello, 0);
    summaries.push({
      uid,
      piano: plans[uid] ?? null,
      chat: entry.chat.length,
      fascicoli: entry.fascicoli.length,
      thread: entry.fascicoli.reduce((sum, f) => sum + (f.thread as unknown[]).length, 0),
      signals,
      risposte: answersByUser[uid] ?? [],
    });

    return {
      uid,
      piano: plans[uid] ?? null,
      riepilogo: { chat: entry.chat.length, fascicoli: entry.fascicoli.length, messaggi },
      chat: entry.chat,
      fascicoli: entry.fascicoli,
    };
  });

  const answers = Object.entries(answersByUser).flatMap(([uid, list]) => list.map((m) => ({ uid, ora: m.ora })));

  return {
    type: "monthly_conversations_activity",
    mese_id: range.meseId,
    mese_descrittivo: range.meseDescrittivo,
    periodo: { da: range.start.toISOString(), a: range.end.toISOString() },
    generato_il: new Date().toISOString(),
    guida_lettura: [
      "Report delle conversazioni con l'agente legale nel mese, raggruppate per utente (uid).",
      "Ogni utente ha 'chat' (conversazioni libere) e 'fascicoli' (pratiche con metadati e uno o più 'thread').",
      "I messaggi sono in ordine cronologico; ruolo 'utente' = domanda, 'assistente' = risposta del modello con le relative 'fonti'.",
      "Sono inclusi solo i messaggi del periodo; testi oltre " + MAX_TEXT_CHARS + " caratteri sono troncati ('troncato': true).",
      "'riepilogo' ha i totali di tutti gli utenti, 'riepilogo.senza_admin' esclude l'utente con piano admin (test e manutenzione) e 'riepilogo.per_piano' li divide per piano. Il piano è quello attuale dell'utente, non quello del momento della conversazione: per le risposte recenti il piano del momento è in 'telemetria.piano'.",
      "'anomalie' di ogni risposta: 'risposta_segnaposto' (vuota o 'Nessuna risposta generata.'); 'risposta_interrotta' (finisce a metà frase o su un titolo senza corpo); 'web_richiesto_senza_web' (l'utente chiede il web, nessuna fonte web e nessun avviso di ricerca web senza risultati); 'allegato_citato_senza_allegato' (la domanda cita un allegato ma la richiesta non ne aveva; per i messaggi senza telemetria: nessuna fonte tratta da documenti allegati); 'sentenza_citata_non_in_fonti' (provvedimento citato per numero assente dalle fonti; non valutabile per i messaggi le cui fonti giurisprudenziali non hanno numero, come a novembre 2026); 'punteggio_massimo_sotto_soglia' (la ricerca semantica interna non supera la soglia di pertinenza, oggi " + RELEVANCE_PERCENT + "%).",
      "'segnali' di chat e thread conta risposte vuote, interrotte, senza fonti, domande senza risposta, lunghezza media e 'per_anomalia'.",
      "'telemetria' (risposte da dicembre 2026): inizio e fine generazione, modelli, token in ingresso, in uscita e di ragionamento, ogni chiamata al modello ('generazioni'), strumenti con origine (modello o sistema), esito e durata, motivo di fine, fonti per tipo, punteggio massimo interno e soglia, web richiesto, numero di allegati, citazioni non verificate, piano. L'ora del messaggio dell'utente è l'arrivo della richiesta: la differenza con la risposta è la latenza.",
      "'feedback' di una risposta: voto ('su'/'giu'), motivo facoltativo e ora; i totali sono in 'riepilogo.feedback'.",
      "Campi che possono essere null: 'creata_il'/'creato_il' manca solo se la conversazione non ha messaggi (prima di dicembre 2026 chat e thread non avevano createdAt: si usa il primo messaggio, 'creata_il_origine': 'primo_messaggio'); 'url' delle fonti è valorizzato solo per web e ricerche puntuali (le fonti dell'archivio interno e i documenti allegati si identificano con 'documento_id'); 'data_pubblicazione' e 'numero_sentenza' mancano nei messaggi salvati prima del 7 dicembre 2026, perché la ricerca semantica non restituiva la data; 'telemetria' e 'feedback' mancano nei messaggi precedenti a dicembre 2026 o non valutati.",
      "'riconciliazione_legal_agent' confronta per utente e giorno (fuso di Roma) gli utilizzi contati di legal_agent con le risposte salvate; 'differenze' elenca i giorni che non tornano. Dal dicembre 2026 una richiesta interrotta dal browser o bloccata dal limite al minuto non resta contata.",
      "Obiettivo dell'analisi: individuare errori, risposte non pertinenti o non supportate da fonti, metadati estratti male e possibili miglioramenti.",
    ],
    riepilogo: buildConversationSummary(summaries),
    riconciliazione_legal_agent: usage ? reconcileLegalAgentUsage(usage, answers) : null,
    utenti,
  };
}

// ----------------------------------------------------------------------------
// Report 2: deep_analysis_sessions
// ----------------------------------------------------------------------------

function countSources(mappa: unknown): { favorevoli: number; contrarie: number; escluse: number } {
  const m = (mappa ?? {}) as Record<string, { fonti?: Array<{ escluso?: boolean }> } | undefined>;
  const fav = Array.isArray(m.orientamentoFavorevole?.fonti) ? m.orientamentoFavorevole!.fonti! : [];
  const con = Array.isArray(m.orientamentoContrario?.fonti) ? m.orientamentoContrario!.fonti! : [];
  return {
    favorevoli: fav.length,
    contrarie: con.length,
    escluse: [...fav, ...con].filter((f) => f?.escluso === true).length,
  };
}

export function mapDeepAnalysisSession(id: string, data: FirebaseFirestore.DocumentData, nowMs: number) {
  const job = (data.job ?? {}) as Record<string, unknown>;
  const progress = (data.progress ?? {}) as Record<string, unknown>;
  const status = String(data.status ?? "sconosciuto");
  const jobStatus = typeof job.status === "string" ? job.status : null;
  const jobRefMs = toMillis(job.startedAt) ?? toMillis(job.createdAt);
  const fonti = countSources(data.mappaDialettica);
  const hasResult = Boolean(data.inquadramento) && Boolean(data.mappaDialettica);

  const anomalie: string[] = [];
  if (jobStatus === "failed") anomalie.push("job_fallito");
  if ((jobStatus === "queued" || jobStatus === "processing") && jobRefMs !== null && nowMs - jobRefMs > STUCK_JOB_MS) {
    anomalie.push("job_bloccato");
  }
  if (typeof job.attemptCount === "number" && job.attemptCount > 1) anomalie.push("tentativi_multipli");
  if ((status === "review" || status === "completed") && !hasResult) anomalie.push("risultato_mancante");
  if (status === "completed" && !data.sintesiStrategica) anomalie.push("sintesi_mancante");
  if (hasResult && fonti.favorevoli + fonti.contrarie === 0) anomalie.push("nessuna_fonte_reperita");
  if (status === "draft" && !jobStatus) anomalie.push("sessione_mai_avviata");

  const documenti = Array.isArray(data.documentiAllegati) ? data.documentiAllegati : [];
  const jobRunning = jobStatus === "queued" || jobStatus === "processing";
  // Task 8: indagini ferme alla mappa (nessuna sintesi chiesta), allegato citato ma assente, dottrina attiva ma vuota.
  if (status === "review" && !data.sintesiStrategica && !data.synthesisRequestedAt && !jobRunning) {
    anomalie.push("in_revisione_senza_sintesi");
  }
  if (typeof data.promptOriginale === "string" && mentionsAttachment(data.promptOriginale) && documenti.length === 0) {
    anomalie.push("allegato_citato_mancante");
  }
  const config = (data.configurazione ?? {}) as Record<string, unknown>;
  const stats = ((data.mappaConcettuale ?? {}) as { stats?: Record<string, unknown> }).stats;
  if (hasResult && config.sourceDoctrine !== false && stats && stats.dottrina === 0) anomalie.push("dottrina_assente");
  const reviewMs = toMillis(data.reviewAt);

  return {
    id,
    titolo: toPlain(data.title ?? null),
    stato: status,
    creata_il: toIso(data.createdAt),
    aggiornata_il: toIso(data.updatedAt),
    quesito: truncateText(data.promptOriginale).testo,
    configurazione: toPlain(data.configurazione ?? null),
    // Il backend salva gli id come stringhe, il frontend (bozza) come oggetti.
    documenti_allegati: documenti.map((d: unknown) => {
      if (typeof d === "string") return toPlain({ id: d, nome: null });
      const doc = (d ?? {}) as Record<string, unknown>;
      return toPlain({ id: doc.id ?? null, nome: doc.nome_file ?? doc.name ?? doc.fileName ?? null });
    }),
    copertura: toPlain(data.copertura ?? null),
    giorni_in_revisione: status === "review" && reviewMs !== null ? Math.floor((nowMs - reviewMs) / 86_400_000) : null,
    ultimo_job: jobStatus
      ? toPlain({
          azione: job.action ?? null,
          stato: jobStatus,
          tentativi: job.attemptCount ?? 0,
          direttiva_hitl: job.direttivaHitl ?? null,
          in_coda_il: toIso(job.createdAt),
          avviato_il: toIso(job.startedAt),
          completato_il: toIso(job.completedAt),
          attesa_in_coda_secondi: secondsBetween(job.createdAt, job.startedAt),
          durata_secondi: secondsBetween(job.startedAt, job.completedAt),
        })
      : null,
    ultimo_progresso: toPlain({
      fase: progress.phase ?? null,
      stato: progress.status ?? null,
      messaggio: progress.message ?? null,
      aggiornato_il: toIso(progress.updatedAt),
    }),
    segnali: { anomalie, fonti },
    risultato: toPlain({
      inquadramento: data.inquadramento ?? null,
      mappaDialettica: data.mappaDialettica ?? null,
      mappaConcettuale: data.mappaConcettuale ?? null,
      fontiUsate: data.fontiUsate ?? [],
      sintesiStrategica: data.sintesiStrategica ?? null,
    }),
  };
}

export interface DeepAnalysisFunnel {
  sessioni: number;
  avviate: number;
  mappa_pronta: number;
  sintesi_richiesta: number;
  sintesi_completata: number;
  /** sintesi_completata / avviate, arrotondato a 2 decimali; null senza sessioni avviate. */
  tasso_sintesi: number | null;
}

/** Fase raggiunta da una sessione: draft → avviata → mappa pronta → sintesi richiesta → sintesi completata. */
export function deepAnalysisStage(data: FirebaseFirestore.DocumentData) {
  const status = String(data.status ?? "");
  const job = (data.job ?? {}) as Record<string, unknown>;
  const mappa = status === "review" || status === "completed" || (Boolean(data.inquadramento) && Boolean(data.mappaDialettica));
  const completata = status === "completed" && Boolean(data.sintesiStrategica);
  return {
    avviata: status !== "draft" || typeof job.status === "string",
    mappa,
    sintesiRichiesta: completata || Boolean(data.synthesisRequestedAt) || job.action === "generate_synthesis",
    completata,
  };
}

export function buildDeepAnalysisFunnel(stages: Array<ReturnType<typeof deepAnalysisStage>>): DeepAnalysisFunnel {
  const count = (pick: (s: ReturnType<typeof deepAnalysisStage>) => boolean) => stages.filter(pick).length;
  const avviate = count((s) => s.avviata);
  const completate = count((s) => s.completata);
  return {
    sessioni: stages.length,
    avviate,
    mappa_pronta: count((s) => s.mappa),
    sintesi_richiesta: count((s) => s.sintesiRichiesta),
    sintesi_completata: completate,
    tasso_sintesi: avviate ? Math.round((completate / avviate) * 100) / 100 : null,
  };
}

export async function buildDeepAnalysisReport(range: MonthRange) {
  const db = getDb();
  const snap = await db.collection("deep_analysis_sessions").where("updatedAt", ">=", range.start).get();
  const nowMs = Date.now();

  const byUser: Record<string, ReturnType<typeof mapDeepAnalysisSession>[]> = {};
  const stagesByUser: Record<string, Array<ReturnType<typeof deepAnalysisStage>>> = {};
  for (const doc of snap.docs) {
    const data = doc.data();
    const createdMs = toMillis(data.createdAt);
    if (createdMs !== null && createdMs >= range.end.getTime()) continue; // nata dopo il periodo
    const uid = String(data.user ?? "sconosciuto");
    (byUser[uid] ??= []).push(mapDeepAnalysisSession(doc.id, data, nowMs));
    (stagesByUser[uid] ??= []).push(deepAnalysisStage(data));
  }

  const uids = Object.keys(byUser).sort((a, b) => a.localeCompare(b));
  const plans = await getUserPlans(uids);
  const stagesWhere = (pick: (uid: string) => boolean) => uids.filter(pick).flatMap((uid) => stagesByUser[uid]);
  const planNames = Array.from(new Set(uids.map((uid) => plans[uid] ?? "sconosciuto"))).sort((a, b) => a.localeCompare(b));
  const flusso = {
    tutti: buildDeepAnalysisFunnel(stagesWhere(() => true)),
    senza_admin: buildDeepAnalysisFunnel(stagesWhere((uid) => plans[uid] !== ADMIN_PLAN)),
    per_piano: Object.fromEntries(planNames.map((plan) => [
      plan, buildDeepAnalysisFunnel(stagesWhere((uid) => (plans[uid] ?? "sconosciuto") === plan)),
    ])),
  };
  const perStato: Record<string, number> = {};
  const perAnomalia: Record<string, number> = {};
  let sessioni = 0;

  const utenti = uids.map((uid) => {
    const list = byUser[uid].sort((a, b) => (a.creata_il ?? "").localeCompare(b.creata_il ?? ""));
    for (const s of list) {
      sessioni++;
      perStato[s.stato] = (perStato[s.stato] ?? 0) + 1;
      for (const a of s.segnali.anomalie) perAnomalia[a] = (perAnomalia[a] ?? 0) + 1;
    }
    return { uid, piano: plans[uid] ?? null, sessioni_count: list.length, sessioni: list };
  });

  return {
    type: "monthly_deep_analysis_activity",
    mese_id: range.meseId,
    mese_descrittivo: range.meseDescrittivo,
    periodo: { da: range.start.toISOString(), a: range.end.toISOString() },
    generato_il: new Date().toISOString(),
    guida_lettura: [
      "Report delle indagini di Deep Analysis attive nel mese, raggruppate per utente (uid) e ordinate per data di creazione.",
      "Flusso: 'draft' → start_research → 'review' (inquadramento + mappaDialettica + mappaConcettuale) → eventuali refine_research → generate_synthesis → 'completed' (sintesiStrategica).",
      "'ultimo_job' descrive solo l'ultima elaborazione (non lo storico): tempi di coda, durata e tentativi.",
      "'segnali.anomalie' elenca problemi rilevati automaticamente; 'segnali.fonti' conta i precedenti favorevoli/contrari e quelli esclusi a mano dall'utente.",
      "'in_revisione_senza_sintesi': mappa pronta ma sintesi mai richiesta ('giorni_in_revisione' dal completamento della mappa); 'allegato_citato_mancante': il quesito cita un allegato ma la sessione non ne ha; 'dottrina_assente': dottrina attiva senza fonti di dottrina.",
      "'copertura' (sessioni recenti): esito della dottrina (trovata, nessun_risultato, errore, disattivata) e dell'orientamento contrario (trovato, non_trovato tra le fonti reperite, scartato_senza_fonti, nessuna_fonte).",
      "Lo stato riflette il momento di generazione del report, che può essere successivo alla fine del mese.",
      "'riepilogo.flusso' misura quanto si arriva in fondo: sessioni, avviate, mappa pronta, sintesi richiesta, sintesi completata e 'tasso_sintesi' (completate su avviate), per tutti, senza l'utente admin e per piano attuale.",
      "Obiettivo dell'analisi: valutare coerenza tra quesito e risultato, qualità e pertinenza delle fonti, errori e lentezze dei job, possibili miglioramenti.",
    ],
    riepilogo: { utenti: uids.length, sessioni, per_stato: perStato, per_anomalia: perAnomalia, flusso },
    utenti,
  };
}

// ----------------------------------------------------------------------------
// Entry point del cron
// ----------------------------------------------------------------------------

export async function computeAndSaveMonthlyActivityReports(now: Date = new Date()) {
  const range = getPreviousMonthRange(now);
  const conversationsPath = `reports/conversations/monthly/${range.meseId}.json`;
  const deepAnalysisPath = `reports/deep_analysis/monthly/${range.meseId}.json`;

  // I due report sono indipendenti: il fallimento di uno non blocca l'altro
  const [conversations, deepAnalysis] = await Promise.allSettled([
    buildConversationsReport(range).then(async (report) => {
      await saveReport(conversationsPath, pseudonymizeActivityReport(report));
      return report.riepilogo;
    }),
    buildDeepAnalysisReport(range).then(async (report) => {
      await saveReport(deepAnalysisPath, pseudonymizeActivityReport(report));
      return report.riepilogo;
    }),
  ]);

  if (conversations.status === "rejected") logSafeError("MONTHLY_CONVERSATIONS_REPORT_FAILED", conversations.reason);
  if (deepAnalysis.status === "rejected") logSafeError("MONTHLY_DEEP_ANALYSIS_REPORT_FAILED", deepAnalysis.reason);
  if (conversations.status === "rejected") throw conversations.reason;
  if (deepAnalysis.status === "rejected") throw deepAnalysis.reason;

  return {
    mese_id: range.meseId,
    conversazioni: { path: conversationsPath, ...conversations.value },
    deep_analysis: { path: deepAnalysisPath, ...deepAnalysis.value },
  };
}
