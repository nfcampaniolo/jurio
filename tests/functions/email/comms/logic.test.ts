import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  getUserByEmail: vi.fn(),
  userGet: vi.fn(),
  dispatch: vi.fn().mockResolvedValue(undefined),
  welcomeHtml: vi.fn((name: string) => `<welcome>${name}</welcome>`),
  requestHtml: vi.fn((id: string) => `<request>${id}</request>`),
  notificationHtml: vi.fn((name: string, email: string, id: string, subject: string, message: string) =>
    `<notification>${name}|${email}|${id}|${subject}|${message}</notification>`),
  claim: vi.fn(),
  db: { collection: vi.fn(() => ({ doc: vi.fn(() => ({ get: mocks.userGet })) })) },
}));

vi.mock("../../../../functions/src/_deps", () => ({
  getAdminAuth: () => ({ getUser: mocks.getUser }),
  getDb: () => mocks.db,
}));
vi.mock("../../../../functions/src/email/_helper", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../functions/src/email/_helper")>()),
  dispatchMailAndNotification: mocks.dispatch,
}));
vi.mock("../../../../functions/src/email/comms/html", () => ({
  generateWelcomeEmail: mocks.welcomeHtml,
  generateRequestEmail: mocks.requestHtml,
  generateContactNotificationEmail: mocks.notificationHtml,
}));
vi.mock("../../../../functions/src/email/comms/contactLimits", () => ({ claimContactEmails: mocks.claim }));


import {
  enqueueContactEmail,
  enqueueWelcomeEmail,
} from "../../../../functions/src/email/comms/logic";

describe("comms email logic", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.claim.mockResolvedValue({ notification: true, confirmation: true });
  });

  describe.each([
    ["enqueueWelcomeEmail", enqueueWelcomeEmail, "Benvenuto in Jurio: la tua prova di 7 giorni è attiva", "account", "Benvenuto su Jurio!", "La tua prova di 7 giorni è attiva. Collega Jurio al tuo assistente AI per cercare la giurisprudenza direttamente in chat.", mocks.welcomeHtml],
  ])("%s", (_name, enqueue, subject, type, title, message, htmlGenerator) => {
    it("usa il nome ripulito e invia email e notifica", async () => {
      // Arrange
      mocks.getUser.mockResolvedValue({ email: "user@example.com" });
      mocks.userGet.mockResolvedValue({ exists: true, data: () => ({ name: "  Ada Lovelace  " }) });

      // Act
      await enqueue({ uid: "uid-1" });

      // Assert
      expect(mocks.db.collection).toHaveBeenCalledWith("users");
      expect(mocks.getUser).toHaveBeenCalledWith("uid-1");
      expect(htmlGenerator).toHaveBeenCalledWith("Ada Lovelace");
      expect(mocks.dispatch).toHaveBeenCalledWith({
        to: "user@example.com",
        replyTo: "contatti@jurio.it",
        subject,
        html: "<welcome>Ada Lovelace</welcome>",
        notifications: {
          user: "uid-1",
          title,
          message,
          type,
          link: "/profilo",
        },
      });
    });

    it.each([
      [{ exists: false, data: () => ({ name: "unused" }) }, "utente"],
      [{ exists: true, data: () => ({ name: 7 }) }, "utente"],
      [{ exists: true, data: () => ({ name: "   " }) }, "utente"],
    ])("usa il nome di fallback per dati profilo non validi", async (profile, expectedName) => {
      // Arrange
      mocks.getUser.mockResolvedValue({ email: "user@example.com" });
      mocks.userGet.mockResolvedValue(profile);

      // Act
      await enqueue({ uid: "uid-2" });

      // Assert
      expect(htmlGenerator).toHaveBeenCalledWith(expectedName);
    });

    it("non invia se il recupero Auth fallisce o non c'è un indirizzo email", async () => {
      // Arrange
      mocks.getUser.mockRejectedValueOnce(new Error("auth error"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

      // Act
      await enqueue({ uid: "missing" });
      mocks.getUser.mockResolvedValueOnce({ email: null });
      await enqueue({ uid: "no-email" });

      // Assert
      expect(warn).toHaveBeenCalledOnce();
      expect(mocks.userGet).not.toHaveBeenCalled();
      expect(mocks.dispatch).not.toHaveBeenCalled();
    });
  });

  const AUTO_ID = "AbCdEfGhIj0123456789";
  const contact = {
    nome: "Ada",
    id: AUTO_ID,
    subject: "Problema\naccesso",
    message: "Non riesco ad accedere",
    email: "ada@example.com",
  };

  it("manda il contenuto solo a contatti@ e a chi scrive una conferma generica", async () => {
    const result = await enqueueContactEmail(contact);

    expect(mocks.claim).toHaveBeenCalledWith("ada@example.com");
    expect(mocks.dispatch).toHaveBeenCalledWith({
      to: "contatti@jurio.it",
      replyTo: "ada@example.com",
      subject: `Nuova richiesta #${AUTO_ID}: Problema accesso`,
      html: `<notification>Ada|ada@example.com|${AUTO_ID}|Problema\naccesso|Non riesco ad accedere</notification>`,
    });
    expect(mocks.dispatch).toHaveBeenCalledWith({
      to: "ada@example.com",
      subject: `Richiesta di assistenza ricevuta – ticket #${AUTO_ID}`,
      html: `<request>${AUTO_ID}</request>`,
    });
    expect(mocks.dispatch).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ notification: true, confirmation: true });
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("oltre i limiti non manda la conferma e lo registra", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.claim.mockResolvedValueOnce({ notification: true, confirmation: false });
    const result = await enqueueContactEmail(contact);

    expect(mocks.dispatch).toHaveBeenCalledTimes(1);
    expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({ to: "contatti@jurio.it" }));
    expect(result).toEqual({ notification: true, confirmation: false });
    expect(warn).toHaveBeenCalledWith("CONTACT_EMAIL_LIMITED", expect.anything());
    warn.mockRestore();
  });

  it("oltre il tetto giornaliero non manda nulla: il messaggio resta in contacts", async () => {
    mocks.claim.mockResolvedValueOnce({ notification: false, confirmation: false });
    await enqueueContactEmail(contact);
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it("non manda la conferma se l'ID non è quello automatico di Firestore", async () => {
    const result = await enqueueContactEmail({ ...contact, id: "www-sito-falso-it" });

    expect(mocks.dispatch).toHaveBeenCalledTimes(1);
    expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({ to: "contatti@jurio.it" }));
    expect(result.confirmation).toBe(false);
  });

  it("propaga errori di lettura profilo e di accodamento email", async () => {
    // Arrange
    mocks.getUser.mockResolvedValue({ email: "user@example.com" });
    mocks.userGet.mockRejectedValueOnce(new Error("db error"));

    // Act
    const profileResult = enqueueWelcomeEmail({ uid: "uid-3" });

    // Assert
    await expect(profileResult).rejects.toThrow("db error");
    expect(mocks.dispatch).not.toHaveBeenCalled();

    // Arrange
    mocks.userGet.mockResolvedValueOnce({ exists: false, data: () => null });
    mocks.dispatch.mockRejectedValueOnce(new Error("queue error"));

    // Act
    const dispatchResult = enqueueWelcomeEmail({ uid: "uid-4" });

    // Assert
    await expect(dispatchResult).rejects.toThrow("queue error");
  });

  it("propaga gli errori del servizio di accodamento delle richieste di contatto", async () => {
    // Arrange
    mocks.dispatch.mockRejectedValueOnce(new Error("queue error"));

    // Act
    const result = enqueueContactEmail(contact);

    // Assert
    await expect(result).rejects.toThrow("queue error");
  });
});
