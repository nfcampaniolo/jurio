/// <reference types="office-js" />

/**
 * Operazioni su Word condivise dagli strumenti. Nessuna modifica avviene senza un clic dell'utente.
 */

export const WORD_ONLY_MESSAGE =
  "Questa azione è disponibile solo all'interno del pannello di Microsoft Word.";

function assertWord(): void {
  if (typeof Word === "undefined" || !Word.run) throw new Error(WORD_ONLY_MESSAGE);
}

export async function readSelectionText(): Promise<string> {
  assertWord();
  return Word.run(async (context) => {
    const selection = context.document.getSelection();
    selection.load("text");
    await context.sync();
    return selection.text ?? "";
  });
}

export async function readDocumentText(): Promise<string> {
  assertWord();
  return Word.run(async (context) => {
    const body = context.document.body;
    body.load("text");
    await context.sync();
    return body.text ?? "";
  });
}

/** Caratteri dopo i quali la citazione si attacca senza spazio (inizio paragrafo, spazi, aperture). */
const NO_SPACE_AFTER = /(^|[\s(\[{«"“'‘/-])$/;

/**
 * Inserisce la citazione subito dopo la selezione (non la sostituisce), con link alla scheda Jurio.
 * - si aggancia sempre alla fine della selezione, che sia un cursore o un passaggio selezionato;
 * - aggiunge uno spazio se il testo precedente non ne ha già uno;
 * - non eredita grassetto/corsivo dal punto di inserimento;
 * - lascia il cursore dopo la citazione, così inserimenti successivi si accodano.
 */
export async function insertCitation(text: string, url?: string): Promise<void> {
  assertWord();
  await Word.run(async (context) => {
    const selection = context.document.getSelection();
    const end = selection.getRange(Word.RangeLocation.end);
    const before = selection.paragraphs.getLast().getRange(Word.RangeLocation.start).expandTo(end);
    before.load("text");
    await context.sync();

    let cursor: Word.Range = end;
    if (!NO_SPACE_AFTER.test(before.text ?? "")) {
      cursor = end.insertText(" ", Word.InsertLocation.after);
      cursor.font.bold = false;
      cursor.font.italic = false;
    }
    const range = cursor.insertText(text, Word.InsertLocation.after);
    range.font.bold = false;
    range.font.italic = false;
    if (url) range.hyperlink = url;
    range.select(Word.SelectionMode.end);
    await context.sync();
  });
}

export function footnotesSupported(): boolean {
  try {
    return Boolean(Office?.context?.requirements?.isSetSupported("WordApi", "1.5"));
  } catch {
    return false;
  }
}

/** Nota a piè di pagina sulla selezione corrente (WordApi 1.5). */
export async function insertFootnote(text: string): Promise<void> {
  assertWord();
  if (!footnotesSupported()) {
    throw new Error(
      "Le note a piè di pagina richiedono una versione più recente di Word: usa il commento."
    );
  }
  await Word.run(async (context) => {
    // Il richiamo va alla fine della selezione e il cursore resta subito dopo di esso.
    const note = context.document
      .getSelection()
      .getRange(Word.RangeLocation.end)
      .insertFootnote(text);
    note.reference.select(Word.SelectionMode.end);
    await context.sync();
  });
}

export async function insertCommentOnSelection(text: string): Promise<void> {
  assertWord();
  await Word.run(async (context) => {
    context.document.getSelection().insertComment(text);
    await context.sync();
  });
}
