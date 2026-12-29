import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Qui l'SDK OpenAI è quello vero: si riproduce DeepSeek sotto carico (header 200 subito, poi solo righe vuote)
// con un server locale, perché il limite deve valere anche durante la lettura del corpo.
const mocks = vi.hoisted(() => ({ secure: vi.fn(), requireAdmin: vi.fn() }));

vi.mock("@functions/_utils", () => ({ withSecureApiEndpoint: mocks.secure }));
vi.mock("@functions/admin/_helper", () => ({ requireAdminUser: mocks.requireAdmin }));

const realFetch = globalThis.fetch;
const completion = (content: string) => JSON.stringify({ choices: [{ message: { content } }] });

describe("reasoningAdmin: limiti di tempo e passaggio a OpenAI", () => {
  let server: Server;
  let calls: string[];
  let stalled: Set<string>;
  let bodyStarted: number;

  beforeEach(async () => {
    vi.resetModules();
    calls = [];
    stalled = new Set();
    bodyStarted = 0;
    process.env.DEEPSEEK_API_KEY = "deepseek-test";
    process.env.OPENAI_API_KEY = "openai-test";
    mocks.secure.mockImplementation(async (_req: unknown, _res: unknown, cb: (uid: string) => Promise<void>) => cb("admin"));
    mocks.requireAdmin.mockResolvedValue(true);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    server = createServer((req, res) => {
      const provider = req.url!.split("/")[1];
      calls.push(provider);
      // Niente keep-alive: con l’orologio spostato in avanti il riuso delle connessioni non è affidabile.
      res.writeHead(200, { "content-type": "application/json", connection: "close" });
      if (stalled.has(provider)) res.write("\n");
      else res.end(completion(`{"massima":"da ${provider}"}`));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const provider = String(url).includes("deepseek") ? "deepseek" : "openai";
      const response = await realFetch(`http://127.0.0.1:${port}/${provider}`, init);
      bodyStarted++;
      return response;
    });
    // Solo i timer applicativi e l'orologio: la rete resta reale.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.OPENAI_API_KEY;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const start = async () => {
    const { executeReasoningAdmin } = await import("@functions/admin/reason.logic");
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    const done = executeReasoningAdmin({ body: { question: "testo" } } as never, res as never);
    return { res, done };
  };

  const untilBodyStarted = async (count: number) => {
    while (bodyStarted < count) await new Promise((resolve) => setImmediate(resolve));
    // Lascia all'SDK il tempo di disattivare il proprio timeout e iniziare a leggere il corpo.
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };

  const timeOutDeepseek = async () => {
    stalled.add("deepseek");
    const { res, done } = await start();
    await untilBodyStarted(1);
    await vi.advanceTimersByTimeAsync(75_000);
    await done;
    return res;
  };

  it("passa a OpenAI se DeepSeek risponde 200 ma non completa il corpo entro 75 secondi", async () => {
    const res = await timeOutDeepseek();

    expect(calls).toEqual(["deepseek", "openai"]);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      message: { massima: "da openai" }, provider: "openai_fallback",
    }));
    expect(console.error).toHaveBeenCalledWith(
      "REASONING_DEEPSEEK_TIMEOUT_FALLING_BACK_TO_OPENAI", { errorType: "Error" },
    );
  });

  it("dopo un timeout salta DeepSeek per 10 minuti, poi lo riprova", async () => {
    await timeOutDeepseek();
    stalled.clear();
    calls = [];

    await (await start()).done;
    expect(calls).toEqual(["openai"]);

    vi.setSystemTime(Date.now() + 10 * 60_000);
    await (await start()).done;
    expect(calls).toEqual(["openai", "deepseek"]);
  });

  it("interrompe anche OpenAI, entro i 300 secondi della funzione", async () => {
    stalled.add("deepseek").add("openai");
    const { res, done } = await start();
    const outcome = expect(done).rejects.toThrow("Tempo massimo superato");
    await untilBodyStarted(1);
    await vi.advanceTimersByTimeAsync(75_000);
    await untilBodyStarted(2);
    await vi.advanceTimersByTimeAsync(150_000);

    await outcome;
    expect(res.status).not.toHaveBeenCalledWith(200);
  });
});
