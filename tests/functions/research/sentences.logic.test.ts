import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const cors = vi.fn();
  const auth = vi.fn();
  const embeddingCreate = vi.fn();
  const nearest = vi.fn();
  const select = vi.fn();
  const get = vi.fn();
  const db = { collection: vi.fn() };
  const validate = vi.fn();
  const rag = vi.fn();
  const fallback = vi.fn();
  const logInfo = vi.fn();
  const rerank = vi.fn();
  const rerankEnabled = vi.fn();
  return { cors, auth, embeddingCreate, nearest, select, get, db, validate, rag, fallback, logInfo, rerank, rerankEnabled };
});

vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db }));
vi.mock("firebase-functions/logger", () => ({ info: mocks.logInfo }));
vi.mock("@functions/_utils", () => ({
  corsHandlerDomain: mocks.cors,
  validateUserPlanAndLimits: mocks.validate,
}));
vi.mock("@functions/research/_helper", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@functions/research/_helper")>()),
  getOpenAIClient: () => ({ embeddings: { create: mocks.embeddingCreate } }),
  authenticateRequest: mocks.auth,
  applyFirestoreFilters: (query: unknown) => query,
  safeTruncateText: (text: unknown) => typeof text === "string" ? text.slice(0, 10000) : null,
  parseLimitParam: (limit: unknown) => Math.min(Math.max(Number(limit) || 50, 1), 100),
}));
vi.mock("@functions/research/_utils", () => ({
  getKeywordStems: () => [{ original: "diritto", stem: "diritt" }],
  calculateMatchScore: () => ({ textMatchScore: 1, authorityBonus: 0, recencyBonus: 0 }),
  applyHighlightWithRegex: (text: string) => `<mark>${text}</mark>`,
  generateHighlightRegex: vi.fn(() => /diritto/gi),
}));
vi.mock("@functions/genai/_utils", () => ({ incrementRagCounter: mocks.rag }));
vi.mock("@functions/genai/supportAgent/flow", () => ({ legalGeminiFallbackFlow: mocks.fallback }));
vi.mock("@functions/research/_rerank", () => ({
  isRerankEnabled: mocks.rerankEnabled,
  rerankResults: mocks.rerank,
}));
vi.mock("firebase-admin/firestore", () => ({
  FieldValue: { vector: vi.fn((value: number[]) => ({ vector: value })) },
}));

describe("sentence vector search endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cors.mockImplementation(async (_req: unknown, _res: unknown, callback: () => Promise<unknown>) => callback());
    mocks.auth.mockResolvedValue({ uid: "user-1", isOAuthRequest: true });
    mocks.validate.mockResolvedValue(undefined);
    mocks.embeddingCreate.mockResolvedValue({ data: [{ embedding: [0.1, 0.2] }] });
    mocks.nearest.mockReturnValue({ get: mocks.get });
    mocks.select.mockReturnValue({ findNearest: mocks.nearest });
    mocks.db.collection.mockReturnValue({ select: mocks.select });
    mocks.get.mockResolvedValue({
      docs: [{
        id: "sentence-1",
        data: () => ({ massima: "Principio di diritto applicabile", distance: 0.4, tipo_documento: "sentenza" }),
      }],
    });
    mocks.rag.mockResolvedValue(undefined);
    mocks.fallback.mockResolvedValue(null);
    mocks.rerankEnabled.mockReturnValue(false);
  });

  const response = () => ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    end: vi.fn().mockReturnThis(),
  });

  it("returns a ranked sentence search result for an OAuth caller", async () => {
    // Arrange
    const { executeVectorSearchJurio } = await import("@functions/research/sentences.logic");
    const res = response();

    // Act
    await executeVectorSearchJurio({ method: "POST", body: { query: "diritto civile", limit: 5 } } as never, res as never);

    // Assert
    expect(mocks.validate).toHaveBeenCalledWith("user-1", "research");
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      ids: ["sentence-1"],
      status: "SUCCESS",
      topMatches: [expect.objectContaining({ id: "sentence-1", _source: "direct" })],
    }));
    expect(mocks.rag).toHaveBeenCalledWith("sentences", ["sentence-1"]);
    expect(mocks.fallback).not.toHaveBeenCalled();
  });

  it("logs the search timing with filter field names but no query text or values", async () => {
    // Arrange
    const { executeVectorSearchJurio } = await import("@functions/research/sentences.logic");
    const res = response();

    // Act
    await executeVectorSearchJurio({
      method: "POST",
      body: { query: "diritto civile", filters: [{ field: "area", operator: "==", value: "Lavoro" }] },
    } as never, res as never);

    // Assert
    expect(mocks.logInfo).toHaveBeenCalledTimes(1);
    const [event, fields] = mocks.logInfo.mock.calls[0];
    expect(event).toBe("SEARCH_TIMING");
    expect(fields).toEqual({
      filterFields: ["area"],
      filtered: true,
      caller: "mcp",
      knnMs: expect.any(Number),
      knnCalls: 1,
      totalMs: expect.any(Number),
      fallback: false,
      rerank: "off",
      rerankMs: expect.any(Number),
      results: 1,
    });
    expect(JSON.stringify(fields)).not.toMatch(/diritto|Lavoro|user-1/);
  });

  it("marks an unfiltered app search as not filtered", async () => {
    // Arrange
    mocks.auth.mockResolvedValue({ uid: "user-1", isOAuthRequest: false });
    const { executeVectorSearchJurio } = await import("@functions/research/sentences.logic");
    const res = response();

    // Act
    await executeVectorSearchJurio({ method: "POST", body: { query: "diritto civile" } } as never, res as never);

    // Assert
    expect(mocks.logInfo).toHaveBeenCalledWith("SEARCH_TIMING", expect.objectContaining({
      filterFields: [],
      filtered: false,
      caller: "app",
    }));
  });

  it("rejects an invalid query before authentication", async () => {
    // Arrange
    const { executeVectorSearchJurio } = await import("@functions/research/sentences.logic");
    const res = response();

    // Act
    await executeVectorSearchJurio({ method: "POST", body: { query: " " } } as never, res as never);

    // Assert
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.embeddingCreate).not.toHaveBeenCalled();
  });

  it("maps plan authorization failures to forbidden responses", async () => {
    // Arrange
    mocks.validate.mockRejectedValue(new Error("FORBIDDEN"));
    const { executeVectorSearchJurio } = await import("@functions/research/sentences.logic");
    const res = response();

    // Act
    await executeVectorSearchJurio({ method: "POST", body: { query: "diritto civile" } } as never, res as never);

    // Assert
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Forbidden", message: "Piano non abilitato." });
  });

  it("uses the non-OAuth fallback when vector matches are too weak", async () => {
    // Arrange
    mocks.auth.mockResolvedValue({ uid: "user-2", isOAuthRequest: false });
    mocks.get.mockResolvedValue({ docs: [] });
    mocks.fallback.mockResolvedValue({ sintesi: "Sintesi", queryAlternativa: "questione giuridica" });
    const { executeVectorSearchJurio } = await import("@functions/research/sentences.logic");
    const res = response();

    // Act
    await executeVectorSearchJurio({ method: "POST", body: { query: "diritto civile" } } as never, res as never);

    // Assert
    expect(mocks.fallback).toHaveBeenCalledWith({ query: "diritto civile" });
    expect(mocks.embeddingCreate).toHaveBeenCalledTimes(2);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: "GEMINI_FALLBACK" }));
  });

  it("sends the query to OpenAI pseudonymized and runs the Gemini fallback with an active vault", async () => {
    mocks.auth.mockResolvedValue({ uid: "user-2", isOAuthRequest: false });
    mocks.get.mockResolvedValue({ docs: [] });
    const { getActivePseudonymizationVault } = await import("@functions/privacy/pseudonymization");
    let vaultInFallback: unknown;
    mocks.fallback.mockImplementation(async () => {
      vaultInFallback = getActivePseudonymizationVault();
      return { sintesi: "Sintesi", queryAlternativa: "licenziamento di Mario Rossi" };
    });
    const { executeVectorSearchJurio } = await import("@functions/research/sentences.logic");

    await executeVectorSearchJurio(
      { method: "POST", body: { query: "licenziamento del dipendente Mario Rossi" } } as never,
      response() as never
    );

    const inputs = mocks.embeddingCreate.mock.calls.map(([args]) => (args as { input: string }).input);
    expect(inputs).toEqual([
      "Contesto giuridico italiano dottrinale: licenziamento del dipendente {NOME_1}",
      "Contesto giuridico italiano: licenziamento di {NOME_1}",
    ]);
    expect(vaultInFallback).toBeDefined();
  });

  it("returns materia and tipo_massima, which the client checks again on every result", async () => {
    mocks.get.mockResolvedValue({
      docs: [{
        id: "s1",
        data: () => ({ massima: "Principio di diritto", distance: 0.4, materia: "Civile", tipo_massima: "conforme" }),
      }],
    });
    const { executeVectorSearchJurio } = await import("@functions/research/sentences.logic");
    const res = response();

    await executeVectorSearchJurio({ method: "POST", body: { query: "diritto civile" } } as never, res as never);

    expect(mocks.select.mock.calls[0]).toEqual(expect.arrayContaining(["materia", "tipo_massima"]));
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      topMatches: [expect.objectContaining({ id: "s1", materia: "Civile", tipo_massima: "conforme" })],
    }));
  });

  describe("AI rerank", () => {
    const run = async (body: object, isOAuthRequest = false) => {
      mocks.auth.mockResolvedValue({ uid: "user-1", isOAuthRequest });
      mocks.get.mockResolvedValue({
        docs: ["a", "b"].map((id, i) => ({
          id,
          data: () => ({ massima: "Principio di diritto", distance: 0.3 + i / 10 }),
        })),
      });
      mocks.rerank.mockImplementation(async (_query: string, items: Array<{ id: string }>) => ({
        items: [...items].reverse(),
        pertinentIds: new Set(["b"]),
        status: "applied",
      }));
      const { executeVectorSearchJurio } = await import("@functions/research/sentences.logic");
      const res = response();
      await executeVectorSearchJurio({ method: "POST", body: { query: "diritto civile", ...body } } as never, res as never);
      return res.json.mock.calls[0][0];
    };

    it("orders and splits the results by AI rating, keeping the original best distance", async () => {
      mocks.rerankEnabled.mockReturnValue(true);

      const json = await run({ rerank: true });

      expect(json.ids).toEqual(["b", "a"]);
      expect(json.topMatches.map((d: { id: string }) => d.id)).toEqual(["b"]);
      expect(json.allMatches.map((d: { id: string }) => d.id)).toEqual(["a"]);
      expect(json.metadata.bestDistance).toBeLessThan(0.3);
      expect(mocks.logInfo).toHaveBeenCalledWith("SEARCH_TIMING", expect.objectContaining({ rerank: "applied" }));
    });

    it.each([
      ["the server switch is off", { rerank: true }, false, false],
      ["the caller did not ask for it", {}, false, true],
      ["the caller is MCP", { rerank: true }, true, true],
    ])("does not run when %s", async (_case, body, oauth, enabled) => {
      mocks.rerankEnabled.mockReturnValue(enabled);

      const json = await run(body, oauth);

      expect(mocks.rerank).not.toHaveBeenCalled();
      expect(json.ids).toEqual(["a", "b"]);
    });
  });
});
