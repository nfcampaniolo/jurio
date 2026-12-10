/**
 * Testi del registro attività del Workspace (voci scritte da functions/src/team/_activity.ts).
 * Funzioni pure, separate dal componente per poterle testare.
 */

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

export interface TeamActivityEntry {
  id: string;
  action: TeamActivityAction | string;
  actorUid: string;
  targetUid: string | null;
  targetEmail: string | null;
  details: Record<string, string | number | boolean>;
  createdAt: Date | null;
}

/** uid -> etichetta leggibile (email del membro attuale). */
export type MemberLabels = ReadonlyMap<string, string>;

const ROLE_LABELS: Record<string, string> = {
  owner: "Owner",
  "co-owner": "Co-owner",
  editor: "Editor",
  viewer: "Viewer",
};

export function roleLabel(role: unknown): string {
  return typeof role === "string" ? ROLE_LABELS[role] ?? role : "—";
}

/** Nome da mostrare per un utente: "te", l'email se è ancora nel team, altrimenti l'email mascherata salvata. */
export function personLabel(
  uid: string | null,
  maskedEmail: string | null,
  members: MemberLabels,
  currentUid: string
): string {
  if (uid && uid === currentUid) return "te";
  if (uid && members.has(uid)) return members.get(uid) ?? "";
  if (maskedEmail) return maskedEmail;
  return "un ex membro";
}

export function describeTeamActivity(
  entry: TeamActivityEntry,
  members: MemberLabels,
  currentUid: string
): string {
  const target = personLabel(entry.targetUid, entry.targetEmail, members, currentUid);
  const d = entry.details ?? {};

  switch (entry.action) {
    case "member_added":
      return `Aggiunto ${target} al Workspace`;
    case "member_joined":
      return `${capitalize(target)} è entrato con un codice invito`;
    case "member_removed":
      return d.documentsTransferred
        ? `Rimosso ${target}, con trasferimento dei suoi documenti`
        : `Rimosso ${target}`;
    case "member_left":
      return `${capitalize(target)} ha lasciato il Workspace`;
    case "role_changed":
      return `Ruolo di ${target}: ${roleLabel(d.from)} → ${roleLabel(d.to)}`;
    case "settings_updated": {
      const parts: string[] = [];
      if (typeof d.name === "string") parts.push(`nome “${d.name}”`);
      if (d.visibilityDefault === "team") parts.push("nuovi documenti visibili al team");
      if (d.visibilityDefault === "private") parts.push("nuovi documenti privati");
      return parts.length ? `Impostazioni aggiornate: ${parts.join(", ")}` : "Impostazioni aggiornate";
    }
    case "documents_shared": {
      const n = typeof d.updatedCount === "number" ? d.updatedCount : 0;
      return `Storico documenti condiviso con il team (${n} ${n === 1 ? "elemento" : "elementi"})`;
    }
    case "invite_sent":
      return `Invito inviato a ${target}`;
    case "team_deleted":
      return "Workspace chiuso";
    default:
      return "Attività registrata";
  }
}

export function actorLabel(entry: TeamActivityEntry, members: MemberLabels, currentUid: string): string {
  return `da ${personLabel(entry.actorUid, null, members, currentUid)}`;
}

const dateFormatter = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Europe/Rome",
});

export function formatActivityDate(date: Date | null): string {
  return date ? dateFormatter.format(date) : "—";
}

function capitalize(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}
