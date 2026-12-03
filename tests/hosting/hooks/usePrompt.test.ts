import { describe, test, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { PromptBuilderForm, SavedPrompt } from "@/interfaces/interfaces";

/* ---------- hoisted mocks ---------- */
const {
  mockNavigate,
  mockUseLocation,
  mockToast,
  mockFetchWithSecurity,
  mockGetPrompt,
  mockAuthState,
  mockFirestoreDb,
  mockCollection,
  mockDoc,
  mockQuery,
  mockOrderBy,
  mockOnSnapshot,
  mockDeleteDoc,
  mockUpdateDoc,
} = vi.hoisted(() => ({
  mockUpdateDoc: vi.fn().mockResolvedValue(undefined),
  mockNavigate: vi.fn(),
  mockUseLocation: vi.fn(() => ({ hash: "", pathname: "/dashboard", search: "", state: null, key: "default" })),
  mockToast: {
    success: vi.fn(),
    error: vi.fn(),
  },
  mockFetchWithSecurity: vi.fn(),
  mockGetPrompt: vi.fn(() => "https://api.jurio.it/prompt"),
  mockAuthState: {
    currentUser: { uid: "usr_flv_2026" } as { uid: string } | null,
  },
  mockFirestoreDb: { firestore: "mockDb" },
  mockCollection: vi.fn((...args: unknown[]) => ({ type: "collection", path: args.slice(1).join("/") })),
  mockDoc: vi.fn((...args: unknown[]) => ({ type: "doc", path: args.slice(1).join("/") })),
  mockQuery: vi.fn((...args: unknown[]) => ({ type: "query", args })),
  mockOrderBy: vi.fn((field: string, dir?: string) => ({ field, dir })),
  mockOnSnapshot: vi.fn(),
  mockDeleteDoc: vi.fn().mockResolvedValue(undefined),
}));

/* ---------- mock modules ---------- */
vi.mock("react-router-dom", () => ({
  __esModule: true,
  useNavigate: () => mockNavigate,
  useLocation: () => mockUseLocation(),
}));

vi.mock("react-hot-toast", () => ({
  toast: mockToast,
}));

vi.mock("@/config/apiClient", () => ({
  __esModule: true,
  fetchWithSecurity: mockFetchWithSecurity,
}));

vi.mock("@/config/env", () => ({
  __esModule: true,
  getPrompt: () => mockGetPrompt(),
}));

vi.mock("firebase/auth", () => ({
  __esModule: true,
  getAuth: () => mockAuthState,
}));

vi.mock("firebase/firestore", () => ({
  __esModule: true,
  getFirestore: () => mockFirestoreDb,
  collection: mockCollection,
  doc: mockDoc,
  query: mockQuery,
  orderBy: (field: string, dir?: "asc" | "desc") => mockOrderBy(field, dir),
  onSnapshot: mockOnSnapshot,
  deleteDoc: mockDeleteDoc,
  updateDoc: mockUpdateDoc,
}));

/* ---------- helper per stream SSE ---------- */
const createMockSseResponse = (chunks: string[], status = 200) => {
  let index = 0;
  const encoder = new TextEncoder();

  return {
    ok: status >= 200 && status < 300,
    status,
    body: {
      getReader: () => ({
        read: async () => {
          if (index < chunks.length) {
            return { value: encoder.encode(chunks[index++]), done: false };
          }
          return { value: undefined, done: true };
        },
      }),
    },
  };
};

/* ---------- subject under test ---------- */
import { usePromptGenerator, usePromptDashboard } from "@/features/prompt/hooks/usePromptGenerator";

describe("Prompt Hooks Suite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthState.currentUser = { uid: "usr_flv_2026" };
    mockUseLocation.mockReturnValue({ hash: "", pathname: "/dashboard", search: "", state: null, key: "default" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  /* ============================================================
     1) usePromptGenerator
  ============================================================ */
  describe("usePromptGenerator", () => {
    const sampleFormData: PromptBuilderForm = {
      title: "Atto di Citazione Bancario",
      objective: "Redigere atto per anatocismo e usura",
      notes: "Includere riferimenti Cassazione 2026",
      fields: [{ id: "1", label: "Tribunale", value: "Torino" }],
    } as unknown as PromptBuilderForm;

    test("inizializza gli stati ai valori di default", () => {
      const { result } = renderHook(() => usePromptGenerator());

      expect(result.current.generatedPrompt).toBeNull();
      expect(result.current.isGenerating).toBe(false);
      expect(result.current.isAccessDenied).toBe(false);
      expect(result.current.error).toBeNull();
    });

    test("consuma lo stream SSE, imposta generatedPrompt e mostra toast di successo", async () => {
      const sseChunks = [
        'data: {"result": "Prompt generato con formula giuridica"}\n\n',
        "data: [DONE]\n\n",
      ];

      mockFetchWithSecurity.mockResolvedValueOnce(createMockSseResponse(sseChunks));

      const { result } = renderHook(() => usePromptGenerator());

      await act(async () => {
        await result.current.generatePrompt(sampleFormData);
      });

      expect(mockFetchWithSecurity).toHaveBeenCalledWith(
        "https://api.jurio.it/prompt",
        {
          title: sampleFormData.title,
          objective: sampleFormData.objective,
          notes: sampleFormData.notes,
          fields: sampleFormData.fields,
        }
      );

      expect(result.current.generatedPrompt).toBe("Prompt generato con formula giuridica");
      expect(result.current.isGenerating).toBe(false);
      expect(result.current.error).toBeNull();
      expect(mockToast.success).toHaveBeenCalledWith("Modello creato con successo!");
    });

    test("intercetta risposta 403 impostando isAccessDenied a true", async () => {
      mockFetchWithSecurity.mockResolvedValueOnce({
        status: 403,
        ok: false,
      });

      const { result } = renderHook(() => usePromptGenerator());

      await act(async () => {
        await result.current.generatePrompt(sampleFormData);
      });

      expect(result.current.isAccessDenied).toBe(true);
      expect(result.current.generatedPrompt).toBeNull();
      expect(result.current.isGenerating).toBe(false);
      expect(mockToast.error).not.toHaveBeenCalled();
    });

    test("intercetta errori HTTP o assenza di body mostrando toast di errore", async () => {
      mockFetchWithSecurity.mockResolvedValueOnce({
        status: 500,
        ok: false,
      });

      const { result } = renderHook(() => usePromptGenerator());

      await act(async () => {
        await result.current.generatePrompt(sampleFormData);
      });

      expect(result.current.generatedPrompt).toBeNull();
      expect(result.current.isGenerating).toBe(false);
      expect(result.current.error).toBe("Errore di comunicazione con i server.");
      expect(mockToast.error).toHaveBeenCalledWith("Elaborazione interrotta.");
    });

    test("intercetta chunk SSE con errore registrando il warning su console", async () => {
      const sseChunks = [
        'data: {"error": {"message": "Quota token AI esaurita per il mese corrente"}}\n\n',
      ];

      mockFetchWithSecurity.mockResolvedValueOnce(createMockSseResponse(sseChunks));

      const { result } = renderHook(() => usePromptGenerator());

      await act(async () => {
        await result.current.generatePrompt(sampleFormData);
      });

      expect(result.current.generatedPrompt).toBeNull();
      expect(result.current.isGenerating).toBe(false);
      expect(console.warn).toHaveBeenCalledWith(
        "Errore parsing chunk SSE:",
        expect.any(Error)
      );
    });

    test("clearPrompt azzera il prompt generato", async () => {
      const sseChunks = ['data: {"result": "Prompt attivo"}\n\n'];
      mockFetchWithSecurity.mockResolvedValueOnce(createMockSseResponse(sseChunks));

      const { result } = renderHook(() => usePromptGenerator());

      await act(async () => {
        await result.current.generatePrompt(sampleFormData);
      });
      expect(result.current.generatedPrompt).toBe("Prompt attivo");

      act(() => {
        result.current.clearPrompt();
      });

      expect(result.current.generatedPrompt).toBeNull();
    });

    test("clearError azzera lo stato di errore", async () => {
      mockFetchWithSecurity.mockResolvedValueOnce({
        status: 500,
        ok: false,
      });

      const { result } = renderHook(() => usePromptGenerator());

      await act(async () => {
        await result.current.generatePrompt(sampleFormData);
      });
      expect(result.current.error).toBe("Errore di comunicazione con i server.");

      act(() => {
        result.current.clearError();
      });

      expect(result.current.error).toBeNull();
    });
  });

  /* ============================================================
     2) usePromptDashboard
  ============================================================ */
  describe("usePromptDashboard", () => {
    let mockUnsubscribe: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      mockUnsubscribe = vi.fn();
      mockOnSnapshot.mockImplementation((_query: unknown, onNext: (snap: unknown) => void) => {
        onNext({
          docs: [
            { id: "p-1", data: () => ({ title: "Prompt Appello", objective: "Impugnazione" }) },
            { id: "p-2", data: () => ({ title: "Prompt Ricorso", objective: "Tar Lazio" }) },
          ],
        });
        return mockUnsubscribe;
      });
    });

    test("sottoscrive Firestore al mount, popola i prompt e rimuove il listener all'unmount", () => {
      const { result, unmount } = renderHook(() => usePromptDashboard());

      expect(result.current.isLoading).toBe(false);
      expect(result.current.prompts).toEqual([
        { id: "p-1", title: "Prompt Appello", objective: "Impugnazione" },
        { id: "p-2", title: "Prompt Ricorso", objective: "Tar Lazio" },
      ]);
      expect(result.current.view).toBe("list");
      expect(result.current.isDeleteModalOpen).toBe(false);

      unmount();
      expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
    });

    test("separa le istruzioni di scrittura (type scrittura) dai prompt di analisi", () => {
      mockOnSnapshot.mockImplementationOnce((_q: unknown, onNext: (snap: unknown) => void) => {
        onNext({
          docs: [
            { id: "p-1", data: () => ({ title: "Prompt Appello" }) },
            { id: "w-1", data: () => ({ title: "Motivazione", type: "scrittura", content: "Scrivi" }) },
          ],
        });
        return mockUnsubscribe;
      });
      const { result } = renderHook(() => usePromptDashboard());
      expect(result.current.prompts.map((p) => p.id)).toEqual(["p-1"]);
      expect(result.current.writingPrompts.map((p) => p.id)).toEqual(["w-1"]);

      act(() => result.current.requestDelete("w-1"));
      expect(result.current.deletingWordPromptType).toBe("scrittura");
      act(() => result.current.requestDelete("p-1"));
      expect(result.current.deletingWordPromptType).toBeNull();
    });

    test("separa i playbook (type playbook) da prompt di analisi e istruzioni; messaggi dedicati", async () => {
      mockOnSnapshot.mockImplementationOnce((_q: unknown, onNext: (snap: unknown) => void) => {
        onNext({
          docs: [
            { id: "p-1", data: () => ({ title: "Prompt Appello" }) },
            { id: "w-1", data: () => ({ title: "Motivazione", type: "scrittura", content: "Scrivi" }) },
            { id: "pb-1", data: () => ({ title: "Locazioni", type: "playbook", content: "Durata" }) },
          ],
        });
        return mockUnsubscribe;
      });
      const { result } = renderHook(() => usePromptDashboard());
      expect(result.current.prompts.map((p) => p.id)).toEqual(["p-1"]);
      expect(result.current.writingPrompts.map((p) => p.id)).toEqual(["w-1"]);
      expect(result.current.playbookPrompts.map((p) => p.id)).toEqual(["pb-1"]);

      act(() => result.current.requestDelete("pb-1"));
      expect(result.current.deletingWordPromptType).toBe("playbook");

      let ok = false;
      await act(async () => {
        ok = await result.current.updateWordPrompt("pb-1", "Locazioni", "Conduttore", "Durata 6+6");
      });
      expect(ok).toBe(true);
      expect(mockToast.success).toHaveBeenCalledWith("Playbook aggiornato.");
    });

    test("updateWordPrompt accetta istruzioni lunghe fino a 10.000 caratteri", async () => {
      const { result } = renderHook(() => usePromptDashboard());
      let ok = false;
      await act(async () => {
        ok = await result.current.updateWordPrompt("w-1", "t", "o", "x".repeat(10_000));
      });
      expect(ok).toBe(true);
    });

    test("updateWordPrompt aggiorna solo titolo, obiettivo e testo", async () => {
      const { result } = renderHook(() => usePromptDashboard());
      let ok = false;
      await act(async () => {
        ok = await result.current.updateWordPrompt("w-1", "  Nuovo titolo ", " Nuovo obiettivo ", " Nuovo testo ");
      });
      expect(ok).toBe(true);
      expect(mockDoc).toHaveBeenCalledWith(mockFirestoreDb, "register", "usr_flv_2026", "prompts", "w-1");
      expect(mockUpdateDoc).toHaveBeenCalledWith(expect.anything(), {
        title: "Nuovo titolo",
        objective: "Nuovo obiettivo",
        content: "Nuovo testo",
      });
      expect(mockToast.success).toHaveBeenCalledWith("Istruzione aggiornata.");
    });

    test.each([
      ["", "obiettivo", "testo"],
      ["titolo", " ", "testo"],
      ["titolo", "obiettivo", "  "],
      ["t".repeat(121), "obiettivo", "testo"],
      ["titolo", "o".repeat(1001), "testo"],
      ["titolo", "obiettivo", "x".repeat(10_001)],
    ])("updateWordPrompt rifiuta %j / %j / testo non validi senza scrivere", async (title, objective, content) => {
      const { result } = renderHook(() => usePromptDashboard());
      let ok = true;
      await act(async () => {
        ok = await result.current.updateWordPrompt("w-1", title, objective, content);
      });
      expect(ok).toBe(false);
      expect(mockUpdateDoc).not.toHaveBeenCalled();
      expect(mockToast.error).toHaveBeenCalled();
    });

    test("updateWordPrompt segnala l'errore se Firestore rifiuta", async () => {
      mockUpdateDoc.mockRejectedValueOnce(new Error("denied"));
      const { result } = renderHook(() => usePromptDashboard());
      let ok = true;
      await act(async () => {
        ok = await result.current.updateWordPrompt("w-1", "t", "o", "c");
      });
      expect(ok).toBe(false);
      expect(mockToast.error).toHaveBeenCalledWith("Errore durante il salvataggio dell'istruzione.");
    });

    test("gestisce errore nel listener onSnapshot mostrando toast", () => {
      mockOnSnapshot.mockImplementationOnce((_q: unknown, _onNext: unknown, onError: (err: unknown) => void) => {
        onError(new Error("Permission denied"));
        return mockUnsubscribe;
      });

      const { result } = renderHook(() => usePromptDashboard());

      expect(result.current.isLoading).toBe(false);
      expect(result.current.prompts).toEqual([]);
      expect(mockToast.error).toHaveBeenCalledWith("Impossibile caricare l'archivio prompt.");
    });

    test("non avvia la sottoscrizione se auth.currentUser è nullo", () => {
      mockAuthState.currentUser = null;

      const { result } = renderHook(() => usePromptDashboard());

      expect(mockOnSnapshot).not.toHaveBeenCalled();
      expect(result.current.prompts).toEqual([]);
    });

    test("handleOpenCreator apre la schermata di creazione e aggiunge (Copia) al titolo se riceve un template", () => {
      const { result } = renderHook(() => usePromptDashboard());

      const baseTemplate: SavedPrompt = {
        id: "tpl-1",
        title: "Formula Decreto Ingiuntivo",
        objective: "Recupero crediti bancari",
      } as unknown as SavedPrompt;

      act(() => {
        result.current.handleOpenCreator(baseTemplate);
      });

      expect(mockNavigate).toHaveBeenCalledWith("#crea");
      expect(result.current.selectedTemplate).toEqual({
        ...baseTemplate,
        title: "Formula Decreto Ingiuntivo (Copia)",
      });

      act(() => {
        result.current.handleOpenCreator();
      });

      expect(mockNavigate).toHaveBeenCalledWith("#crea");
      expect(result.current.selectedTemplate).toBeUndefined();
    });

    test("handleBackToList resetta il template e naviga alla pathname rimuovendo l'hash", () => {
      mockUseLocation.mockReturnValue({ hash: "#crea", pathname: "/dashboard", search: "", state: null, key: "default" });

      const { result } = renderHook(() => usePromptDashboard());

      act(() => {
        result.current.handleBackToList();
      });

      expect(result.current.selectedTemplate).toBeUndefined();
      expect(mockNavigate).toHaveBeenCalledWith("/dashboard");
    });

    test("gestisce l'apertura e l'annullamento del modale di cancellazione", () => {
      const { result } = renderHook(() => usePromptDashboard());

      act(() => {
        result.current.requestDelete("prompt-to-del");
      });
      expect(result.current.isDeleteModalOpen).toBe(true);

      act(() => {
        result.current.cancelDelete();
      });
      expect(result.current.isDeleteModalOpen).toBe(false);
    });

    test("confirmDelete elimina il documento da Firestore, mostra il toast e chiude il modale", async () => {
      const { result } = renderHook(() => usePromptDashboard());

      act(() => {
        result.current.requestDelete("prompt-to-del-123");
      });

      await act(async () => {
        await result.current.confirmDelete();
      });

      expect(mockDoc).toHaveBeenCalledWith(
        mockFirestoreDb,
        "register",
        "usr_flv_2026",
        "prompts",
        "prompt-to-del-123"
      );
      expect(mockDeleteDoc).toHaveBeenCalled();
      expect(mockToast.success).toHaveBeenCalledWith("Prompt eliminato con successo.");
      expect(result.current.isDeleteModalOpen).toBe(false);
    });

    test("confirmDelete mostra toast di errore e chiude comunque il modale se la cancellazione fallisce", async () => {
      mockDeleteDoc.mockRejectedValueOnce(new Error("Firestore delete denied"));

      const { result } = renderHook(() => usePromptDashboard());

      act(() => {
        result.current.requestDelete("prompt-err");
      });

      await act(async () => {
        await result.current.confirmDelete();
      });

      expect(mockToast.error).toHaveBeenCalledWith("Errore durante l'eliminazione.");
      expect(result.current.isDeleteModalOpen).toBe(false);
    });
  });
});