import { describe, expect, it } from "vitest";
import {
  generateWinbackCustomerEmail,
  generateWinbackTrialEmail,
  generateWordUpsellEmail,
  marketingFooter,
  wordUpsellSubject,
} from "@functions/email/marketing/html";

const UNSUB = "https://jurio.it/email/disiscrizione?u=uid-1&t=abc";

describe("email/marketing/html", () => {
  it("ogni email promozionale ha il link di disiscrizione e il motivo dell'invio", () => {
    // Act
    const emails = [
      generateWordUpsellEmail({ nome: "Ada", used: 8, limit: 10, unsubscribeUrl: UNSUB }),
      generateWinbackCustomerEmail({ nome: "Ada", planName: "Essential annuale", unsubscribeUrl: UNSUB }),
      generateWinbackTrialEmail({ nome: "Ada", unsubscribeUrl: UNSUB }),
    ];

    // Assert
    for (const html of emails) {
      expect(html).toContain(`href="${UNSUB.replace("&", "&amp;")}"`);
      expect(html).toContain("Disiscriviti con un clic");
      expect(html).toContain("acconsentito a ricevere comunicazioni promozionali");
    }
    expect(marketingFooter(UNSUB)).toContain("preferenze email");
  });

  it("propone Legal Integration a chi si avvicina al tetto mensile di Word", () => {
    // Act
    const html = generateWordUpsellEmail({ nome: "<Ada>", used: 8, limit: 10, unsubscribeUrl: UNSUB });

    // Assert
    expect(html).toContain("Ciao &lt;Ada&gt;");
    expect(html).toContain("hai già usato 8 delle 10 richieste AI");
    expect(html).toContain("8 / 10");
    expect(html).toContain("Legal Integration");
    expect(html).toContain("utm_campaign=word_upsell");
    expect(html).toContain("non si perdono: il loro valore diventa giorni in più di Legal Integration");
    expect(wordUpsellSubject(8, 10)).toBe("Hai usato 8 delle 10 richieste AI di Word di questo mese");
  });

  it("al tetto raggiunto lo dice chiaramente, senza superare il limite nel contatore", () => {
    // Act
    const html = generateWordUpsellEmail({ nome: "Ada", used: 12, limit: 10, unsubscribeUrl: UNSUB });

    // Assert
    expect(html).toContain("Hai raggiunto il tetto mensile di Word");
    expect(html).toContain("10 / 10");
    expect(wordUpsellSubject(10, 10)).toBe("Hai usato tutte le richieste AI di Word di questo mese");
  });

  it("riconquista l'ex cliente citando il piano scaduto e chiedendo un riscontro", () => {
    // Act
    const html = generateWinbackCustomerEmail({ nome: "Ada", planName: "Business <annuale>", unsubscribeUrl: UNSUB });

    // Assert
    expect(html).toContain("il tuo piano Business &lt;annuale&gt; è scaduto");
    expect(html).toContain("https://jurio.it/mcp");
    expect(html).toContain("utm_campaign=winback_customer");
    expect(html).toContain("Rispondi a questa email");
  });

  it("riporta chi ha provato Jurio verso il collegamento al proprio assistente AI", () => {
    // Act
    const html = generateWinbackTrialEmail({ nome: "Ada", unsubscribeUrl: UNSUB });

    // Assert
    expect(html).toContain("/mcp-ai?utm_source=email");
    expect(html).toContain("utm_campaign=winback_trial");
    expect(html).toContain("Claude, ChatGPT o Mistral Vibe");
  });
});
