import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ articolo: vi.fn() }));
vi.mock("@functions/genai/_config", () => ({ ai: { defineTool: (_c: unknown, h: unknown) => h } }));
vi.mock("@functions/mpc/normattiva", async (original) => ({ ...(await original<object>()), articoloNormattiva: mocks.articolo }));

import { testoNorma } from "@functions/genai/tools/testoNorma";
const run = testoNorma as unknown as (input: unknown) => Promise<Record<string, unknown>>;

describe("testoNorma tool", () => {
  beforeEach(() => mocks.articolo.mockReset());

  it("returns the text in force on the requested date as a quotable source", async () => {
    mocks.articolo.mockResolvedValue({
      ok: true, articolo: { titolo: "CODICE PENALE", sottotitolo: "", testo: "Testo", troncato: false, inizioVigenza: "17/07/2020", fineVigenza: "24/08/2024", alternative: 0, host: "x" },
    });
    const result = await run({ riferimento: "art. 323 c.p.", dataVigenza: "2023-06-01" });
    expect(mocks.articolo.mock.calls[0][0]).toMatch(/~art323!vig=2023-06-01$/);
    expect(result).toMatchObject({ fullText: "Testo", lettura: "integrale", testoVigenteAl: "01/06/2023", inVigoreFinoAl: "24/08/2024", _type: "web_search" });
    expect(result.url).toContain("https://www.normattiva.it/");
  });

  it("explains invalid input without calling Normattiva", async () => {
    expect((await run({ riferimento: "art. 1 c.c.", dataVigenza: "2023-02-31" })).error).toContain("Data di vigenza non valida");
    expect((await run({ riferimento: "codice civile" })).error).toBeTruthy();
    expect(mocks.articolo).not.toHaveBeenCalled();
  });

  it("separates a missing article from an unavailable service", async () => {
    mocks.articolo.mockResolvedValueOnce({ ok: false, motivo: "non_trovato" }).mockResolvedValueOnce({ ok: false, motivo: "non_disponibile" });
    expect((await run({ riferimento: "art. 9999 c.c." })).message).toContain("non ha trovato");
    expect((await run({ riferimento: "art. 2051 c.c." })).error).toContain("non risponde");
  });
});
