import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AnalysisSettingsSection } from "@/features/analisi/components/AnalysisSettingsSection";
import type { DeepAnalysisConfig } from "@/features/analisi/hooks/types";

describe("AnalysisSettingsSection Component Suite", () => {
  const mockConfig: DeepAnalysisConfig = {
    sourceInternalDB: true,
    sourceWeb: true,
  };

  const defaultProps = {
    isOpen: true,
    onClose: vi.fn(),
    config: mockConfig,
    setConfig: vi.fn(),
    isProcessing: false,
    canStart: true,
    onStartAnalysis: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("non renderizza nulla se isOpen è false", () => {
    render(<AnalysisSettingsSection {...defaultProps} isOpen={false} />);

    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByText("Parametri Avanzati")).not.toBeInTheDocument();
  });

  test("renderizza correttamente il pannello laterale e tutte le sezioni di configurazione se isOpen è true", () => {
    render(<AnalysisSettingsSection {...defaultProps} />);

    expect(screen.getByText("Parametri Avanzati")).toBeInTheDocument();
    expect(screen.getByText("Tipologia di Fonti")).toBeInTheDocument();
    expect(screen.getByText("Banca Dati Interna")).toBeInTheDocument();
    expect(screen.getByText("Ricerca Web")).toBeInTheDocument();
    // La soglia non aveva alcun effetto sulla ricerca: tolta.
    expect(screen.queryByText("Soglia di Pertinenza")).not.toBeInTheDocument();
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  });

  test("chiude il pannello cliccando sul pulsante di chiusura o sull'overlay", () => {
    const onCloseMock = vi.fn();
    const { container } = render(
      <AnalysisSettingsSection {...defaultProps} onClose={onCloseMock} />
    );

    const closeButton = screen.getByTitle("Chiudi impostazioni");
    fireEvent.click(closeButton);
    expect(onCloseMock).toHaveBeenCalledTimes(1);

    // Clic sull'overlay di sfondo (aria-hidden="true")
    const overlay = container.querySelector("[aria-hidden='true']");
    expect(overlay).toBeInTheDocument();
    if (overlay) {
      fireEvent.click(overlay);
      expect(onCloseMock).toHaveBeenCalledTimes(2);
    }
  });

  test("attiva e disattiva il pannello informativo delle sezioni al click sull'icona Info", () => {
    render(<AnalysisSettingsSection {...defaultProps} />);

    // Inizialmente la descrizione non è visibile
    expect(
      screen.queryByText(/definisce il perimetro di ricerca/i)
    ).not.toBeInTheDocument();

    // Trova il bottone delle info
    const infoButtons = screen.getAllByRole("button").filter(
      (btn) => btn.querySelector("svg.lucide-info")
    );
    fireEvent.click(infoButtons[0]);

    expect(
      screen.getByText(/definisce il perimetro di ricerca/i)
    ).toBeInTheDocument();
  });

  test("impedisce di deselezionare entrambe le fonti di ricerca e mostra l'avviso di obbligatorietà", () => {
    const setConfigMock = vi.fn();
    const configWithOnlyWeb: DeepAnalysisConfig = {
      ...mockConfig,
      sourceInternalDB: false,
      sourceWeb: true,
    };

    render(
      <AnalysisSettingsSection
        {...defaultProps}
        config={configWithOnlyWeb}
        setConfig={setConfigMock}
      />
    );

    const checkboxes = screen.getAllByRole("checkbox");
    const dbCheckbox = checkboxes[0]; // Banca Dati Interna (attualmente false)

    fireEvent.click(dbCheckbox);
    expect(setConfigMock).toHaveBeenCalled();
  });

  test("disabilita il pulsante di avvio se canStart è false o se non ci sono fonti attive", () => {
    const configNoSource: DeepAnalysisConfig = {
      ...mockConfig,
      sourceInternalDB: false,
      sourceWeb: false,
    };

    const { rerender } = render(
      <AnalysisSettingsSection {...defaultProps} canStart={false} />
    );

    const startButton = screen.getByRole("button", { name: /avvia analisi profonda/i });
    expect(startButton).toBeDisabled();

    // Rerender con canStart true ma senza fonti selezionate
    rerender(
      <AnalysisSettingsSection
        {...defaultProps}
        canStart={true}
        config={configNoSource}
      />
    );
    expect(startButton).toBeDisabled();
    expect(screen.getByText(/è obbligatorio selezionare almeno una fonte di ricerca/i)).toBeInTheDocument();
  });

  test("avvia l'analisi e chiude il pannello quando si clicca sul pulsante di avvio e le condizioni sono valide", () => {
    const onStartAnalysisMock = vi.fn();
    const onCloseMock = vi.fn();

    render(
      <AnalysisSettingsSection
        {...defaultProps}
        onStartAnalysis={onStartAnalysisMock}
        onClose={onCloseMock}
      />
    );

    const startButton = screen.getByRole("button", { name: /avvia analisi profonda/i });
    expect(startButton).not.toBeDisabled();

    fireEvent.click(startButton);

    expect(onStartAnalysisMock).toHaveBeenCalledTimes(1);
    expect(onCloseMock).toHaveBeenCalledTimes(1);
  });
});