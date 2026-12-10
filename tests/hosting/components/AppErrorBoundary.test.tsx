import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { mockReport, mockReload } = vi.hoisted(() => ({ mockReport: vi.fn(), mockReload: vi.fn() }));

vi.mock("@/infrastructure/errorReporting", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/infrastructure/errorReporting")>()),
  reportClientError: mockReport,
  reloadOnceForStaleChunks: mockReload,
}));

import { AppErrorBoundary } from "@/shared/components/AppErrorBoundary";

function Boom({ error }: { error: Error }): never {
  throw error;
}

describe("AppErrorBoundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("mostra i figli quando non ci sono errori", () => {
    render(
      <AppErrorBoundary>
        <p>contenuto</p>
      </AppErrorBoundary>
    );

    expect(screen.getByText("contenuto")).toBeInTheDocument();
    expect(mockReport).not.toHaveBeenCalled();
  });

  test("al posto della pagina bianca mostra la schermata di recupero e segnala l'errore", () => {
    render(
      <AppErrorBoundary>
        <Boom error={new TypeError("x is undefined")} />
      </AppErrorBoundary>
    );

    expect(screen.getByText("Ops, qualcosa è andato storto")).toBeInTheDocument();
    expect(screen.getByText(/L'errore è stato segnalato/)).toBeInTheDocument();
    expect(mockReport).toHaveBeenCalledWith(
      expect.objectContaining({ message: "x is undefined" }),
      "render",
      { componentStack: expect.stringContaining("Boom") }
    );
  });

  test("per un chunk mancante dopo un deploy ricarica la pagina senza segnalare", () => {
    mockReload.mockReturnValue(true);

    render(
      <AppErrorBoundary>
        <Boom error={new TypeError("Failed to fetch dynamically imported module: /assets/Chat.js")} />
      </AppErrorBoundary>
    );

    expect(mockReload).toHaveBeenCalledTimes(1);
    expect(mockReport).not.toHaveBeenCalled();
    expect(screen.getByText(/nuova versione di Jurio/)).toBeInTheDocument();
  });

  test("se la ricarica è già avvenuta segnala il chunk mancante", () => {
    mockReload.mockReturnValue(false);

    render(
      <AppErrorBoundary>
        <Boom error={new TypeError("Importing a module script failed.")} />
      </AppErrorBoundary>
    );

    expect(mockReport).toHaveBeenCalledWith(expect.any(TypeError), "chunk_load");
  });

  test("si azzera quando cambia resetKey (es. navigazione verso un'altra pagina)", () => {
    const { rerender } = render(
      <AppErrorBoundary resetKey="/rotta-rotta">
        <Boom error={new Error("rotta")} />
      </AppErrorBoundary>
    );
    expect(screen.getByText("Ops, qualcosa è andato storto")).toBeInTheDocument();

    rerender(
      <AppErrorBoundary resetKey="/ricerca">
        <p>pagina sana</p>
      </AppErrorBoundary>
    );

    expect(screen.getByText("pagina sana")).toBeInTheDocument();
  });
});
