import { beforeEach, describe, expect, it, vi } from "vitest";
import { CFG, MAX_VECTOR_FETCH, RAG_DISTANCE, ai, getWebDomains } from "@functions/genai/_config";

const mocks = vi.hoisted(() => ({
  genkit: vi.fn((options: unknown) => ({ options, generate: vi.fn() })),
  vertexAI: Object.assign(vi.fn((options: unknown) => ({ provider: options })), {
    model: vi.fn((name: string, config: unknown) => ({ name, config })),
  }),
}));
vi.mock("genkit", () => ({ genkit: mocks.genkit }));
vi.mock("@genkit-ai/google-genai", () => ({ vertexAI: mocks.vertexAI }));

// Chiamate fatte all'import del modulo, prima che beforeEach azzeri i mock.
const atImport = {
  vertexAI: [...mocks.vertexAI.mock.calls],
  model: [...mocks.vertexAI.model.mock.calls],
  genkit: mocks.genkit.mock.calls.length,
};

describe("GenAI configuration", () => {
  it("usa Gemini su Vertex AI nella location UE", () => {
    expect(atImport.vertexAI).toEqual([[expect.objectContaining({ location: "eu" })]]);
    expect(atImport.model).toEqual([["gemini-3.5-flash", expect.anything()]]);
    expect(atImport.genkit).toBe(1);
  });

  beforeEach(() => vi.clearAllMocks());

  it("initializes Genkit and exposes the configured limits", () => {
    expect(ai).toBeDefined();
    expect(typeof ai.generate).toBe("function");
    expect(MAX_VECTOR_FETCH).toBe(30);
    expect(RAG_DISTANCE).toBe(CFG.ragDistance);
    expect(CFG.embedding.dimensions).toBe(1536);
  });

  it("returns independent domain lists for every focus", () => {
    const institutional = getWebDomains("institutional");
    const editorial = getWebDomains("editorial");
    const all = getWebDomains("all");
    expect(institutional).toEqual(CFG.domains.institutional);
    expect(editorial).toEqual(CFG.domains.editorial);
    expect(all).toEqual([...CFG.domains.institutional, ...CFG.domains.practices, ...CFG.domains.editorial]);
    institutional.push("example.test");
    expect(CFG.domains.institutional).not.toContain("example.test");
    expect(getWebDomains("unknown" as never)).toEqual(all);
  });
});
