import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ files: [] as Array<Record<string, unknown>> }));
vi.mock("@functions/_deps", () => ({
  getAdminStorage: () => ({
    bucket: () => ({
      getFiles: async ({ prefix }: { prefix: string }) => [mocks.files.filter((f) => String(f.name).startsWith(prefix))],
    }),
  }),
}));

import {
  enforceActivityReportRetention,
  pseudonymizeActivityReport,
  removeUserFromActivityReports,
  removeUserFromReport,
  reportGeneratedAtMs,
} from "@functions/privacy/reportPrivacy";

interface ReportMessage {
  id: string;
  ruolo?: string;
  ora?: string;
  testo: string;
  fonti?: Array<{ documento_id: string; url: string | null }>;
}
interface ReportUser {
  uid: string;
  piano?: string;
  chat?: Array<{ id: string; titolo?: string; messaggi: ReportMessage[] }>;
  fascicoli?: Array<{ id: string; metadati: Record<string, string> }>;
}
interface TestReport {
  type: string;
  riepilogo: { utenti: number };
  utenti: ReportUser[];
  riconciliazione_legal_agent: { differenze: Array<{ uid: string; giorno: string }> };
}

function report(): TestReport {
  return {
    type: "monthly_conversations_activity",
    riepilogo: { utenti: 2 },
    utenti: [
      {
        uid: "uid-a",
        piano: "personale",
        chat: [{
          // ID con la forma di un IBAN: non deve essere toccato.
          id: "IT60X0542811101000000123456",
          titolo: "Sfratto di Mario Rossi",
          messaggi: [
            { id: "m1", ruolo: "utente", ora: "2026-10-20T10:00:00.000Z", testo: "Il cliente Mario Rossi, mario.rossi@studio.it, chiede…" },
            { id: "m2", ruolo: "assistente", testo: "Rossi può opporsi.", fonti: [{ documento_id: "doc-1", url: null }] },
          ],
        }],
        fascicoli: [{ id: "f1", metadati: { cliente: "Mario Rossi" } }],
      },
      { uid: "uid-b", chat: [{ id: "c2", messaggi: [{ id: "m3", testo: "Nessun dato personale" }] }] },
    ],
    riconciliazione_legal_agent: { differenze: [{ uid: "uid-a", giorno: "2026-10-20" }, { uid: "uid-b", giorno: "2026-10-21" }] },
  };
}

describe("pseudonymizeActivityReport", () => {
  it("pseudonimizza solo i testi, con lo stesso segnaposto per la stessa persona, e lascia ID e uid", () => {
    const result = pseudonymizeActivityReport(report());
    const [userA, userB] = result.utenti;
    const chat = userA.chat![0];

    expect(chat.titolo).toBe("Sfratto di {NOME_1}");
    expect(chat.messaggi[0].testo).toBe("Il cliente {NOME_1}, {EMAIL_1}, chiede…");
    expect(chat.messaggi[1].testo).toBe("{COGNOME_1} può opporsi.");
    expect(userA.fascicoli![0].metadati).toEqual({ cliente: "{NOME_1}" });

    expect(userA.uid).toBe("uid-a");
    expect(chat.id).toBe("IT60X0542811101000000123456");
    expect(chat.messaggi[0].ora).toBe("2026-10-20T10:00:00.000Z");
    expect(chat.messaggi[1].fonti).toEqual([{ documento_id: "doc-1", url: null }]);
    expect(userB.chat![0].messaggi[0].testo).toBe("Nessun dato personale");
    expect(result.testi_pseudonimizzati).toBe(true);
  });
});

describe("removeUserFromReport", () => {
  it("toglie l'utente ovunque compaia e lascia gli altri", () => {
    const value = report();
    expect(removeUserFromReport(value, "uid-a")).toBe(true);
    expect(value.utenti.map((u) => u.uid)).toEqual(["uid-b"]);
    expect(value.riconciliazione_legal_agent.differenze).toEqual([{ uid: "uid-b", giorno: "2026-10-21" }]);
    expect(removeUserFromReport(value, "uid-assente")).toBe(false);
  });
});

describe("reportGeneratedAtMs", () => {
  it("usa il mese del nome del file, non la data di creazione dell'oggetto", () => {
    expect(new Date(reportGeneratedAtMs({ name: "reports/conversations/monthly/2026_11.json", metadata: { timeCreated: "2026-12-18T00:00:00Z" } })!).toISOString())
      .toBe("2026-12-01T00:00:00.000Z");
    expect(new Date(reportGeneratedAtMs({ name: "reports/deep_analysis/monthly/2026_12.json" })!).toISOString())
      .toBe("2027-01-01T00:00:00.000Z");
  });
});

function storedFile(name: string, content: unknown) {
  return {
    name,
    download: vi.fn(async () => [Buffer.from(JSON.stringify(content))]),
    save: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  };
}

describe("report in Storage", () => {
  beforeEach(() => {
    mocks.files = [];
  });

  it("cancella i report oltre 90 giorni e pseudonimizza quelli precedenti alla modifica", async () => {
    const old = storedFile("reports/conversations/monthly/2026_08.json", report());
    const legacy = storedFile("reports/conversations/monthly/2026_11.json", report());
    const done = storedFile("reports/deep_analysis/monthly/2026_11.json", { ...report(), testi_pseudonimizzati: true });
    mocks.files = [old, legacy, done];

    const result = await enforceActivityReportRetention(Date.parse("2026-12-18T03:30:00Z"));

    expect(result).toEqual({ deleted: 1, pseudonymized: 1 });
    expect(old.delete).toHaveBeenCalled();
    expect(legacy.save).toHaveBeenCalledTimes(1);
    const saved = JSON.parse((legacy.save.mock.calls[0] as unknown as [string])[0]);
    expect(saved.testi_pseudonimizzati).toBe(true);
    expect(JSON.stringify(saved)).not.toContain("Mario Rossi");
    expect(done.save).not.toHaveBeenCalled();
  });

  it("alla cancellazione dell'account riscrive solo i report che contenevano l'utente", async () => {
    const withUser = storedFile("reports/conversations/monthly/2026_11.json", report());
    const without = storedFile("reports/deep_analysis/monthly/2026_11.json", { utenti: [{ uid: "uid-b" }] });
    mocks.files = [withUser, without];

    await expect(removeUserFromActivityReports("uid-a")).resolves.toBe(1);

    const saved = JSON.parse((withUser.save.mock.calls[0] as unknown as [string])[0]);
    expect(JSON.stringify(saved)).not.toContain("uid-a");
    expect(without.save).not.toHaveBeenCalled();
  });
});
