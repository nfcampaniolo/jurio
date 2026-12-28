import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { genkit, z } from "genkit";

vi.mock("@functions/genai/_config", () => ({
  ai: { defineTool: (_c: unknown, h: unknown) => h },
  CFG: { limits: { historyWindow: 6, maxDbLimit: 5, maxSources: 10 }, maxChars: { fullText: 60000 } },
}));
vi.mock("@functions/genai/tools/index", () => ({
  userFileSearch: vi.fn(), internalDatabaseSearch: vi.fn(), webSearch: vi.fn(),
}));

import { isFreeModeEnabled } from "@functions/genai/legalAgent/_freeContext";
import { MAX_TOOL_ROUNDS, runFreeLoop, TOOL_CALL_LIMITS, TOOL_TIME_BUDGET_MS } from "@functions/genai/legalAgent/_freeLoop";
import type { ExecutionProfile, ToolContext } from "@functions/genai/legalAgent/_schema";
import { pseudonymizeGenkit, withPseudonymization } from "@functions/privacy/pseudonymization";

interface TestPart {
  text?: string;
  metadata?: { thoughtSignature?: string };
  toolResponse?: { name: string; ref?: string; output: { message?: string } };
}
interface TestRequest {
  messages: Array<{ role: string; content: TestPart[] }>;
  toolChoice?: string;
}
const partsOf = (messages: unknown[], index: number) => (messages.at(index) as TestRequest["messages"][number]).content;

const profile: ExecutionProfile = {
  model: "test/fake", synthesisModel: "test/fake", maxOutputTokens: 1000, synthesisMaxOutputTokens: 1000,
  dbLimit: 5, webLimit: 2, thinkingLevel: "HIGH",
};
const toolContext: ToolContext = { userId: "u1", fascicoloId: null, uiFilters: [], docs: [], dbLimit: 5, webLimit: 2 };
const user = { role: "user", content: [{ text: "domanda" }] };
const call = (name: string, input: unknown, ref = "1") => ({ toolRequest: { name, input, ref } });
const asks = (...parts: unknown[]) => ({ text: "", toolRequests: parts, message: { content: parts } });

function setup(responses: unknown[], fallback?: () => unknown) {
  const search = Object.assign(vi.fn<(input: unknown, options: unknown) => Promise<unknown>>(async () => [{ caseNumber: "1/2020" }]), { __action: { name: "internalDatabaseSearch" } });
  const read = Object.assign(vi.fn<(input: unknown, options: unknown) => Promise<unknown>>(async () => ({ fullText: "testo" })), { __action: { name: "readFullText" } });
  const requests: TestRequest[] = [];
  const generate = vi.fn(async (_stage: string, request: Record<string, unknown>) => {
    requests.push(request as unknown as TestRequest);
    return responses.shift() ?? fallback?.();
  });
  const sendStatus = vi.fn();
  const run = (extra = {}) => runFreeLoop({ messages: [user], tools: [search, read], toolContext, profile, sendStatus, generate, ...extra });
  return { search, read, requests, generate, sendStatus, run };
}

describe("runFreeLoop", () => {
  it("returns the direct answer without running any tool", async () => {
    const t = setup([{ text: "Ecco la versione breve." }]);
    const result = await t.run();
    expect(result).toMatchObject({ rounds: 0, stoppedBy: "risposta", toolResponses: [] });
    expect(result.response.text).toBe("Ecco la versione breve.");
    expect(t.generate).toHaveBeenCalledOnce();
    expect(t.search).not.toHaveBeenCalled();
  });

  it("chains tools across rounds: search, then full read of what was found", async () => {
    const t = setup([asks(call("internalDatabaseSearch", { query: "buca" })), asks(call("readFullText", { identifier: "1/2020" })), { text: "Risposta" }]);
    const result = await t.run();
    expect(result.rounds).toBe(2);
    expect(t.read).toHaveBeenCalledWith({ identifier: "1/2020" }, { context: toolContext });
    // Il secondo giro vede il risultato del primo.
    expect(t.requests[1].messages.at(-1)).toEqual({
      role: "tool", content: [{ toolResponse: { name: "internalDatabaseSearch", ref: "1", output: [{ caseNumber: "1/2020" }] } }],
    });
  });

  it("answers every request, refusing repeated calls and calls over the limit", async () => {
    const same = call("internalDatabaseSearch", { query: "a" });
    const many = Array.from({ length: TOOL_CALL_LIMITS.internalDatabaseSearch + 2 }, (_, i) => call("internalDatabaseSearch", { query: `q${i}` }, `r${i}`));
    const t = setup([asks(same, same), asks(...many), { text: "Risposta" }]);
    const result = await t.run();
    expect(t.search).toHaveBeenCalledTimes(TOOL_CALL_LIMITS.internalDatabaseSearch);
    expect(partsOf(result.messages, 2)).toHaveLength(2);
    expect(partsOf(result.messages, 4).map((p) => p.toolResponse?.ref)).toEqual(many.map((p) => p.toolRequest.ref));
    expect(partsOf(result.messages, 2)[1].toolResponse?.output.message).toContain("identica");
    expect(partsOf(result.messages, 4).at(-1)?.toolResponse?.output.message).toContain("Limite");
  });

  it("asks for the final answer without tools after the maximum number of rounds", async () => {
    let i = 0;
    const t = setup([], () => (i++ < MAX_TOOL_ROUNDS ? asks(call("readFullText", { identifier: `${i}` })) : { text: "Risposta finale" }));
    const result = await t.run();
    expect(result).toMatchObject({ rounds: MAX_TOOL_ROUNDS, stoppedBy: "giri" });
    expect(result.response.text).toBe("Risposta finale");
    expect(t.requests.at(-1)).toMatchObject({ toolChoice: "none", config: { thinkingConfig: { thinkingLevel: "LOW" } } });
  });

  it("stops searching when the time budget is over", async () => {
    let time = 0;
    const t = setup([asks(call("readFullText", { identifier: "1" })), { text: "Risposta" }]);
    const result = await t.run({ now: () => { const t0 = time; time += TOOL_TIME_BUDGET_MS; return t0; } });
    expect(result).toMatchObject({ rounds: 1, stoppedBy: "tempo" });
  });

  it("retries once when the model closes without text", async () => {
    const t = setup([{ text: "" }, { text: "Risposta" }]);
    const result = await t.run();
    expect(result.stoppedBy).toBe("vuota");
    expect(result.response.text).toBe("Risposta");
  });

  it("with real Genkit and pseudonymization: the thought signature goes back unchanged, names stay hidden", async () => {
    // Una porzione della firma ha la forma di un IBAN: prima veniva sostituita con un segnaposto.
    const signature = "abc+IT60X0542811101000000123456/Zz==";
    const base = genkit({});
    const seen: TestRequest[] = [];
    base.defineModel({ name: "test/fake", apiVersion: "v2", supports: { tools: true, multiturn: true, toolChoice: true } }, async (request) => {
      seen.push(JSON.parse(JSON.stringify(request)));
      return request.messages.at(-1)?.role === "tool"
        ? { message: { role: "model", content: [{ text: "Fatto." }] }, finishReason: "stop" }
        : { message: { role: "model", content: [{ toolRequest: { name: "cerca", ref: "1", input: { q: "x" } }, metadata: { thoughtSignature: signature } }] }, finishReason: "stop" };
    });
    const cerca = base.defineTool({ name: "cerca", description: "cerca", inputSchema: z.object({ q: z.string() }), outputSchema: z.any() },
      async () => ({ testo: "Controparte: Giulia Bianchi" }));
    const ai = pseudonymizeGenkit(base);
    const result = await withPseudonymization({}, () => runFreeLoop({
      messages: [{ role: "user", content: [{ text: "Il cliente Mario Rossi chiede" }] }],
      tools: [cerca], toolContext, profile: { ...profile }, sendStatus: vi.fn(),
      generate: (_stage, request) => ai.generate(request as Parameters<typeof ai.generate>[0]),
    }));
    expect(result.response.text).toBe("Fatto.");
    expect(result.rounds).toBe(1);
    expect(seen).toHaveLength(2);
    expect(seen[1].messages.find((m) => m.role === "model")?.content[0].metadata?.thoughtSignature).toBe(signature);
    expect(JSON.stringify(seen)).not.toMatch(/Mario Rossi|Giulia Bianchi/);
  });
});

describe("isFreeModeEnabled", () => {
  beforeEach(() => vi.unstubAllEnvs());
  afterEach(() => vi.unstubAllEnvs());
  it("is off unless the variable is exactly 'true'", () => {
    vi.stubEnv("LEGAL_AGENT_FREE", "");
    expect(isFreeModeEnabled()).toBe(false);
    vi.stubEnv("LEGAL_AGENT_FREE", "true");
    expect(isFreeModeEnabled()).toBe(true);
  });
});
