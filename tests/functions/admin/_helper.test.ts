import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const get = vi.fn();
  const where = vi.fn();
  const orderBy = vi.fn();
  const limit = vi.fn();
  const bulkDelete = vi.fn();
  const bulkUpdate = vi.fn();
  const bulkClose = vi.fn();
  const onWriteError = vi.fn();
  const batchSet = vi.fn();
  const batchUpdate = vi.fn();
  const batchCommit = vi.fn();
  const refSet = vi.fn();
  const collection = vi.fn();
  const db = {
    collection,
    bulkWriter: vi.fn(),
    batch: vi.fn(),
  };
  return {
    get, where, orderBy, limit, bulkDelete, bulkUpdate, bulkClose, onWriteError,
    batchSet, batchUpdate, batchCommit, refSet, collection, db,
  };
});

vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db }));
vi.mock("@functions/_utils", () => ({ validateUserPlanAndLimits: vi.fn() }));
vi.mock("firebase-admin/firestore", () => ({
  Timestamp: { fromDate: vi.fn((date: Date) => ({ date })) },
  FieldValue: {
    increment: vi.fn((amount: number) => ({ increment: amount })),
    serverTimestamp: vi.fn(() => ({ serverTimestamp: true })),
  },
}));

describe("admin maintenance helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const query = {
      where: mocks.where,
      orderBy: mocks.orderBy,
      limit: mocks.limit,
      get: mocks.get,
      startAfter: vi.fn(),
    };
    mocks.where.mockReturnValue(query);
    mocks.orderBy.mockReturnValue(query);
    mocks.limit.mockReturnValue(query);
    mocks.collection.mockImplementation((name: string) => {
      if (name === "sentences") return query;
      return {
        doc: vi.fn(() => ({
          collection: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(() => ({ get: mocks.get })),
            })),
            doc: vi.fn(() => ({ path: "metadata/new" })),
          })),
          set: mocks.refSet,
        })),
      };
    });
    mocks.db.bulkWriter.mockReturnValue({
      delete: mocks.bulkDelete,
      update: mocks.bulkUpdate,
      close: mocks.bulkClose,
      onWriteError: mocks.onWriteError,
    });
    mocks.db.batch.mockReturnValue({
      set: mocks.batchSet,
      update: mocks.batchUpdate,
      commit: mocks.batchCommit,
    });
    mocks.get.mockResolvedValue({ empty: true, docs: [], size: 0 });
    mocks.bulkClose.mockResolvedValue(undefined);
    mocks.batchCommit.mockResolvedValue(undefined);
    mocks.refSet.mockResolvedValue(undefined);
  });

  it("completes duplicate cleanup for an empty day and reports progress", async () => {
    // Arrange
    const progress = vi.fn();
    const { runCleanupDuplicates } = await import("@functions/admin/_helper");

    // Act
    const result = await runCleanupDuplicates(progress);

    // Assert
    expect(result).toEqual({ deletedCount: 0, ecliCollisions: 0 });
    expect(mocks.bulkClose).toHaveBeenCalledOnce();
    expect(progress).toHaveBeenCalledWith("Pulizia duplicati completata.", {
      step: 2, action: "done", totalDeleted: 0, ecliCollisions: 0,
    });
  });

  it("deletes later documents that repeat an already-seen URN or ECLI", async () => {
    // Arrange
    const firstRef = { path: "sentences/first" };
    const duplicateRef = { path: "sentences/duplicate" };
    mocks.get.mockResolvedValueOnce({
      empty: false,
      size: 2,
      docs: [
        { ref: firstRef, data: () => ({ urn: " urn:one ", ecli: "ECLI:IT:ONE" }) },
        { ref: duplicateRef, data: () => ({ urn: "urn:one", ecli: "ECLI:IT:TWO" }) },
      ],
    });
    const { runCleanupDuplicates } = await import("@functions/admin/_helper");

    // Act
    const result = await runCleanupDuplicates(vi.fn());

    // Assert
    expect(result).toEqual({ deletedCount: 1, ecliCollisions: 0 });
    expect(mocks.bulkDelete).toHaveBeenCalledWith(duplicateRef);
  });

  it("deletes a repeated ECLI only when court and number match too", async () => {
    // Arrange
    const cassazione = { organo_giudicante: "Corte di Cassazione", numero_sentenza: "8750/2026" };
    const originalRef = { path: "sentences/original" };
    const duplicateRef = { path: "sentences/duplicate" };
    const otherRef = { path: "sentences/other" };
    mocks.get.mockResolvedValueOnce({
      empty: false,
      size: 3,
      docs: [
        { id: "original", ref: originalRef, data: () => ({ ...cassazione, ecli: "ECLI:IT:CASS:2026:8750PEN" }) },
        {
          id: "duplicate",
          ref: duplicateRef,
          data: () => ({ organo_giudicante: "Corte Suprema di Cassazione", numero_sentenza: "08750/2026", ecli: "ECLI:IT:CASS:2026:8750PEN" }),
        },
        {
          id: "other",
          ref: otherRef,
          data: () => ({ organo_giudicante: "Consiglio di Stato", numero_sentenza: "08750/2026", ecli: "ECLI:IT:CASS:2026:8750PEN" }),
        },
      ],
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const progress = vi.fn();
    const { runCleanupDuplicates } = await import("@functions/admin/_helper");

    // Act
    const result = await runCleanupDuplicates(progress);

    // Assert
    expect(result).toEqual({ deletedCount: 1, ecliCollisions: 1 });
    expect(mocks.bulkDelete).toHaveBeenCalledOnce();
    expect(mocks.bulkDelete).toHaveBeenCalledWith(duplicateRef);
    expect(warn).toHaveBeenCalledWith("ADMIN_ECLI_COLLISION", { docId: "other", ecli: "ECLI:IT:CASS:2026:8750PEN" });
    expect(progress).toHaveBeenLastCalledWith(expect.stringContaining("1 documenti con un ECLI già visto"), expect.objectContaining({ ecliCollisions: 1 }));
    warn.mockRestore();
  });

  it("does not treat a repeated ECLI as a duplicate when the number is missing", async () => {
    // Arrange
    mocks.get.mockResolvedValueOnce({
      empty: false,
      size: 2,
      docs: [
        { id: "a", ref: { path: "sentences/a" }, data: () => ({ organo_giudicante: "Corte di Cassazione", ecli: "ECLI:IT:CASS:2026:1CIV" }) },
        { id: "b", ref: { path: "sentences/b" }, data: () => ({ organo_giudicante: "Corte di Cassazione", ecli: "ECLI:IT:CASS:2026:1CIV" }) },
      ],
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { runCleanupDuplicates } = await import("@functions/admin/_helper");

    // Act
    const result = await runCleanupDuplicates(vi.fn());

    // Assert
    expect(result).toEqual({ deletedCount: 0, ecliCollisions: 1 });
    expect(mocks.bulkDelete).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("updates selected source metadata and closes the writer", async () => {
    // Arrange
    const progress = vi.fn();
    const { runUpdateFonte } = await import("@functions/admin/_helper");

    // Act
    const result = await runUpdateFonte({ newFonte: "  Fonte nuova  " }, progress);

    // Assert
    expect(result).toEqual({ updatedSentences: 0, scanned: 0 });
    expect(mocks.bulkClose).toHaveBeenCalledOnce();
    expect(progress).toHaveBeenCalledWith("Aggiornamento Fonte completato.", {
      step: 1, action: "done", totalUpdated: 0,
    });
  });

  it("recalculates URN/ECLI and writes changed sentence metadata", async () => {
    // Arrange
    const ref = { path: "sentences/one" };
    mocks.get.mockResolvedValueOnce({
      empty: false,
      size: 1,
      docs: [{
        ref,
        data: () => ({
          organo_giudicante: "Corte di Cassazione",
          materia: "civile",
          sezione: "Prima",
          tipo_documento: "sentenza",
          data_sentenza: "2024-03-05",
          numero_sentenza: "12",
        }),
      }],
    });
    const { runUpdateFonte } = await import("@functions/admin/_helper");

    // Act
    const result = await runUpdateFonte({ newFonte: "  Fonte nuova  " }, vi.fn());

    // Assert
    expect(result).toEqual({ updatedSentences: 1, scanned: 1 });
    expect(mocks.bulkUpdate).toHaveBeenCalledWith(ref, expect.objectContaining({
      fonte: "Fonte nuova",
      urn: "urn:nir:corte.cassazione;civile;sezione.1:sentenza:2024-03-05;12",
      ecli: "ECLI:IT:CASS:2024:12CIV",
    }));
  });

  it("replaces an ECLI that contradicts court and number, keeps one that differs only in the suffix", async () => {
    // Arrange
    const decreto = {
      organo_giudicante: "Consiglio di Stato",
      sezione: "Sezione V",
      tipo_documento: "decreto",
      data_sentenza: "2026-11-27",
      numero_sentenza: "08750/2026",
    };
    const wrongRef = { path: "sentences/wrong" };
    const cautelareRef = { path: "sentences/cautelare" };
    mocks.get.mockResolvedValueOnce({
      empty: false,
      size: 2,
      docs: [
        { ref: wrongRef, data: () => ({ ...decreto, urn: "urn:nir:consiglio.di.stato:sezione.5:decreto:2026-11-27;08750", ecli: "ECLI:IT:CASS:2026:8750PEN" }) },
        { ref: cautelareRef, data: () => ({ ...decreto, urn: "urn:nir:consiglio.di.stato:sezione.5:decreto:2026-11-27;08750", ecli: "ECLI:IT:CDS:2026:8750DCAU" }) },
      ],
    });
    const { runUpdateFonte } = await import("@functions/admin/_helper");

    // Act
    const result = await runUpdateFonte({}, vi.fn());

    // Assert
    expect(result).toEqual({ updatedSentences: 1, scanned: 2 });
    expect(mocks.bulkUpdate).toHaveBeenCalledOnce();
    expect(mocks.bulkUpdate).toHaveBeenCalledWith(wrongRef, { ecli: "ECLI:IT:CDS:2026:8750DCOL" });
  });

  it("returns zero metadata counts after scanning no documents", async () => {
    // Arrange
    const progress = vi.fn();
    const { runUpdateMetadata } = await import("@functions/admin/_helper");

    // Act
    const result = await runUpdateMetadata(progress);

    // Assert
    expect(result).toEqual({ scanned: 0, newSubcats: 0, newPres: 0, newRel: 0 });
    expect(mocks.refSet).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenCalledWith(expect.stringContaining("Aggiornamento completato."), {
      step: 2, action: "done", totalScanned: 0,
    });
  });

  it("creates taxonomy and magistrate entries from today's sentence metadata", async () => {
    // Arrange
    mocks.get
      .mockResolvedValueOnce({
        empty: false,
        size: 1,
        docs: [{
          data: () => ({ sottocategoria: ["Diritto Civile"], presidente: "Presidente A", relatore: "Relatore B" }),
        }],
      })
      .mockResolvedValue({ empty: true, docs: [] });
    const { runUpdateMetadata } = await import("@functions/admin/_helper");

    // Act
    const result = await runUpdateMetadata(vi.fn());

    // Assert
    expect(result).toEqual({ scanned: 1, newSubcats: 1, newPres: 1, newRel: 1 });
    expect(mocks.batchSet).toHaveBeenCalledWith({ path: "metadata/new" }, { nome: "diritto civile", sentences: 1 });
    expect(mocks.batchCommit).toHaveBeenCalledTimes(3);
  });

  it("converts a calendar day to the Italian midnight-to-midnight window, DST included", async () => {
    // Arrange
    const { romeDayRange } = await import("@functions/admin/_helper");

    // Act / Assert
    expect(romeDayRange("2026-12-16")).toEqual({
      from: new Date("2026-12-15T23:00:00.000Z"),
      to: new Date("2026-12-16T23:00:00.000Z"),
    });
    expect(romeDayRange("2026-07-01")).toEqual({
      from: new Date("2026-06-30T22:00:00.000Z"),
      to: new Date("2026-07-01T22:00:00.000Z"),
    });
    // Ultima domenica di marzo: giornata di 23 ore.
    expect(romeDayRange("2026-03-29")).toEqual({
      from: new Date("2026-03-28T23:00:00.000Z"),
      to: new Date("2026-03-29T22:00:00.000Z"),
    });
    expect(romeDayRange("2026-12-31")?.to).toEqual(new Date("2026-12-31T23:00:00.000Z"));
  });

  it("rejects strings that are not real calendar days", async () => {
    // Arrange
    const { romeDayRange } = await import("@functions/admin/_helper");

    // Act / Assert
    for (const value of ["", "16/12/2026", "2026-02-30", "2026-13-01", "2026-12-16T00:00"]) {
      expect(romeDayRange(value)).toBeNull();
    }
  });

  it("bounds the sentence query to the given day", async () => {
    // Arrange
    const { romeDayRange, runUpdateFonte } = await import("@functions/admin/_helper");
    const range = romeDayRange("2026-12-16")!;

    // Act
    await runUpdateFonte({}, vi.fn(), range);

    // Assert
    const toMillis = (value: { toMillis?: () => number; date?: Date }) =>
      value.toMillis ? value.toMillis() : value.date!.getTime();
    const bounds = mocks.where.mock.calls.map(([field, op, value]) => [field, op, toMillis(value)]);
    expect(bounds).toEqual([
      ["createdAt", ">=", Date.parse("2026-12-15T23:00:00.000Z")],
      ["createdAt", "<", Date.parse("2026-12-16T23:00:00.000Z")],
    ]);
  });

  it("without a day reads from today's midnight with no upper bound", async () => {
    // Arrange
    const { runCleanupDuplicates } = await import("@functions/admin/_helper");

    // Act
    await runCleanupDuplicates(vi.fn());

    // Assert
    expect(mocks.where).toHaveBeenCalledTimes(1);
    expect(mocks.where).toHaveBeenCalledWith("createdAt", ">=", expect.anything());
  });

  it("propagates Firestore query failures instead of reporting a false success", async () => {
    // Arrange
    mocks.get.mockRejectedValueOnce(new Error("Firestore unavailable"));
    const { runCleanupDuplicates } = await import("@functions/admin/_helper");

    // Act / Assert
    await expect(runCleanupDuplicates(vi.fn())).rejects.toThrow("Firestore unavailable");
    expect(mocks.bulkClose).not.toHaveBeenCalled();
  });
});
