import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { MonthlyUsageReportData } from "../../../../functions/src/email/_interfaces";

const mocks = vi.hoisted(() => {
  const sessionGet = vi.fn();
  const sessionSet = vi.fn().mockResolvedValue(undefined);
  const registerGet = vi.fn();
  const userGet = vi.fn();
  const doc = vi.fn((id: string) => {
    if (id === "uid") return { get: registerGet };
    if (id === "downgrade-uid" || id === "welcome-uid") return { get: userGet };
    return { get: sessionGet, set: sessionSet };
  });
  const collection = vi.fn(() => ({ doc }));
  const txGet = vi.fn(async () => sessionGet());
  const txSet = vi.fn();
  const runTransaction = vi.fn(async (callback: (tx: { get: typeof txGet; set: typeof txSet }) => unknown) =>
    callback({ get: txGet, set: txSet }));
  const db = { collection, runTransaction };
  return {
    sessionGet,
    sessionSet,
    registerGet,
    userGet,
    doc,
    collection,
    txGet,
    txSet,
    runTransaction,
    db,
    getDb: vi.fn(() => db),
    getUser: vi.fn(),
    getUserByEmail: vi.fn(),
    dispatch: vi.fn().mockResolvedValue(undefined),
    fmtRome: vi.fn((timestamp: { toDate(): Date }) => timestamp.toDate().toISOString()),
    purchaseHtml: vi.fn((...args: string[]) => `<purchase>${args.join("|")}</purchase>`),
    downgradeHtml: vi.fn((name: string) => `<downgrade>${name}</downgrade>`),
    reportHtml: vi.fn((data: MonthlyUsageReportData) => `<report>${data.mese}</report>`),
    internalHtml: vi.fn((data: { orderId: string; customerEmail: string }) => `<internal>${data.customerEmail}|${data.orderId}</internal>`),
    renewalHtml: vi.fn((data: { step: string }) => `<renewal>${data.step}</renewal>`),
    renewalSubject: vi.fn((data: { step: string }) => `subject-${data.step}`),
  };
});

vi.mock("../../../../functions/src/_deps", () => ({
  getDb: mocks.getDb,
  getAdminAuth: () => ({ getUser: mocks.getUser, getUserByEmail: mocks.getUserByEmail }),
}));
vi.mock("../../../../functions/src/email/_helper", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../functions/src/email/_helper")>()),
  dispatchMailAndNotification: mocks.dispatch,
  fmtRome: mocks.fmtRome,
}));
vi.mock("../../../../functions/src/email/plans/html", () => ({
  generatePurchaseEmail: mocks.purchaseHtml,
  generateDowngradeEmail: mocks.downgradeHtml,
  generateMonthlyReportEmail: mocks.reportHtml,
  generateInternalPurchaseNotificationEmail: mocks.internalHtml,
  generateRenewalReminderEmail: mocks.renewalHtml,
  renewalReminderSubject: mocks.renewalSubject,
}));

const functionRequire = createRequire(resolve(process.cwd(), "functions/src/email/plans/logic.ts"));
const firestoreModule = functionRequire("firebase-admin/firestore");
let logic: typeof import("../../../../functions/src/email/plans/logic");

describe("plans email logic", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(firestoreModule.FieldValue, "serverTimestamp").mockImplementation(() => "server-timestamp");
    logic = await import("../../../../functions/src/email/plans/logic");
  });

  describe("queuePurchaseEmailOnceStripe", () => {
    const args = {
      requestId: "req-1",
      uid: "uid",
      sessionId: "session-1",
      paidValue: 12.5,
      paidCurrency: "EUR",
    };

    it("non procede quando la sessione non esiste o l'email è già stata accodata", async () => {
      // Arrange
      mocks.sessionGet.mockResolvedValueOnce({ exists: false });
      mocks.sessionGet.mockResolvedValueOnce({ exists: true, data: () => ({ purchaseEmailQueuedAt: "queued" }) });

      // Act
      await logic.queuePurchaseEmailOnceStripe(args);
      await logic.queuePurchaseEmailOnceStripe(args);

      // Assert
      expect(mocks.txSet).not.toHaveBeenCalled();
      expect(mocks.getUser).not.toHaveBeenCalled();
      expect(mocks.dispatch).not.toHaveBeenCalled();
      expect(mocks.sessionSet).not.toHaveBeenCalled();
    });

    it("riporta nella conferma i giorni residui convertiti salvati sulla sessione", async () => {
      // Arrange
      mocks.sessionGet.mockResolvedValue({
        exists: true,
        data: () => ({ purchaseEmailQueuedAt: null, creditedDays: 101, creditedFromPlan: "personale" }),
      });
      mocks.getUser.mockResolvedValue({ email: "buyer@example.com" });
      mocks.registerGet.mockResolvedValue({ exists: true, data: () => ({ planId: "word" }) });

      // Act
      await logic.queuePurchaseEmailOnceStripe(args);

      // Assert
      expect(mocks.purchaseHtml.mock.calls[0][10]).toEqual({ days: 101, fromPlan: "Essential annuale" });
    });

    it("marca la sessione e invia la conferma con dati registrazione e date Timestamp", async () => {
      // Arrange
      const start = firestoreModule.Timestamp.fromDate(new Date("2026-01-01T10:00:00.000Z"));
      const expire = firestoreModule.Timestamp.fromDate(new Date("2027-01-01T10:00:00.000Z"));
      mocks.sessionGet.mockResolvedValue({ exists: true, data: () => ({ purchaseEmailQueuedAt: null }) });
      mocks.getUser.mockResolvedValue({ email: "buyer@example.com" });
      mocks.registerGet.mockResolvedValue({
        exists: true,
        data: () => ({ planId: "premium", start, expire }),
      });

      // Act
      await logic.queuePurchaseEmailOnceStripe(args);

      // Assert
      expect(mocks.txSet).toHaveBeenCalledWith(
        expect.anything(),
        { purchaseEmailQueuedAt: "server-timestamp" },
        { merge: true },
      );
      expect(mocks.getUser).toHaveBeenCalledWith("uid");
      expect(mocks.collection).toHaveBeenCalledWith("register");
      expect(mocks.fmtRome).toHaveBeenNthCalledWith(1, start);
      expect(mocks.fmtRome).toHaveBeenNthCalledWith(2, expire);
      expect(mocks.purchaseHtml).toHaveBeenCalledWith(
        "buyer@example.com", "premium", "12.50 EUR",
        start.toDate().toISOString(), expire.toDate().toISOString(), "session-1",
      );
      expect(mocks.dispatch).toHaveBeenNthCalledWith(1, {
        to: "buyer@example.com",
        subject: "Conferma d'ordine Jurio n. session-1",
        html: `<purchase>buyer@example.com|premium|12.50 EUR|${start.toDate().toISOString()}|${expire.toDate().toISOString()}|session-1</purchase>`,
        notifications: {
          user: "uid",
          title: "Acquisto Confermato",
          message: "Grazie! Il tuo ordine session-1 è andato a buon fine.",
          type: "billing",
          link: "/profilo/piani",
        },
      });
      expect(mocks.internalHtml).toHaveBeenCalledWith({
        customerEmail: "buyer@example.com",
        uid: "uid",
        planId: "premium",
        amountLabel: "12.50 EUR",
        provider: "stripe",
        orderId: "session-1",
        dataAcquisto: start.toDate().toISOString(),
        dataScadenza: expire.toDate().toISOString(),
      });
      expect(mocks.dispatch).toHaveBeenNthCalledWith(2, {
        to: "contatti@jurio.it",
        subject: "Nuovo acquisto Jurio - premium - 12.50 EUR",
        html: "<internal>buyer@example.com|session-1</internal>",
      });
      expect(mocks.dispatch).toHaveBeenCalledTimes(2);
      expect(mocks.sessionSet).toHaveBeenCalledWith({ purchaseEmailSentAt: "server-timestamp" }, { merge: true });
    });

    it("un errore della notifica interna viene registrato senza bloccare il flusso", async () => {
      mocks.sessionGet.mockResolvedValue({ exists: true, data: () => ({}) });
      mocks.getUser.mockResolvedValue({ email: "buyer@example.com" });
      mocks.registerGet.mockResolvedValue({ exists: false, data: () => undefined });
      mocks.dispatch.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("mail error"));
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

      await logic.queuePurchaseEmailOnceStripe(args);

      expect(log).toHaveBeenCalledWith("INTERNAL_PURCHASE_NOTIFICATION_FAILED", { errorType: "Error" });
      expect(mocks.sessionSet).toHaveBeenCalledWith({ purchaseEmailSentAt: "server-timestamp" }, { merge: true });
    });

    it("salta l'email al cliente senza indirizzo ma avvisa comunque contatti@jurio.it", async () => {
      // Arrange
      mocks.sessionGet.mockResolvedValue({ exists: true, data: () => ({}) });
      mocks.getUser.mockResolvedValue({ email: null });
      mocks.registerGet.mockResolvedValue({ exists: false, data: () => undefined });

      // Act
      await logic.queuePurchaseEmailOnceStripe(args);

      // Assert
      expect(mocks.purchaseHtml).not.toHaveBeenCalled();
      expect(mocks.dispatch).toHaveBeenCalledTimes(1);
      expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({ to: "contatti@jurio.it" }));
      expect(mocks.internalHtml).toHaveBeenCalledWith(expect.objectContaining({ customerEmail: "", planId: "" }));
      expect(mocks.sessionSet).toHaveBeenCalledWith({ purchaseEmailSentAt: "server-timestamp" }, { merge: true });
    });

    it("registra gli errori di transazione o invio senza propagare eccezioni", async () => {
      // Arrange
      const error = new Error("transazione non riuscita");
      mocks.runTransaction.mockRejectedValueOnce(error);
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

      // Act
      await logic.queuePurchaseEmailOnceStripe(args);

      // Assert
      expect(log).toHaveBeenCalledWith("STRIPE_PURCHASE_EMAIL_ENQUEUE_FAILED", { errorType: "Error" });
      expect(mocks.sessionSet).not.toHaveBeenCalled();

      // Arrange
      mocks.sessionGet.mockResolvedValue({ exists: true, data: () => ({}) });
      mocks.getUser.mockResolvedValue({ email: "buyer@example.com" });
      mocks.registerGet.mockResolvedValue({ exists: false, data: () => undefined });
      mocks.dispatch.mockRejectedValueOnce(new Error("mail error"));

      // Act
      await logic.queuePurchaseEmailOnceStripe(args);

      // Assert
      expect(log).toHaveBeenCalledTimes(2);
      expect(mocks.sessionSet).not.toHaveBeenCalled();
    });
  });

  describe("enqueueDowngradeEmail", () => {
    it("non invia quando Auth fallisce o l'utente non ha email", async () => {
      // Arrange
      mocks.getUser.mockRejectedValueOnce(new Error("auth error"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

      // Act
      await logic.enqueueDowngradeEmail({ uid: "downgrade-uid" });
      mocks.getUser.mockResolvedValueOnce({ email: null });
      await logic.enqueueDowngradeEmail({ uid: "downgrade-uid" });

      // Assert
      expect(warn).toHaveBeenCalledOnce();
      expect(mocks.userGet).not.toHaveBeenCalled();
      expect(mocks.dispatch).not.toHaveBeenCalled();
    });

    it.each([
      [{ exists: true, data: () => ({ name: "  Ada  " }) }, "Ada"],
      [{ exists: false, data: () => ({ name: "Ignored" }) }, "utente"],
      [{ exists: true, data: () => ({ name: 42 }) }, "utente"],
      [{ exists: true, data: () => ({ name: "  " }) }, "utente"],
    ])("invia avviso con nome ripulito o predefinito", async (profile, expectedName) => {
      // Arrange
      mocks.getUser.mockResolvedValue({ email: "user@example.com" });
      mocks.userGet.mockResolvedValue(profile);

      // Act
      await logic.enqueueDowngradeEmail({ uid: "downgrade-uid" });

      // Assert
      expect(mocks.downgradeHtml).toHaveBeenCalledWith(expectedName, { kind: "plan", planName: undefined });
      expect(mocks.dispatch).toHaveBeenCalledWith({
        to: "user@example.com",
        replyTo: "contatti@jurio.it",
        subject: "Il tuo piano Jurio è scaduto",
        html: `<downgrade>${expectedName}</downgrade>`,
        notifications: {
          user: "downgrade-uid",
          title: "Piano Scaduto",
          message: "Il tuo abbonamento è scaduto. Controlla il tuo piano per continuare a utilizzare le funzionalità avanzate.",
          type: "billing",
          link: "/profilo/piani",
        },
      });
    });

    it("distingue la fine della prova dalla scadenza di un piano pagato", async () => {
      // Arrange
      mocks.getUser.mockResolvedValue({ email: "user@example.com" });
      mocks.userGet.mockResolvedValue({ exists: true, data: () => ({ name: "Ada" }) });

      // Act
      await logic.enqueueDowngradeEmail({ uid: "downgrade-uid", previousPlanId: "prova" });
      await logic.enqueueDowngradeEmail({ uid: "downgrade-uid", previousPlanId: "word" });

      // Assert
      expect(mocks.downgradeHtml).toHaveBeenNthCalledWith(1, "Ada", { kind: "trial" });
      expect(mocks.dispatch).toHaveBeenNthCalledWith(1, expect.objectContaining({
        subject: "La tua prova di Jurio è terminata",
        notifications: expect.objectContaining({ title: "Prova terminata" }),
      }));
      expect(mocks.downgradeHtml).toHaveBeenNthCalledWith(2, "Ada", { kind: "plan", planName: "Legal Integration annuale" });
      expect(mocks.dispatch).toHaveBeenNthCalledWith(2, expect.objectContaining({ subject: "Il tuo piano Jurio è scaduto" }));
    });

    it("propaga gli errori lettura profilo e accodamento", async () => {
      // Arrange
      mocks.getUser.mockResolvedValue({ email: "user@example.com" });
      mocks.userGet.mockRejectedValueOnce(new Error("db error"));

      // Act
      const profileResult = logic.enqueueDowngradeEmail({ uid: "downgrade-uid" });

      // Assert
      await expect(profileResult).rejects.toThrow("db error");

      // Arrange
      mocks.userGet.mockResolvedValueOnce({ exists: false, data: () => undefined });
      mocks.dispatch.mockRejectedValueOnce(new Error("queue error"));

      // Act
      const dispatchResult = logic.enqueueDowngradeEmail({ uid: "downgrade-uid" });

      // Assert
      await expect(dispatchResult).rejects.toThrow("queue error");
    });
  });

  describe("enqueueMonthlyUsageEmail", () => {
    const reportData: MonthlyUsageReportData = {
      mese: "settembre 2026",
      haFattoPrompting: false,
      interazioniCount: 1,
      ricerca: { count: 1, timeSavedMinutes: 10 },
      analisi: { count: 0, timeSavedMinutes: 0 },
      sintesi: { count: 0, timeSavedMinutes: 0 },
      deepAnalysis: { count: 0, timeSavedMinutes: 0 },
      totalTimeSavedMinutes: 10,
    };

    it("ignora email vuota o lista destinatari vuota", async () => {
      // Arrange
      const args = { reportData };

      // Act
      await logic.enqueueMonthlyUsageEmail({ ...args, email: "" });
      await logic.enqueueMonthlyUsageEmail({ ...args, email: [] });

      // Assert
      expect(mocks.getUserByEmail).not.toHaveBeenCalled();
      expect(mocks.reportHtml).not.toHaveBeenCalled();
      expect(mocks.dispatch).not.toHaveBeenCalled();
    });

    it("invia report a più destinatari, notifica gli utenti registrati e ignora gli altri", async () => {
      // Arrange
      mocks.getUserByEmail.mockResolvedValueOnce({ uid: "uid-a" })
        .mockRejectedValueOnce(new Error("unknown"))
        .mockResolvedValueOnce({ uid: "uid-c" });
      const recipients = ["a@example.com", "unknown@example.com", "c@example.com"];

      // Act
      await logic.enqueueMonthlyUsageEmail({ email: recipients, reportData });

      // Assert
      expect(mocks.reportHtml).toHaveBeenCalledWith(reportData);
      expect(mocks.getUserByEmail).toHaveBeenCalledTimes(3);
      expect(mocks.dispatch).toHaveBeenCalledWith({
        to: recipients,
        subject: "Il tuo resoconto mensile Jurio: 10 minuti di lavoro risparmiato",
        html: "<report>settembre 2026</report>",
        notifications: expect.arrayContaining([
          expect.objectContaining({ user: "uid-a", type: "report", link: "/profilo/utilizzi" }),
          expect.objectContaining({ user: "uid-c", type: "report", link: "/profilo/utilizzi" }),
        ]),
      });
      expect(mocks.dispatch.mock.calls[0][0].notifications).toHaveLength(2);
    });

    it("usa ore, giorni e settimane nel subject quando il tempo supera le soglie", async () => {
      // Arrange
      const extendedReport = { ...reportData, totalTimeSavedMinutes: 2880 };
      mocks.getUserByEmail.mockResolvedValue({ uid: "uid-a" });

      // Act
      await logic.enqueueMonthlyUsageEmail({ email: "a@example.com", reportData: extendedReport });

      // Assert
      expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({
        subject: "Il tuo resoconto mensile Jurio: 2 giorni di lavoro risparmiato",
      }));
    });

    it("usa l'oggetto senza risparmio quando il totale è zero e omette notifiche se non registrati", async () => {
      // Arrange
      const zeroReport = { ...reportData, totalTimeSavedMinutes: 0 };
      mocks.getUserByEmail.mockRejectedValue(new Error("unknown"));

      // Act
      await logic.enqueueMonthlyUsageEmail({ email: "unknown@example.com", reportData: zeroReport });

      // Assert
      expect(mocks.dispatch).toHaveBeenCalledWith({
        to: ["unknown@example.com"],
        subject: "Il tuo resoconto mensile Jurio",
        html: "<report>settembre 2026</report>",
        notifications: undefined,
      });
    });

    it("propaga gli errori del servizio di accodamento", async () => {
      // Arrange
      mocks.getUserByEmail.mockResolvedValue({ uid: "uid-report" });
      mocks.dispatch.mockRejectedValueOnce(new Error("queue error"));

      // Act
      const result = logic.enqueueMonthlyUsageEmail({ email: "report@example.com", reportData });

      // Assert
      await expect(result).rejects.toThrow("queue error");
    });
  });
  describe("enqueueRenewalReminderEmail", () => {
    const expireMs = Date.UTC(2026, 11, 24, 12);
    const nowMs = Date.UTC(2026, 11, 21, 10);

    it("non invia senza email in Auth", async () => {
      // Arrange
      mocks.getUser.mockResolvedValueOnce({ email: null });

      // Act
      const sent = await logic.enqueueRenewalReminderEmail(
        { uid: "downgrade-uid", step: "before_3", planId: "personale", expireMs, mcpCalls30d: 0 }, nowMs);

      // Assert
      expect(sent).toBe(false);
      expect(mocks.dispatch).not.toHaveBeenCalled();
    });

    it("compone il promemoria con nome del piano, data, giorni residui e uso MCP", async () => {
      // Arrange
      mocks.getUser.mockResolvedValue({ email: "user@example.com" });
      mocks.userGet.mockResolvedValue({ exists: true, data: () => ({ name: "Ada" }) });

      // Act
      const sent = await logic.enqueueRenewalReminderEmail(
        { uid: "downgrade-uid", step: "before_3", planId: "personale", expireMs, mcpCalls30d: 42 }, nowMs);

      // Assert
      expect(sent).toBe(true);
      expect(mocks.renewalHtml).toHaveBeenCalledWith({
        nome: "Ada",
        step: "before_3",
        planName: "Essential annuale",
        expireLabel: "24 dicembre 2026",
        daysLeft: 4,
        mcpCalls30d: 42,
      });
      expect(mocks.dispatch).toHaveBeenCalledWith({
        to: "user@example.com",
        replyTo: "contatti@jurio.it",
        subject: "subject-before_3",
        html: "<renewal>before_3</renewal>",
        notifications: {
          user: "downgrade-uid",
          title: "Rinnovo del piano",
          message: "Il tuo piano Essential annuale scade il 24 dicembre 2026. Rinnovando ora i giorni residui non vanno persi.",
          type: "billing",
          link: "/profilo/piani",
        },
      });
    });

    it("usa una notifica di accesso sospeso per il promemoria dopo la scadenza", async () => {
      // Arrange
      mocks.getUser.mockResolvedValue({ email: "user@example.com" });
      mocks.userGet.mockResolvedValue({ exists: false, data: () => undefined });

      // Act
      await logic.enqueueRenewalReminderEmail(
        { uid: "downgrade-uid", step: "after_7", planId: "business_m", expireMs, mcpCalls30d: 0 }, expireMs + 7 * 86_400_000);

      // Assert
      expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({
        notifications: expect.objectContaining({
          title: "Accesso sospeso",
          message: "Il tuo piano Business mensile è scaduto il 24 dicembre 2026. Puoi riattivarlo quando vuoi.",
        }),
      }));
    });
  });
});
