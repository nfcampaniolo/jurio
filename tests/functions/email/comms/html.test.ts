import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  generateRequestEmail,
  generateContactNotificationEmail,
  generateWelcomeEmail,
  CLAUDE_PLUGIN_URL,
} from "../../../../functions/src/email/comms/html";

describe("comms email HTML", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("compone il benvenuto centrato sul collegamento MCP, con prova e link tracciati", () => {
    // Act
    const result = generateWelcomeEmail("Ada <b>");

    // Assert
    expect(result).toContain("<title>Benvenuto in Jurio</title>");
    expect(result).toContain("Ciao Ada &lt;b&gt;, benvenuto in <strong>Jurio</strong>!");
    expect(result).toContain("7 giorni di accesso completo");
    expect(result).toContain("https://jurio.it/mcp</h2>");
    expect(result).toContain("Indirizzo da incollare nel tuo assistente AI");
    expect(result).toContain("Non va aperto nel browser");
    expect(result).not.toContain("Indirizzo del server MCP");
    expect(result).toContain(CLAUDE_PLUGIN_URL);
    expect(result).toContain("https://jurio.it/mcp-ai?utm_source=email&amp;utm_medium=lifecycle&amp;utm_campaign=welcome");
    expect(result).toContain("Cerca su Jurio sentenze della Cassazione");
    expect(result).toContain("Nessun rinnovo automatico");
    expect(result).toContain("preferenze email");
  });

  it("conferma a chi scrive solo con il numero del ticket, senza testo inserito nel modulo", () => {
    const result = generateRequestEmail("AbCdEfGhIj0123456789");

    expect(result).toContain("<title>Ticket di Supporto Jurio</title>");
    expect(result).toContain("#AbCdEfGhIj0123456789");
    expect(result).toContain("Se non hai scritto tu a Jurio, ignora questa email");
    expect(result).not.toContain("Oggetto");
    expect(result).not.toContain("Messaggio");
    expect(result).toContain(`${new Date().getFullYear()} Jurio`);
  });

  it("manda a contatti@ tutto il messaggio, con escape e senza troncarlo", () => {
    const message = "riga uno\n" + "m".repeat(600) + " <b>grassetto</b> www.sito-falso.it";
    const result = generateContactNotificationEmail("Ada <x>", "ada@example.com", "T-42", "Accesso & login", message);

    expect(result).toContain("Ada &lt;x&gt;");
    expect(result).toContain("ada@example.com");
    expect(result).toContain("Accesso &amp; login");
    expect(result).toContain("m".repeat(600));
    expect(result).toContain("&lt;b&gt;grassetto&lt;/b&gt;");
    expect(result).not.toContain("<b>grassetto</b>");
    expect(result).toContain("Email (non verificata)");
  });
});
