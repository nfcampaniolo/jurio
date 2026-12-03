import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";
import { HelmetProvider } from "@dr.pogodin/react-helmet";

/* ---------- hoisted mocks ---------- */
const {
  mockHandleOpenCreator,
  mockHandleBackToList,
  mockRequestDelete,
  mockConfirmDelete,
  mockCancelDelete,
  mockUpdateWritingPrompt,
} = vi.hoisted(() => ({
  mockUpdateWritingPrompt: vi.fn(),
  mockHandleOpenCreator: vi.fn(),
  mockHandleBackToList: vi.fn(),
  mockRequestDelete: vi.fn(),
  mockConfirmDelete: vi.fn(),
  mockCancelDelete: vi.fn(),
}));

/* ---------- mock framer-motion ---------- */
vi.mock("framer-motion", () => ({
  __esModule: true,
  AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  useReducedMotion: vi.fn(() => false),
  motion: {
    div: React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
      ({ children, ...props }, ref) => (
        <div ref={ref} {...props}>
          {children}
        </div>
      )
    ),
  },
}));

/* ---------- mock subcomponents ---------- */
type PromptItem = { id: string; title: string };
type TemplateItem = { id: string; name: string };

vi.mock("@/features/prompt/components/PromptList", () => ({
  __esModule: true,
  PromptList: ({
    prompts,
    isLoading,
    onCreateNew,
    onDelete,
  }: {
    prompts: PromptItem[];
    isLoading: boolean;
    onCreateNew: () => void;
    onDelete: (id: string) => void;
  }) => (
    <div data-testid="prompt-list" data-loading={isLoading}>
      <button type="button" data-testid="btn-create-new" onClick={onCreateNew}>
        Nuovo Prompt
      </button>
      {prompts.map((p) => (
        <div key={p.id} data-testid={`prompt-item-${p.id}`}>
          <span>{p.title}</span>
          <button
            type="button"
            data-testid={`btn-delete-${p.id}`}
            onClick={() => onDelete(p.id)}
          >
            Elimina
          </button>
        </div>
      ))}
    </div>
  ),
}));

vi.mock("@/features/prompt/components/PromptCreator", () => ({
  __esModule: true,
  PromptCreator: ({
    onBack,
    template,
  }: {
    onBack: () => void;
    template: TemplateItem | null;
  }) => (
    <div data-testid="prompt-creator">
      <span>{template ? `Template: ${template.name}` : "Nessun Template"}</span>
      <button type="button" data-testid="btn-back-to-list" onClick={onBack}>
        Torna alla lista
      </button>
    </div>
  ),
}));

vi.mock("@/shared/components/ConfirmModal", () => ({
  __esModule: true,
  ConfirmModal: ({
    isOpen,
    title,
    message,
    onConfirm,
    onCancel,
  }: {
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
    onCancel: () => void;
  }) =>
    isOpen ? (
      <div data-testid="confirm-modal">
        <h2>{title}</h2>
        <p>{message}</p>
        <button type="button" onClick={onCancel} data-testid="btn-modal-cancel">
          Annulla
        </button>
        <button type="button" onClick={onConfirm} data-testid="btn-modal-confirm">
          Elimina
        </button>
      </div>
    ) : null,
}));

/* ---------- mock usePromptDashboard hook ---------- */
type PromptDashboardState = {
  view: "list" | "create";
  prompts: PromptItem[];
  writingPrompts: { id: string; title: string; objective: string; content: string }[];
  playbookPrompts: { id: string; title: string; objective: string; content: string }[];
  isLoading: boolean;
  selectedTemplate: TemplateItem | null;
  isDeleteModalOpen: boolean;
  deletingWordPromptType: "scrittura" | "playbook" | null;
  updateWordPrompt: (id: string, title: string, objective: string, content: string) => Promise<boolean>;
  handleOpenCreator: () => void;
  handleBackToList: () => void;
  requestDelete: (id: string) => void;
  confirmDelete: () => void;
  cancelDelete: () => void;
};

let mockDashboardState: PromptDashboardState = {
  view: "list",
  prompts: [
    { id: "p1", title: "Atto di Citazione" },
    { id: "p2", title: "Ricorso per Decreto Ingiuntivo" },
  ],
  writingPrompts: [],
  playbookPrompts: [],
  isLoading: false,
  selectedTemplate: null,
  isDeleteModalOpen: false,
  deletingWordPromptType: null,
  updateWordPrompt: mockUpdateWritingPrompt,
  handleOpenCreator: mockHandleOpenCreator,
  handleBackToList: mockHandleBackToList,
  requestDelete: mockRequestDelete,
  confirmDelete: mockConfirmDelete,
  cancelDelete: mockCancelDelete,
};

vi.mock("@/features/prompt/hooks/usePromptGenerator", () => ({
  __esModule: true,
  usePromptDashboard: () => mockDashboardState,
}));

/* ---------- component under test ---------- */
import { PromptDashboard } from "@/features/prompt/PromptBuilder"; // adegua il path se necessario

describe("PromptDashboard Suite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.location.hash = "";
    mockDashboardState = {
      view: "list",
      prompts: [
        { id: "p1", title: "Atto di Citazione" },
        { id: "p2", title: "Ricorso per Decreto Ingiuntivo" },
      ],
      writingPrompts: [],
      playbookPrompts: [],
      isLoading: false,
      deletingWordPromptType: null,
      updateWordPrompt: mockUpdateWritingPrompt,
      selectedTemplate: null,
      isDeleteModalOpen: false,
      handleOpenCreator: mockHandleOpenCreator,
      handleBackToList: mockHandleBackToList,
      requestDelete: mockRequestDelete,
      confirmDelete: mockConfirmDelete,
      cancelDelete: mockCancelDelete,
    };
  });

  const renderComponent = () =>
    render(
      <HelmetProvider>
        <PromptDashboard />
      </HelmetProvider>
    );

  test("renderizza PromptList con la lista dei prompt quando view è 'list'", () => {
    renderComponent();

    expect(screen.getByTestId("prompt-list")).toBeInTheDocument();
    expect(screen.getByText("Atto di Citazione")).toBeInTheDocument();
    expect(screen.getByText("Ricorso per Decreto Ingiuntivo")).toBeInTheDocument();
    expect(screen.queryByTestId("prompt-creator")).not.toBeInTheDocument();
  });

  test("gestisce la creazione e la richiesta di eliminazione dalla lista dei prompt", () => {
    renderComponent();

    // Click nuovo prompt
    fireEvent.click(screen.getByTestId("btn-create-new"));
    expect(mockHandleOpenCreator).toHaveBeenCalledTimes(1);

    // Click eliminazione prompt specifico
    fireEvent.click(screen.getByTestId("btn-delete-p1"));
    expect(mockRequestDelete).toHaveBeenCalledWith("p1");
  });

  test("renderizza PromptCreator con i dati del template quando view è 'create'", () => {
    mockDashboardState.view = "create";
    mockDashboardState.selectedTemplate = {
      id: "tpl_1",
      name: "Schema Memoria Difensiva",
    };

    renderComponent();

    expect(screen.getByTestId("prompt-creator")).toBeInTheDocument();
    expect(screen.getByText("Template: Schema Memoria Difensiva")).toBeInTheDocument();
    expect(screen.queryByTestId("prompt-list")).not.toBeInTheDocument();

    // Click per tornare indietro
    fireEvent.click(screen.getByTestId("btn-back-to-list"));
    expect(mockHandleBackToList).toHaveBeenCalledTimes(1);
  });

  test("richiama handleOpenCreator al mount se l'URL contiene '#crea'", () => {
    window.location.hash = "#crea";

    renderComponent();

    expect(mockHandleOpenCreator).toHaveBeenCalledTimes(1);
  });

  test("mostra ConfirmModal e inoltra conferme o annullamenti quando isDeleteModalOpen è true", () => {
    mockDashboardState.isDeleteModalOpen = true;

    renderComponent();

    expect(screen.getByTestId("confirm-modal")).toBeInTheDocument();
    expect(screen.getByText("Elimina Prompt Personalizzato")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Confermi l'eliminazione definitiva del prompt dal tuo archivio? La rimozione interromperà le automazioni collegate a questo schema di analisi."
      )
    ).toBeInTheDocument();

    // Click Annulla
    fireEvent.click(screen.getByTestId("btn-modal-cancel"));
    expect(mockCancelDelete).toHaveBeenCalledTimes(1);

    // Click Conferma Eliminazione
    fireEvent.click(screen.getByTestId("btn-modal-confirm"));
    expect(mockConfirmDelete).toHaveBeenCalledTimes(1);
  });

  test("mostra le istruzioni di scrittura in una sezione separata con modifica ed eliminazione", async () => {
    mockDashboardState.writingPrompts = [
      { id: "w1", title: "Motivazione", objective: "Sentenze di merito", content: "Scrivi come sentenza" },
    ];
    mockUpdateWritingPrompt.mockResolvedValue(true);
    renderComponent();

    expect(screen.getByRole("heading", { name: /Istruzioni di scrittura/ })).toBeInTheDocument();
    expect(screen.queryByTestId("prompt-item-w1")).not.toBeInTheDocument();
    expect(screen.getByText("Scrivi come sentenza")).toBeInTheDocument();
    expect(screen.getByText("Sentenze di merito")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Elimina Motivazione" }));
    expect(mockRequestDelete).toHaveBeenCalledWith("w1");

    fireEvent.click(screen.getByRole("button", { name: "Modifica Motivazione" }));
    fireEvent.change(screen.getByLabelText("Titolo"), { target: { value: "Motivazione breve" } });
    expect(screen.getByLabelText("Obiettivo")).toHaveValue("Sentenze di merito");
    fireEvent.change(screen.getByLabelText("Obiettivo"), { target: { value: "Sentenze brevi" } });
    fireEvent.change(screen.getByLabelText("Testo dell'istruzione"), { target: { value: "Max 10 righe" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    expect(mockUpdateWritingPrompt).toHaveBeenCalledWith("w1", "Motivazione breve", "Sentenze brevi", "Max 10 righe");
    expect(await screen.findByText("Scrivi come sentenza")).toBeInTheDocument();
  });

  test("senza istruzioni di scrittura spiega come salvarle da Word", () => {
    renderComponent();
    expect(screen.getByText(/Nessuna istruzione salvata/)).toBeInTheDocument();
  });

  test("il modale di eliminazione distingue le istruzioni di scrittura", () => {
    mockDashboardState.isDeleteModalOpen = true;
    mockDashboardState.deletingWordPromptType = "scrittura";
    renderComponent();
    expect(screen.getByText("Elimina Istruzione di Scrittura")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Confermi l'eliminazione definitiva dell'istruzione? Non sarà più disponibile nella Redazione con fonti dell'add-in Word."
      )
    ).toBeInTheDocument();
  });

  test("mostra i playbook in una sezione separata con modifica ed eliminazione", async () => {
    mockDashboardState.playbookPrompts = [
      { id: "pb1", title: "Locazioni", objective: "Lato conduttore", content: "Durata 6+6" },
    ];
    mockUpdateWritingPrompt.mockResolvedValue(true);
    renderComponent();

    const sezione = screen.getByRole("region", { name: /Playbook di revisione/ });
    expect(sezione).toHaveAttribute("id", "playbook-revisione");
    expect(screen.getByText("Durata 6+6")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Elimina Locazioni" }));
    expect(mockRequestDelete).toHaveBeenCalledWith("pb1");

    fireEvent.click(screen.getByRole("button", { name: "Modifica Locazioni" }));
    fireEvent.change(screen.getByLabelText("Criteri del playbook"), { target: { value: "Durata 9+6" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    expect(mockUpdateWritingPrompt).toHaveBeenCalledWith("pb1", "Locazioni", "Lato conduttore", "Durata 9+6");
    expect(await screen.findByText("Durata 6+6")).toBeInTheDocument();
  });

  test("senza playbook spiega come salvarli da Word", () => {
    renderComponent();
    expect(screen.getByText(/Nessun playbook salvato/)).toBeInTheDocument();
  });

  test("il modale di eliminazione distingue i playbook", () => {
    mockDashboardState.isDeleteModalOpen = true;
    mockDashboardState.deletingWordPromptType = "playbook";
    renderComponent();
    expect(screen.getByText("Elimina Playbook")).toBeInTheDocument();
  });
});
