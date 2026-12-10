import { describe, expect, it } from "vitest";
import {
  generateMcpConnectedEmail,
  generateTrialConnectEmail,
  generateTrialEndingEmail,
  mcpClientLabel,
  trialEndingSubject,
} from "../../../../functions/src/email/onboarding/html";
import { CLAUDE_PLUGIN_URL } from "../../../../functions/src/email/comms/html";

describe("onboarding email HTML", () => {
  it.each([
    ["claude", "Claude"],
    ["claude_ai", "Claude"],
    ["anthropic_desktop", "Claude"],
    ["chatgpt", "ChatGPT"],
    ["openai_connector", "ChatGPT"],
    ["mistral_vibe", "Mistral Vibe"],
    ["le_chat", "Mistral Vibe"],
    ["cursor", "Cursor"],
    ["unknown", "il tuo assistente AI"],
  ])("riconosce il client %s", (client, expected) => {
    expect(mcpClientLabel(client)).toBe(expected);
  });

  it("invita a collegare Jurio con indirizzo, plugin, prompt e link tracciati", () => {
    // Act
    const html = generateTrialConnectEmail("Ada <b>");

    // Assert
    expect(html).toContain("Ciao Ada &lt;b&gt;,");
    expect(html).toContain("non risulta ancora collegato");
    expect(html).toContain("https://jurio.it/mcp</h2>");
    expect(html).toContain("Non va aperto nel browser");
    expect(html).not.toContain("Indirizzo del server MCP");
    expect(html).toContain(CLAUDE_PLUGIN_URL);
    expect(html).toContain("utm_campaign=trial_connect");
    expect(html).toContain("perdita di chance");
    expect(html).toContain("Preferenze email");
  });

  it("conferma il collegamento con tre ricerche e la data di fine prova", () => {
    // Act
    const html = generateMcpConnectedEmail({ nome: "Ada", clientLabel: "Claude", trialEndLabel: "17 dicembre 2026" });

    // Assert
    expect(html).toContain("Jurio è collegato a Claude");
    expect(html).toContain("Tre ricerche da provare");
    expect(html).toContain("ECLI");
    expect(html).toContain("verifica i passaggi");
    expect(html).toContain("attiva fino al <strong>17 dicembre 2026</strong>");
    expect(html).toContain("utm_campaign=mcp_connected");
  });

  it("non cita la prova a chi ha già un piano", () => {
    const html = generateMcpConnectedEmail({ nome: "Ada", clientLabel: "il tuo assistente AI", trialEndLabel: null });

    expect(html).toContain("Jurio è collegato a il tuo assistente AI");
    expect(html).not.toContain("prova è attiva");
  });

  it.each([
    [2, "La tua prova di Jurio termina tra 2 giorni"],
    [1, "La tua prova di Jurio termina domani"],
  ])("oggetto di fine prova con %i giorni", (days, expected) => {
    expect(trialEndingSubject(days)).toBe(expected);
  });

  it("a fine prova mostra l'uso MCP, i piani e il link tracciato", () => {
    // Act
    const html = generateTrialEndingEmail({ nome: "Ada", daysLeft: 2, endLabel: "12 dicembre 2026", mcpCalls: 23, mcpConnected: true });

    // Assert
    expect(html).toContain("La tua prova termina tra 2 giorni");
    expect(html).toContain("termina il <strong>12 dicembre 2026</strong>");
    expect(html).toContain(">23</div>");
    expect(html).toContain("nessuna nuova configurazione");
    expect(html).toContain("Essential");
    expect(html).toContain("Legal Integration");
    expect(html).toContain("Nessun rinnovo automatico");
    expect(html).toContain("utm_campaign=trial_ending");
  });

  it("adatta il testo a chi è collegato ma non ha usato Jurio e a chi non è collegato", () => {
    const connected = generateTrialEndingEmail({ nome: "Ada", daysLeft: 1, endLabel: "x", mcpCalls: 0, mcpConnected: true });
    const notConnected = generateTrialEndingEmail({ nome: "Ada", daysLeft: 1, endLabel: "x", mcpCalls: 0, mcpConnected: false });

    expect(connected).toContain("La tua prova termina domani");
    expect(connected).toContain("prova a usarlo su una pratica reale");
    expect(notConnected).toContain("Non hai ancora collegato Jurio");
    expect(notConnected).toContain("https://jurio.it/mcp-ai?utm_source=email&amp;utm_medium=lifecycle&amp;utm_campaign=trial_ending");
  });
});
