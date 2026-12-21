import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AI_CONTENT_ATTRIBUTES,
  AI_GENERATOR,
  aiGeneratedHtml,
  copyAiGeneratedText,
} from "@/shared/services/aiDisclosure";

const setClipboard = (clipboard: Partial<Clipboard>) =>
  Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });

class FakeClipboardItem {
  readonly items: Record<string, Blob>;
  constructor(items: Record<string, Blob>) {
    this.items = items;
  }
}

describe("aiGeneratedHtml", () => {
  it("marca il testo con generator e attributi, senza eseguire l'HTML del modello", () => {
    // Arrange
    const text = `Riga <b>1</b> & "virgolette"\nRiga 2`;

    // Act
    const html = aiGeneratedHtml(text);

    // Assert
    expect(html).toContain(`<meta name="generator" content="${AI_GENERATOR}">`);
    expect(html).toContain('<div data-ai-generated="true" data-generator="Jurio">');
    expect(html).toContain("Riga &lt;b&gt;1&lt;/b&gt; &amp; &quot;virgolette&quot;<br>Riga 2");
    expect(html).not.toContain("<b>");
  });

  it("gli attributi del contenitore coincidono con quelli dell'HTML copiato", () => {
    expect(AI_CONTENT_ATTRIBUTES).toEqual({ "data-ai-generated": "true", "data-generator": "Jurio" });
  });
});

describe("copyAiGeneratedText", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("copia il testo semplice invariato e la versione HTML marcata", async () => {
    // Arrange
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    const write = vi.fn(async () => undefined);
    const writeText = vi.fn(async () => undefined);
    setClipboard({ write, writeText });

    // Act
    await copyAiGeneratedText("Bozza");

    // Assert
    const [[[item]]] = write.mock.calls as unknown as [[[FakeClipboardItem]]];
    expect(await item.items["text/plain"].text()).toBe("Bozza");
    expect(await item.items["text/html"].text()).toContain('data-ai-generated="true"');
    expect(writeText).not.toHaveBeenCalled();
  });

  it("se il browser rifiuta l'HTML ripiega sul testo semplice", async () => {
    // Arrange
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    const writeText = vi.fn(async () => undefined);
    setClipboard({ write: vi.fn(async () => Promise.reject(new Error("NotAllowed"))), writeText });

    // Act
    await copyAiGeneratedText("Bozza");

    // Assert
    expect(writeText).toHaveBeenCalledWith("Bozza");
  });

  it("senza ClipboardItem usa writeText", async () => {
    // Arrange
    vi.stubGlobal("ClipboardItem", undefined);
    const writeText = vi.fn(async () => undefined);
    setClipboard({ writeText });

    // Act
    await copyAiGeneratedText("Bozza");

    // Assert
    expect(writeText).toHaveBeenCalledWith("Bozza");
  });
});
