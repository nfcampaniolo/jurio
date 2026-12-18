import { describe, expect, it } from "vitest";
import {
  button,
  detailsTable,
  escapeHtml,
  htmlToText,
  renderEmailLayout,
  trackedUrl,
} from "../../../functions/src/email/_layout";
import { generateContactNotificationEmail, generateWelcomeEmail } from "../../../functions/src/email/comms/html";
import { generateVoucherInviteEmail } from "../../../functions/src/email/team/html";
import { generateInternalPurchaseNotificationEmail } from "../../../functions/src/email/plans/html";

describe("email layout", () => {
  it("compone il layout con titolo, anteprima, intestazione, firma e footer", () => {
    // Act
    const html = renderEmailLayout({
      title: "Titolo | Jurio",
      preheader: "Anteprima <importante>",
      eyebrow: "Etichetta",
      heading: "Intestazione",
      body: "<p>Corpo</p>",
      footerNote: "Nota a piè di pagina",
    });

    // Assert
    expect(html).toContain("<title>Titolo | Jurio</title>");
    expect(html).toContain("Anteprima &lt;importante&gt;");
    expect(html).toContain("Etichetta");
    expect(html).toContain("Intestazione</h1>");
    expect(html).toContain("<p>Corpo</p>");
    expect(html).toContain("Il team di Jurio");
    expect(html).toContain("Nota a piè di pagina");
    expect(html).toContain(`© ${new Date().getFullYear()} Jurio`.replace("©", "&copy;"));
    expect(html).toContain("https://jurio.it/contatti");
    expect(html).not.toContain("Preferenze email");
  });

  it("mostra le preferenze email solo quando richiesto e consente di omettere la firma", () => {
    // Act
    const html = renderEmailLayout({
      title: "T", preheader: "P", heading: "H", body: "", showPreferences: true, signature: false,
    });

    // Assert
    expect(html).toContain("https://jurio.it/profilo/modifica");
    expect(html).not.toContain("Il team di Jurio");
  });

  it("esegue l'escape dei caratteri HTML, anche per valori nulli", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
    expect(escapeHtml(undefined)).toBe("");
  });

  it("genera pulsanti e tabelle di dettaglio con href protetti", () => {
    // Act
    const cta = button(`https://jurio.it/?a=1&b="2"`, "Apri");
    const table = detailsTable([["Chiave", "Valore"], ["Altra", "Riga"]]);

    // Assert
    expect(cta).toContain(`href="https://jurio.it/?a=1&amp;b=&quot;2&quot;"`);
    expect(cta).toContain("Apri");
    expect(table).toMatch(/Chiave<\/td>\s*<td[^>]*>Valore<\/td>/);
    expect(table.match(/<tr>/g)).toHaveLength(2);
  });

  it("neutralizza l'HTML inserito dagli utenti nei template", () => {
    // Arrange
    const payload = "<script>alert(1)</script>";

    // Act
    const welcome = generateWelcomeEmail(payload);
    const request = generateContactNotificationEmail(payload, payload, "T-1", payload, payload);
    const invite = generateVoucherInviteEmail(payload, payload);
    const internal = generateInternalPurchaseNotificationEmail({
      customerEmail: payload, uid: "u", planId: "p", amountLabel: "1 EUR", provider: "stripe",
      orderId: "o", dataAcquisto: "", dataScadenza: "",
    });

    // Assert
    for (const html of [welcome, request, invite, internal]) {
      expect(html).not.toContain(payload);
      expect(html).toContain("&lt;script&gt;");
    }
    expect(internal).not.toContain("Il team di Jurio");
  });

  it("aggiunge i parametri UTM ai link, anche se il percorso ha già una query", () => {
    // Act / Assert
    expect(trackedUrl("/profilo/piani", "renew before 3")).toBe(
      "https://jurio.it/profilo/piani?utm_source=email&utm_medium=lifecycle&utm_campaign=renew%20before%203");
    expect(trackedUrl("/prezzi?ciclo=annuale", "x")).toBe(
      "https://jurio.it/prezzi?ciclo=annuale&utm_source=email&utm_medium=lifecycle&utm_campaign=x");
  });

  it("ricava il testo semplice senza head, stili e preheader, con i link in chiaro", () => {
    // Arrange
    const html = renderEmailLayout({
      title: "Titolo",
      preheader: "Anteprima nascosta",
      heading: "Intestazione &amp; altro",
      body: `<p>Primo&nbsp;paragrafo con &lt;codice&gt;</p>${button("https://jurio.it/a?x=1&y=2", "Apri")}`,
    });

    // Act
    const text = htmlToText(html);

    // Assert
    expect(text).not.toContain("Anteprima nascosta");
    expect(text).not.toMatch(/<\/?(p|table|td|a|div|span|h1)\b/i);
    expect(text).not.toMatch(/font-family|@media/);
    expect(text).toContain("Intestazione & altro");
    expect(text).toContain("Primo paragrafo con <codice>");
    expect(text).toContain("Apri: https://jurio.it/a?x=1&y=2");
    expect(text).toContain("Il team di Jurio");
    expect(text).not.toMatch(/\n{3,}/);
  });

  it("scrive solo l'URL quando l'etichetta del link coincide e non ricostruisce tag annidati", () => {
    // Act
    const text = htmlToText(`<p><a href="https://jurio.it">https://jurio.it</a></p><p><scr<b>ipt>x</p>`);

    // Assert
    expect(text).toBe("https://jurio.it\nx");
  });
});
