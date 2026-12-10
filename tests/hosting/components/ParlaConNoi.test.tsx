import { describe, test, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ParlaConNoi } from "@/shared/components/ParlaConNoi";
import { mailtoContatti } from "@/config/contatti";

function mockClipboard(writeText: (t: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

describe("ParlaConNoi", () => {
  afterEach(() => vi.restoreAllMocks());

  test("mostra email, Instagram e LinkedIn con l'argomento nell'oggetto", () => {
    render(<ParlaConNoi argomento="Add-in Word" />);

    expect(screen.getByRole("heading", { level: 2, name: "Preferisci parlarne con una persona?" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Preferisci parlarne con una persona?" })).toBeInTheDocument();
    expect(screen.getByText(/Risponde una persona, non un bot/)).toBeInTheDocument();

    const email = screen.getByRole("link", { name: /contatti@jurio\.it/ });
    expect(email).toHaveAttribute("href", "mailto:contatti@jurio.it?subject=Richiesta%20di%20contatto%20-%20Add-in%20Word");
    expect(email).not.toHaveAttribute("target");

    const instagram = screen.getByRole("link", { name: /Instagram.*nuova scheda/ });
    expect(instagram).toHaveAttribute("href", "https://ig.me/m/jurio.it");
    expect(instagram).toHaveAttribute("target", "_blank");
    expect(instagram).toHaveAttribute("rel", "noopener noreferrer");

    expect(screen.getByRole("link", { name: /LinkedIn/ })).toHaveAttribute(
      "href",
      "https://www.linkedin.com/company/jurio-it/",
    );
  });

  test("rispetta il livello del titolo richiesto, anche nella variante chiara", () => {
    render(<ParlaConNoi livello="h3" variante="chiaro" />);
    expect(screen.getByRole("heading", { level: 3 })).toBeInTheDocument();
  });

  test("copia l'indirizzo email e lo conferma", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    mockClipboard(writeText);
    render(<ParlaConNoi />);

    fireEvent.click(screen.getByRole("button", { name: /Copia l'indirizzo/ }));

    await waitFor(() => expect(screen.getByRole("button", { name: /Indirizzo copiato/ })).toBeInTheDocument());
    expect(writeText).toHaveBeenCalledWith("contatti@jurio.it");
    expect(screen.getByRole("status")).toHaveTextContent("contatti@jurio.it copiato negli appunti");
  });

  test("se la copia non riesce mostra l'indirizzo da copiare a mano", async () => {
    mockClipboard(vi.fn().mockRejectedValue(new Error("negato")));
    render(<ParlaConNoi />);

    fireEvent.click(screen.getByRole("button", { name: /Copia l'indirizzo/ }));

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Copia non riuscita: l'indirizzo è contatti@jurio.it"),
    );
  });

  test("senza argomento usa l'oggetto generico", () => {
    expect(mailtoContatti()).toBe("mailto:contatti@jurio.it?subject=Richiesta%20di%20contatto");
  });
});
