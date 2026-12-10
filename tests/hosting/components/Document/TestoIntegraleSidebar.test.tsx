import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

const { mockUseTestoIntegrale } = vi.hoisted(() => ({ mockUseTestoIntegrale: vi.fn() }));

vi.mock("@/features/document/hooks/useTestoIntegrale", () => ({
  useTestoIntegrale: (id: string, enabled: boolean) => mockUseTestoIntegrale(id, enabled),
}));

vi.mock("@/features/document/components/SaveSentenzaButton", () => ({
  SaveSentenzaButton: ({ sentenzaId }: { sentenzaId: string }) => (
    <div data-testid="mock-save-sentenza-button">Sentenza: {sentenzaId}</div>
  ),
}));

vi.mock("@/shared/components/FeedbackComponent", () => ({
  FeedbackComponent: ({ sourceIds }: { sourceIds: string }) => (
    <div data-testid="mock-feedback-component">Source: {sourceIds}</div>
  ),
}));

vi.mock("react-hot-toast", () => ({ default: Object.assign(vi.fn(), { error: vi.fn() }) }));

import { TestoIntegraleSidebar } from "@/features/document/components/TestoIntegraleSidebar";

const BLOCKS = [
  { type: "heading", text: "SENTENZA" },
  { type: "paragraph", text: "sul ricorso proposto da [omissis];" },
  { type: "heading", text: "P.Q.M." },
  { type: "paragraph", text: "Rigetta il ricorso." },
];

describe("TestoIntegraleSidebar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("richiede il testo del provvedimento e mostra lo scheletro durante il caricamento", () => {
    mockUseTestoIntegrale.mockReturnValue({ status: "loading", blocks: [] });

    render(<TestoIntegraleSidebar id="doc-1" uid="user-1" />);

    expect(mockUseTestoIntegrale).toHaveBeenCalledWith("doc-1", true);
    expect(screen.getByLabelText("Caricamento dell'estratto anonimizzato")).toBeInTheDocument();
    expect(screen.queryByText("Espandi")).toBeNull();
  });

  test("mostra titoli, paragrafi, avviso di anonimizzazione e azioni", () => {
    mockUseTestoIntegrale.mockReturnValue({ status: "ready", blocks: BLOCKS });

    render(<TestoIntegraleSidebar id="doc-1" uid="user-1" share />);

    expect(screen.getByText("Estratto anonimizzato")).toBeInTheDocument();
    expect(screen.queryByText("Testo integrale")).toBeNull();
    expect(screen.getByRole("heading", { name: "SENTENZA" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "P.Q.M." })).toBeInTheDocument();
    expect(screen.getByText("Rigetta il ricorso.")).toBeInTheDocument();
    expect(screen.getByText(/anonimizzato automaticamente/)).toBeInTheDocument();
    expect(screen.getByText("Condividi")).toBeInTheDocument();
    expect(screen.getByTestId("mock-save-sentenza-button")).toHaveTextContent("doc-1");
    expect(screen.getByTestId("mock-feedback-component")).toHaveTextContent("doc-1");
  });

  test("apre e chiude la lettura a schermo intero (pulsante ed Esc)", () => {
    mockUseTestoIntegrale.mockReturnValue({ status: "ready", blocks: BLOCKS });
    render(<TestoIntegraleSidebar id="doc-1" uid="user-1" />);

    fireEvent.click(screen.getByText("Espandi"));
    const dialog = screen.getByRole("dialog", { name: "Estratto anonimizzato" });
    expect(within(dialog).getByText("Rigetta il ricorso.")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByLabelText("Chiudi"));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByText("Espandi"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("il pop-up è montato su document.body (sopra header, barre e footer) e blocca lo scroll", () => {
    mockUseTestoIntegrale.mockReturnValue({ status: "ready", blocks: BLOCKS });
    const { container } = render(<TestoIntegraleSidebar id="doc-1" uid="user-1" />);

    fireEvent.click(screen.getByText("Espandi"));
    const dialog = screen.getByRole("dialog", { name: "Estratto anonimizzato" });

    expect(dialog.parentElement).toBe(document.body);
    expect(container.contains(dialog)).toBe(false);
    expect(document.body.style.overflow).toBe("hidden");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.body.style.overflow).toBe("");
  });

  test.each([
    ["unavailable", /non è disponibile/],
    ["error", /Riprova più tardi/],
  ])("mostra il messaggio per lo stato %s", (status, message) => {
    mockUseTestoIntegrale.mockReturnValue({ status, blocks: [] });

    render(<TestoIntegraleSidebar id="doc-1" uid="user-1" />);

    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByText(/anonimizzato automaticamente/)).toBeNull();
  });
});
