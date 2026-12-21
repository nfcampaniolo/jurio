import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: { collection: vi.fn(), runTransaction: vi.fn() },
  secure: vi.fn((_req: unknown, _res: unknown, handler: (uid: string) => unknown) => handler("u1")),
  validate: vi.fn(),
  research: vi.fn(),
  refine: vi.fn(),
  synthesis: vi.fn(),
}));
vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db, sanitize: (value: unknown) => value }));
vi.mock("@functions/_utils", () => ({
  validateUserPlanAndLimits: mocks.validate, withSecureApiEndpoint: mocks.secure,
}));
vi.mock("@functions/genai/_utils", () => ({ assertResourceOwner: vi.fn() }));
vi.mock("firebase-admin", () => ({
  firestore: { FieldValue: { serverTimestamp: vi.fn(() => "timestamp") }, Timestamp: class {} },
}));
vi.mock("@functions/genai/deepAnalysisAgent/flow", () => ({
  researchAnalysisFlow: mocks.research, refineResearchFlow: mocks.refine, generateSynthesisReportFlow: mocks.synthesis,
}));

import {
  createDeepAnalysisTitle, executeDeepAnalysis, handleDeepAnalysisDispatch, normalizeDeepAnalysisDocs, processDeepAnalysisJob,
  resolveDeepAnalysisConfig,
} from "@functions/genai/deepAnalysisAgent/logic";
import { getActivePseudonymizationVault } from "@functions/privacy/pseudonymization";

describe("deep-analysis request helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.validate.mockResolvedValue(undefined);
    mocks.research.mockResolvedValue({
      inquadramento: { qualificazioneGiuridica: "Q" },
      mappaDialettica: { puntiAperti: [] },
      mappaConcettuale: { sourceIds: ["source-1"] },
    });
    mocks.refine.mockResolvedValue({
      inquadramento: {}, mappaDialettica: { puntiAperti: [] }, mappaConcettuale: { sourceIds: [] },
    });
    mocks.synthesis.mockResolvedValue({ titoloReport: "Report" });
  });

  it("normalizes and deduplicates string and object document references", () => {
    expect(normalizeDeepAnalysisDocs([" a ", { id: "b" }, { id: 4 }, "a", null]))
      .toEqual(["a", "b", "4"]);
    expect(normalizeDeepAnalysisDocs("not an array")).toEqual([]);
  });

  it("clamps numeric configuration and falls back for invalid types", () => {
    expect(resolveDeepAnalysisConfig({ confidenceLevel: 120, webLimit: 1.2, sourceWeb: false }))
      .toMatchObject({ confidenceLevel: 100, webLimit: 1, sourceWeb: false, sourceDoctrine: true });
    expect(resolveDeepAnalysisConfig({ confidenceLevel: "bad" as never }).confidenceLevel).toBe(80);
  });

  it("normalizes and truncates generated titles", () => {
    expect(createDeepAnalysisTitle("  Una\n richiesta  ")).toBe("Una richiesta");
    expect(createDeepAnalysisTitle("x".repeat(70))).toBe(`${"x".repeat(57)}...`);
  });

  it("validates action and session ID before loading session data", async () => {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await executeDeepAnalysis({ body: { action: "invalid", sessionId: "s1" } } as never, res as never);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "Bad Request", details: "Action non valida." });
    expect(mocks.db.collection).not.toHaveBeenCalled();
    await executeDeepAnalysis({ body: { action: "start_research", sessionId: " " } } as never, res as never);
    expect(res.json).toHaveBeenLastCalledWith({ error: "Bad Request", details: "SessionId mancante o non valido." });
  });

  it("enqueues research as a job and returns 202", async () => {
    const userSnap = { exists: true };
    const tx = {
      get: vi.fn().mockResolvedValue({ exists: false, data: () => undefined }),
      set: vi.fn(),
      create: vi.fn(),
    };
    const dispatchDoc = vi.fn((id: string) => ({ path: `deep_analysis_sessions/session-1/job_dispatches/${id}` }));
    const sessionCollection = vi.fn(() => ({ doc: dispatchDoc }));
    const sessionRef = { get: vi.fn().mockResolvedValue({ exists: false }), collection: sessionCollection };
    mocks.db.runTransaction.mockImplementation(async (fn: (t: typeof tx) => Promise<void>) => fn(tx));
    mocks.db.collection.mockImplementation((name: string) => name === "register"
      ? { doc: () => ({ get: vi.fn().mockResolvedValue(userSnap) }) }
      : { doc: () => sessionRef });
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await executeDeepAnalysis({
      body: { action: "start_research", sessionId: " session-1 ", prompt: "  question ", docs: [" d1 ", { id: "d2" }] },
    } as never, res as never);
    expect(mocks.validate).toHaveBeenCalledWith("u1", "deep_analysis", userSnap);
    expect(mocks.research).not.toHaveBeenCalled();
    expect(tx.set).toHaveBeenCalledWith(sessionRef, expect.objectContaining({
      user: "u1", promptOriginale: "question", documentiAllegati: ["d1", "d2"],
      job: expect.objectContaining({ status: "queued", action: "start_research" }),
    }), { merge: true });
    // Un solo avvio, con l'id del job, nella stessa transazione.
    const jobId = (tx.set.mock.calls[0][1] as { job: { id: string } }).job.id;
    expect(sessionCollection).toHaveBeenCalledWith("job_dispatches");
    expect(dispatchDoc).toHaveBeenCalledWith(jobId);
    expect(tx.create).toHaveBeenCalledTimes(1);
    expect(tx.create).toHaveBeenCalledWith(
      { path: `deep_analysis_sessions/session-1/job_dispatches/${jobId}` },
      expect.objectContaining({ jobId, action: "start_research", reason: "queued" }),
    );
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it("F6id without attachment: does not start, asks for the file and consumes no quota", async () => {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    // Quesito reale F6id (estratto), nessun allegato.
    await executeDeepAnalysis({ body: {
      action: "start_research", sessionId: "s1", docs: [],
      prompt: "dammi un parere sull'allegato comparsa di costituzione e risposta finale indicando punti positivi e negativi.",
    } } as never, res as never);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: "ATTACHMENT_REQUIRED" }));
    expect(mocks.validate).not.toHaveBeenCalled();
    expect(mocks.db.collection).not.toHaveBeenCalled();
  });

  it("starts when the user confirms that the attachment does not exist", async () => {
    const tx = { get: vi.fn().mockResolvedValue({ exists: false, data: () => undefined }), set: vi.fn(), create: vi.fn() };
    mocks.db.runTransaction.mockImplementation(async (fn: (t: typeof tx) => Promise<void>) => fn(tx));
    mocks.db.collection.mockImplementation((name: string) => name === "register"
      ? { doc: () => ({ get: vi.fn().mockResolvedValue({ exists: true }) }) }
      : { doc: () => ({ get: vi.fn().mockResolvedValue({ exists: false }), collection: () => ({ doc: (id: string) => ({ id }) }) }) });
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await executeDeepAnalysis({ body: {
      action: "start_research", sessionId: "s1", docs: [], confirmNoAttachment: true,
      prompt: "dammi un parere sull'allegato comparsa di costituzione e risposta finale",
    } } as never, res as never);
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it("returns a not-found response when refinement targets an absent session", async () => {
    mocks.db.collection.mockImplementation((name: string) => name === "register"
      ? { doc: () => ({ get: vi.fn().mockResolvedValue({ exists: true }) }) }
      : { doc: () => ({ get: vi.fn().mockResolvedValue({ exists: false }) }) });
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await executeDeepAnalysis({
      body: { action: "refine_research", sessionId: "missing" },
    } as never, res as never);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: "Session not found." });
    expect(mocks.refine).not.toHaveBeenCalled();
  });
});

describe("processDeepAnalysisJob", () => {
  it("esegue il job in un contesto di pseudonimizzazione, che si chiude alla fine", async () => {
    vi.clearAllMocks();
    const sessionRef = { set: vi.fn(), update: vi.fn(), get: vi.fn() };
    const batch = { update: vi.fn(), set: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) };
    const job = { id: "job-1", status: "queued", action: "start_research", userId: "u1", prompt: "Il cliente Mario Rossi", docs: [] };
    mocks.db.collection.mockImplementation(() => ({ doc: () => sessionRef }));
    (mocks.db as unknown as { batch: () => typeof batch }).batch = () => batch;
    mocks.db.runTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ job, userId: "u1" }) }), update: vi.fn() })
    );
    let vaultDuringFlow: unknown;
    mocks.research.mockImplementation(async () => {
      vaultDuringFlow = getActivePseudonymizationVault();
      return { inquadramento: {}, mappaDialettica: { puntiAperti: [] }, mappaConcettuale: { sourceIds: [] } };
    });

    await processDeepAnalysisJob("session-1");

    expect(mocks.research).toHaveBeenCalledTimes(1);
    expect(vaultDuringFlow).toBeDefined();
    expect(getActivePseudonymizationVault()).toBeUndefined();
    expect(batch.commit).toHaveBeenCalled();
  });

  const claimSetup = (job: Record<string, unknown>) => {
    vi.clearAllMocks();
    const sessionRef = { set: vi.fn(), update: vi.fn(), get: vi.fn() };
    const batch = { update: vi.fn(), set: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) };
    const txUpdate = vi.fn();
    mocks.db.collection.mockImplementation(() => ({ doc: () => sessionRef }));
    (mocks.db as unknown as { batch: () => typeof batch }).batch = () => batch;
    mocks.db.runTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ job, userId: "u1" }) }), update: txUpdate })
    );
    mocks.research.mockResolvedValue({ inquadramento: {}, mappaDialettica: { puntiAperti: [] }, mappaConcettuale: { sourceIds: [] } });
    return { txUpdate };
  };

  it("un avvio vecchio non esegue il job successivo della stessa sessione", async () => {
    const { txUpdate } = claimSetup({ id: "job-2", status: "queued", action: "start_research", userId: "u1", prompt: "q", docs: [] });

    await processDeepAnalysisJob("session-1", "job-1");

    expect(txUpdate).not.toHaveBeenCalled();
    expect(mocks.research).not.toHaveBeenCalled();
  });

  it("non riprende un job in elaborazione da meno di 10 minuti", async () => {
    const recent = { toMillis: () => Date.now() - 60_000 };
    const { txUpdate } = claimSetup({ id: "job-1", status: "processing", startedAt: recent, action: "start_research", userId: "u1", prompt: "q", docs: [] });

    await processDeepAnalysisJob("session-1", "job-1");

    expect(txUpdate).not.toHaveBeenCalled();
    expect(mocks.research).not.toHaveBeenCalled();
  });

  it("il trigger dell'avvio esegue il job indicato", async () => {
    const { txUpdate } = claimSetup({ id: "job-1", status: "queued", action: "start_research", userId: "u1", prompt: "q", docs: [] });

    const dispatchRef = { delete: vi.fn().mockResolvedValue(undefined) };
    await handleDeepAnalysisDispatch({
      data: { data: () => ({ jobId: "job-1" }), ref: dispatchRef },
      params: { sessionId: "session-1", dispatchId: "job-1" },
    } as never);

    expect(dispatchRef.delete).toHaveBeenCalledTimes(1);
    expect(txUpdate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ "job.status": "processing" }));
    expect(mocks.research).toHaveBeenCalledTimes(1);
  });

  it("il trigger ignora un avvio senza jobId", async () => {
    vi.clearAllMocks();
    const dispatchRef = { delete: vi.fn().mockRejectedValue(new Error("già cancellato")) };
    await handleDeepAnalysisDispatch({ data: { data: () => ({}), ref: dispatchRef }, params: { sessionId: "s", dispatchId: "d" } } as never);
    expect(dispatchRef.delete).toHaveBeenCalledTimes(1);
    expect(mocks.db.runTransaction).not.toHaveBeenCalled();
  });
});
