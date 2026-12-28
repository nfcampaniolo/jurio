import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const mocks = vi.hoisted(() => ({
  requireCloudTasksOidc: vi.fn(),
  weeklyDb: { collection: vi.fn() },
  db: {
    collection: vi.fn(),
    collectionGroup: vi.fn(),
    batch: vi.fn(),
    runTransaction: vi.fn(),
  },
  getDb: vi.fn(),
  getAdmin: vi.fn(),
  getAdminAuth: vi.fn(),
  getAdminStorage: vi.fn(),
  sanitize: vi.fn((value: unknown) => value),
  calculateReportData: vi.fn(),
  enqueueMonthlyUsageEmail: vi.fn(),
  enqueueDowngradeEmail: vi.fn(),
  addStats: vi.fn(),
  where: vi.fn(),
  count: vi.fn(),
  countGet: vi.fn(),
  usageWhere: vi.fn(),
  usageGet: vi.fn(),
  usageForEach: vi.fn(),
  registerGet: vi.fn(),
  batchSet: vi.fn(),
  batchCommit: vi.fn(),
  timestampFromDate: vi.fn((date: Date) => ({ date })),
  serverTimestamp: vi.fn(() => "server-time"),
  txGet: vi.fn(),
  txSet: vi.fn(),
  userRef: { path: "users/user-1" },
  registerRef: { path: "register/user-1" },
  usageRef: { path: "register/user-1/usage/2026_09" },
  runTransaction: vi.fn(),
  authGetUser: vi.fn(),
  storageBucket: vi.fn(),
  storageFile: vi.fn(),
  storageSave: vi.fn(),
}));

const sourceRequire = createRequire(resolve(process.cwd(), "functions/src/schedules/tasks.logic.ts"));
const firestoreModule = sourceRequire("firebase-admin/firestore");
const firestorePath = resolve(
  sourceRequire.resolve("firebase-admin/firestore").replace("/lib/firestore/index.js", "/lib/esm/firestore/index.js"),
);
vi.doMock(firestorePath, async () => {
  const actual = await vi.importActual<typeof firestoreModule>(firestorePath);
  const fieldValue = Object.create(actual.FieldValue);
  Object.assign(fieldValue, { serverTimestamp: mocks.serverTimestamp });
  return {
    ...actual,
    FieldValue: fieldValue,
    getFirestore: () => mocks.weeklyDb,
  };
});

vi.mock("@functions/_deps", () => ({
  getDb: mocks.getDb,
  getAdmin: mocks.getAdmin,
  getAdminAuth: mocks.getAdminAuth,
  getAdminStorage: mocks.getAdminStorage,
  sanitize: mocks.sanitize,
}));
vi.mock("@functions/email/_helper", () => ({
  calculateReportData: mocks.calculateReportData,
  WORD_AI_MINUTES: { research: 7, case_law: 7, review: 10, redraft: 15, ask: 3 },
}));
vi.mock("@functions/schedules/_taskAuth", () => ({ requireCloudTasksOidc: mocks.requireCloudTasksOidc }));
vi.mock("@functions/email/plans/logic", () => ({
  enqueueMonthlyUsageEmail: mocks.enqueueMonthlyUsageEmail,
  enqueueDowngradeEmail: mocks.enqueueDowngradeEmail,
}));

mocks.getDb.mockReturnValue(mocks.db);
const {
  computeAndSaveMonthlyUsage,
  computeAndSaveWeeklyStats,
  downgradeEmailCoversExpiry,
  executeTasksDowngrade,
} = await import("@functions/schedules/tasks.logic");

function response() {
  return {
    status: vi.fn(function (this: unknown) { return this; }),
    json: vi.fn(function (this: unknown) { return this; }),
    send: vi.fn(function (this: unknown) { return this; }),
  };
}

function channelDoc(path: string, uid: string | undefined, data: Record<string, unknown>) {
  return {
    id: path.split("/").pop(),
    ref: { path, parent: { parent: uid ? { id: uid } : undefined } },
    data: () => data,
  };
}

function reportDoc(uid: string, id: string, count: unknown, path = `usage/${uid}/days/${id}`, parentId: string | undefined = uid) {
  return {
    id,
    ref: { path, parent: { parent: parentId ? { id: parentId } : undefined } },
    data: () => ({ count }),
  };
}

describe("scheduled aggregation and downgrade tasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.setSystemTime(new Date(2026, 9, 15, 12));
    mocks.requireCloudTasksOidc.mockResolvedValue(undefined);
    mocks.getDb.mockReturnValue(mocks.db);
    mocks.weeklyDb.collection.mockImplementation((name: string) => name === "sentences"
      ? { count: mocks.count, where: mocks.where }
      : { add: mocks.addStats });
    mocks.count.mockReturnValue({ get: mocks.countGet });
    mocks.where.mockReturnValue({ where: mocks.where, count: mocks.count });
    mocks.countGet.mockResolvedValue({ data: () => ({ count: 7 }) });
    mocks.addStats.mockResolvedValue({ id: "stats-1" });

    mocks.usageWhere.mockReturnValue({ where: mocks.usageWhere, get: mocks.usageGet });
    mocks.usageGet.mockResolvedValue({ forEach: mocks.usageForEach });
    mocks.usageForEach.mockImplementation((callback: (doc: unknown) => void) => {
      [
        reportDoc("user-1", "2026_legal_agent", 3),
        reportDoc("user-1", "2026_legal_agent", 2),
        reportDoc("user-1", "plain-id", "invalid"),
        reportDoc("not-usage", "2026_research", 99, "other/collection"),
        reportDoc("no-parent", "2026_misc", 1, "usage/no-parent/days/doc", undefined),
        reportDoc("unregistered", "2026_prompting", 4),
        // Giorno registrato prima di toolsOk: 8 ricerche − 1 errore = 7; pianiJurio e lettura testo non contano
        channelDoc("mcp_usage/user-1/days/2026-09-03", "user-1", {
          calls: 12, errors: 1, tools: { ricercasemantica: 8, pianijurio: 2, estrattoanonimizzato: 2 },
        }),
        channelDoc("mcp_usage/user-1/days/2026-09-04", "user-1", { calls: "x" }),
        // Giorno con toolsOk: 2 ricerche riuscite, 1 rifiutata; catalogoPrompt consuma "research" ma non vale tempo
        channelDoc("mcp_usage/user-1/days/2026-09-06", "user-1", {
          calls: 4, rejected: 1, tools: { ricercanormativa: 3, catalogoprompt: 1 }, toolsOk: { ricercanormativa: 2, catalogoprompt: 1 },
        }),
        channelDoc("word_usage/user-1/days/2026-09-03", "user-1", { actions: { redraft: 2, documents: 5, ask: -1 } }),
        channelDoc("word_usage/user-1/days/2026-09-05", "user-1", { actions: "broken" }),
        channelDoc("mcp_usage/orphan/days/2026-09-03", undefined, { calls: 3 }),
      ].forEach(callback);
    });
    mocks.db.collection.mockImplementation((name: string) => {
      if (name === "register") {
        return {
          doc: vi.fn((uid: string) => ({
            get: vi.fn(async () => ({ exists: uid === "user-1", data: () => ({ planId: "business" }) })),
            collection: vi.fn(() => ({ doc: vi.fn(() => mocks.usageRef) })),
          })),
        };
      }
      if (name === "users") return { doc: vi.fn(() => mocks.userRef) };
      return { add: mocks.addStats };
    });
    mocks.db.collectionGroup.mockReturnValue({ where: mocks.usageWhere });
    mocks.db.batch.mockReturnValue({ set: mocks.batchSet, commit: mocks.batchCommit });
    mocks.batchCommit.mockResolvedValue(undefined);
    mocks.getAdmin.mockReturnValue({
      firestore: {
        Timestamp: { fromDate: mocks.timestampFromDate },
        FieldValue: { serverTimestamp: mocks.serverTimestamp },
      },
    });
    mocks.getAdminAuth.mockReturnValue({ getUser: mocks.authGetUser });
    mocks.authGetUser.mockResolvedValue({ email: "user@example.test" });
    mocks.storageFile.mockReturnValue({ save: mocks.storageSave });
    mocks.storageBucket.mockReturnValue({ file: mocks.storageFile });
    mocks.getAdminStorage.mockReturnValue({ bucket: mocks.storageBucket });
    mocks.storageSave.mockResolvedValue(undefined);
    mocks.calculateReportData.mockReturnValue({
      totalTimeSavedMinutes: 10, haFattoPrompting: false, interazioniCount: 2, title: "report",
    });
    mocks.enqueueMonthlyUsageEmail.mockResolvedValue(undefined);
    mocks.enqueueDowngradeEmail.mockResolvedValue(undefined);
    mocks.txGet.mockResolvedValue({ exists: true, data: () => ({ status: "prova" }) });
    mocks.txSet.mockReturnValue(undefined);
    mocks.runTransaction.mockImplementation(async (callback: (tx: unknown) => unknown) =>
      callback({ get: mocks.txGet, set: mocks.txSet }));
    mocks.db.runTransaction.mockImplementation(mocks.runTransaction);
  });

  it("counts and persists all weekly statistics, including years and court sections", async () => {
    // Arrange
    // Act
    const result = await computeAndSaveWeeklyStats();

    // Assert
    expect(mocks.weeklyDb.collection).toHaveBeenCalledWith("sentences");
    expect(mocks.addStats).toHaveBeenCalledOnce();
    expect(mocks.addStats).toHaveBeenCalledWith(expect.objectContaining({
      type: "weekly_sentences_stats",
      totale_documenti: 7,
      totale_completi: 7,
      per_tipo: { sentenza: 7, ordinanza: 7, decreto: 7 },
      per_organo: { consiglio_di_stato: 7, corte_di_cassazione: 7, corte_costituzionale: 7 },
      per_materia: { penale: 7, civile: 7 },
    }));
    expect(Object.keys(result.per_anno)).toHaveLength(11);
    expect(Object.values(result.per_anno)).toEqual(Array(11).fill(7));
    expect(Object.values(result.per_sezione_cassazione.civili)).toEqual(expect.arrayContaining([7]));
    expect(result.createdAt).toBeInstanceOf(Date);
  });

  it("aggregates registered monthly usage, commits it before sending email, and ignores unrelated usage documents", async () => {
    // Arrange
    mocks.registerGet.mockResolvedValue({ exists: true });
    const eventOrder: string[] = [];
    mocks.batchSet.mockImplementation(() => eventOrder.push("set"));
    mocks.batchCommit.mockImplementation(async () => { eventOrder.push("commit"); });
    mocks.enqueueMonthlyUsageEmail.mockImplementation(async () => { eventOrder.push("email"); });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    // Act
    const result = await computeAndSaveMonthlyUsage();

    // Assert
    expect(mocks.db.collectionGroup).toHaveBeenCalledWith("days");
    expect(mocks.usageWhere).toHaveBeenNthCalledWith(1, "updatedAt", ">=", { date: new Date(2026, 8, 1) });
    expect(mocks.usageWhere).toHaveBeenNthCalledWith(2, "updatedAt", "<", { date: new Date(2026, 9, 1) });
    expect(mocks.batchSet).toHaveBeenCalledWith(mocks.usageRef, {
      legal_agent: 5, unknown_service: 0, mcp_searches: 9, mcp_research_calls: 12, _updatedAt: "server-time",
    }, { merge: true });
    expect(mocks.storageFile).toHaveBeenNthCalledWith(1, "reports/usage/monthly/2026_09.json");
    expect(mocks.storageFile).toHaveBeenNthCalledWith(2, "reports/usage/monthly/latest.json");
    expect(JSON.parse(mocks.storageSave.mock.calls[0][0])).toEqual({
      type: "monthly_global_usage_by_service",
      mese_id: "2026_09",
      mese_descrittivo: expect.stringContaining("2026"),
      generato_il: expect.any(String),
      guida_lettura: expect.any(Array),
      utenti_registrati_processati: 1,
      utilizzi_totali: 5,
      servizi: [{ servizio: "legal_agent", utilizzi_totali: 5, utenti_attivi: 1 }],
      senza_admin: { utilizzi_totali: 5, servizi: [{ servizio: "legal_agent", utilizzi_totali: 5, utenti_attivi: 1 }] },
      canali_senza_admin: {
        mcp: { chiamate: 16, ricerche_riuscite: 9, utenti_attivi: 1 },
        word: { azioni_ai: 2, utenti_attivi: 1 },
      },
      per_piano: { business: { utilizzi_totali: 5, servizi: [{ servizio: "legal_agent", utilizzi_totali: 5, utenti_attivi: 1 }] } },
    });
    expect(mocks.calculateReportData).toHaveBeenCalledWith(
      { legal_agent: 5, unknown_service: 0 },
      expect.stringContaining("2026"),
      { mcp: { searches: 9, researchCalls: 12, calls: 16 }, wordActions: { redraft: 2 } },
    );
    expect(mocks.authGetUser).toHaveBeenCalledWith("user-1");
    expect(mocks.enqueueMonthlyUsageEmail).toHaveBeenCalledWith({
      email: "user@example.test",
      reportData: { totalTimeSavedMinutes: 10, haFattoPrompting: false, interazioniCount: 2, title: "report" },
    });
    expect(eventOrder).toEqual(["set", "commit", "email"]);
    expect(result).toEqual({ utenti_processati: 1, email_accodate: 1, servizi_aggregati: 1 });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("does not create an email for an empty report and tolerates auth lookup failures", async () => {
    // Arrange
    mocks.usageForEach.mockImplementation((callback: (doc: unknown) => void) => {
      [reportDoc("user-1", "2026_empty", 0), reportDoc("user-2", "2026_research", 1)].forEach(callback);
    });
    mocks.db.collection.mockImplementation((name: string) => name === "register"
      ? { doc: vi.fn((uid: string) => ({
          get: vi.fn(async () => ({ exists: true, data: () => ({ planId: uid === "user-2" ? "admin" : "prova" }) })),
          collection: vi.fn(() => ({ doc: vi.fn(() => ({ uid })) })),
        })) }
      : { add: mocks.addStats });
    mocks.calculateReportData.mockReturnValue({
      totalTimeSavedMinutes: 0, haFattoPrompting: false, interazioniCount: 0,
    });
    mocks.authGetUser.mockRejectedValue(new Error("auth lookup failed"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    // Act
    const result = await computeAndSaveMonthlyUsage();

    // Assert
    expect(result).toEqual({ utenti_processati: 2, email_accodate: 0, servizi_aggregati: 1 });
    // Task 9: l'utilizzo dell'utente admin resta nei totali ma non in quelli senza admin.
    const report = JSON.parse(mocks.storageSave.mock.calls[0][0]);
    expect(report.utilizzi_totali).toBe(1);
    expect(report.senza_admin).toEqual({ utilizzi_totali: 0, servizi: [] });
    expect(report.per_piano.admin).toEqual({ utilizzi_totali: 1, servizi: [{ servizio: "research", utilizzi_totali: 1, utenti_attivi: 1 }] });
    expect(mocks.enqueueMonthlyUsageEmail).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("rethrows storage errors while saving the global monthly usage report", async () => {
    // Arrange
    const failure = new Error("storage failed");
    mocks.registerGet.mockResolvedValue({ exists: true });
    mocks.storageSave.mockRejectedValueOnce(failure);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    // Act
    const result = computeAndSaveMonthlyUsage();

    // Assert
    await expect(result).rejects.toBe(failure);
    expect(error).toHaveBeenCalledWith("MONTHLY_USAGE_GLOBAL_REPORT_UPLOAD_FAILED", { errorType: "Error" });
    expect(mocks.enqueueMonthlyUsageEmail).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("validates downgrade method and required body values", async () => {
    // Arrange
    const method = response();

    // Act
    await executeTasksDowngrade({ method: "GET" } as never, method as never);

    // Assert
    expect(method.status).toHaveBeenCalledWith(405);
    expect(method.send).toHaveBeenCalledWith("Method Not Allowed");

    // Arrange
    const noUid = response();

    // Act
    await executeTasksDowngrade({ method: "POST", body: { uid: " " } } as never, noUid as never);

    // Assert
    expect(noUid.status).toHaveBeenCalledWith(400);
    expect(noUid.json).toHaveBeenCalledWith({ error: "Missing uid" });

    // Arrange
    const noExpiry = response();

    // Act
    await executeTasksDowngrade({ method: "POST", body: { uid: "user-1", expireSec: 0 } } as never, noExpiry as never);

    // Assert
    expect(noExpiry.status).toHaveBeenCalledWith(400);
    expect(noExpiry.json).toHaveBeenCalledWith({ error: "Missing expireSec" });
  });

  it.each([
    ["missing register", { exists: false }, "register_not_found"],
    ["missing expiry", { exists: true, data: () => ({ expire: null }) }, "no_current_expire"],
    ["outdated expiry", { exists: true, data: () => ({ expire: firestoreModule.Timestamp.fromMillis(1000) }) }, "outdated_task"],
  ])("skips downgrade if guard finds %s", async (_case, registerSnapshot, skipped) => {
    // Arrange
    mocks.db.collection.mockImplementation((name: string) => ({
      doc: vi.fn(() => name === "register"
        ? { get: vi.fn(async () => registerSnapshot) }
        : mocks.userRef),
    }));
    const res = response();

    // Act
    await executeTasksDowngrade({ method: "POST", body: { uid: "user-1", expireSec: 2 } } as never, res as never);

    // Assert
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ ok: true, skipped });
    expect(mocks.db.runTransaction).not.toHaveBeenCalled();
  });

  it("rejects calls without a valid Cloud Tasks OIDC token before touching data", async () => {
    mocks.requireCloudTasksOidc.mockRejectedValueOnce(new Error("invalid_token"));
    const res = response();

    await executeTasksDowngrade(
      { method: "POST", headers: {}, body: { uid: "user-1", expireSec: 2 } } as never,
      res as never
    );

    expect(res.status).toHaveBeenCalledWith(401);
    expect(mocks.db.collection).not.toHaveBeenCalled();
    expect(mocks.db.runTransaction).not.toHaveBeenCalled();
  });

  it("checks the token against the task URL and the service account that creates the tasks", async () => {
    mocks.requireCloudTasksOidc.mockRejectedValueOnce(new Error("stop"));
    await executeTasksDowngrade({ method: "POST", body: {} } as never, response() as never);

    expect(mocks.requireCloudTasksOidc).toHaveBeenCalledWith(expect.anything(), {
      audience: "https://europe-west1-jurio-it.cloudfunctions.net/tasksDowngrade",
      serviceAccountEmail: "130993418358-compute@developer.gserviceaccount.com",
    });
  });

  it("never downgrades before the current expiry and lets Cloud Tasks retry", async () => {
    const future = Date.now() + 3_600_000;
    mocks.db.collection.mockImplementation((name: string) => ({
      doc: vi.fn(() => name === "register"
        ? { get: vi.fn(async () => ({ exists: true, data: () => ({ expire: firestoreModule.Timestamp.fromMillis(future) }) })) }
        : mocks.userRef),
    }));
    const res = response();

    await executeTasksDowngrade(
      { method: "POST", body: { uid: "user-1", expireSec: Math.floor(future / 1000) } } as never,
      res as never
    );

    expect(res.status).toHaveBeenCalledWith(425);
    expect(res.json).toHaveBeenCalledWith({ ok: false, skipped: "not_expired_yet" });
    expect(mocks.db.runTransaction).not.toHaveBeenCalled();
  });

  it("answers 200 for a deleted user so Cloud Tasks stops retrying", async () => {
    // Arrange
    mocks.db.collection.mockImplementation((name: string) => ({
      doc: vi.fn(() => name === "register"
        ? { get: vi.fn(async () => ({ exists: true, data: () => ({ expire: firestoreModule.Timestamp.fromMillis(2000) }) })) }
        : mocks.userRef),
    }));
    mocks.txGet.mockResolvedValueOnce({ exists: false });
    const res = response();

    // Act
    await executeTasksDowngrade({ method: "POST", body: { uid: "user-1", expireSec: 2 } } as never, res as never);

    // Assert
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ ok: true, skipped: "user_not_found" });
    expect(mocks.enqueueDowngradeEmail).not.toHaveBeenCalled();
  });

  it("downgrades an expired user transactionally and sends one notification", async () => {
    // Arrange
    mocks.db.collection.mockImplementation((name: string) => ({
      doc: vi.fn((uid: string) => {
        expect(uid).toBe("user-1");
        return name === "register"
          ? { get: vi.fn(async () => ({ exists: true, data: () => ({ expire: firestoreModule.Timestamp.fromMillis(2000) }) })) }
          : mocks.userRef;
      }),
    }));
    const res = response();

    // Act
    await executeTasksDowngrade({ method: "POST", body: { uid: " user-1 ", expireSec: 2 } } as never, res as never);

    // Assert
    expect(mocks.txSet).toHaveBeenCalledTimes(3);
    expect(mocks.txSet).toHaveBeenNthCalledWith(1, mocks.userRef, {
      status: "nessuno", downgradedAt: "server-time",
    }, { merge: true });
    expect(mocks.txSet).toHaveBeenNthCalledWith(2, expect.objectContaining({ get: expect.any(Function) }), {
      planId: "nessuno", downgradedAt: "server-time",
    }, { merge: true });
    expect(mocks.enqueueDowngradeEmail).toHaveBeenCalledWith({ uid: "user-1", previousPlanId: null });
    expect(mocks.txSet).toHaveBeenNthCalledWith(3, mocks.userRef, {
      downgradeEmailSentAt: "server-time", downgradeEmailSentFor: 2,
    }, { merge: true });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      ok: true, skipped: null, alreadyDowngraded: false, alreadyEmailed: false,
    });
  });

  it("records the expiring paid plan and passes it to the email", async () => {
    // Arrange
    mocks.db.collection.mockImplementation((name: string) => ({
      doc: vi.fn(() => name === "register"
        ? { get: vi.fn(async () => ({ exists: true, data: () => ({ planId: "personale", expire: firestoreModule.Timestamp.fromMillis(2000) }) })) }
        : mocks.userRef),
    }));
    const res = response();

    // Act
    await executeTasksDowngrade({ method: "POST", body: { uid: "user-1", expireSec: 2 } } as never, res as never);

    // Assert
    expect(mocks.txSet).toHaveBeenNthCalledWith(2, expect.anything(), {
      planId: "nessuno", downgradedAt: "server-time", downgradedFromPlan: "personale",
    }, { merge: true });
    expect(mocks.enqueueDowngradeEmail).toHaveBeenCalledWith({ uid: "user-1", previousPlanId: "personale" });
  });

  it("on a retry after the downgrade still knows the previous plan", async () => {
    // Arrange
    mocks.db.collection.mockImplementation((name: string) => ({
      doc: vi.fn(() => name === "register"
        ? { get: vi.fn(async () => ({ exists: true, data: () => ({ planId: "nessuno", downgradedFromPlan: "prova", expire: firestoreModule.Timestamp.fromMillis(2000) }) })) }
        : mocks.userRef),
    }));
    mocks.txGet.mockResolvedValueOnce({ exists: true, data: () => ({ status: "nessuno" }) });
    const res = response();

    // Act
    await executeTasksDowngrade({ method: "POST", body: { uid: "user-1", expireSec: 2 } } as never, res as never);

    // Assert
    expect(mocks.enqueueDowngradeEmail).toHaveBeenCalledWith({ uid: "user-1", previousPlanId: "prova" });
  });

  it("sends the paid-plan expiry email to users who already received the trial one", async () => {
    // Arrange: email di fine prova inviata a 1000s, piano pagato in scadenza a 5000s
    mocks.db.collection.mockImplementation((name: string) => ({
      doc: vi.fn(() => name === "register"
        ? { get: vi.fn(async () => ({ exists: true, data: () => ({ planId: "word", expire: firestoreModule.Timestamp.fromMillis(5_000_000) }) })) }
        : mocks.userRef),
    }));
    mocks.txGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ status: "word", downgradeEmailSentAt: firestoreModule.Timestamp.fromMillis(1_000_000) }),
    });
    const res = response();

    // Act
    await executeTasksDowngrade({ method: "POST", body: { uid: "user-1", expireSec: 5000 } } as never, res as never);

    // Assert
    expect(mocks.enqueueDowngradeEmail).toHaveBeenCalledWith({ uid: "user-1", previousPlanId: "word" });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ alreadyEmailed: false }));
  });

  it.each([
    ["no user data", undefined, 10, false],
    ["no previous email", {}, 10, false],
    ["email for this expiry", { downgradeEmailSentFor: 10 }, 10, true],
    ["email for an older expiry", { downgradeEmailSentFor: 5 }, 10, false],
    ["legacy email sent after this expiry", { downgradeEmailSentAt: { toMillis: () => 10_500 } }, 10, true],
    ["legacy email sent before this expiry", { downgradeEmailSentAt: { toMillis: () => 9_000 } }, 10, false],
    ["legacy Date value", { downgradeEmailSentAt: new Date(20_000) }, 10, true],
    ["unreadable legacy value", { downgradeEmailSentAt: "yesterday" }, 10, false],
  ])("decides whether the expiry email was sent: %s", (_case, user, expireSec, expected) => {
    // Act / Assert
    expect(downgradeEmailCoversExpiry(user as Record<string, unknown> | undefined, expireSec)).toBe(expected);
  });

  it("does not repeat status updates or email once both downgrade flags are set", async () => {
    // Arrange
    mocks.db.collection.mockImplementation((name: string) => ({
      doc: vi.fn(() => name === "register"
        ? { get: vi.fn(async () => ({ exists: true, data: () => ({ expire: firestoreModule.Timestamp.fromMillis(2000) }) })) }
        : mocks.userRef),
    }));
    mocks.txGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ status: "nessuno", downgradeEmailSentAt: new Date() }),
    });
    const res = response();

    // Act
    await executeTasksDowngrade({ method: "POST", body: { uid: "user-1", expireSec: 2 } } as never, res as never);

    // Assert
    expect(mocks.txSet).not.toHaveBeenCalled();
    expect(mocks.enqueueDowngradeEmail).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({
      ok: true, skipped: null, alreadyDowngraded: true, alreadyEmailed: true,
    });
  });

  it("returns a server error when the downgrade email enqueue fails", async () => {
    // Arrange
    mocks.db.collection.mockImplementation((name: string) => ({
      doc: vi.fn(() => name === "register"
        ? { get: vi.fn(async () => ({ exists: true, data: () => ({ expire: firestoreModule.Timestamp.fromMillis(2000) }) })) }
        : mocks.userRef),
    }));
    const failure = new Error("queue failed");
    mocks.enqueueDowngradeEmail.mockRejectedValue(failure);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = response();

    // Act
    await executeTasksDowngrade({ method: "POST", body: { uid: "user-1", expireSec: 2 } } as never, res as never);

    // Assert
    expect(error).toHaveBeenCalledWith("TASKS_DOWNGRADE_FAILED", { errorType: "Error" });
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Internal error" });
    error.mockRestore();
  });
});
