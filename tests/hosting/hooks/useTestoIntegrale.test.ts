import { describe, test, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const { mockFetchWithSecurity, mockEndpoint } = vi.hoisted(() => ({
  mockFetchWithSecurity: vi.fn(),
  mockEndpoint: vi.fn(),
}));

vi.mock("@/config/apiClient", () => ({ fetchWithSecurity: mockFetchWithSecurity }));
vi.mock("@/config/env", () => ({ getSentenceTextEndpoint: mockEndpoint }));

import { fetchSentenceText, SentenceTextError } from "@/shared/services/sentenceText";
import { useTestoIntegrale } from "@/features/document/hooks/useTestoIntegrale";

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const fail = (status: number) => ({ ok: false, status, json: async () => ({}) });

describe("fetchSentenceText", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEndpoint.mockReturnValue("https://getsentencetext.example");
  });

  test("chiama l'endpoint con l'id e filtra i blocchi non validi", async () => {
    mockFetchWithSecurity.mockResolvedValue(
      ok({ id: "abc", pages: 3, blocks: [{ type: "heading", text: "P.Q.M." }, { type: "x", text: 1 }, null] })
    );

    const result = await fetchSentenceText("abc");

    expect(mockFetchWithSecurity).toHaveBeenCalledWith("https://getsentencetext.example", { id: "abc" });
    expect(result).toEqual({ id: "abc", pages: 3, blocks: [{ type: "heading", text: "P.Q.M." }] });
  });

  test("lancia SentenceTextError con lo stato HTTP", async () => {
    mockFetchWithSecurity.mockResolvedValue(fail(404));

    await expect(fetchSentenceText("abc")).rejects.toMatchObject({ name: "SentenceTextError", status: 404 });
  });

  test("lancia se l'endpoint non è configurato", async () => {
    mockEndpoint.mockReturnValue(undefined);

    await expect(fetchSentenceText("abc")).rejects.toBeInstanceOf(SentenceTextError);
    expect(mockFetchWithSecurity).not.toHaveBeenCalled();
  });
});

describe("useTestoIntegrale", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockEndpoint.mockReturnValue("https://getsentencetext.example");
  });

  test("resta idle e non chiama il server se disabilitato", () => {
    const { result } = renderHook(() => useTestoIntegrale("abc", false));

    expect(result.current.status).toBe("idle");
    expect(mockFetchWithSecurity).not.toHaveBeenCalled();
  });

  test("carica i blocchi del testo", async () => {
    const blocks = [{ type: "paragraph", text: "Il ricorso è infondato." }];
    mockFetchWithSecurity.mockResolvedValue(ok({ id: "abc", pages: 1, blocks }));

    const { result } = renderHook(() => useTestoIntegrale("abc", true));

    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.blocks).toEqual(blocks);
  });

  test.each([
    [404, "unavailable"],
    [413, "unavailable"],
    [500, "error"],
    [429, "error"],
  ])("mappa HTTP %i su %s", async (status, expected) => {
    mockFetchWithSecurity.mockResolvedValue(fail(status));

    const { result } = renderHook(() => useTestoIntegrale("abc", true));

    await waitFor(() => expect(result.current.status).toBe(expected));
  });

  test("considera non disponibile un testo senza blocchi", async () => {
    mockFetchWithSecurity.mockResolvedValue(ok({ id: "abc", pages: 1, blocks: [] }));

    const { result } = renderHook(() => useTestoIntegrale("abc", true));

    await waitFor(() => expect(result.current.status).toBe("unavailable"));
  });
});
