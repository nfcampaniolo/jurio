import { getAdminStorage } from "../_deps";
import { logSafeWarning } from "../_logging";
import { PseudonymizationVault } from "./pseudonymization";
import { RETENTION, daysToMs } from "./retention";

/**
 * Privacy dei report mensili di attività (reports/{tipo}/monthly/{AAAA_MM}.json):
 * - i testi degli utenti sono pseudonimizzati (nomi, email, codici fiscali… → segnaposto);
 * - i report scadono dopo RETENTION.activityReportDays;
 * - alla cancellazione dell'account i dati dell'utente vengono tolti anche dai report esistenti.
 */

export const ACTIVITY_REPORT_FOLDERS = ["reports/conversations/monthly", "reports/deep_analysis/monthly"] as const;

/** Segna i report già pseudonimizzati: quelli precedenti vengono sistemati dal cron di conservazione. */
export const REPORT_PSEUDONYMIZED_FLAG = "testi_pseudonimizzati";

/** Campi che contengono testo scritto dall'utente o generato a partire da esso. */
const TEXT_KEYS = new Set([
  "testo", "titolo", "quesito", "motivo", "direttiva_hitl", "messaggio", "metadati", "risultato",
]);

/**
 * Identificativi e riferimenti tecnici: restano invariati anche dentro un campo di testo
 * (un ID di Firestore può avere la forma di un IBAN e verrebbe sostituito per errore).
 */
const ID_KEY = /^(?:id|uid|user|url|link|ecli|urn)$|_id$|Ids?$|_ids?$|_url$/i;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Slot = { parent: Record<string, Json> | Json[]; key: string | number };

function collectTextSlots(value: Json, inText: boolean, slots: Slot[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      if (typeof item === "string") {
        if (inText) slots.push({ parent: value, key: index });
      } else {
        collectTextSlots(item, inText, slots);
      }
    });
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    if (ID_KEY.test(key)) continue;
    const childInText = inText || TEXT_KEYS.has(key);
    if (typeof item === "string") {
      if (childInText) slots.push({ parent: value, key });
    } else {
      collectTextSlots(item, childInText, slots);
    }
  }
}

/**
 * Pseudonimizza i testi di un utente del report. Un vault per utente: la stessa persona ha lo stesso
 * segnaposto in tutte le sue conversazioni del mese, ma non si può collegare tra utenti diversi.
 * Modifica l'oggetto ricevuto.
 */
function pseudonymizeUserEntry(entry: Json): void {
  const slots: Slot[] = [];
  collectTextSlots(entry, false, slots);
  if (slots.length === 0) return;
  const read = (slot: Slot) => (slot.parent as Record<string | number, Json>)[slot.key] as string;
  const vault = new PseudonymizationVault();
  try {
    const replaced = vault.pseudonymize(slots.map(read));
    slots.forEach((slot, i) => {
      (slot.parent as Record<string | number, Json>)[slot.key] = replaced[i];
    });
  } finally {
    vault.clear();
  }
}

/** Pseudonimizza i testi di tutti gli utenti del report e lo segna come tale. Modifica l'oggetto ricevuto. */
export function pseudonymizeActivityReport<T extends { utenti?: unknown }>(
  report: T,
): T & Record<typeof REPORT_PSEUDONYMIZED_FLAG, true> {
  const users = Array.isArray(report.utenti) ? (report.utenti as Json[]) : [];
  users.forEach(pseudonymizeUserEntry);
  return Object.assign(report, { [REPORT_PSEUDONYMIZED_FLAG]: true as const });
}

/**
 * Toglie dal report ogni voce dell'utente (oggetti con `uid` uguale, a qualsiasi profondità: utenti,
 * riconciliazioni, differenze). I totali aggregati restano: sono numeri, non dati dell'utente.
 * Restituisce true se ha tolto qualcosa.
 */
export function removeUserFromReport(report: unknown, uid: string): boolean {
  let removed = false;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) {
        const item = value[i] as { uid?: unknown } | null;
        if (item && typeof item === "object" && !Array.isArray(item) && item.uid === uid) {
          value.splice(i, 1);
          removed = true;
        } else {
          visit(item);
        }
      }
      return;
    }
    if (value && typeof value === "object") Object.values(value).forEach(visit);
  };
  visit(report);
  return removed;
}

type StoredFile = {
  name: string;
  metadata?: { timeCreated?: string };
  download: () => Promise<[Buffer]>;
  save: (data: string, options: Record<string, unknown>) => Promise<unknown>;
  delete: (options?: Record<string, unknown>) => Promise<unknown>;
};

async function listActivityReports(): Promise<StoredFile[]> {
  const bucket = getAdminStorage().bucket();
  const lists = await Promise.all(
    ACTIVITY_REPORT_FOLDERS.map((folder) => bucket.getFiles({ prefix: `${folder}/` }).then(([files]) => files))
  );
  return lists.flat().filter((file) => file.name.endsWith(".json")) as unknown as StoredFile[];
}

async function readReport(file: StoredFile): Promise<Record<string, unknown> | null> {
  try {
    const [content] = await file.download();
    return JSON.parse(content.toString("utf8")) as Record<string, unknown>;
  } catch (error) {
    logSafeWarning("ACTIVITY_REPORT_READ_FAILED", error);
    return null;
  }
}

function writeReport(file: StoredFile, report: unknown): Promise<unknown> {
  return file.save(JSON.stringify(report, null, 2), { contentType: "application/json", resumable: false });
}

/** Alla cancellazione dell'account: toglie l'utente da tutti i report ancora conservati. */
export async function removeUserFromActivityReports(uid: string): Promise<number> {
  let updated = 0;
  for (const file of await listActivityReports()) {
    const report = await readReport(file);
    if (report && removeUserFromReport(report, uid)) {
      await writeReport(file, report);
      updated++;
    }
  }
  return updated;
}

/**
 * Data di generazione dal nome del file (AAAA_MM.json → primo giorno del mese successivo, quando gira
 * il cron mensile). Non si usa timeCreated: riscrivere il file (pseudonimizzazione, rimozione di un
 * utente) lo azzera e allungherebbe la conservazione.
 */
export function reportGeneratedAtMs(file: Pick<StoredFile, "name" | "metadata">): number | null {
  const match = /(\d{4})_(\d{2})\.json$/.exec(file.name);
  if (match) return Date.UTC(Number(match[1]), Number(match[2]), 1);
  const created = Date.parse(file.metadata?.timeCreated ?? "");
  return Number.isFinite(created) ? created : null;
}

/**
 * Cron di conservazione: cancella i report più vecchi di RETENTION.activityReportDays e pseudonimizza
 * quelli generati prima che i testi lo fossero.
 */
export async function enforceActivityReportRetention(nowMs = Date.now()): Promise<{ deleted: number; pseudonymized: number }> {
  const cutoffMs = nowMs - daysToMs(RETENTION.activityReportDays);
  let deleted = 0;
  let pseudonymized = 0;
  for (const file of await listActivityReports()) {
    const createdMs = reportGeneratedAtMs(file);
    if (createdMs !== null && createdMs < cutoffMs) {
      await file.delete({ ignoreNotFound: true });
      deleted++;
      continue;
    }
    const report = await readReport(file);
    if (report && report[REPORT_PSEUDONYMIZED_FLAG] !== true) {
      await writeReport(file, pseudonymizeActivityReport(report));
      pseudonymized++;
    }
  }
  return { deleted, pseudonymized };
}
