/* global console */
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
const NO_SPACE_AFTER = /(^|[\s([{«"“'‘/-])$/;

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

// ─────────────────────────────────────────────
// TESTO GENERATO DALL'AI (AI Act, art. 50(2))
// ─────────────────────────────────────────────
// Il testo generato che entra nel documento resta riconoscibile da una macchina:
// - il testo inserito sta in un controllo contenuto nascosto con tag AI_CONTENT_TAG (nel .docx è un
//   <w:sdt> con <w:tag w:val="jurio-ai-generated"/>), invisibile per chi legge e scrive;
// - i commenti iniziano con AI_COMMENT_PREFIX (i commenti non hanno tag);
// - il documento riceve la proprietà personalizzata AI_DOC_PROPERTY, dove Word la supporta (WordApi 1.3).
// Se Word rifiuta la marcatura (documento protetto, versione vecchia) il testo resta inserito.

export const AI_CONTENT_TAG = "jurio-ai-generated";
export const AI_CONTENT_TITLE = "Testo generato con AI (Jurio)";
export const AI_COMMENT_PREFIX = "[Jurio AI]";
export const AI_DOC_PROPERTY = "JurioAIGenerated";

function supports(set: string, version: string): boolean {
  try {
    return Boolean(Office?.context?.requirements?.isSetSupported(set, version));
  } catch {
    return false;
  }
}

/** Testo di un commento generato dall'AI, con il prefisso che lo identifica (una sola volta). */
export function aiCommentText(text: string): string {
  return text.startsWith(AI_COMMENT_PREFIX) ? text : `${AI_COMMENT_PREFIX} ${text}`;
}

async function markAsAiGenerated(context: Word.RequestContext, range?: Word.Range): Promise<void> {
  try {
    if (range) {
      const control = range.insertContentControl();
      control.tag = AI_CONTENT_TAG;
      control.title = AI_CONTENT_TITLE;
      control.appearance = "Hidden";
    }
    if (supports("WordApi", "1.3")) {
      context.document.properties.customProperties.add(AI_DOC_PROPERTY, "true");
    }
    await context.sync();
  } catch (error) {
    console.warn("[AI_MARKING] marcatura del testo generato non riuscita:", error);
  }
}

/** Sostituisce la selezione con un testo generato dall'AI, marcato come tale. */
export async function replaceSelectionWithAiText(text: string): Promise<void> {
  assertWord();
  await Word.run(async (context) => {
    const range = context.document.getSelection().insertText(text, Word.InsertLocation.replace);
    await context.sync();
    await markAsAiGenerated(context, range);
  });
}

/** Commento generato dall'AI su un range (o sulla selezione), con il prefisso AI_COMMENT_PREFIX. */
export async function insertAiComment(
  text: string,
  target?: (context: Word.RequestContext) => Word.Range
): Promise<void> {
  assertWord();
  await Word.run(async (context) => {
    const range = target ? target(context) : context.document.getSelection();
    range.insertComment(aiCommentText(text));
    await context.sync();
    await markAsAiGenerated(context);
  });
}
