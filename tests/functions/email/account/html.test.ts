import { describe, expect, it } from "vitest";
import { generateInactivityNoticeEmail, inactivityNoticeSubject } from "@functions/email/account/html";

describe("email di preavviso per inattività", () => {
  it("indica cosa verrà cancellato, quando e come conservarlo", () => {
    const html = generateInactivityNoticeEmail({ nome: "Ada", chat: 1, analisi: 3, deleteOnLabel: "17 gennaio 2027" });
    expect(html).toContain("1 conversazione e 3 deep analysis");
    expect(html).toContain("<strong>17 gennaio 2027</strong>");
    expect(html).toContain("Basta aprirle su Jurio prima di quella data");
    expect(html).toContain("https://jurio.it/privacy");
    // Comunicazione di servizio: nessun link alle preferenze email.
    expect(html).not.toContain("Preferenze email");
    expect(inactivityNoticeSubject({ deleteOnLabel: "17 gennaio 2027" }))
      .toBe("Alcune conversazioni su Jurio verranno cancellate il 17 gennaio 2027");
  });

  it("elenca solo ciò che c'è ed esegue l'escape del nome", () => {
    const html = generateInactivityNoticeEmail({ nome: "<b>Ada</b>", chat: 0, analisi: 1, deleteOnLabel: "1 marzo 2027" });
    expect(html).toContain("<strong>1 deep analysis</strong>");
    expect(html).not.toContain("0 conversazioni");
    expect(html).toContain("&lt;b&gt;Ada&lt;/b&gt;");
  });
});
