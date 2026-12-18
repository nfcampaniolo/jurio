import { beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-18T02:30:00Z");
const ago = (days: number) => Timestamp.fromMillis(NOW - days * DAY);

const mocks = vi.hoisted(() => {
  const state = {
    docs: {} as Record<string, Array<{ id: string; data: Record<string, unknown> }>>,
    drafts: [] as Array<{ id: string; data: Record<string, unknown> }>,
  };
  const updates: Array<{ path: string; data: Record<string, unknown> }> = [];
  const ref = (path: string) => ({ path, update: vi.fn(async (data: Record<string, unknown>) => { updates.push({ path, data }); }) });
  const collection = (name: string) => {
    const filters: string[] = [];
    const query: Record<string, unknown> = {};
    Object.assign(query, {
      where: (field: string) => { filters.push(field); return query; },
      orderBy: () => query, select: () => query, limit: () => query, startAfter: () => query,
      get: async () => {
        const list = filters.includes("status") ? state.drafts : state.docs[name] ?? [];
        const docs = list.map((d) => ({ id: d.id, data: () => d.data, ref: ref(`${name}/${d.id}`) }));
        return { size: docs.length, docs };
      },
    });
    return query;
  };
  return {
    state, updates,
    db: { collection, recursiveDelete: vi.fn(async () => undefined) },
    dispatch: vi.fn(async () => undefined),
    recipient: vi.fn(async (uid: string) => ({ email: `${uid}@example.it`, name: "Ada" })),
    reports: vi.fn(async () => ({ deleted: 0, pseudonymized: 0 })),
  };
});

vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db }));
vi.mock("@functions/email/_helper", () => ({
  dispatchMailAndNotification: mocks.dispatch,
  getAuthEmailAndName: mocks.recipient,
}));
vi.mock("@functions/privacy/reportPrivacy", () => ({ enforceActivityReportRetention: mocks.reports }));

import {
  decideRetention, enforceInactiveConversations, enforceUnfinishedDeepAnalysis, runRetention,
} from "@functions/schedules/retention.logic";

describe("decideRetention", () => {
  it("lascia le conversazioni attive negli ultimi 23 mesi", () => {
    expect(decideRetention({ updatedAt: ago(600) }, NOW)).toEqual({ action: "keep" });
  });

  it("avvisa dopo 23 mesi e cancella 30 giorni dopo, anche per le conversazioni già oltre i 24 mesi", () => {
    expect(decideRetention({ updatedAt: ago(700) }, NOW)).toEqual({ action: "notify", deleteAfterMs: NOW + 30 * DAY });
    expect(decideRetention({ updatedAt: ago(1000) }, NOW)).toEqual({ action: "notify", deleteAfterMs: NOW + 30 * DAY });
  });

  it("conta l'apertura come attività e annulla un preavviso già inviato", () => {
    expect(decideRetention({ updatedAt: ago(1000), lastOpenedAt: ago(2), retentionNoticeAt: ago(10) }, NOW))
      .toEqual({ action: "clear_notice" });
  });

  it("cancella solo dopo la data comunicata", () => {
    const notified = { updatedAt: ago(800), retentionNoticeAt: ago(31), retentionDeleteAfter: ago(1) };
    expect(decideRetention(notified, NOW)).toEqual({ action: "delete" });
    expect(decideRetention({ ...notified, retentionDeleteAfter: Timestamp.fromMillis(NOW + DAY) }, NOW)).toEqual({ action: "wait" });
  });
});

describe("enforceInactiveConversations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updates.length = 0;
    mocks.state.docs = {};
  });

  it("manda un'email per utente, segna il preavviso e cancella quelle scadute", async () => {
    mocks.state.docs = {
      chats: [
        { id: "c1", data: { user: "u1", updatedAt: ago(710) } },
        { id: "c2", data: { user: "u1", updatedAt: ago(720) } },
        { id: "c3", data: { user: "u2", updatedAt: ago(800), retentionNoticeAt: ago(31), retentionDeleteAfter: ago(1) } },
      ],
      deep_analysis_sessions: [{ id: "s1", data: { user: "u1", updatedAt: ago(715) } }],
    };

    const result = await enforceInactiveConversations(NOW);

    expect(result).toEqual({ utenti_avvisati: 1, cancellate: 1, preavvisi_annullati: 0 });
    expect(mocks.dispatch).toHaveBeenCalledTimes(1);
    const mail = (mocks.dispatch.mock.calls[0] as unknown as [{ to: string; subject: string; html: string }])[0];
    expect(mail.to).toBe("u1@example.it");
    expect(mail.html).toContain("2 conversazioni e 1 deep analysis");
    expect(mocks.updates.map((u) => u.path).sort()).toEqual(["chats/c1", "chats/c2", "deep_analysis_sessions/s1"]);
    expect(mocks.db.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({ path: "chats/c3" }));
  });

  it("se l'email non parte non segna il preavviso: si riprova la notte dopo", async () => {
    mocks.state.docs = { chats: [{ id: "c1", data: { user: "u1", updatedAt: ago(710) } }] };
    mocks.dispatch.mockRejectedValueOnce(new Error("smtp"));
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await enforceInactiveConversations(NOW);

    expect(result.utenti_avvisati).toBe(0);
    expect(mocks.updates).toEqual([]);
  });
});

describe("enforceUnfinishedDeepAnalysis", () => {
  it("cancella le bozze ferme da 30 giorni, non quelle con un job in corso", async () => {
    vi.clearAllMocks();
    mocks.state.drafts = [
      { id: "d1", data: {} },
      { id: "d2", data: { job: { status: "failed" } } },
      { id: "d3", data: { job: { status: "queued" } } },
    ];

    await expect(enforceUnfinishedDeepAnalysis(NOW)).resolves.toEqual({ bozze_cancellate: 2 });
    expect(mocks.db.recursiveDelete).toHaveBeenCalledTimes(2);
  });
});

describe("runRetention", () => {
  it("un passo che fallisce non ferma gli altri", async () => {
    vi.clearAllMocks();
    mocks.state.docs = {};
    mocks.state.drafts = [];
    mocks.reports.mockRejectedValueOnce(new Error("storage"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const summary = await runRetention(NOW);

    expect(summary).toEqual({
      conversazioni: { utenti_avvisati: 0, cancellate: 0, preavvisi_annullati: 0 },
      deep_analysis_incomplete: { bozze_cancellate: 0 },
      report: "errore",
    });
  });
});
