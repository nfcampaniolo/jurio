import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getDb } from "../_deps";
import { logSafeError } from "../_logging";
import { RETENTION } from "../privacy/retention";

/**
 * Registro attività del Workspace (audit trail visibile ai manager del team).
 *
 * - Percorso: teams/{teamId}/activity/{autoId}. Le regole consentono la lettura solo a owner e
 *   co-owner del team (e agli admin); nessuna scrittura dal client.
 * - Scritto solo dalle Cloud Functions, quando possibile nella stessa transazione/batch
 *   dell'operazione registrata, così l'evento esiste se e solo se l'operazione è avvenuta.
 * - Dati minimi (compilance/logging/05): UID, azione, esito implicito (successo), email solo
 *   mascherata, nessun contenuto di documenti.
 * - Alla chiusura del Workspace la sotto-collection resta: il registro della chiusura sopravvive
 *   al team e scade con la TTL su `expireAt`.
 */

export const TEAM_ACTIVITY_SUBCOLLECTION = "activity";

/**
 * Conservazione delle voci (policy TTL di Firestore sul campo `expireAt`): 12 mesi, approvati il 2026-12-18.
 */
export const TEAM_ACTIVITY_RETENTION_DAYS = RETENTION.teamActivityDays;

export type TeamActivityAction =
  | "member_added"
  | "member_joined"
  | "member_removed"
  | "member_left"
  | "role_changed"
  | "settings_updated"
  | "documents_shared"
  | "invite_sent"
  | "team_deleted";

export type TeamActivityDetails = Record<string, string | number | boolean>;

export interface TeamActivityInput {
  teamId: string;
  action: TeamActivityAction;
  actorUid: string;
  targetUid?: string;
  targetEmail?: string;
  details?: TeamActivityDetails;
}

/** "mario.rossi@studio.it" -> "ma•••@studio.it". Restituisce "" se l'input non è un'email. */
export function maskEmail(email: string | undefined | null): string {
  if (typeof email !== "string") return "";
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return "";
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  return `${local.slice(0, Math.min(2, local.length))}•••@${domain}`;
}

export function buildTeamActivity(input: TeamActivityInput, nowMs: number = Date.now()): Record<string, unknown> {
  const maskedEmail = maskEmail(input.targetEmail);
  return {
    action: input.action,
    actorUid: input.actorUid,
    targetUid: input.targetUid ?? null,
    targetEmail: maskedEmail || null,
    details: input.details ?? {},
    createdAt: FieldValue.serverTimestamp(),
    expireAt: Timestamp.fromMillis(nowMs + TEAM_ACTIVITY_RETENTION_DAYS * 24 * 60 * 60 * 1000),
  };
}

/** Riferimento a una nuova voce: da usare con tx.set / batch.set nella stessa scrittura atomica. */
export function newTeamActivityRef(teamId: string) {
  return getDb().collection("teams").doc(teamId).collection(TEAM_ACTIVITY_SUBCOLLECTION).doc();
}

/**
 * Scrittura isolata, per le operazioni che non hanno una transazione in cui includerla.
 * Non fa fallire l'operazione principale: l'errore finisce nei log come TEAM_ACTIVITY_WRITE_FAILED.
 */
export async function recordTeamActivity(input: TeamActivityInput): Promise<void> {
  try {
    await newTeamActivityRef(input.teamId).set(buildTeamActivity(input));
  } catch (error) {
    logSafeError("TEAM_ACTIVITY_WRITE_FAILED", error);
  }
}
