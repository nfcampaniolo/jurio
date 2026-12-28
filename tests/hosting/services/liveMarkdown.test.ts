import { describe, expect, test } from "vitest";
import { advanceReveal, carryReveal, settleMarkdown, sliceSafely, splitSections } from "@/shared/services/liveMarkdown";

describe("liveMarkdown", () => {
  test("blocchi da 300 caratteri ogni 600 ms scorrono senza pause né salti", () => {
    let state = { shown: 0, speed: 0 };
    let length = 0;
    const steps: number[] = [];
    for (let ms = 0; ms < 9000; ms += 32) {
      if (ms % 600 < 32) length += 300;
      const next = advanceReveal(state, length, 0.032, false);
      if (ms > 2000) steps.push(next.shown - state.shown);
      state = next;
    }
    expect(Math.min(...steps)).toBeGreaterThan(5);
    expect(Math.max(...steps)).toBeLessThan(35);
  });

  test("a risposta conclusa la coda finisce in fretta, e dopo una pausa lunga si mostra tutto", () => {
    let state = { shown: 0, speed: 200 };
    let ms = 0;
    for (; state.shown < 400; ms += 32) state = advanceReveal(state, 400, 0.032, true);
    expect(ms).toBeLessThan(2000);
    expect(advanceReveal({ shown: 0, speed: 0 }, 5000, 3, false).shown).toBe(5000);
  });

  test("la versione controllata riparte dal punto equivalente", () => {
    expect(carryReveal(5, "Testo lungo", "Testo lungo e finito")).toBe(5);
    expect(carryReveal(5, "Testo lungo", "Nota.\n\nTesto lungo")).toBe(12);
    expect(carryReveal(5, "Testo lungo", "")).toBe(0);
  });

  test.each([
    ["Testo **grass", "Testo **grass**"],
    ["Testo **", "Testo "],
    ["Testo **a** e", "Testo **a** e"],
    ["Fine\n## ", "Fine\n"],
    ["Fine\n- ", "Fine\n"],
    ["Vedi [Normattiva](https://www.norm", "Vedi Normattiva"],
    ["Il giudice [DATA]", "Il giudice [DATA]"],
    ["Intro\n\n| A | B |\n| --", "Intro\n\n"],
    ["| A | B |\n| --- | --- |\n| 1 | me", "| A | B |\n| --- | --- |\n"],
  ])("sintassi a metà: %j", (text, expected) => expect(settleMarkdown(text)).toBe(expected));

  test("non spezza le emoji e divide solo ai titoli fuori dal codice", () => {
    expect(sliceSafely("a😀", 2)).toBe("a");
    const text = "Intro\n\n## Uno\ntesto\n```\n# codice\n```\n## Due";
    expect(splitSections(text)).toEqual(["Intro\n", "## Uno\ntesto\n```\n# codice\n```", "## Due"]);
    expect(splitSections(text).join("\n")).toBe(text);
  });
});
