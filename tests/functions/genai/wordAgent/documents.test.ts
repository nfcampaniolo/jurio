import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userFileSearch: vi.fn(),
  queries: {} as Record<string, { docs: { id: string; data: () => Record<string, unknown> }[] }>,
  docsById: {} as Record<string, Record<string, unknown> | undefined>,
  where: vi.fn(),
}));

const snap = (coll: string, id: string) => {
  const data = mocks.docsById[`${coll}/${id}`];
  return { id, exists: data !== undefined, data: () => data };
};

vi.mock("@functions/_deps", () => ({
  getDb: () => ({
    collection: (coll: string) => ({
      where: (field: string, op: string, value: unknown) => {
        mocks.where(coll, field, op, value);
        return { select: () => ({ get: async () => mocks.queries[`${coll}:${field}`] ?? { docs: [] } }) };
      },
      doc: (id: string) => ({ coll, id }),
    }),
    getAll: async (...refs: { coll: string; id: string }[]) => refs.map((r) => snap(r.coll, r.id)),
  }),
}));
vi.mock("@functions/_logging", () => ({ logSafeError: vi.fn() }));
vi.mock("@functions/genai/_config", () => ({ CFG: { limits: { maxDbLimit: 5 } } }));
vi.mock("@functions/genai/tools/index", () => ({ userFileSearch: mocks.userFileSearch }));

import {
  MAX_DOCUMENTI,
  elencaDocumenti,
  leggiDocumentiUtente,
  verificaDocumenti,
} from "@functions/genai/wordAgent/_documents";

const ts = (iso: string) => ({ toDate: () => new Date(iso) });
const qDoc = (id: string, data: Record<string, unknown>) => ({ id, data: () => data });

describe("wordAgent documenti dell'utente", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queries = {};
    mocks.docsById = {};
  });

  it("al massimo 5 documenti per redazione", () => {
    expect(MAX_DOCUMENTI).toBe(5);
  });

  it("elenca propri e condivisi, dal più recente, con stato e soli fascicoli accessibili", async () => {
    mocks.queries["documents:user"] = {
      docs: [
        qDoc("d1", { nome_file: "Contratto.pdf", createdAt: ts("2026-11-01"), fascicoloIds: ["f1", "f2"], isEmbeddingFinished: true }),
        qDoc("d2", { titolo: "Diffida", createdAt: ts("2026-12-01") }),
      ],
    };
    mocks.queries["documents:visibleTo"] = {
      docs: [
        qDoc("d1", { nome_file: "Contratto.pdf", createdAt: ts("2026-11-01"), fascicoloIds: ["f1", "f2"], isEmbeddingFinished: true }),
        qDoc("d3", { nome_file: "Mail.eml", isEmbeddingFailed: true }),
      ],
    };
    mocks.docsById["fascicoli/f1"] = { title: "Scrooge c. Rossi", user: "u1" };
    mocks.docsById["fascicoli/f2"] = { title: "Altrui", user: "altro" };

    const out = await elencaDocumenti("u1");
    expect(mocks.where).toHaveBeenCalledWith("documents", "user", "==", "u1");
    expect(mocks.where).toHaveBeenCalledWith("documents", "visibleTo", "array-contains", "u1");
    expect(out).toEqual([
      { id: "d2", nome: "Diffida", data: "2026-12-01T00:00:00.000Z", stato: "in_elaborazione", fascicoli: [] },
      {
        id: "d1",
        nome: "Contratto.pdf",
        data: "2026-11-01T00:00:00.000Z",
        stato: "pronto",
        fascicoli: [{ id: "f1", titolo: "Scrooge c. Rossi" }],
      },
      { id: "d3", nome: "Mail.eml", data: null, stato: "errore", fascicoli: [] },
    ]);
  });

  it("verifica l'accesso: null se un documento manca o non è dell'utente né condiviso", async () => {
    mocks.docsById["documents/a"] = { user: "u1", nome_file: "A.pdf" };
    mocks.docsById["documents/b"] = { user: "x", visibleTo: ["u1"], titolo: "B" };
    mocks.docsById["documents/c"] = { user: "x" };
    await expect(verificaDocumenti("u1", ["a", "b"])).resolves.toEqual([
      { id: "a", nome: "A.pdf" },
      { id: "b", nome: "B" },
    ]);
    await expect(verificaDocumenti("u1", ["a", "c"])).resolves.toBeNull();
    await expect(verificaDocumenti("u1", ["a", "manca"])).resolves.toBeNull();
    await expect(verificaDocumenti("u1", [])).resolves.toEqual([]);
  });

  it("legge i documenti come la chat (userFileSearch ristretto agli id) e raggruppa i paragrafi in ordine", async () => {
    mocks.userFileSearch.mockResolvedValue([
      { documentId: "a", fileName: "a.pdf", paragraphText: "Secondo paragrafo", originalPosition: 2 },
      { documentId: "b", fileName: "b.pdf", paragraphText: "Mail del 3 marzo" },
      { documentId: "a", fileName: "a.pdf", paragraphText: "Primo paragrafo", originalPosition: 1 },
      { message: "C: il documento è ancora in fase di elaborazione. Riprova tra qualche istante." },
    ]);
    const out = await leggiDocumentiUtente(
      "u1",
      [
        { id: "a", nome: 'Contratto "quadro"' },
        { id: "b", nome: "Mail.eml" },
      ],
      "diffida per mancato pagamento"
    );
    expect(mocks.userFileSearch).toHaveBeenCalledWith(
      { query: "diffida per mancato pagamento" },
      { context: expect.objectContaining({ userId: "u1", docs: ["a", "b"], dbLimit: 5, fascicoloId: null }) }
    );
    expect(out.testo).toBe(
      "<DOCUMENTI_UTENTE>\n" +
        "<DOCUMENTO nome=\"Contratto 'quadro'\">\nPrimo paragrafo\n\nSecondo paragrafo\n</DOCUMENTO>\n" +
        '<DOCUMENTO nome="Mail.eml">\nMail del 3 marzo\n</DOCUMENTO>\n' +
        "</DOCUMENTI_UTENTE>"
    );
    expect(out.usati).toEqual([
      { id: "a", nome: 'Contratto "quadro"' },
      { id: "b", nome: "Mail.eml" },
    ]);
    expect(out.avvisi).toEqual(["C: il documento è ancora in fase di elaborazione. Riprova tra qualche istante."]);
  });

  it("senza testo pertinente, con errore o con eccezione restituisce solo avvisi", async () => {
    const doc = [{ id: "a", nome: "A" }];
    mocks.userFileSearch.mockResolvedValueOnce([{ message: "Nessun paragrafo rilevante trovato nei documenti accessibili." }]);
    await expect(leggiDocumentiUtente("u1", doc, "q")).resolves.toEqual({
      testo: null,
      usati: [],
      avvisi: ["Nei documenti selezionati non è stato trovato testo pertinente alla richiesta."],
    });
    mocks.userFileSearch.mockResolvedValueOnce([{ error: "Errore temporaneo" }]);
    expect((await leggiDocumentiUtente("u1", doc, "q")).avvisi[0]).toContain("Errore temporaneo nella lettura");
    mocks.userFileSearch.mockRejectedValueOnce(new Error("boom"));
    expect((await leggiDocumentiUtente("u1", doc, "q")).avvisi[0]).toContain("Non è stato possibile leggere");
    await expect(leggiDocumentiUtente("u1", [], "q")).resolves.toEqual({ testo: null, usati: [], avvisi: [] });
  });
});
