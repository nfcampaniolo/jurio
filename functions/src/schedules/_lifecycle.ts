import { FieldPath } from "firebase-admin/firestore";
import { getDb } from "../_deps";
import { logSafeWarning } from "../_logging";
import { usageDayKey } from "../_serviceUsage";

/** Utility condivise dalle email del ciclo di vita (rinnovi, percorso di prova). */

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Distanza minima tra due email automatiche programmate allo stesso utente (il cron gira ogni 24 ore). */
export const LIFECYCLE_COOLDOWN_MS = 20 * 60 * 60 * 1000;

/** Millisecondi da un Timestamp Firestore (o da un oggetto con toMillis); null se assente. */
export function toMillisOrNull(value: unknown): number | null {
  const maybe = value as { toMillis?: () => number } | null | undefined;
  return typeof maybe?.toMillis === "function" ? maybe.toMillis() : null;
}

/** L'utente ha disattivato le comunicazioni dal profilo (consenso "comms" esplicitamente false). */
export function isCommsOptOut(userData: FirebaseFirestore.DocumentData | undefined): boolean {
  return userData?.consents?.comms === false;
}

/** Chiamate MCP degli ultimi 30 giorni, per mostrare all'utente quanto usa Jurio dal suo assistente AI. */
export async function countMcpCalls30d(uid: string, nowMs: number): Promise<number> {
  try {
    const fromKey = usageDayKey(new Date(nowMs - 30 * DAY_MS));
    const snap = await getDb()
      .collection("mcp_usage").doc(uid).collection("days")
      .where(FieldPath.documentId(), ">=", fromKey)
      .get();
    let total = 0;
    snap.forEach((doc) => {
      const calls = doc.data()?.calls;
      if (typeof calls === "number" && calls > 0) total += calls;
    });
    return total;
  } catch (error) {
    logSafeWarning("LIFECYCLE_MCP_USAGE_READ_FAILED", error);
    return 0;
  }
}

/** Numero di token OAuth MCP emessi all'utente, fino a `max` (basta sapere se sono 0, 1 o più). */
export async function countMcpTokens(uid: string, max = 2): Promise<number> {
  const snap = await getDb().collection("oauth_tokens").where("user", "==", uid).limit(max).get();
  return snap.size;
}
