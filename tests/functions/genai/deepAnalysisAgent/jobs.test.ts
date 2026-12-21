import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state = {
    queued: [] as Array<{ id: string; job: Record<string, unknown> }>,
    processing: [] as Array<{ id: string; job: Record<string, unknown> }>,
    failAdd: new Set<string>(),
  };
  const queries: Array<Array<[string, string, unknown]>> = [];
  const limits: number[] = [];
  const added: Array<{ sessionId: string; collection: string; data: Record<string, unknown> }> = [];

  const sessionDoc = (entry: { id: string; job: Record<string, unknown> }) => ({
    id: entry.id,
    data: () => ({ job: entry.job }),
    ref: {
      collection: (name: string) => ({
        add: vi.fn(async (data: Record<string, unknown>) => {
          if (state.failAdd.has(entry.id)) throw new Error("scrittura rifiutata");
          added.push({ sessionId: entry.id, collection: name, data });
          return { id: `auto-${entry.id}` };
        }),
      }),
    },
  });

  const query = (filters: Array<[string, string, unknown]>) => ({
    where: (field: string, op: string, value: unknown) => query([...filters, [field, op, value]]),
    limit: (n: number) => ({
      get: async () => {
        queries.push(filters);
        limits.push(n);
        const status = filters.find(([field]) => field === "job.status")?.[2];
        const docs = status === "queued" ? state.queued : state.processing;
        return { docs: docs.map(sessionDoc) };
      },
    }),
  });

  return {
    state, queries, limits, added,
    db: { collection: vi.fn(() => query([])) },
    logSafeError: vi.fn(),
  };
});

vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db }));
vi.mock("@functions/_logging", () => ({ logSafeError: mocks.logSafeError }));

import {
  JOB_DISPATCHES_COLLECTION,
  RECOVERY_BATCH_LIMIT,
  STALE_PROCESSING_MS,
  STALE_QUEUED_MS,
  dispatchStuckDeepAnalysisJobs,
  initialDispatchRef,
  jobDispatchData,
} from "@functions/genai/deepAnalysisAgent/_jobs";

const NOW = Date.parse("2026-12-21T10:00:00.000Z");

beforeEach(() => {
  mocks.state.queued = [];
  mocks.state.processing = [];
  mocks.state.failAdd.clear();
  mocks.queries.length = 0;
  mocks.limits.length = 0;
  mocks.added.length = 0;
  mocks.logSafeError.mockClear();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

describe("avvio dei job del deep analysis", () => {
  it("il primo avvio ha l'id del job, nella sottoraccolta degli avvii", () => {
    const doc = vi.fn((id: string) => ({ id }));
    const collection = vi.fn(() => ({ doc }));

    const ref = initialDispatchRef({ collection } as never, "job-1");

    expect(collection).toHaveBeenCalledWith(JOB_DISPATCHES_COLLECTION);
    expect(ref).toEqual({ id: "job-1" });
    expect(jobDispatchData("job-1", "start_research", "queued")).toMatchObject({
      jobId: "job-1", action: "start_research", reason: "queued",
    });
  });
});

describe("dispatchStuckDeepAnalysisJobs", () => {
  it("cerca solo i job in coda da più di 5 minuti e quelli in elaborazione da più di 10", async () => {
    await dispatchStuckDeepAnalysisJobs(NOW);

    const cutoff = (filters: Array<[string, string, unknown]>, field: string) =>
      (filters.find(([f]) => f === field)?.[2] as { toMillis: () => number }).toMillis();
    const queued = mocks.queries.find((f) => f.some(([, , v]) => v === "queued"))!;
    const processing = mocks.queries.find((f) => f.some(([, , v]) => v === "processing"))!;
    expect(cutoff(queued, "job.createdAt")).toBe(NOW - STALE_QUEUED_MS);
    expect(cutoff(processing, "job.startedAt")).toBe(NOW - STALE_PROCESSING_MS);
    expect(queued.find(([f]) => f === "job.createdAt")?.[1]).toBe("<=");
    expect(mocks.limits).toEqual([RECOVERY_BATCH_LIMIT, RECOVERY_BATCH_LIMIT]);
  });

  it("non esegue i job: crea un nuovo avvio per ciascuno, tutti insieme", async () => {
    mocks.state.queued = [{ id: "s1", job: { id: "job-1", action: "start_research" } }];
    mocks.state.processing = [
      { id: "s2", job: { id: "job-2", action: "refine_research" } },
      { id: "s3", job: { id: "job-3", action: "generate_synthesis" } },
    ];

    const dispatched = await dispatchStuckDeepAnalysisJobs(NOW);

    expect(dispatched).toBe(3);
    expect(mocks.added).toEqual([
      { sessionId: "s1", collection: JOB_DISPATCHES_COLLECTION, data: expect.objectContaining({ jobId: "job-1", action: "start_research", reason: "recovery" }) },
      { sessionId: "s2", collection: JOB_DISPATCHES_COLLECTION, data: expect.objectContaining({ jobId: "job-2", reason: "recovery" }) },
      { sessionId: "s3", collection: JOB_DISPATCHES_COLLECTION, data: expect.objectContaining({ jobId: "job-3", reason: "recovery" }) },
    ]);
  });

  it("un avvio non riuscito non ferma gli altri e finisce nei log", async () => {
    mocks.state.queued = [
      { id: "s1", job: { id: "job-1", action: "start_research" } },
      { id: "s2", job: { id: "job-2", action: "start_research" } },
    ];
    mocks.state.failAdd.add("s1");

    const dispatched = await dispatchStuckDeepAnalysisJobs(NOW);

    expect(dispatched).toBe(1);
    expect(mocks.added.map((a) => a.sessionId)).toEqual(["s2"]);
    expect(mocks.logSafeError).toHaveBeenCalledTimes(1);
  });

  it("salta le sessioni con un job senza id", async () => {
    mocks.state.processing = [{ id: "s1", job: { action: "start_research" } }];

    await expect(dispatchStuckDeepAnalysisJobs(NOW)).resolves.toBe(0);
    expect(mocks.added).toHaveLength(0);
  });
});
