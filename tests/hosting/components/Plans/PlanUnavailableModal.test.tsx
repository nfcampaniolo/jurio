import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PlanUnavailableModal } from "@/features/plans/components/PlanUnavailableModal";

describe("PlanUnavailableModal", () => {
  test("resta chiuso senza un piano selezionato", () => {
    render(<PlanUnavailableModal planName={null} onClose={vi.fn()} />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("spiega la sospensione citando il piano e rimanda ai contatti", () => {
    render(<PlanUnavailableModal planName="Business Mensile" onClose={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "Piano non ancora disponibile" })).toBeInTheDocument();
    expect(screen.getByText("Business Mensile")).toBeInTheDocument();
    expect(screen.getByText(/affinamento di alcune funzionalità/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Contattaci" })).toHaveAttribute("href", "/contatti");
  });

  test("si chiude con il pulsante, con Esc e cliccando fuori", () => {
    const onClose = vi.fn();
    const { container } = render(<PlanUnavailableModal planName="Team 3" onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Ho capito" }));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(container.ownerDocument.querySelector(".fixed.inset-0") as Element);
    fireEvent.click(screen.getByRole("dialog"));

    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
