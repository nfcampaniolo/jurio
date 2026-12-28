import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Timestamp } from "firebase-admin/firestore";

const mocks = vi.hoisted(() => {
  const batchSet = vi.fn();
  const batchCommit = vi.fn().mockResolvedValue(undefined);
  const mailDoc = vi.fn(() => ({ id: "mail-id" }));
  const notificationDoc = vi.fn(() => ({ id: "notification-id" }));
  const collection = vi.fn((name: string) => ({
    doc: name === "mail" ? mailDoc : notificationDoc,
  }));
  const batch = vi.fn(() => ({ set: batchSet, commit: batchCommit }));
  const db = { batch, collection };
  return {
    batchSet,
    batchCommit,
    mailDoc,
    notificationDoc,
    collection,
    batch,
    db,
    getDb: vi.fn(() => db),
  };
});

vi.mock("../../../functions/src/_deps", () => ({ getDb: mocks.getDb }));

const functionRequire = createRequire(resolve(process.cwd(), "functions/src/email/_helper.ts"));
const firestoreModule = functionRequire("firebase-admin/firestore");
let helper: typeof import("../../../functions/src/email/_helper");
let serverTimestampSpy: ReturnType<typeof vi.spyOn>;

describe("email helper", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    serverTimestampSpy = vi.spyOn(firestoreModule.FieldValue, "serverTimestamp").mockImplementation(() => "server-timestamp");
    helper = await import("../../../functions/src/email/_helper");
  });

  describe("dispatchMailAndNotification", () => {
    it("accoda l'email con i soli destinatari forniti e commit del batch", async () => {
      // Arrange
      const args = { to: "utente@example.com", subject: "Oggetto", html: "<p>Test</p>" };

      // Act
      await helper.dispatchMailAndNotification(args);

      // Assert
      expect(mocks.batch).toHaveBeenCalledOnce();
      expect(mocks.collection).toHaveBeenCalledWith("mail");
      expect(mocks.mailDoc).toHaveBeenCalledOnce();
      expect(mocks.batchSet).toHaveBeenCalledWith(
        { id: "mail-id" },
        { message: { subject: "Oggetto", html: "<p>Test</p>", text: "Test" }, from: "Jurio Support <info@jurio.it>", expireAt: expect.anything(), to: "utente@example.com" },
      );
      expect(mocks.batchCommit).toHaveBeenCalledOnce();
      expect(serverTimestampSpy).not.toHaveBeenCalled();
    });

    it("fa scadere il documento mail dopo 30 giorni", async () => {
      // Arrange
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-10T10:00:00Z"));

      // Act
      await helper.dispatchMailAndNotification({ to: "utente@example.com", subject: "Oggetto", html: "<p>x</p>" });

      // Assert
      const mailData = mocks.batchSet.mock.calls[0][1] as { expireAt: Timestamp };
      expect(helper.MAIL_RETENTION_DAYS).toBe(30);
      expect(mailData.expireAt.toDate().toISOString()).toBe("2027-01-09T10:00:00.000Z");
      vi.useRealTimers();
    });

    it("usa il testo esplicito e il reply-to quando forniti", async () => {
      // Act
      await helper.dispatchMailAndNotification({
        to: "utente@example.com",
        replyTo: "contatti@jurio.it",
        subject: "Oggetto",
        html: "<p>Html</p>",
        text: "Testo scritto a mano",
      });

      // Assert
      expect(mocks.batchSet).toHaveBeenCalledWith({ id: "mail-id" }, {
        message: { subject: "Oggetto", html: "<p>Html</p>", text: "Testo scritto a mano" },
        from: "Jurio Support <info@jurio.it>", expireAt: expect.anything(),
        replyTo: "contatti@jurio.it",
        to: "utente@example.com",
      });
    });

    it("passa gli header aggiuntivi all'estensione solo se ce ne sono", async () => {
      // Act
      await helper.dispatchMailAndNotification({
        to: "utente@example.com",
        headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
        subject: "Con header",
        html: "<p>Html</p>",
      });
      await helper.dispatchMailAndNotification({ to: "utente@example.com", headers: {}, subject: "Senza header", html: "<p>Html</p>" });

      // Assert
      expect(mocks.batchSet.mock.calls[0][1]).toMatchObject({ headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } });
      expect(mocks.batchSet.mock.calls[1][1]).not.toHaveProperty("headers");
    });

    it("non aggiunge il testo quando l'HTML è vuoto", async () => {
      // Act
      await helper.dispatchMailAndNotification({ to: "utente@example.com", subject: "Solo notifica", html: "" });

      // Assert
      expect(mocks.batchSet).toHaveBeenCalledWith({ id: "mail-id" }, {
        message: { subject: "Solo notifica", html: "" },
        from: "Jurio Support <info@jurio.it>", expireAt: expect.anything(),
        to: "utente@example.com",
      });
    });

    it("inserisce from, to, cc e bcc personalizzati insieme a una singola notifica", async () => {
      // Arrange
      const args = {
        to: ["a@example.com", "b@example.com"],
        cc: "c@example.com",
        bcc: "d@example.com",
        from: "Support <support@example.com>",
        subject: "Aggiornamento",
        html: "<p>Corpo</p>",
        notifications: { user: "user-1", title: "Titolo", message: "Testo" },
      };

      // Act
      await helper.dispatchMailAndNotification(args);

      // Assert
      expect(mocks.batchSet).toHaveBeenNthCalledWith(1, { id: "mail-id" }, {
        message: { subject: "Aggiornamento", html: "<p>Corpo</p>", text: "Corpo" },
        from: "Support <support@example.com>",
        expireAt: expect.anything(),
        to: ["a@example.com", "b@example.com"],
        cc: "c@example.com",
        bcc: "d@example.com",
      });
      expect(mocks.collection).toHaveBeenCalledWith("notification");
      expect(mocks.batchSet).toHaveBeenNthCalledWith(2, { id: "notification-id" }, {
        user: "user-1",
        title: "Titolo",
        message: "Testo",
        type: "system",
        link: "",
        isRead: false,
        createdAt: "server-timestamp",
      });
      expect(serverTimestampSpy).toHaveBeenCalledOnce();
      expect(mocks.batchCommit).toHaveBeenCalledOnce();
    });

    it("accoda più notifiche rispettando i valori espliciti e propagando gli errori di commit", async () => {
      // Arrange
      mocks.batchCommit.mockRejectedValueOnce(new Error("commit fallito"));
      const args = {
        subject: "Report",
        html: "<p>Report</p>",
        notifications: [
          { user: "one", title: "Uno", message: "Messaggio", type: "report" as const, link: "/report" },
          { user: "two", title: "Due", message: "Altro", type: "team" as const, link: "/team" },
        ],
      };

      // Act
      const result = helper.dispatchMailAndNotification(args);

      // Assert
      await expect(result).rejects.toThrow("commit fallito");
      expect(mocks.batchSet).toHaveBeenCalledTimes(3);
      expect(mocks.batchSet).toHaveBeenNthCalledWith(2, { id: "notification-id" }, expect.objectContaining({
        user: "one", type: "report", link: "/report", isRead: false,
      }));
      expect(mocks.batchSet).toHaveBeenNthCalledWith(3, { id: "notification-id" }, expect.objectContaining({
        user: "two", type: "team", link: "/team", isRead: false,
      }));
    });
  });

  describe("calculateReportData", () => {
    it("calcola tutti i conteggi e i minuti salvati", () => {
      // Arrange
      const rawUsage = {
        prompting: 1,
        legal_agent: 4,
        review_agent: 2,
        reasoning: 3,
        speech_to_text: 1,
        research_agent: 2,
        research: 3,
        drafting_agent: 4,
        deep_analysis: 2,
      };

      // Act
      const result = helper.calculateReportData(rawUsage, "settembre 2026");

      // Assert
      expect(result).toEqual({
        mese: "settembre 2026",
        haFattoPrompting: true,
        interazioniCount: 4,
        ricerca: { count: 5, timeSavedMinutes: 35 },
        analisi: { count: 6, timeSavedMinutes: 60 },
        sintesi: { count: 4, timeSavedMinutes: 60 },
        deepAnalysis: { count: 2, timeSavedMinutes: 90 },
        mcp: { count: 0, timeSavedMinutes: 0 },
        word: { count: 0, timeSavedMinutes: 0 },
        totalTimeSavedMinutes: 245,
      });
    });

    it("separa MCP e Word dai contatori di ricerca e revisione senza contarli due volte", () => {
      // Arrange: 30 "research" = 25 chiamate MCP + 5 ricerche sul sito; 4 research_agent = 3 da Word + 1 dal sito.
      // Delle 25 chiamate MCP che consumano "research" solo 20 sono ricerche riuscite.
      const rawUsage = { research: 30, research_agent: 4, review_agent: 2 };

      // Act
      const result = helper.calculateReportData(rawUsage, "novembre 2026", {
        mcp: { searches: 20, researchCalls: 25, calls: 31 },
        wordActions: { research: 3, review: 2, redraft: 1, ask: 4, case_law: 1, documents: 9 },
      });

      // Assert
      expect(result.ricerca).toEqual({ count: 6, timeSavedMinutes: 42 });
      expect(result.analisi).toEqual({ count: 0, timeSavedMinutes: 0 });
      expect(result.mcp).toEqual({ count: 20, timeSavedMinutes: 140 });
      // 3×7 + 2×10 + 1×15 + 4×3 + 1×7 = 75; le azioni senza AI (documents) non contano
      expect(result.word).toEqual({ count: 11, timeSavedMinutes: 75 });
      expect(result.totalTimeSavedMinutes).toBe(42 + 140 + 75);
    });

    it("non scende mai sotto zero se i contatori dei canali superano quelli dei limiti", () => {
      const result = helper.calculateReportData({ research: 2 }, "novembre 2026", {
        mcp: { searches: 5, researchCalls: 5, calls: 5 }, wordActions: { review: 3 },
      });

      expect(result.ricerca.count).toBe(0);
      expect(result.analisi.count).toBe(0);
      expect(result.mcp?.count).toBe(5);
    });

    it("usa valori zero per gli utilizzi assenti e ignora valori non positivi", () => {
      // Arrange
      const rawUsage = { prompting: 0, legal_agent: 0, research: -1 };

      // Act
      const result = helper.calculateReportData(rawUsage, "ottobre 2026");

      // Assert
      expect(result).toEqual({
        mese: "ottobre 2026",
        haFattoPrompting: false,
        interazioniCount: 0,
        ricerca: { count: 0, timeSavedMinutes: 0 },
        analisi: { count: 0, timeSavedMinutes: 0 },
        sintesi: { count: 0, timeSavedMinutes: 0 },
        deepAnalysis: { count: 0, timeSavedMinutes: 0 },
        mcp: { count: 0, timeSavedMinutes: 0 },
        word: { count: 0, timeSavedMinutes: 0 },
        totalTimeSavedMinutes: 0,
      });
    });
  });

  it("formatta il Timestamp usando il locale italiano e il fuso orario di Roma", () => {
    // Arrange
    const date = new Date("2026-10-19T08:00:00.000Z");
    const timestamp = { toDate: vi.fn(() => date) } as unknown as Timestamp;

    // Act
    const result = helper.fmtRome(timestamp);

    // Assert
    expect(timestamp.toDate).toHaveBeenCalledOnce();
    expect(result).toBe(date.toLocaleString("it-IT", {
      timeZone: "Europe/Rome",
      year: "numeric",
      month: "long",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }));
  });
});
