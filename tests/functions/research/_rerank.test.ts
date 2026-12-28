import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScoredJurioItem } from "@functions/research/_interfaces";

const mocks = vi.hoisted(() => ({ generate: vi.fn(), logSafeError: vi.fn() }));
vi.mock("@functions/genai/_config", () => ({ ai: { generate: mocks.generate } }));
vi.mock("@functions/_logging", () => ({ logSafeError: mocks.logSafeError }));

import { applyRatings, buildRerankPrompt, isRerankEnabled, RERANK_TIMEOUT_MS, rerankResults } from "@functions/research/_rerank";
import { getActivePseudonymizationVault } from "@functions/privacy/pseudonymization";

const item = (id: string) =>
  ({ id, massima: `Massima ${id}`, fattispecie_rilevante: `Fatti ${id}`, summary: null }) as unknown as ScoredJurioItem;
const items = ["a", "b", "c"].map(item);
const ids = (list: ScoredJurioItem[]) => list.map((i) => i.id);

describe("search AI rerank", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("is off unless SEARCH_RERANK is exactly true", () => {
    vi.stubEnv("SEARCH_RERANK", "");
    expect(isRerankEnabled()).toBe(false);
    vi.stubEnv("SEARCH_RERANK", "true");
    expect(isRerankEnabled()).toBe(true);
  });

  it("orders by rating and keeps the search order on ties", () => {
    const outcome = applyRatings(items, [
      { n: 1, punteggio: 0 },
      { n: 2, punteggio: 3, motivo: "Stessi fatti" },
      { n: 3, punteggio: 3 },
    ]);

    expect(ids(outcome!.items)).toEqual(["b", "c", "a"]);
    expect([...outcome!.pertinentIds!]).toEqual(["b", "c"]);
    expect(outcome!.items[0].motivo_pertinenza).toBe("Stessi fatti");
  });

  it("never adds, drops or duplicates results when the model invents or repeats numbers", () => {
    const outcome = applyRatings(items, [
      { n: 99, punteggio: 3 },
      { n: 0, punteggio: 3 },
      { n: 1.5, punteggio: 3 },
      { n: 3, punteggio: 3 },
      { n: 3, punteggio: 0 },
      { n: 1, punteggio: 0 },
    ]);

    expect(ids(outcome!.items)).toEqual(["c", "b", "a"]);
  });

  it("does not show a reason on results that are not pertinent", () => {
    const outcome = applyRatings(items, items.map((_, i) => ({ n: i + 1, punteggio: 1, motivo: "Debole" })));

    expect(outcome!.items.some((i) => i.motivo_pertinenza)).toBe(false);
  });

  it("keeps results beyond the rated candidates at the end", () => {
    const many = Array.from({ length: 35 }, (_, i) => item(String(i)));
    const outcome = applyRatings(many, Array.from({ length: 30 }, (_, i) => ({ n: i + 1, punteggio: i === 29 ? 3 : 0 })));

    expect(outcome!.items).toHaveLength(35);
    expect(outcome!.items[0].id).toBe("29");
    expect(ids(outcome!.items.slice(30))).toEqual(["30", "31", "32", "33", "34"]);
  });

  it("calls the model inside a pseudonymization vault, with numbers instead of ids", async () => {
    let vault: unknown;
    mocks.generate.mockImplementation(async () => {
      vault = getActivePseudonymizationVault();
      return { output: { valutazioni: items.map((_, i) => ({ n: i + 1, punteggio: i })) } };
    });

    const outcome = await rerankResults("cane che abbaia", items);

    expect(vault).toBeDefined();
    expect(outcome.status).toBe("applied");
    expect(ids(outcome.items)).toEqual(["c", "b", "a"]);
    expect(buildRerankPrompt("q", [item("uuid-segreto")]).split("Fattispecie")[0]).not.toContain("uuid-segreto");
  });

  it.each([
    ["the model fails", () => Promise.reject(new Error("503"))],
    ["the output is empty", () => Promise.resolve({ output: null })],
    ["less than half is rated", () => Promise.resolve({ output: { valutazioni: [{ n: 3, punteggio: 3 }] } })],
  ])("keeps the search order when %s", async (_case, reply) => {
    mocks.generate.mockImplementation(reply);

    expect(await rerankResults("query", items)).toEqual({ items, pertinentIds: null, status: "failed" });
    expect(mocks.logSafeError).toHaveBeenCalledWith("SEARCH_RERANK_FAILED", expect.any(Error));
  });

  it("keeps the search order when the model is too slow", async () => {
    vi.useFakeTimers();
    mocks.generate.mockReturnValue(new Promise(() => {}));

    const pending = rerankResults("query", items);
    await vi.advanceTimersByTimeAsync(RERANK_TIMEOUT_MS);

    expect((await pending).status).toBe("failed");
  });
});
