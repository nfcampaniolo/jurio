import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { User } from "firebase/auth";
import type { Message, AttachedDocument } from "@/interfaces/interfaces";
import type { MessagingProps } from "@/features/chat/hooks/useChatMessaging";

/* ---------- hoisted mocks ---------- */
const {
  mockEnsureAnonAuth,
  mockGetSecurityTokens,
  mockGetDb,
  mockDoc,
  mockGetDoc,
  mockBuildGenkitFilters,
  mockToastError,
} = vi.hoisted(() => ({
  mockEnsureAnonAuth: vi.fn().mockResolvedValue(undefined),
  mockGetSecurityTokens: vi.fn().mockResolvedValue({
    authToken: "mock-auth-token",
    appCheckToken: "mock-app-check-token",
  }),
  mockGetDb: vi.fn().mockResolvedValue({ firestore: "mockDb" }),
  mockDoc: vi.fn((_db: unknown, col: string, id: string) => ({ col, id })),
  mockGetDoc: vi.fn(),
  mockBuildGenkitFilters: vi.fn(() => []),
  mockToastError: vi.fn(),
}));

/* ---------- mock modules ---------- */
vi.mock("@/config/env", () => ({
  __esModule: true,
  getChatUrl: () => "https://api.jurio.it/agent/legal-chat",
}));

vi.mock("react-hot-toast", () => ({
  toast: { error: mockToastError },
}));

let uuidIndex = 0;
vi.mock("uuid", () => ({
  v4: () => `test-uuid-${++uuidIndex}`,
}));

vi.mock("@/features/auth/hooks/auth", () => ({
  __esModule: true,
  ensureAnonAuth: () => mockEnsureAnonAuth(),
}));

vi.mock("@/infrastructure/security", () => ({
  __esModule: true,
  getSecurityTokens: () => mockGetSecurityTokens(),
}));

vi.mock("@/infrastructure/db", () => ({
  __esModule: true,
  getDb: () => mockGetDb(),
}));

vi.mock("firebase/firestore", () => ({
  __esModule: true,
  doc: (...args: unknown[]) => mockDoc(args[0], args[1] as string, args[2] as string),
  getDoc: (ref: unknown) => mockGetDoc(ref),
}));

vi.mock("@/features/search/hooks/searchBarTypes", () => ({
  __esModule: true,
  buildGenkitFilters: () => mockBuildGenkitFilters(),
}));

/* ---------- helper per stream SSE ---------- */
function createSseStream(chunks: string[]) {
  return new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

/* ---------- subject under test ---------- */
import { CONTINUE_PROMPT, useChatMessaging } from "@/features/chat/hooks/useChatMessaging";

describe("useChatMessaging Hook Suite", () => {
  let messagesState: Message[] = [];
  let inputValueState = "Quali sono i termini per l'impugnazione?";
  let threadsState = [{ id: "thread-1", title: "Fascicolo Iniziale", createdAt: new Date() }];

  const defaultProps: MessagingProps = {
    user: { uid: "usr_flv_2026" } as User,
    inputValue: inputValueState,
    attachedDocs: [],
    activeQuote: [],
    activeFiltersCount: 0,
    filterState: {
      filterGrado: "",
      filterSezione: "",
      filterTipo: "",
      filterTipologia: "",
      startDate: "",
      endDate: "",
    },
    sessionType: "temporanea",
    chatId: "chat-100",
    threadId: "thread-1",
    fascicoloId: undefined,
    sessionTitle: "Nuova Sessione",
    activeThreadId: null,
    isStreaming: false,
    setMessages: vi.fn((update) => {
      messagesState = typeof update === "function" ? update(messagesState) : update;
    }),
    setInputValue: vi.fn((update) => {
      inputValueState = typeof update === "function" ? update(inputValueState) : update;
    }),
    setAgentState: vi.fn(),
    setAgentStatusText: vi.fn(),
    setShowFilters: vi.fn(),
    setDenyOpen: vi.fn(),
    setSessionTitle: vi.fn(),
    setThreadTitle: vi.fn(),
    setThreads: vi.fn((update) => {
      threadsState = typeof update === "function" ? update(threadsState) : update;
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    uuidIndex = 0;
    messagesState = [];
    inputValueState = "Quali sono i termini per l'impugnazione?";
    threadsState = [{ id: "thread-1", title: "Fascicolo Iniziale", createdAt: new Date() }];
    globalThis.fetch = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("Validazioni preliminari e guardie di invio", () => {
    test("ignora l'invio se input è vuoto, senza allegati e senza citazioni attive", async () => {
      const { result } = renderHook(() =>
        useChatMessaging({
          ...defaultProps,
          inputValue: "   ",
          attachedDocs: [],
          activeQuote: [],
        })
      );

      await act(async () => {
        await result.current.handleSendMessage();
      });

      expect(defaultProps.setMessages).not.toHaveBeenCalled();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test("ignora l'invio se un'altra risposta è già in fase di streaming", async () => {
      const { result } = renderHook(() =>
        useChatMessaging({
          ...defaultProps,
          isStreaming: true,
        })
      );

      await act(async () => {
        await result.current.handleSendMessage();
      });

      expect(defaultProps.setMessages).not.toHaveBeenCalled();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test("blocca l'invio con toast di errore se sono selezionati più di 2 filtri attivi", async () => {
      const { result } = renderHook(() =>
        useChatMessaging({
          ...defaultProps,
          activeFiltersCount: 3,
        })
      );

      await act(async () => {
        await result.current.handleSendMessage();
      });

      expect(mockToastError).toHaveBeenCalledWith("Puoi attivare al massimo 2 filtri contemporaneamente.");
      expect(defaultProps.setShowFilters).toHaveBeenCalledWith(true);
      expect(defaultProps.setMessages).not.toHaveBeenCalled();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });
  });

  describe("Creazione del payload e invocazione endpoint", () => {
    test("invia prompt con documenti allegati e header di sicurezza completi", async () => {
      const attached: AttachedDocument[] = [
        { id: "doc-1", name: "ricorso.pdf", size: "1024" },
      ];

      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createSseStream(["data: [DONE]\n\n"]),
      });

      const { result } = renderHook(() =>
        useChatMessaging({
          ...defaultProps,
          attachedDocs: attached,
        })
      );

      await act(async () => {
        await result.current.handleSendMessage();
      });

      expect(mockEnsureAnonAuth).toHaveBeenCalled();
      expect(mockGetSecurityTokens).toHaveBeenCalled();

      expect(globalThis.fetch).toHaveBeenCalledWith(
        "https://api.jurio.it/agent/legal-chat",
        expect.objectContaining({
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer mock-auth-token",
            "X-Firebase-AppCheck": "mock-app-check-token",
          },
          body: expect.stringContaining('"docs":["doc-1"]'),
        })
      );

      // Inizializza messaggio utente e placeholder model
      expect(messagesState).toHaveLength(2);
      expect(messagesState[0]).toMatchObject({ role: "user", content: defaultProps.inputValue });
      expect(messagesState[1]).toMatchObject({ role: "model", content: "" });
    });

    test("include il testo citato nel prompt e azzera docs quando activeQuote è popolato", async () => {
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createSseStream(["data: [DONE]\n\n"]),
      });

      const { result } = renderHook(() =>
        useChatMessaging({
          ...defaultProps,
          attachedDocs: [{ id: "doc-9", name: "atto.docx", size: "2048" }],
          activeQuote: ["Art. 360 c.p.c. comma 1", "Violazione di legge"],
        })
      );

      await act(async () => {
        await result.current.handleSendMessage();
      });

      const fetchCallBody = JSON.parse(
        (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body
      );

      expect(fetchCallBody.docs).toEqual([]);
      expect(fetchCallBody.prompt).toContain("[Testo selezionato in riferimento]:");
      expect(fetchCallBody.prompt).toContain("Art. 360 c.p.c. comma 1");
    });

    test("Continua: invia la richiesta di continuazione con gli allegati, senza toccare l'input né la citazione", async () => {
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createSseStream([
          `data: ${JSON.stringify({ result: { risposta: "Seguito.", fonti: [], incompleta: false } })}\n\n`,
          "data: [DONE]\n\n",
        ]),
      });

      const { result } = renderHook(() =>
        useChatMessaging({
          ...defaultProps,
          inputValue: "",
          attachedDocs: [{ id: "doc-9", name: "atto.docx", size: "2048" }],
          activeQuote: ["citazione"],
        })
      );

      await act(async () => {
        await result.current.handleContinue();
      });

      const body = JSON.parse((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body);
      expect(body).toMatchObject({ prompt: CONTINUE_PROMPT, continuation: true, docs: ["doc-9"] });
      expect(defaultProps.setInputValue).not.toHaveBeenCalled();
      expect(messagesState[0]).toMatchObject({ role: "user", content: CONTINUE_PROMPT });
      expect(messagesState[1]).toMatchObject({ role: "model", content: "Seguito.", incomplete: false });
    });

    test("segna come incompleta la risposta quando il backend lo indica", async () => {
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createSseStream([
          `data: ${JSON.stringify({ result: { risposta: "Testo interrotto", fonti: [], incompleta: true } })}\n\n`,
          "data: [DONE]\n\n",
        ]),
      });

      const { result } = renderHook(() => useChatMessaging(defaultProps));

      await act(async () => {
        await result.current.handleSendMessage();
      });

      expect(JSON.parse((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body).continuation).toBe(false);
      expect(messagesState[1]).toMatchObject({ content: "Testo interrotto", incomplete: true });
    });

    test("recupera i metadati del fascicolo da Firestore se fascicoloId è presente", async () => {
      mockGetDoc.mockResolvedValueOnce({
        exists: () => true,
        data: () => ({ metadati: { rg: "1234/2026", giudice: "Dott. Rossi" } }),
      });

      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createSseStream(["data: [DONE]\n\n"]),
      });

      const { result } = renderHook(() =>
        useChatMessaging({
          ...defaultProps,
          sessionType: "fascicolo",
          fascicoloId: "fsc_999",
        })
      );

      await act(async () => {
        await result.current.handleSendMessage();
      });

      expect(mockDoc).toHaveBeenCalledWith({ firestore: "mockDb" }, "fascicoli", "fsc_999");
      const fetchCallBody = JSON.parse(
        (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body
      );
      expect(fetchCallBody.metadatiFascicolo).toEqual({
        rg: "1234/2026",
        giudice: "Dott. Rossi",
      });
    });
  });

  describe("Elaborazione del flusso SSE (Server-Sent Events)", () => {
    test("aggiorna status text, accumula i chunk e completa la risposta prima di [DONE]", async () => {
      const sseChunks = [
        `data: ${JSON.stringify({ message: { status: "Ricerca precedenti in corso..." } })}\n\n`,
        `data: ${JSON.stringify({ message: "In tema di prescrizione " })}\n\n`,
        `data: ${JSON.stringify({ message: "il termine ordinario è di dieci anni." })}\n\n`,
        `data: ${JSON.stringify({ result: {} })}\n\n`,
        `data: [DONE]\n\n`,
      ];

      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createSseStream(sseChunks),
      });

      const { result } = renderHook(() => useChatMessaging(defaultProps));

      await act(async () => {
        await result.current.handleSendMessage();
      });

      expect(defaultProps.setAgentState).toHaveBeenCalledWith("streaming");
      expect(defaultProps.setAgentStatusText).toHaveBeenCalledWith("Ricerca precedenti in corso...");

      const modelMessage = messagesState.find((m) => m.role === "model");
      expect(modelMessage?.content).toBe("In tema di prescrizione il termine ordinario è di dieci anni.");
      expect(defaultProps.setAgentState).toHaveBeenCalledWith("idle");
    });

    test("aggiorna il titolo sessione per sessionType 'temporanea'", async () => {
      const sseChunks = [
        `data: ${JSON.stringify({
          result: {
            titoloGenerato: "Prescrizione Crediti Professionali",
            risposta: "Risposta consolidata finale.",
            fonti: [{ id: "cass-100", titolo: "Cass. Civ. 100/2026" }],
          },
        })}\n\n`,
        `data: [DONE]\n\n`,
      ];

      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createSseStream(sseChunks),
      });

      const { result } = renderHook(() =>
        useChatMessaging({
          ...defaultProps,
          sessionType: "temporanea",
        })
      );

      await act(async () => {
        await result.current.handleSendMessage();
      });

      expect(defaultProps.setSessionTitle).toHaveBeenCalledWith("Prescrizione Crediti Professionali");
      const modelMessage = messagesState.find((m) => m.role === "model");
      expect(modelMessage?.content).toBe("Risposta consolidata finale.");
      expect(modelMessage?.sources).toEqual([{ id: "cass-100", titolo: "Cass. Civ. 100/2026" }]);
    });

    test("aggiorna titolo thread e array threads per sessionType 'fascicolo'", async () => {
      const sseChunks = [
        `data: ${JSON.stringify({
          result: {
            titoloGenerato: "Analisi Memoria 183 cpc",
            risposta: "Parere legale completato.",
          },
        })}\n\n`,
        `data: [DONE]\n\n`,
      ];

      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createSseStream(sseChunks),
      });

      const { result } = renderHook(() =>
        useChatMessaging({
          ...defaultProps,
          sessionType: "fascicolo",
          threadId: "thread-1",
        })
      );

      await act(async () => {
        await result.current.handleSendMessage();
      });

      expect(defaultProps.setThreadTitle).toHaveBeenCalledWith("Analisi Memoria 183 cpc");
      expect(threadsState[0].title).toBe("Analisi Memoria 183 cpc");
    });
  });

  describe("Gestione degli errori HTTP e di rete", () => {
    test("apre il modale di upgrade su HTTP 403 e imposta agentState a error", async () => {
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: false,
        status: 403,
      });

      const { result } = renderHook(() => useChatMessaging(defaultProps));

      await act(async () => {
        await result.current.handleSendMessage();
      });

      expect(defaultProps.setDenyOpen).toHaveBeenCalledWith(true);
      expect(defaultProps.setAgentState).toHaveBeenCalledWith("error");

      const modelMessage = messagesState.find((m) => m.role === "model");
      expect(modelMessage?.content).toContain("Accesso negato");
    });

    test("su 403 per funzione fuori piano mostra la spiegazione del server nel modale e nella chat", async () => {
      const reason = "Il piano Essential non include «Consulente Legale AI». È disponibile con il piano Business.";
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Forbidden", code: "PLAN_FEATURE_NOT_INCLUDED", details: reason }), { status: 403 })
      );
      const setDenyReason = vi.fn();

      const { result } = renderHook(() => useChatMessaging({ ...defaultProps, setDenyReason }));

      await act(async () => {
        await result.current.handleSendMessage();
      });

      expect(setDenyReason).toHaveBeenCalledWith(reason);
      expect(defaultProps.setDenyOpen).toHaveBeenCalledWith(true);
      const modelMessage = messagesState.find((m) => m.role === "model");
      expect(modelMessage?.content).toContain("non include «Consulente Legale AI»");
    });

    test("gestisce errore 500 del server e ripristina agentState a idle dopo il timeout", async () => {
      vi.useFakeTimers();

      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: false,
        status: 500,
        body: null,
      });

      const { result } = renderHook(() => useChatMessaging(defaultProps));

      await act(async () => {
        await result.current.handleSendMessage();
      });

      expect(defaultProps.setAgentState).toHaveBeenCalledWith("error");

      const modelMessage = messagesState.find((m) => m.role === "model");
      expect(modelMessage?.content).toContain("500");

      act(() => {
        vi.advanceTimersByTime(5000);
      });

      expect(defaultProps.setAgentState).toHaveBeenCalledWith("idle");
      expect(defaultProps.setAgentStatusText).toHaveBeenCalledWith("");
    });
  });

  describe("Testo in tempo reale, interruzione e rigenerazione", () => {
    const sse = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;
    const answered = (result: object) => ({ ok: true, status: 200, body: createSseStream([sse({ result }), "data: [DONE]\n\n"]) }) as Response;
    const bodyOf = (call: number) => JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[call][1]?.body));

    /** Risposta che resta aperta finché il browser non interrompe. */
    const openStream = (first: string[]) => (_url: unknown, init?: RequestInit) => Promise.resolve({
      ok: true, status: 200,
      body: new ReadableStream({
        start(controller) {
          first.forEach((chunk) => controller.enqueue(new TextEncoder().encode(chunk)));
          init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
        },
      }),
    } as Response);

    test("il testo finale sostituisce quello mostrato durante la scrittura, senza premesse ritirate", async () => {
      vi.mocked(globalThis.fetch).mockResolvedValue({ ok: true, status: 200, body: createSseStream([
        sse({ message: { delta: "Cerco..." } }), sse({ message: { reset: true } }), sse({ message: { delta: "Cass. 1/2020" } }),
        sse({ result: { risposta: "Cass. 1/2020 [non verificata nelle fonti]", fonti: [], messaggioId: "m1" } }), "data: [DONE]\n\n",
      ]) } as Response);
      const { result } = renderHook(() => useChatMessaging(defaultProps));
      await act(async () => { await result.current.handleSendMessage(); });
      expect(messagesState.at(-1)).toMatchObject({ content: "Cass. 1/2020 [non verificata nelle fonti]", streamed: true, firestoreId: "m1" });
      expect(result.current.regenerableId).toBe(messagesState.at(-1)?.id);
    });

    test("Interrompi: mostra la parte salvata dal server con le citazioni controllate", async () => {
      vi.mocked(globalThis.fetch).mockImplementation(openStream([sse({ messaggioId: "m9" }), sse({ message: { delta: "Parte scritta" } })]) as typeof fetch);
      mockGetDoc.mockRejectedValueOnce(new Error("permission-denied"))
        .mockResolvedValueOnce({ exists: () => true, data: () => ({ content: "Parte scritta [controllata]", sources: [], incomplete: true }) });
      const { result } = renderHook(() => useChatMessaging(defaultProps));
      await act(async () => {
        const sending = result.current.handleSendMessage();
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(messagesState.at(-1)?.content).toBe("Parte scritta");
        result.current.handleStop();
        await sending;
      });
      expect(messagesState.at(-1)).toMatchObject({ content: "Parte scritta [controllata]", incomplete: true, firestoreId: "m9" });
      expect(defaultProps.setAgentState).toHaveBeenLastCalledWith("idle");
      expect(mockToastError).not.toHaveBeenCalled();
    });

    test("Interrompi prima del testo: nessun errore e nessuna lettura", async () => {
      vi.mocked(globalThis.fetch).mockImplementation(openStream([sse({ messaggioId: "m9" })]) as typeof fetch);
      const { result } = renderHook(() => useChatMessaging(defaultProps));
      await act(async () => {
        const sending = result.current.handleSendMessage();
        await new Promise((resolve) => setTimeout(resolve, 30));
        result.current.handleStop();
        await sending;
      });
      expect(messagesState.at(-1)?.content).toBe("_Risposta interrotta._");
      expect(mockGetDoc).not.toHaveBeenCalled();
      expect(mockToastError).not.toHaveBeenCalled();
    });

    test("Rigenera ripete la stessa richiesta e sostituisce la risposta; se fallisce rimette la precedente", async () => {
      vi.mocked(globalThis.fetch)
        .mockResolvedValueOnce(answered({ risposta: "Prima", fonti: [], messaggioId: "m1" }))
        .mockResolvedValueOnce({ ok: false, status: 500 } as Response)
        .mockResolvedValueOnce(answered({ risposta: "Seconda", fonti: [], messaggioId: "m2" }));
      const { result, rerender } = renderHook((props: MessagingProps) => useChatMessaging(props), {
        initialProps: { ...defaultProps, attachedDocs: [{ id: "d1", name: "a.pdf" } as AttachedDocument] },
      });
      await act(async () => { await result.current.handleSendMessage(); });
      // Allegati cambiati dopo la domanda: la ripetizione usa quelli di allora.
      rerender({ ...defaultProps, attachedDocs: [] });
      await act(async () => { await result.current.handleRegenerate(messagesState[1]); });
      expect(messagesState.map((m) => m.content)).toEqual([defaultProps.inputValue, "Prima"]);
      await act(async () => { await result.current.handleRegenerate(messagesState[1]); });
      expect(messagesState.map((m) => m.content)).toEqual([defaultProps.inputValue, "Seconda"]);
      expect(bodyOf(2)).toMatchObject({ prompt: bodyOf(0).prompt, docs: ["d1"], replaceMessageId: "m1" });
      expect(bodyOf(0).replaceMessageId).toBeUndefined();
    });

    test("una premessa ritirata subito per una ricerca non compare mai", async () => {
      vi.mocked(globalThis.fetch).mockImplementation(openStream([sse({ message: { delta: "Cerco subito." } }), sse({ message: { reset: true } })]) as typeof fetch);
      const { result } = renderHook(() => useChatMessaging(defaultProps));
      await act(async () => {
        const sending = result.current.handleSendMessage();
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(messagesState.at(-1)?.content).toBe("");
        result.current.handleStop();
        await sending;
      });
    });
  });
});