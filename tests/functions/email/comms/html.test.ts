import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  generateRequestEmail,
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

  it("include i dati del ticket e mantiene integralmente messaggi fino a 300 caratteri", () => {
    // Arrange
    const message = "m".repeat(300);

    // Act
    const result = generateRequestEmail("Ada", "T-42", "Accesso", message);

    // Assert
    expect(result).toContain("<title>Ticket di Supporto Jurio</title>");
    expect(result).toContain("<strong>Ada</strong>");
    expect(result).toContain("#T-42");
    expect(result).toContain("Accesso");
    expect(result).toContain(message);
    expect(result).not.toContain(`${message}...`);
    expect(result).toContain(`${new Date().getFullYear()} Jurio`);
  });

  it("tronca i messaggi oltre 300 caratteri e aggiunge i puntini di sospensione", () => {
    // Arrange
    const message = "x".repeat(301);

    // Act
    const result = generateRequestEmail("Ada", "T-43", "Problema", message);

    // Assert
    expect(result).toContain(`${"x".repeat(300)}...`);
    expect(result).not.toContain(message);
  });
});
