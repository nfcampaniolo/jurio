import { afterEach, describe, test, expect, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { Typewriter } from "@/shared/components/Typewriter";

// Con il vero react-markdown (Typewriter.test.tsx lo sostituisce con un mock).
describe("Typewriter: markdown", () => {
  test("mostra le tabelle come tabelle", () => {
    render(<Typewriter text={"| Norma | Termine |\n| --- | --- |\n| Art. 2946 c.c. | 10 anni |"} animate={false} />);
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Norma", "Termine"]);
    expect(screen.getByRole("cell", { name: "10 anni" })).toBeInTheDocument();
  });

  test("una tilde sola non barra il testo", () => {
    const { container } = render(<Typewriter text="da ~5 a ~10 anni" animate={false} />);
    expect(container.querySelector("del")).toBeNull();
  });

  describe("testo in arrivo a blocchi", () => {
    afterEach(() => vi.useRealTimers());

    test("avanza gradualmente, finisce la coda dopo la chiusura e solo allora avvisa", () => {
      vi.useFakeTimers();
      const onComplete = vi.fn();
      const text = `## Titolo\n\n${"parola ".repeat(60)}fine`;
      const { container, rerender } = render(<Typewriter text={text} animate={false} smooth isStreaming onComplete={onComplete} />);
      expect(container.textContent).toBe("");
      act(() => { vi.advanceTimersByTime(600); });
      const partial = container.textContent!.length;
      expect(partial).toBeGreaterThan(10);
      expect(partial).toBeLessThan(text.length / 2);

      rerender(<Typewriter text={`${text}.`} animate={false} smooth isStreaming={false} onComplete={onComplete} />);
      expect(container.textContent!.length).toBeLessThan(text.length / 2);
      expect(onComplete).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(3000); });
      expect(container.textContent).toContain("fine.");
      expect(screen.getByRole("heading", { name: "Titolo" })).toBeInTheDocument();
      expect(onComplete).toHaveBeenCalledOnce();
    });

    test("chi preferisce meno animazioni vede subito il testo ricevuto", () => {
      vi.useFakeTimers();
      vi.stubGlobal("matchMedia", () => ({ matches: true }));
      const { container } = render(<Typewriter text="Risposta intera" animate={false} smooth isStreaming />);
      act(() => { vi.advanceTimersByTime(50); });
      expect(container.textContent).toBe("Risposta intera");
      vi.unstubAllGlobals();
    });
  });
});
