import { describe, test, expect } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import AddInWord from "@/features/guide/components/AddInWord";

const renderPage = () =>
  render(
    <MemoryRouter>
      <AddInWord />
    </MemoryRouter>
  );

describe("Guida Add-in Word", () => {
  test("mostra il titolo e tutti gli strumenti del pannello", () => {
    renderPage();

    expect(screen.getByRole("heading", { level: 1, name: "Add-in Word" })).toBeInTheDocument();
    [
      "Ricerca in banca dati",
      "Chiedi al documento",
      "Revisione con semaforo",
      "Giurisprudenza per il documento",
      "Redazione con fonti",
      "Riscrittura",
    ].forEach((titolo) => {
      expect(screen.getByRole("heading", { level: 3, name: titolo })).toBeInTheDocument();
    });
  });

  test("distingue la ricerca inclusa dagli strumenti che consumano richieste AI", () => {
    renderPage();

    expect(screen.getAllByText("Senza AI · inclusa")).toHaveLength(1);
    expect(screen.getAllByText("Con AI · 1 richiesta")).toHaveLength(5);
  });

  test("rimanda all'installazione su word.jurio.it e alle sezioni della web app", () => {
    renderPage();

    expect(screen.getByRole("link", { name: "word.jurio.it" })).toHaveAttribute(
      "href",
      "https://word.jurio.it"
    );
    expect(screen.getByRole("link", { name: "Istruzioni di scrittura" })).toHaveAttribute(
      "href",
      "/profilo/prompt-builder#istruzioni-scrittura"
    );
    expect(screen.getByRole("link", { name: "Playbook di revisione" })).toHaveAttribute(
      "href",
      "/profilo/prompt-builder#playbook-revisione"
    );
  });

  test("prevede tre figure con le immagini in guida-image", () => {
    renderPage();

    const figure = screen.getAllByRole("figure");
    expect(figure).toHaveLength(3);
    expect(screen.getAllByRole("img").map((img) => img.getAttribute("src"))).toEqual([
      "https://jurio.it/guida-image/word_1.webp",
      "https://jurio.it/guida-image/word_2.webp",
      "https://jurio.it/guida-image/word_3.webp",
    ]);
  });

  test("se l'immagine non è ancora caricata, in sviluppo mostra il file da caricare", () => {
    renderPage();

    fireEvent.error(screen.getAllByRole("img")[0]);

    expect(screen.getByText("Immagine da caricare: public/guida-image/word_1.webp")).toBeInTheDocument();
    expect(screen.getAllByRole("img")).toHaveLength(2);
  });
});
