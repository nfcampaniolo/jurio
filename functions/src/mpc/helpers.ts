import { getAuth } from "firebase-admin/auth";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { logSafeWarning } from "../_logging";
import { consumePerMinuteFeature, consumeDailyFeature } from "../_utils";
import { anonimizzaTesto } from "./anonimizza";
import { MCP_PLAN_IDS, TESTO_PIANO_RICHIESTO } from "./pianoRichiesto";

export interface JurioDocument {
  id?: string;
  tipo_documento?: string;
  organo_giudicante?: string;
  sezione?: string;
  materia?: string;
  numero_sentenza?: string;
  /** Timestamp Firestore (lettura diretta), oggetto {_seconds} (JSON della ricerca vettoriale) o stringa ISO. */
  dataSentenza?: unknown;
  data_sentenza?: unknown;
  massima?: string;
  fattispecie_rilevante?: string;
  area?: string;
  sottocategoria?: string[];
  ecli?: string;
  urn?: string;
  [key: string]: unknown;
}

export interface DoctrineDocument {
  tipo_documento?: string;
  origine?: string;
  numero_anno?: string;
  tematica?: string;
  questione_di_diritto?: string;
  orientamento?: string;
  tipo_orientamento?: string;
  sintesi?: string;
  norme_citate?: string[];
  url_pdf?: string;
  /** "alta" se contiene la maggior parte delle parole chiave del quesito, "parziale" se è solo semanticamente vicino. */
  pertinenza?: "alta" | "parziale";
  [key: string]: unknown;
}

export interface AuthVerificationResult {
  ok: boolean;
  isError: boolean;
  text: string;
}

/** Piani con accesso al server MCP (elenco in pianoRichiesto). */
const ALLOWED_PLANS = new Set(MCP_PLAN_IDS);

export function isMcpPlanAllowed(planId: string): boolean {
  return ALLOWED_PLANS.has(planId);
}

/** Link del messaggio di piano mancante, ora in pianoRichiesto (modulo senza dipendenze). */
export { MCP_PLAN_REQUIRED_URL } from "./pianoRichiesto";

/**
 * Chi è senza piano e prova ancora a usare Jurio dal suo assistente AI è il contatto più caldo:
 * lo segniamo su register per il riepilogo giornaliero interno. Non lancia mai.
 */
async function recordMcpPlanDenial(db: Firestore, uid: string): Promise<void> {
  try {
    await db.collection("register").doc(uid).set({
      mcpDeniedLastAt: FieldValue.serverTimestamp(),
      mcpDeniedCount: FieldValue.increment(1),
    }, { merge: true });
  } catch (error) {
    logSafeWarning("MCP_PLAN_DENIAL_RECORD_FAILED", error);
  }
}

type McpUidResult = { ok: true; uid: string } | { ok: false; denial: AuthVerificationResult };

const denied = (text: string): McpUidResult => ({ ok: false, denial: { ok: false, isError: true, text } });

/** Utente del token MCP (token OAuth del connettore, o ID token Firebase per compatibilità). */
export async function resolveMcpUid(authHeader: string, db: Firestore): Promise<McpUidResult> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return denied("Sessione Jurio non valida o token assente. Verifica l'autenticazione OAuth e ricollega il connettore.");
  }

  const token = authHeader.replace("Bearer ", "").trim();
  if (!token) {
    return denied("Token di autenticazione non valido.");
  }

  const tokenSnap = await db.collection("oauth_tokens").doc(token).get();

  if (tokenSnap.exists) {
    const tokenData = tokenSnap.data();
    const expiresAt = tokenData?.expiresAt;

    if (
      !tokenData?.user ||
      !expiresAt ||
      typeof expiresAt.toDate !== "function" ||
      expiresAt.toDate() <= new Date()
    ) {
      return denied("Token OAuth non valido o scaduto. Ricollega il connettore Jurio.");
    }

    return { ok: true, uid: String(tokenData.user) };
  }

  // Compatibilità con richieste autenticate mediante Firebase ID token.
  try {
    const decodedToken = await getAuth().verifyIdToken(token);
    if (!decodedToken.uid) return denied("Accesso negato: impossibile identificare l'utente.");
    return { ok: true, uid: decodedToken.uid };
  } catch {
    return denied("Token di autenticazione non valido o scaduto.");
  }
}

/**
 * Verifica l'autenticazione dell'utente, la validità del piano e i limiti di frequenza (rate limiting).
 */
export async function verifyPlanAndLimits(
  authHeader: string,
  db: Firestore
): Promise<AuthVerificationResult> {
  const resolved = await resolveMcpUid(authHeader, db);
  if (!resolved.ok) return resolved.denial;
  const { uid } = resolved;

  const limits = { perMinute: 20, perDay: 200 };

  try {
    const [userSnap] = await Promise.all([
      db.collection("register").doc(uid).get(),
      consumePerMinuteFeature(uid, "research" as unknown as Parameters<typeof consumePerMinuteFeature>[1], limits.perMinute),
      consumeDailyFeature(uid, "research" as unknown as Parameters<typeof consumeDailyFeature>[1], limits.perDay),
    ]);

    if (!userSnap.exists) {
      return {
        ok: false,
        isError: true,
        text: "Errore: Account utente non trovato nel registro Jurio.",
      };
    }

    const planId = String(userSnap.data()?.planId ?? "");

    if (!isMcpPlanAllowed(planId)) {
      await recordMcpPlanDenial(db, uid);
      // Non è un errore del connettore: il modello apre la scheda dei piani invece di riferire un errore.
      return { ok: false, isError: false, text: TESTO_PIANO_RICHIESTO };
    }

    return { ok: true, isError: false, text: "Autorizzato" };
  } catch (error: unknown) {
    const errMessage = error instanceof Error ? error.message : String(error);
    if (
      errMessage.toLowerCase().includes("limit") ||
      errMessage.toLowerCase().includes("quota") ||
      (typeof error === "object" && error !== null && "status" in error && (error as { status?: number }).status === 429)
    ) {
      return {
        ok: false,
        isError: false,
        text: "Hai raggiunto il limite massimo di ricerche (orario o giornaliero) consentito dal tuo piano. Riprova più tardi.",
      };
    }
    throw error;
  }
}

const trimmed = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** Data del provvedimento in formato gg/mm/aaaa (ora italiana), o "" se assente o non leggibile. */
export function formatDataProvvedimento(value: unknown): string {
  if (typeof value === "string" && /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(value.trim())) return value.trim();
  const millis = toMillis(value);
  if (!millis) return "";
  return new Intl.DateTimeFormat("it-IT", {
    timeZone: "Europe/Rome", day: "2-digit", month: "2-digit", year: "numeric",
  }).format(new Date(millis));
}

/**
 * Scheda di un provvedimento per il modello. Sezione, data ed ECLI servono a distinguere provvedimenti con lo
 * stesso numero (es. un'ordinanza civile e una sentenza penale 28586/2026) e a verificare il filtro per sezione.
 */
export function formatDocument(doc: JurioDocument): string {
  const lines: string[] = [];
  const intestazione =
    [doc.tipo_documento, doc.organo_giudicante]
      .map(trimmed)
      .filter(Boolean)
      .join(" ") || "Provvedimento";
  const numero = trimmed(doc.numero_sentenza) || "n.d.";
  lines.push(`DOCUMENTO: ${intestazione}, N. ${numero}`);
  const sezione = trimmed(doc.sezione);
  if (sezione) lines.push(`SEZIONE: ${sezione}`);
  const materia = trimmed(doc.materia);
  if (materia) lines.push(`MATERIA: ${materia}`);
  const data = formatDataProvvedimento(doc.dataSentenza ?? doc.data_sentenza);
  if (data) lines.push(`DATA: ${data}`);
  const ecli = trimmed(doc.ecli);
  if (ecli) lines.push(`ECLI: ${ecli}`);
  if (doc.massima?.trim()) lines.push(`MASSIMA: ${anonimizzaTesto(doc.massima.trim())}`);
  if (doc.fattispecie_rilevante?.trim()) {
    lines.push(`FATTISPECIE: ${anonimizzaTesto(doc.fattispecie_rilevante.trim())}`);
  }
  if (doc.id) {
    lines.push(`URL: https://jurio.it/giurisprudenza/${doc.id.trim()}`);
  }
  return lines.join("\n");
}

export function formatDoctrineDocument(doc: DoctrineDocument): string {
  const lines: string[] = [];
  lines.push(`FONTE: ${doc.tipo_documento ?? "Documento di Dottrina"} - ${doc.origine ?? "Sconosciuta"}`);
  if (doc.numero_anno) lines.push(`RIF: ${doc.numero_anno}`);
  if (doc.tematica?.trim()) lines.push(`TEMATICA: ${doc.tematica.trim()}`);
  if (doc.questione_di_diritto?.trim()) lines.push(`QUESTIONE: ${doc.questione_di_diritto.trim()}`);
  if (doc.orientamento?.trim()) lines.push(`ORIENTAMENTO (${doc.tipo_orientamento ?? "N/A"}): ${doc.orientamento.trim()}`);
  if (doc.sintesi?.trim()) lines.push(`SINTESI: ${doc.sintesi.trim()}`);
  if (doc.norme_citate && Array.isArray(doc.norme_citate) && doc.norme_citate.length > 0) {
    lines.push(`NORME CITATE: ${doc.norme_citate.join(", ")}`);
  }
  if (doc.url_pdf) {
    lines.push(`URL DOCUMENTO ORIGINALE: ${doc.url_pdf.trim()}`);
  }
  return lines.join("\n");
}

export async function findByNumeroSentenzaAdmin(
  identificativo: string,
  db: Firestore
): Promise<JurioDocument[]> {
  const cleanId = identificativo.trim();
  const match = cleanId.match(/(\d+)\/(\d+)/);
  let variazioniNumero: string[] = [];

  if (match) {
    const numeroBase = parseInt(match[1], 10);
    const anno = match[2];
    const combinazioni = new Set<string>();
    combinazioni.add(`${numeroBase}/${anno}`);
    combinazioni.add(`${String(numeroBase).padStart(2, "0")}/${anno}`);
    combinazioni.add(`${String(numeroBase).padStart(3, "0")}/${anno}`);
    combinazioni.add(`${String(numeroBase).padStart(4, "0")}/${anno}`);
    combinazioni.add(`${String(numeroBase).padStart(5, "0")}/${anno}`);
    combinazioni.add(match[0]);
    variazioniNumero = Array.from(combinazioni);
  }

  const sentencesRef = db.collection("sentences");
  const promises = [];

  if (variazioniNumero.length > 0) {
    promises.push(sentencesRef.where("numero_sentenza", "in", variazioniNumero).get());
  } else {
    promises.push(Promise.resolve({ empty: true, docs: [] }));
  }

  promises.push(sentencesRef.where("ecli", "==", cleanId).get());
  promises.push(sentencesRef.where("urn", "==", cleanId).get());

  const [snapNumero, snapEcli, snapUrn] = await Promise.all(promises);

  const uniqueDocs = new Map<string, JurioDocument>();

  [...snapNumero.docs, ...snapEcli.docs, ...snapUrn.docs].forEach((d) => {
    uniqueDocs.set(d.id, { id: d.id, ...d.data() } as JurioDocument);
  });

  return Array.from(uniqueDocs.values());
}

export async function findBySottocategoriaAdmin(
  termine: string,
  max: number,
  db: Firestore
): Promise<JurioDocument[]> {
  const original = termine.trim();
  const lower = original.toLowerCase();
  if (!lower) return [];

  // Ordinamento per data decrescente: senza orderBy Firestore restituirebbe i primi documenti per ID, cioè a caso.
  // Richiede gli indici compositi (area, dataSentenza DESC) e (sottocategoria CONTAINS, dataSentenza DESC);
  // i documenti privi di dataSentenza sono esclusi dai risultati.
  const sentencesRef = db.collection("sentences");
  const [snapArea, snapSotto] = await Promise.all([
    sentencesRef.where("area", "==", original).orderBy("dataSentenza", "desc").limit(max).get(),
    sentencesRef.where("sottocategoria", "array-contains", lower).orderBy("dataSentenza", "desc").limit(max).get(),
  ]);

  const uniqueDocs = new Map<string, JurioDocument>();
  snapArea.docs.forEach((d) => uniqueDocs.set(d.id, { id: d.id, ...d.data() } as JurioDocument));
  snapSotto.docs.forEach((d) => uniqueDocs.set(d.id, { id: d.id, ...d.data() } as JurioDocument));

  return Array.from(uniqueDocs.values())
    .sort((a, b) => toMillis(b.dataSentenza) - toMillis(a.dataSentenza))
    .slice(0, max);
}

function toMillis(value: unknown): number {
  if (value && typeof (value as { toMillis?: unknown }).toMillis === "function") {
    return (value as { toMillis: () => number }).toMillis();
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 0 : value.getTime();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  // Timestamp arrivato come JSON (risposta HTTP della ricerca vettoriale): {_seconds, _nanoseconds}.
  if (value && typeof value === "object") {
    const seconds = (value as { _seconds?: unknown; seconds?: unknown })._seconds ?? (value as { seconds?: unknown }).seconds;
    if (typeof seconds === "number" && Number.isFinite(seconds)) return seconds * 1000;
  }
  return 0;
}