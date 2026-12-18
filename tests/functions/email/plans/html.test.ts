import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MonthlyUsageReportData } from "../../../../functions/src/email/_interfaces";
import {
  generateDowngradeEmail,
  generateInternalPurchaseNotificationEmail,
  generateMonthlyReportEmail,
  generatePurchaseEmail,
  TERMS_VERSION,
  generateRenewalReminderEmail,
  renewalReminderSubject,
} from "../../../../functions/src/email/plans/html";
import { daysUntil, formatRomeDate, formatTimeSaved } from "../../../../functions/src/email/plans/time";

describe("plans email HTML", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("genera l'avviso di scadenza del piano con nome, piano e link tracciato alla pagina piani", () => {
    // Arrange
    const name = "Ada";

    // Act
    const result = generateDowngradeEmail(name, { kind: "plan", planName: "Essential <annuale>" });

    // Assert
    expect(result).toContain("<title>Piano scaduto | Jurio</title>");
    expect(result).toContain(`Ciao ${name},`);
    expect(result).toContain("<strong>Essential &lt;annuale&gt;</strong>");
    expect(result).toContain("non si rinnovano automaticamente");
    expect(result).toContain("https://jurio.it/profilo/piani?utm_source=email&amp;utm_medium=lifecycle&amp;utm_campaign=plan_expired");
    expect(result).not.toContain("piano gratuito");
  });

  it("usa il testo di scadenza generico quando non riceve opzioni o il nome del piano", () => {
    // Act
    const result = generateDowngradeEmail("Ada");

    // Assert
    expect(result).toContain("il tuo piano è giunto a scadenza");
  });

  it("genera l'email di fine prova centrata sul connettore MCP", () => {
    // Act
    const result = generateDowngradeEmail("Ada", { kind: "trial" });

    // Assert
    expect(result).toContain("<title>Prova terminata | Jurio</title>");
    expect(result).toContain("La tua prova di Jurio è terminata");
    expect(result).toContain("Claude, ChatGPT e Mistral Vibe");
    expect(result).toContain("utm_campaign=trial_ended");
    expect(result).toContain("Rispondi direttamente a questa email");
  });

  describe("promemoria di rinnovo", () => {
    const base = {
      nome: "Ada <b>",
      planName: "Business annuale",
      expireLabel: "24 dicembre 2026",
      daysLeft: 14,
      mcpCalls30d: 0,
    };

    it.each([
      [{ step: "before_14", daysLeft: 14 }, "Il tuo piano Jurio scade il 24 dicembre 2026"],
      [{ step: "before_3", daysLeft: 3 }, "Il tuo piano Jurio scade tra 3 giorni"],
      [{ step: "before_3", daysLeft: 1 }, "Il tuo piano Jurio scade domani"],
      [{ step: "after_7", daysLeft: 0 }, "Il tuo accesso a Jurio è sospeso: puoi riattivarlo quando vuoi"],
    ] as const)("sceglie l'oggetto per %o", (input, expected) => {
      // Act / Assert
      expect(renewalReminderSubject({ ...input, expireLabel: base.expireLabel })).toBe(expected);
    });

    it("prima della scadenza spiega che i giorni residui non vanno persi e traccia lo step", () => {
      // Act
      const result = generateRenewalReminderEmail({ ...base, step: "before_14" });

      // Assert
      expect(result).toContain("Ciao Ada &lt;b&gt;,");
      expect(result).toContain("Il tuo piano scade tra 14 giorni");
      expect(result).toContain("<strong>Business annuale</strong>");
      expect(result).toContain("il nuovo periodo si aggiunge alla scadenza attuale");
      expect(result).toContain("utm_campaign=renew_before_14");
      expect(result).toContain("Preferenze email");
      expect(result).not.toContain("negli ultimi 30 giorni");
    });

    it("mostra l'uso MCP quando presente e il titolo per l'ultimo giorno", () => {
      // Act
      const result = generateRenewalReminderEmail({ ...base, step: "before_3", daysLeft: 1, mcpCalls30d: 37 });

      // Assert
      expect(result).toContain("Il tuo piano scade domani");
      expect(result).toContain(">37</div>");
      expect(result).toContain("richieste a Jurio dal tuo assistente AI negli ultimi 30 giorni");
      expect(result).toContain("utm_campaign=renew_before_3");
    });

    it("dopo la scadenza invita a riattivare e chiede un riscontro", () => {
      // Act
      const result = generateRenewalReminderEmail({ ...base, step: "after_7", daysLeft: 0, mcpCalls30d: 5 });

      // Assert
      expect(result).toContain("<title>Accesso sospeso | Jurio</title>");
      expect(result).toContain("è scaduto il <strong>24 dicembre 2026</strong>");
      expect(result).toContain("dicci cosa è mancato");
      expect(result).toContain("È l'ultimo promemoria su questo piano.");
      expect(result).toContain("utm_campaign=renew_after_7");
      expect(result).toContain(">5</div>");
    });
  });

  it("include i dettagli essenziali dell'acquisto senza righe opzionali", () => {
    // Arrange
    const args = ["Ada", "Premium", "19.99 EUR", "19 ottobre 2026", "19 ottobre 2027", "ORDER-42"] as const;

    // Act
    const result = generatePurchaseEmail(...args);

    // Assert
    expect(result).toContain("<title>Acquisto completato | Jurio</title>");
    expect(result).toContain("Ada");
    expect(result).toContain("Premium");
    expect(result).toContain("19.99 EUR");
    expect(result).toContain("ORDER-42");
    expect(result).not.toContain("ID transazione");
    expect(result).not.toContain("Metodo di pagamento");
    expect(result).not.toContain("Apri ricevuta");
    expect(result).not.toContain("Apri fattura");
  });

  it("richiama i Termini con la versione e spiega come recedere, con il modulo", () => {
    const result = generatePurchaseEmail("Ada", "Premium", "19.99 EUR", "19 ottobre 2026", "19 ottobre 2027", "ORDER-44");

    expect(result).toContain('href="https://jurio.it/termini"');
    expect(result).toContain(`(versione ${TERMS_VERSION})`);
    expect(result).toContain("entro 14 giorni dalla data di acquisto");
    expect(result).toContain('href="https://jurio.it/termini#modulo-recesso"');
    expect(result).toContain('href="https://jurio.it/termini#recesso"');
    expect(result).toContain('href="mailto:contatti@jurio.it"');
  });

  it("inserisce tutte le righe opzionali di acquisto quando sono presenti", () => {
    // Arrange
    const args = [
      "Ada", "Premium", "19.99 EUR", "19 ottobre 2026", "19 ottobre 2027", "ORDER-43",
      "TX-9", "PayPal", "https://example.com/receipt", "https://example.com/invoice",
    ] as const;

    // Act
    const result = generatePurchaseEmail(...args);

    // Assert
    expect(result).toMatch(/ID transazione<\/td>\s*<td[^>]*>TX-9<\/td>/);
    expect(result).toMatch(/Metodo di pagamento<\/td>\s*<td[^>]*>PayPal<\/td>/);
    expect(result).toMatch(/<a href="https:\/\/example.com\/receipt"[^>]*>Apri ricevuta<\/a>/);
    expect(result).toMatch(/<a href="https:\/\/example.com\/invoice"[^>]*>Apri fattura<\/a>/);
  });

  it("mostra le sole attività usate e il blocco prompting quando è attivo", () => {
    // Arrange
    const data: MonthlyUsageReportData = {
      mese: "settembre 2026",
      haFattoPrompting: true,
      interazioniCount: 2,
      ricerca: { count: 3, timeSavedMinutes: 21 },
      analisi: { count: 0, timeSavedMinutes: 0 },
      sintesi: { count: 1, timeSavedMinutes: 15 },
      deepAnalysis: { count: 1, timeSavedMinutes: 45 },
      totalTimeSavedMinutes: 81,
    };

    // Act
    const result = generateMonthlyReportEmail(data);

    // Assert
    expect(result).toContain("settembre 2026");
    expect(result).toContain("1,4 ore");
    expect(result).toContain("Ricerca giurisprudenziale");
    expect(result).toContain("Ricerca giurisprudenziale approfondita");
    expect(result).toContain("Sintesi e redazione");
    expect(result).toContain("https://jurio.it/profilo/utilizzi");
    expect(result).toContain("prompting libero");
    expect(result).not.toContain("Analisi documentale");
  });

  it("omette attività non usate e il blocco prompting quando i conteggi sono zero", () => {
    // Arrange
    const data: MonthlyUsageReportData = {
      mese: "ottobre 2026",
      haFattoPrompting: false,
      interazioniCount: 0,
      ricerca: { count: 0, timeSavedMinutes: 0 },
      analisi: { count: 0, timeSavedMinutes: 0 },
      sintesi: { count: 0, timeSavedMinutes: 0 },
      deepAnalysis: { count: 0, timeSavedMinutes: 0 },
      totalTimeSavedMinutes: 0,
    };

    // Act
    const result = generateMonthlyReportEmail(data);

    // Assert
    expect(result).toContain("ottobre 2026");
    expect(result).toContain("0 minuti");
    expect(result).not.toContain("Ricerca giurisprudenziale");
    expect(result).not.toContain("Analisi documentale");
    expect(result).not.toContain("Sintesi e redazione");
    expect(result).not.toContain("Dettaglio delle attività");
    expect(result).not.toContain("prompting libero");
  });

  it("formatta il tempo risparmiato in base alla soglia", () => {
    expect(formatTimeSaved(45)).toBe("45 minuti");
    expect(formatTimeSaved(120)).toBe("2 ore");
    expect(formatTimeSaved(2880)).toBe("2 giorni");
    expect(formatTimeSaved(20160)).toBe("2 settimane");
  });

  it("genera la notifica interna di acquisto con i dettagli e l'escape dei valori", () => {
    const result = generateInternalPurchaseNotificationEmail({
      customerEmail: "buyer@example.com",
      uid: "uid-1",
      planId: "<b>business</b>",
      amountLabel: "49.00 EUR",
      provider: "stripe",
      orderId: "cs_test_1",
      dataAcquisto: "",
      dataScadenza: "1 gennaio 2027",
    });

    expect(result).toContain("<title>Nuovo acquisto | Jurio</title>");
    expect(result).toContain("buyer@example.com");
    expect(result).toContain("49.00 EUR");
    expect(result).toContain("cs_test_1");
    expect(result).toContain("&lt;b&gt;business&lt;/b&gt;");
    expect(result).not.toContain("<b>business</b>");
    expect(result).toContain("Non disponibile");
  });

  it("formatta le date in italiano nel fuso di Roma e conta i giorni residui per eccesso", () => {
    // Arrange: 23:30 UTC del 31 dicembre è già il 1° gennaio a Roma
    const capodanno = Date.UTC(2026, 11, 31, 23, 30);

    // Act / Assert
    expect(formatRomeDate(capodanno)).toBe("1 gennaio 2027");
    expect(daysUntil(capodanno, capodanno - 2.1 * 86_400_000)).toBe(3);
    expect(daysUntil(capodanno, capodanno + 1000)).toBe(0);
  });
  describe("resoconto mensile per canale", () => {
    const base = {
      mese: "Novembre 2026",
      haFattoPrompting: false,
      interazioniCount: 0,
      ricerca: { count: 3, timeSavedMinutes: 21 },
      analisi: { count: 0, timeSavedMinutes: 0 },
      sintesi: { count: 0, timeSavedMinutes: 0 },
      deepAnalysis: { count: 0, timeSavedMinutes: 0 },
      totalTimeSavedMinutes: 21,
    };

    it("mette in cima MCP e Word e distingue la ricerca sul sito", () => {
      // Act
      const html = generateMonthlyReportEmail({
        ...base,
        mcp: { count: 25, timeSavedMinutes: 175 },
        word: { count: 1, timeSavedMinutes: 15 },
        totalTimeSavedMinutes: 211,
      });

      // Assert
      expect(html).toContain("Dal tuo assistente AI (MCP)");
      expect(html).toContain("<strong>25</strong> richieste a Jurio da Claude, ChatGPT o Mistral Vibe");
      expect(html).toContain("<strong>1</strong> operazione AI tra redazione");
      expect(html).toContain("Ricerca giurisprudenziale sul sito");
      expect(html.indexOf("Dal tuo assistente AI")).toBeLessThan(html.indexOf("In Microsoft Word"));
      expect(html.indexOf("In Microsoft Word")).toBeLessThan(html.indexOf("Ricerca giurisprudenziale sul sito"));
      expect(html).not.toContain("Usa Jurio dentro il tuo assistente AI");
    });

    it("a chi non ha usato MCP propone di collegarlo, anche con report di formato precedente", () => {
      // Act
      const html = generateMonthlyReportEmail(base);

      // Assert
      expect(html).toContain("<h3");
      expect(html).toContain(">Ricerca giurisprudenziale</h3>");
      expect(html).not.toContain("Dal tuo assistente AI (MCP)");
      expect(html).toContain("Usa Jurio dentro il tuo assistente AI");
      expect(html).toContain("utm_campaign=monthly_report");
    });
  });
  it("nella conferma d'ordine spiega i giorni residui convertiti solo quando ci sono", () => {
    // Act
    const withCredit = generatePurchaseEmail("Ada", "word", "120.00 EUR", "10/12/2026", "19/03/2028", "ord-1",
      undefined, undefined, undefined, undefined, { days: 101, fromPlan: "Essential <annuale>" });
    const single = generatePurchaseEmail("Ada", "word", "120.00 EUR", "10/12/2026", "19/03/2028", "ord-1",
      undefined, undefined, undefined, undefined, { days: 1, fromPlan: "Essential" });
    const without = generatePurchaseEmail("Ada", "word", "120.00 EUR", "10/12/2026", "19/03/2028", "ord-1");

    // Assert
    expect(withCredit).toContain("Abbiamo aggiunto <strong>101 giorni</strong> al nuovo periodo");
    expect(withCredit).toContain("piano Essential &lt;annuale&gt;");
    expect(single).toContain("<strong>1 giorno</strong>");
    expect(without).not.toContain("Abbiamo aggiunto");
  });
});
