import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const mocks = vi.hoisted(() => {
  const batchSet = vi.fn();
  const commit = vi.fn();
  const batch = vi.fn(() => ({ set: batchSet, commit }));
  const docRef = (path: string) => ({
    path,
    collection: (sub: string) => ({ doc: (id: string) => docRef(`${path}/${sub}/${id}`) }),
  });
  const collection = vi.fn((name: string) => ({ doc: (id: string) => docRef(`${name}/${id}`) }));
  return { batchSet, commit, batch, db: { batch, collection }, apiErrorStatus: vi.fn() };
});

vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db }));
vi.mock("@functions/_utils", () => ({ apiErrorStatus: mocks.apiErrorStatus }));

const functionRequire = createRequire(resolve(process.cwd(), "functions/src/_serviceUsage.ts"));
const firestoreModule = functionRequire("firebase-admin/firestore");

describe("word usage (stesso schema di mcp_usage)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    vi.spyOn(firestoreModule.FieldValue, "increment").mockImplementation(((n: number) => `inc(${n})`) as never);
    vi.spyOn(firestoreModule.FieldValue, "serverTimestamp").mockReturnValue("server-timestamp" as never);
    mocks.commit.mockResolvedValue(undefined);
  });

  it("scrive word_usage/{uid}/days/{giorno} e word_usage_daily/{giorno} nello stesso batch, con azione e piattaforma", async () => {
    let t = 1_000;
    const { wordUsageRecorder } = await import("@functions/genai/wordAgent/_usage");
    const recorder = wordUsageRecorder("user-1", "research", "PC", () => t);
    t = 3_400.4;
    await recorder.record("rejected");

    const expected = {
      calls: "inc(1)",
      errors: "inc(0)",
      rejected: "inc(1)",
      durationMsTotal: "inc(2400)",
      actions: { research: "inc(1)" },
      clients: { pc: "inc(1)" },
      updatedAt: "server-timestamp",
    };
    const [[userRef, userData, userOpts], [dailyRef, dailyData]] = mocks.batchSet.mock.calls;
    expect(userRef.path).toMatch(/^word_usage\/user-1\/days\/\d{4}-\d{2}-\d{2}$/);
    expect(dailyRef.path).toMatch(/^word_usage_daily\/\d{4}-\d{2}-\d{2}$/);
    expect(userData).toEqual(expected);
    expect(dailyData).toEqual(expected);
    expect(userOpts).toEqual({ merge: true });
    expect(mocks.commit).toHaveBeenCalledOnce();
  });

  it("esito ok ed error: nessun campo rejected (come i documenti MCP)", async () => {
    const { wordUsageRecorder } = await import("@functions/genai/wordAgent/_usage");
    await wordUsageRecorder("u", "ask", "Mac").record("ok");
    await wordUsageRecorder("u", "ask", "Mac").record("error");
    const [ok, error] = [mocks.batchSet.mock.calls[0][1], mocks.batchSet.mock.calls[2][1]];
    expect(ok).toMatchObject({ errors: "inc(0)" });
    expect(error).toMatchObject({ errors: "inc(1)" });
    expect(ok).not.toHaveProperty("rejected");
    expect(error).not.toHaveProperty("rejected");
  });

  it("registra una sola volta per richiesta", async () => {
    const { wordUsageRecorder } = await import("@functions/genai/wordAgent/_usage");
    const recorder = wordUsageRecorder("u", "search", undefined);
    await recorder.record("ok");
    await recorder.record("error");
    expect(mocks.commit).toHaveBeenCalledOnce();
  });

  it("piattaforme: solo quelle di Office, il resto è unknown", async () => {
    const { wordClient } = await import("@functions/genai/wordAgent/_usage");
    expect(["PC", "Mac", "OfficeOnline", "iOS", "Android", "Universal"].map(wordClient))
      .toEqual(["pc", "mac", "officeonline", "ios", "android", "universal"]);
    expect([undefined, 42, "", "Linux", "pc.evil", "x".repeat(500)].map(wordClient)).toEqual(Array(6).fill("unknown"));
  });

  it("esito di un errore: dopo gli header SSE error; altrimenti dallo status di handleApiError", async () => {
    const { outcomeOfError } = await import("@functions/genai/wordAgent/_usage");
    mocks.apiErrorStatus.mockReturnValue(429);
    expect(outcomeOfError(new Error("x"), true)).toBe("error");
    expect(outcomeOfError(new Error("x"), false)).toBe("rejected");
    mocks.apiErrorStatus.mockReturnValue(503);
    expect(outcomeOfError(new Error("x"), false)).toBe("error");
  });

  it("non lancia mai se la scrittura fallisce", async () => {
    const { wordUsageRecorder } = await import("@functions/genai/wordAgent/_usage");
    mocks.commit.mockRejectedValueOnce(new Error("unavailable"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(wordUsageRecorder("u", "usage", "PC").record("ok")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
  });
});
