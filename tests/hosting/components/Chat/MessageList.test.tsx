import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React, { createRef } from "react";
import type { SVGProps, HTMLAttributes } from "react";
import { MessageList } from "@/features/chat/components/MessageList";
import type { Message, Source } from "@/interfaces/interfaces";

/* ---------- mock lucide-react ---------- */
vi.mock("lucide-react", () => {
  const Icon = (name: string) => (props: SVGProps<SVGSVGElement>) => (
    <svg data-testid={`icon-${name}`} {...props} />
  );
  return {
    Scale: Icon("scale"),
    Globe: Icon("globe"),
    BookOpen: Icon("book-open"),
    Copy: Icon("copy"),
    Check: Icon("check"),
  };
});

/* ---------- mock framer-motion ---------- */
vi.mock("framer-motion", () => ({
  motion: {
    div: ({
      children,
      initial,
      animate,
      transition,
      ...props
    }: HTMLAttributes<HTMLDivElement> & {
      initial?: boolean | Record<string, number>;
      animate?: Record<string, number>;
      transition?: Record<string, unknown>;
    }) => {
      void animate;
      void transition;
      return (
        <div {...props} data-motion-initial={initial === false ? "false" : "animated"}>{children}</div>
      );
    },
  },
}));

/* ---------- mock Typewriter con invocazione di onComplete al mount ---------- */
vi.mock("@/shared/components/Typewriter", () => ({
  Typewriter: ({
    text,
    animate,
    isStreaming,
    onComplete,
  }: {
    text: string;
    animate: boolean;
    isStreaming?: boolean;
    onComplete?: () => void;
  }) => {
    const onCompleteRef = React.useRef(onComplete);
    onCompleteRef.current = onComplete;

    React.useEffect(() => {
      onCompleteRef.current?.();
    }, []);

    return (
      <div 
        data-testid="typewriter" 
        data-animate={animate ? "true" : "false"}
        data-is-streaming={isStreaming ? "true" : "false"}
      >
        {text}
      </div>
    );
  },
}));

/* ---------- mock FeedbackComponent ---------- */
vi.mock("@/shared/components/FeedbackComponent", () => ({
  FeedbackComponent: ({ sourceIds }: { sourceIds: string[] }) => (
    <div data-testid="feedback-component" data-source-ids={sourceIds.join(",")}>
      Feedback Mock
    </div>
  ),
}));

describe("MessageList", () => {
  const mockSetActiveSourceId = vi.fn();
  const mockHandleSourceClick = vi.fn();
  const mockMessagesEndRef = createRef<HTMLDivElement>();

  const defaultProps = {
    messages: [] as Message[],
    isStreaming: false,
    agentStatusText: "",
    messagesEndRef: mockMessagesEndRef,
    activeSourceId: null as string | null,
    setActiveSourceId: mockSetActiveSourceId,
    handleSourceClick: mockHandleSourceClick,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("renderizza stato vuoto quando non sono presenti messaggi", () => {
    render(<MessageList {...defaultProps} messages={[]} />);

    expect(screen.getByTestId("icon-scale")).toBeInTheDocument();
    expect(
      screen.getByText("Inizia descrivendo la fattispecie o ponendo un quesito giuridico.")
    ).toBeInTheDocument();
  });

  test("mostra l'avviso e il pulsante Continua solo sull'ultima risposta incompleta", () => {
    const onContinue = vi.fn();
    const messages: Message[] = [
      { id: "m1", role: "model", content: "Prima risposta interrotta", incomplete: true, isHistorical: true } as Message,
      { id: "m2", role: "user", content: "altra domanda", isHistorical: true } as Message,
      { id: "m3", role: "model", content: "Ultima risposta interrotta", incomplete: true, isHistorical: true } as Message,
    ];

    render(<MessageList {...defaultProps} messages={messages} onContinue={onContinue} />);

    expect(screen.getAllByText("La risposta si è interrotta prima della fine.")).toHaveLength(2);
    const buttons = screen.getAllByRole("button", { name: "Continua" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(onContinue).toHaveBeenCalledOnce();
  });

  test("non mostra il pulsante Continua per risposte complete o durante lo streaming", () => {
    const complete: Message[] = [{ id: "m1", role: "model", content: "Risposta completa.", isHistorical: true } as Message];
    const { rerender } = render(<MessageList {...defaultProps} messages={complete} onContinue={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Continua" })).not.toBeInTheDocument();

    const incomplete: Message[] = [{ id: "m2", role: "model", content: "Interrotta", incomplete: true, isHistorical: true } as Message];
    rerender(<MessageList {...defaultProps} isStreaming messages={incomplete} onContinue={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Continua" })).toBeDisabled();
  });

  test("renderizza messaggi utente e modello con Typewriter e Feedback", () => {
    const messages: Message[] = [
      {
        id: "msg-user-1",
        role: "user",
        content: "Quesito sul contratto di locazione ad uso commerciale.",
      } as Message,
      {
        id: "msg-model-1",
        role: "model",
        content: "La disciplina dell'art. 27 L. 392/1978 prevede una durata minima di 6 anni.",
        isHistorical: false,
      } as Message,
    ];

    render(<MessageList {...defaultProps} messages={messages} />);

    // Messaggio utente
    expect(
      screen.getByText("Quesito sul contratto di locazione ad uso commerciale.")
    ).toBeInTheDocument();

    // Messaggio modello con Typewriter (ultimo messaggio -> animate = true)
    const typewriter = screen.getByTestId("typewriter");
    expect(typewriter).toBeInTheDocument();
    expect(typewriter).toHaveAttribute("data-animate", "true");
    expect(
      screen.getByText("La disciplina dell'art. 27 L. 392/1978 prevede una durata minima di 6 anni.")
    ).toBeInTheDocument();

    // Sezione feedback
    expect(screen.getByText("Valuta questa risposta")).toBeInTheDocument();
    expect(screen.getByTestId("feedback-component")).toBeInTheDocument();
  });

  test("renderizza lo stato di streaming per il modello senza contenuto", () => {
    const streamingMessage: Message = {
      id: "msg-stream-1",
      role: "model",
      content: "",
    } as Message;

    // 1. Con agentStatusText personalizzato
    const { rerender } = render(
      <MessageList
        {...defaultProps}
        messages={[streamingMessage]}
        isStreaming={true}
        agentStatusText="Ricerca giurisprudenza in corso..."
      />
    );

    expect(screen.getByText("Ricerca giurisprudenza in corso...")).toBeInTheDocument();
    expect(screen.queryByTestId("typewriter")).not.toBeInTheDocument();

    // 2. Fallback su "Consultazione archivi in corso..." se agentStatusText è vuoto
    rerender(
      <MessageList
        {...defaultProps}
        messages={[streamingMessage]}
        isStreaming={true}
        agentStatusText=""
      />
    );

    expect(screen.getByText("Consultazione archivi in corso...")).toBeInTheDocument();
  });

  test("disabilita animazione Typewriter per messaggi storici o non ultimi", () => {
    const messages: Message[] = [
      {
        id: "msg-model-historical",
        role: "model",
        content: "Risposta storica caricata.",
        isHistorical: true,
      } as Message,
      {
        id: "msg-user-2",
        role: "user",
        content: "Altra domanda successiva.",
      } as Message,
    ];

    render(<MessageList {...defaultProps} messages={messages} />);

    // Il messaggio storico del modello non è l'ultimo ed è marcato isHistorical -> data-animate="false"
    const typewriter = screen.getByTestId("typewriter");
    expect(typewriter).toHaveAttribute("data-animate", "false");
    expect(document.getElementById("msg-msg-model-historical"))
      .toHaveAttribute("data-motion-initial", "false");
  });

  test("renderizza fonti web e giurisprudenziali gestendo click, hover e stato attivo", () => {
    const sources: Source[] = [
      {
        _type: "web_search",
        fonte_web: "Normattiva",
        url_riferimento: "https://www.normattiva.it",
      } as Source,
      {
        documento_id: "doc-cass-1",
        organo_giudicante: "Cass. Civ.",
        identificativo: "Ordinanza 1024/2026",
      } as Source,
    ];

    const modelMessage: Message = {
      id: "msg-with-sources",
      role: "model",
      content: "Risposta supportata da riferimenti.",
      sources,
    } as Message;

    render(
      <MessageList
        {...defaultProps}
        messages={[modelMessage]}
        activeSourceId="https://www.normattiva.it"
      />
    );

    // Fonti renderizzate
    expect(screen.getByText("Normattiva")).toBeInTheDocument();
    expect(screen.getByTestId("icon-globe")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "Cass. Civ." })).toBeInTheDocument();
    expect(screen.getByTestId("icon-book-open")).toBeInTheDocument();

    // Verifica Feedback con sourceIds corretti
    const feedback = screen.getByTestId("feedback-component");
    expect(feedback).toHaveAttribute("data-source-ids", "https://www.normattiva.it,doc-cass-1");

    // Click sulla prima fonte
    const webSourceBtn = screen.getByRole("button", { name: /Normattiva/i });
    fireEvent.click(webSourceBtn);
    expect(mockHandleSourceClick).toHaveBeenCalledWith(expect.anything(), sources[0]);

    // Hover mouse enter ed exit
    fireEvent.mouseEnter(webSourceBtn);
    expect(mockSetActiveSourceId).toHaveBeenCalledWith("https://www.normattiva.it");

    fireEvent.mouseLeave(webSourceBtn);
    expect(mockSetActiveSourceId).toHaveBeenCalledWith(null);
  });

  test("copre tutti i rami di fallback per titoli e identificatori delle fonti", () => {
    const fallbackSources: Source[] = [
      // Web search con solo 'fonte'
      { _type: "web_search", fonte: "Altalex", _id_interno: "id-altalex" } as Source,
      // Web search senza fonte specifica -> 'Fonte Web'
      { _type: "web_search", link: "https://example.com" } as Source,
      // Giurisprudenza con solo numero_sentenza senza organo -> 'Sent. n. 5544/2025'
      { documento_id: "doc-sent-only", numero_sentenza: "5544/2025" } as Source,
    // Giurisprudenza con organo_giudicante e numero_sentenza -> 'CdS n. 123'
      { documento_id: "doc-sent-organo", organo_giudicante: "CdS", numero_sentenza: "123" } as Source,
      // Giurisprudenza senza identificativo né numero -> 'Documento'
      { documento_id: "doc-empty-title" } as Source,
    ];

    const message: Message = {
      id: "msg-fallbacks",
      role: "model",
      content: "Contenuto con fonti fallback.",
      sources: fallbackSources,
    } as Message;

    render(<MessageList {...defaultProps} messages={[message]} />);

    expect(screen.getByText("Altalex")).toBeInTheDocument();
    expect(screen.getByText("Fonte Web")).toBeInTheDocument();
    expect(screen.getByText("Sent. n. 5544/2025")).toBeInTheDocument();
    expect(screen.getByText("CdS n. 123")).toBeInTheDocument();
    expect(screen.getByText("Documento")).toBeInTheDocument();
  });

  test("copia il testo del messaggio e segnala quando una risposta non ha fonti", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const answer: Message = {
      id: "msg-copy",
      role: "model",
      content: "Risposta da copiare.",
      timestamp: new Date(),
      sources: [],
    };

    render(<MessageList {...defaultProps} messages={[answer]} />);
    fireEvent.click(screen.getByRole("button", { name: "Copia messaggio" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Risposta da copiare."));
    expect(screen.getByText("Nessuna fonte verificabile disponibile per questa risposta."))
      .toBeInTheDocument();
  });

  test("durante la scrittura avvisa che le citazioni non sono ancora controllate e nasconde copia, voto e Rigenera", () => {
    const live: Message[] = [{ id: "m", role: "model", content: "Testo", timestamp: new Date(), streamed: true }];
    const props = { ...defaultProps, messages: live, regenerableId: "m", onRegenerate: vi.fn() };
    const { rerender } = render(<MessageList {...props} isStreaming />);
    expect(screen.getByRole("status")).toHaveTextContent("le citazioni vengono controllate alla fine");
    expect(screen.getByTestId("typewriter")).toHaveAttribute("data-animate", "false");
    expect(screen.queryByLabelText("Copia messaggio")).toBeNull();
    expect(screen.queryByText("Rigenera")).toBeNull();
    rerender(<MessageList {...props} isStreaming={false} />);
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByText("Rigenera"));
    expect(props.onRegenerate).toHaveBeenCalledWith(live[0]);
  });
});
