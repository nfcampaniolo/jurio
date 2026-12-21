import { describe, expect, it, vi } from "vitest";
import {
  AI_COMMENT_PREFIX,
  AI_CONTENT_TAG,
  AI_DOC_PROPERTY,
  aiCommentText,
  footnotesSupported,
  insertAiComment,
  insertCitation,
  insertFootnote,
  readDocumentText,
  readSelectionText,
  replaceSelectionWithAiText,
  WORD_ONLY_MESSAGE,
} from "@word/tools/word";
import { installOfficeMock, installWordMock, uninstallOfficeMocks } from "../mocks/office";

const setRequirements = (supported: boolean) => {
  const office = (globalThis as unknown as { Office: Record<string, unknown> }).Office;
  office.context = { ...(office.context as object), requirements: { isSetSupported: () => supported } };
};

describe("operazioni su Word", () => {
  it("legge selezione e documento", async () => {
    installWordMock({ selectionText: "sel", bodyText: "corpo" });
    await expect(readSelectionText()).resolves.toBe("sel");
    await expect(readDocumentText()).resolves.toBe("corpo");
  });

  it("la citazione va dopo la selezione e senza URL non crea link", async () => {
    const word = installWordMock();
    await insertCitation("Cass. 1/2020");
    expect(word.selection.getRange).toHaveBeenCalledWith("End");
    expect(word.selection.insertText).toHaveBeenCalledWith("Cass. 1/2020", "After");
    const [citazione] = word.selection.inserted;
    expect(citazione.hyperlink).toBeUndefined();
    expect(citazione.select).toHaveBeenCalledWith("End");
  });

  it("aggiunge lo spazio solo se serve e il link copre solo la citazione", async () => {
    const word = installWordMock({ textBefore: "come stabilito da" });
    await insertCitation("Cass. 1/2020", "https://x");
    expect(word.selection.inserted.map((r) => r.text)).toEqual([" ", "Cass. 1/2020"]);
    const [spazio, citazione] = word.selection.inserted;
    expect(spazio.hyperlink).toBeUndefined();
    expect(citazione.hyperlink).toBe("https://x");
    expect(citazione.font).toEqual({ bold: false, italic: false });

    const dopoSpazio = installWordMock({ textBefore: "si veda (" });
    await insertCitation("Cass. 1/2020");
    expect(dopoSpazio.selection.inserted.map((r) => r.text)).toEqual(["Cass. 1/2020"]);
  });

  it("note a piè di pagina solo se Word supporta WordApi 1.5", async () => {
    const word = installWordMock();
    setRequirements(false);
    expect(footnotesSupported()).toBe(false);
    await expect(insertFootnote("nota")).rejects.toThrow(/versione più recente di Word/);
    setRequirements(true);
    await insertFootnote("nota");
    expect(word.selection.getRange).toHaveBeenCalledWith("End");
    expect(word.selection.insertFootnote).toHaveBeenCalledWith("nota");
  });

  describe("testo generato dall'AI (AI Act, art. 50(2))", () => {
    it("il testo che sostituisce la selezione sta in un controllo contenuto nascosto con tag", async () => {
      const word = installWordMock({ selectionText: "vecchio" });
      installOfficeMock();
      setRequirements(true);
      await replaceSelectionWithAiText("Bozza AI");
      expect(word.selection.insertText).toHaveBeenCalledWith("Bozza AI", "Replace");
      const [inserito] = word.selection.inserted;
      expect(inserito.contentControls).toEqual([
        { tag: AI_CONTENT_TAG, title: "Testo generato con AI (Jurio)", appearance: "Hidden" },
      ]);
      expect(word.customProperties).toEqual({ [AI_DOC_PROPERTY]: "true" });
    });

    it("senza WordApi 1.3 marca il testo ma non il documento", async () => {
      const word = installWordMock();
      installOfficeMock();
      setRequirements(false);
      await replaceSelectionWithAiText("Bozza AI");
      expect(word.selection.inserted[0].contentControls[0].tag).toBe(AI_CONTENT_TAG);
      expect(word.customProperties).toEqual({});
    });

    it("se Word rifiuta la marcatura il testo resta inserito", async () => {
      const word = installWordMock();
      installOfficeMock();
      word.selection.insertText.mockImplementationOnce((t: string) => ({
        text: t,
        insertContentControl: () => {
          throw new Error("documento protetto");
        },
      }));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      await expect(replaceSelectionWithAiText("Bozza AI")).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });

    it("i commenti hanno il prefisso, una sola volta", async () => {
      const word = installWordMock();
      installOfficeMock();
      await insertAiComment("Nota");
      expect(word.selection.insertComment).toHaveBeenCalledWith(`${AI_COMMENT_PREFIX} Nota`);
      expect(aiCommentText(`${AI_COMMENT_PREFIX} Nota`)).toBe(`${AI_COMMENT_PREFIX} Nota`);
    });
  });

  it("fuori da Word lancia un messaggio chiaro", async () => {
    uninstallOfficeMocks();
    await expect(readSelectionText()).rejects.toThrow(WORD_ONLY_MESSAGE);
  });
});
