import { describe, test, expect } from "vitest";
import { render, screen } from "@testing-library/react";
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
});
