import { describe, expect, test } from "vitest";
import {
  actorLabel,
  describeTeamActivity,
  formatActivityDate,
  personLabel,
  roleLabel,
  type TeamActivityEntry,
} from "@/features/teams/teamActivityText";

const members = new Map([
  ["owner-1", "titolare@studio.it"],
  ["member-1", "collega@studio.it"],
]);

const entry = (overrides: Partial<TeamActivityEntry>): TeamActivityEntry => ({
  id: "a1",
  action: "member_added",
  actorUid: "owner-1",
  targetUid: "member-1",
  targetEmail: "co•••@studio.it",
  details: {},
  createdAt: new Date("2026-12-10T09:30:00Z"),
  ...overrides,
});

describe("teamActivityText", () => {
  test("risolve le persone: te stesso, membri attuali, ex membri", () => {
    expect(personLabel("owner-1", null, members, "owner-1")).toBe("te");
    expect(personLabel("member-1", "co•••@studio.it", members, "owner-1")).toBe("collega@studio.it");
    expect(personLabel("ex-1", "ex•••@studio.it", members, "owner-1")).toBe("ex•••@studio.it");
    expect(personLabel("ex-2", null, members, "owner-1")).toBe("un ex membro");
  });

  test("descrive ogni tipo di attività in italiano", () => {
    const cur = "owner-1";
    expect(describeTeamActivity(entry({ action: "member_added" }), members, cur)).toBe("Aggiunto collega@studio.it al Workspace");
    expect(describeTeamActivity(entry({ action: "member_joined", actorUid: "member-1" }), members, cur)).toBe(
      "Collega@studio.it è entrato con un codice invito"
    );
    expect(
      describeTeamActivity(entry({ action: "member_removed", targetUid: "ex-1", targetEmail: "ex•••@studio.it", details: { documentsTransferred: true } }), members, cur)
    ).toBe("Rimosso ex•••@studio.it, con trasferimento dei suoi documenti");
    expect(describeTeamActivity(entry({ action: "member_left" }), members, cur)).toBe("Collega@studio.it ha lasciato il Workspace");
    expect(describeTeamActivity(entry({ action: "role_changed", details: { from: "editor", to: "owner" } }), members, cur)).toBe(
      "Ruolo di collega@studio.it: Editor → Owner"
    );
    expect(
      describeTeamActivity(entry({ action: "settings_updated", targetUid: null, details: { name: "Studio Rossi", visibilityDefault: "team" } }), members, cur)
    ).toBe("Impostazioni aggiornate: nome “Studio Rossi”, nuovi documenti visibili al team");
    expect(describeTeamActivity(entry({ action: "documents_shared", details: { updatedCount: 1 } }), members, cur)).toBe(
      "Storico documenti condiviso con il team (1 elemento)"
    );
    expect(describeTeamActivity(entry({ action: "invite_sent", targetUid: null, targetEmail: "nu•••@altro.it" }), members, cur)).toBe(
      "Invito inviato a nu•••@altro.it"
    );
    expect(describeTeamActivity(entry({ action: "team_deleted" }), members, cur)).toBe("Workspace chiuso");
    expect(describeTeamActivity(entry({ action: "sconosciuta" }), members, cur)).toBe("Attività registrata");
  });

  test("indica chi ha eseguito l'operazione", () => {
    expect(actorLabel(entry({ actorUid: "owner-1" }), members, "owner-1")).toBe("da te");
    expect(actorLabel(entry({ actorUid: "member-1" }), members, "owner-1")).toBe("da collega@studio.it");
  });

  test("formatta data e ruoli", () => {
    expect(formatActivityDate(new Date("2026-12-10T09:30:00Z"))).toBe("10/12/26, 10:30");
    expect(formatActivityDate(null)).toBe("—");
    expect(roleLabel("co-owner")).toBe("Co-owner");
    expect(roleLabel(undefined)).toBe("—");
  });
});
