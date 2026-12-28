import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  mcpFetch: vi.fn(),
  validate: vi.fn(),
  rejected: vi.fn(),
  docs: {} as Record<string, Record<string, unknown>>,
  fascicoli: {} as Record<string, Record<string, unknown>>,
}));

vi.mock("@functions/mpc/utils/mcpFetch", () => ({ mcpFetch: mocks.mcpFetch }));
vi.mock("@functions/mpc/callOutcome", () => ({ markMcpCallRejected: mocks.rejected }));
vi.mock("@functions/_utils", () => ({
  validateUserPlanAndLimits: mocks.validate,
  consumePerMinuteFeature: vi.fn(),
  consumeDailyFeature: vi.fn(),
}));
vi.mock("@functions/_deps", () => {
  const snap = (id: string, data?: Record<string, unknown>) => ({ id, exists: !!data, data: () => data });
  return {
    getDb: () => ({
      collection: (name: string) => ({
        doc: (id: string) => ({
          id,
          get: async () =>
            name === "oauth_tokens"
              ? snap(id, { user: "u1", expiresAt: { toDate: () => new Date(Date.now() + 60_000) } })
              : snap(id, mocks.docs[id]),
        }),
        where: (field: string, _op: string, uid: string) => ({
          select: () => ({
            get: async () => ({
              docs: Object.entries(mocks.docs)
                .filter(([, d]) => (field === "user" ? d.user === uid : ((d.visibleTo as string[]) ?? []).includes(uid)))
                .map(([id, d]) => snap(id, d)),
            }),
          }),
        }),
      }),
      getAll: async (...refs: { id: string }[]) => refs.map((r) => snap(r.id, mocks.fascicoli[r.id])),
    }),
  };
});

import { PlanFeatureError } from "@functions/_errors";
import { MAX_CHARS_PER_PARTE } from "@functions/mpc/tools/estraiTestoDocumento";
import { MAX_DOCUMENTI_ELENCO, registerDocumentiUtente } from "@functions/mpc/tools/documentiUtente";

type Result = { content: { text: string }[]; isError?: boolean };
type Handler = (args: Record<string, unknown>) => Promise<Result>;
const tools: Record<string, { config: { description: string }; run: Handler }> = {};
registerDocumentiUtente(
  { registerTool: (name: string, config: never, run: Handler) => (tools[name] = { config, run }) } as never,
  "Bearer t"
);
const elenco = (args = {}) => tools.elencoDocumenti.run(args);
const leggi = (args: Record<string, unknown>) => tools.documentoMascherato.run(args);
const giorno = (n: number) => ({ toMillis: () => Date.UTC(2026, 0, n, 12) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.validate.mockResolvedValue(undefined);
  mocks.docs = {
    mio: { user: "u1", nome_file: "ricorso_cutrupi.pdf", tipo_documento: "sentenza", createdAt: giorno(1), fascicoloIds: ["f1", "f2"] },
    team: { user: "u2", visibleTo: ["u1"], nome_file: "Contratto Brambilla.docx", createdAt: giorno(2) },
    altrui: { user: "u3", nome_file: "parere.pdf", createdAt: giorno(3) },
  };
  mocks.fascicoli = { f1: { user: "u1", title: "Pratica Zanetti" }, f2: { user: "u9", title: "Segreto" } };
});

it("entrambi i tool dichiarano che serve il piano Business", () => {
  expect(Object.keys(tools)).toEqual(["elencoDocumenti", "documentoMascherato"]);
  for (const tool of Object.values(tools)) expect(tool.config.description).toContain("SOLO CON IL PIANO BUSINESS");
});

describe("elencoDocumenti", () => {
  it("elenca documenti propri e condivisi, dal più recente, senza nomi in chiaro", async () => {
    const { text } = (await elenco()).content[0];
    expect(mocks.validate).toHaveBeenCalledWith("u1", "masked_document");
    expect(text).toContain("DOCUMENTI TROVATI: 2");
    expect(text.indexOf("ID: team")).toBeLessThan(text.indexOf("ID: mio"));
    expect(text).toContain("TITOLO: ricorso […]");
    expect(text).toContain("non leggibile da qui");
    expect(text).not.toMatch(/cutrupi|brambilla|zanetti|altrui/i);
  });

  it("cerca nel nome originale e nei soli fascicoli accessibili, senza mostrarli", async () => {
    for (const cerca of ["Cutrupi", "zanetti"]) {
      const { text } = (await elenco({ cerca })).content[0];
      expect(text).toContain("ID: mio");
      expect(text).not.toMatch(/cutrupi|zanetti/i);
    }
    expect((await elenco({ cerca: "segreto" })).content[0].text).toContain("Nessun documento");
  });

  it("limita l'elenco", async () => {
    mocks.docs = Object.fromEntries(
      Array.from({ length: MAX_DOCUMENTI_ELENCO + 5 }, (_, i) => [`d${i}`, { user: "u1", nome_file: "atto.pdf", createdAt: giorno(1) }])
    );
    const { text } = (await elenco()).content[0];
    expect(text.match(/^ID: /gm)).toHaveLength(MAX_DOCUMENTI_ELENCO);
    expect(text).toContain("su 35");
  });

  it("fuori dal piano Business spiega il motivo e conta come rifiuto", async () => {
    mocks.validate.mockRejectedValue(new PlanFeatureError("masked_document", "personale", "È disponibile con il piano Business."));
    const result = await elenco();
    expect(result.isError).toBe(false);
    expect(result.content[0].text).toContain("piano Business");
    expect(result.content[0].text).not.toContain("ID:");
    expect(mocks.rejected).toHaveBeenCalledOnce();
  });

  it("segnala il limite raggiunto", async () => {
    mocks.validate.mockRejectedValue(new Error("TOO_MANY_REQUESTS"));
    expect((await elenco()).content[0].text).toContain("limite");
    expect(mocks.rejected).toHaveBeenCalledOnce();
  });
});

describe("documentoMascherato", () => {
  it("chiede il testo mascherato e lo divide in parti", async () => {
    mocks.mcpFetch.mockResolvedValue({ data: { masked: true, pages: 9, text: "{NOME_1} ".repeat(MAX_CHARS_PER_PARTE / 6) } });
    const prima = await leggi({ id: "mio", parte: 1 });
    expect(mocks.mcpFetch).toHaveBeenCalledWith(expect.any(String), "Bearer t", {
      storagePath: "users/u1/documents/mio.pdf",
      format: "masked",
    });
    expect(prima.content[0].text).toContain("Parte 1 di 2");
    expect(prima.content[0].text).toContain("parte: 2]");
    expect(prima.content[0].text).not.toMatch(/cutrupi/i);
    expect((await leggi({ id: "mio", parte: 2 })).content[0].text).toContain("fine del documento");
    expect((await leggi({ id: "mio", parte: 3 })).isError).toBe(true);
  });

  it("non mostra mai un testo che l'endpoint non dichiara mascherato", async () => {
    mocks.mcpFetch.mockResolvedValue({ data: { pages: 1, text: "Mario Rossi" } });
    const result = await leggi({ id: "mio", parte: 1 });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).not.toContain("Rossi");
  });

  it.each(["altrui", "assente", "../mio"])("rifiuta il documento %s senza chiamare il backend", async (id) => {
    expect((await leggi({ id, parte: 1 })).content[0].text).toContain("non trovato");
    expect(mocks.mcpFetch).not.toHaveBeenCalled();
  });

  it("avvisa per i file non PDF e per le scansioni, e riporta i rifiuti del backend", async () => {
    expect((await leggi({ id: "team", parte: 1 })).content[0].text).toContain("non è un PDF");
    mocks.mcpFetch.mockResolvedValue({ data: { masked: true, pages: 1, text: "" } });
    expect((await leggi({ id: "mio", parte: 1 })).content[0].text).toContain("scansione");
    mocks.mcpFetch.mockResolvedValue({ errorText: "FUNZIONE NON INCLUSA NEL PIANO", isError: false });
    expect(await leggi({ id: "mio", parte: 1 })).toMatchObject({ isError: false });
  });
});
