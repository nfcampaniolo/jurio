import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state = {
    chunks: [] as Array<{ path: string; data: Record<string, unknown> }>,
    linkedDocuments: [] as string[],
  };
  const updates: Array<{ path: string; data: unknown }> = [];
  const deletes: string[] = [];
  const queries: Array<{ collection: string; field: string; op: string; value: unknown }> = [];
  const ref = (path: string) => ({ path });
  const snapshot = (docs: Array<{ path: string; data: Record<string, unknown> }>) => ({
    size: docs.length,
    docs: docs.map((d) => ({ ref: ref(d.path), data: () => d.data })),
  });
  const collection = (name: string) => ({
    where: (field: string, op: string, value: unknown) => {
      queries.push({ collection: name, field, op, value });
      const result = () => (name === "document_chunks"
        ? snapshot(state.chunks)
        : snapshot(state.linkedDocuments.map((id) => ({ path: `documents/${id}`, data: {} }))));
      return { get: async () => result(), select: () => ({ get: async () => result() }) };
    },
  });
  const commits: number[] = [];
  const batch = () => {
    let ops = 0;
    return {
      update: (r: { path: string }, data: unknown) => { ops++; updates.push({ path: r.path, data }); },
      delete: (r: { path: string }) => { ops++; deletes.push(r.path); },
      commit: async () => { commits.push(ops); },
    };
  };
  return {
    state, updates, deletes, queries, commits,
    db: { collection, batch, recursiveDelete: vi.fn(async () => undefined) },
  };
});

vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db }));

import {
  chunkMirror,
  chunkMirrorChanges,
  handleDocumentWritten,
  handleFascicoloDeleted,
} from "@functions/triggers/documentChunks.logic";

const snap = (data: Record<string, unknown> | null) => (data
  ? { exists: true, data: () => data }
  : { exists: false, data: () => undefined });
const event = (before: Record<string, unknown> | null, after: Record<string, unknown> | null) => ({
  data: { before: snap(before), after: snap(after) },
  params: { docId: "d1" },
});

const doc = {
  user: "alice",
  visibleTo: ["bob"],
  fascicoloIds: ["f1"],
  nome_file: "atto.pdf",
  embedding: [0.1],
};

describe("chunkMirror e chunkMirrorChanges", () => {
  it("prende dal documento solo i campi da ripetere sui chunk, con valori di default", () => {
    expect(chunkMirror(doc)).toEqual({ user: "alice", visibleTo: ["bob"], fascicoloIds: ["f1"], nome_file: "atto.pdf" });
    expect(chunkMirror({})).toEqual({ user: null, visibleTo: [], fascicoloIds: [], nome_file: null });
    expect(chunkMirror({ visibleTo: ["bob", 3] })).toMatchObject({ visibleTo: ["bob"] });
  });

  it("restituisce solo i campi diversi", () => {
    const mirror = chunkMirror(doc);
    expect(chunkMirrorChanges({ ...doc, text: "t" }, mirror)).toEqual({});
    expect(chunkMirrorChanges({ user: "alice", nome_file: "atto.pdf" }, mirror))
      .toEqual({ visibleTo: ["bob"], fascicoloIds: ["f1"] });
  });
});

describe("handleDocumentWritten", () => {
  beforeEach(() => {
    mocks.state.chunks = [];
    mocks.state.linkedDocuments = [];
    mocks.updates.length = 0;
    mocks.deletes.length = 0;
    mocks.queries.length = 0;
    mocks.commits.length = 0;
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  it("alla cancellazione del documento cancella i suoi chunk", async () => {
    mocks.state.chunks = [
      { path: "document_chunks/d1_chunk_0", data: {} },
      { path: "document_chunks/d1_chunk_1", data: {} },
    ];

    await handleDocumentWritten(event(doc, null) as never);

    expect(mocks.queries).toEqual([{ collection: "document_chunks", field: "parentId", op: "==", value: "d1" }]);
    expect(mocks.deletes).toEqual(["document_chunks/d1_chunk_0", "document_chunks/d1_chunk_1"]);
  });

  it("alla creazione non fa nulla: i chunk li crea il trigger dell'embedding", async () => {
    await handleDocumentWritten(event(null, doc) as never);
    expect(mocks.queries).toEqual([]);
  });

  it("ignora gli aggiornamenti che non toccano i campi dei chunk (embedding, testo)", async () => {
    await handleDocumentWritten(event(doc, { ...doc, embedding: [0.2], isEmbeddingFinished: true }) as never);
    expect(mocks.queries).toEqual([]);
  });

  it("collegare il documento a un fascicolo aggiorna solo i chunk non allineati", async () => {
    const after = { ...doc, fascicoloIds: ["f1", "f2"] };
    mocks.state.chunks = [
      { path: "document_chunks/d1_chunk_0", data: { ...chunkMirror(doc) } },
      // Già allineato (per esempio da una scrittura del server): non si riscrive.
      { path: "document_chunks/d1_chunk_1", data: { ...chunkMirror(after) } },
    ];

    await handleDocumentWritten(event(doc, after) as never);

    expect(mocks.updates).toEqual([{ path: "document_chunks/d1_chunk_0", data: { fascicoloIds: ["f1", "f2"] } }]);
  });

  it("copia sui chunk visibilità del team, proprietario e nome del file", async () => {
    const after = { ...doc, user: "owner", visibleTo: ["bob", "carla"], nome_file: "nuovo.pdf" };
    mocks.state.chunks = [{ path: "document_chunks/d1_chunk_0", data: { ...chunkMirror(doc) } }];

    await handleDocumentWritten(event(doc, after) as never);

    expect(mocks.updates).toEqual([{
      path: "document_chunks/d1_chunk_0",
      data: { user: "owner", visibleTo: ["bob", "carla"], nome_file: "nuovo.pdf" },
    }]);
  });

  it("scrive a gruppi di 400", async () => {
    mocks.state.chunks = Array.from({ length: 401 }, (_, i) => ({ path: `document_chunks/d1_chunk_${i}`, data: {} }));

    await handleDocumentWritten(event(doc, null) as never);

    expect(mocks.commits).toEqual([400, 1]);
  });
});

describe("handleFascicoloDeleted", () => {
  beforeEach(() => {
    mocks.updates.length = 0;
    mocks.queries.length = 0;
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  it("toglie il fascicolo dai documenti collegati e cancella thread e messaggi rimasti", async () => {
    mocks.state.linkedDocuments = ["d1", "d2"];
    const ref = { path: "fascicoli/f1" };

    await handleFascicoloDeleted("f1", ref as never);

    expect(mocks.queries).toEqual([{ collection: "documents", field: "fascicoloIds", op: "array-contains", value: "f1" }]);
    // FieldValue.arrayRemove("f1"): si controlla il campo e il valore tolto.
    expect(mocks.updates.map((u) => u.path)).toEqual(["documents/d1", "documents/d2"]);
    for (const update of mocks.updates) {
      const fieldValue = (update.data as { fascicoloIds: { constructor: { name: string }; elements?: unknown } }).fascicoloIds;
      expect(fieldValue.constructor.name).toBe("ArrayRemoveTransform");
      expect(fieldValue.elements).toEqual(["f1"]);
    }
    expect(mocks.db.recursiveDelete).toHaveBeenCalledWith(ref);
  });
});
