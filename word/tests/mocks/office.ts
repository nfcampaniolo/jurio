import { vi } from "vitest";

/**
 * Mock minimale di Office.js / Word API, sufficiente per i flussi usati dall'add-in:
 * lettura selezione/corpo, sostituzione testo, commenti, ricerca nel documento,
 * marcatura del testo generato dall'AI (controlli contenuto e proprietà del documento).
 */

// I mock sostituiscono i namespace globali di Office.js con oggetti parziali: tipizzazione volutamente lasca
const g = globalThis as unknown as Record<"Word" | "Office", unknown>;

export interface FakeRange {
  text: string;
  load: ReturnType<typeof vi.fn>;
  insertText: ReturnType<typeof vi.fn>;
  insertComment: ReturnType<typeof vi.fn>;
  insertFootnote: ReturnType<typeof vi.fn>;
  getRange: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
  /** Range creati da insertText (per verificare ad es. il link di una citazione). */
  inserted: InsertedRange[];
}

export interface InsertedRange {
  text: string;
  hyperlink?: string;
  font: { bold?: boolean; italic?: boolean };
  insertText: ReturnType<typeof vi.fn>;
  insertContentControl: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
  /** Controlli contenuto creati sul range (tag/title/appearance impostati dal codice). */
  contentControls: FakeContentControl[];
}

export interface FakeContentControl {
  tag?: string;
  title?: string;
  appearance?: string;
}

/**
 * Range minimale. `inserted` è condiviso tra il range e quelli derivati (getRange/insertText),
 * così i test vedono in ordine tutto il testo inserito a partire dalla selezione.
 */
function makeRange(text: string, inserted: InsertedRange[] = [], textBefore = text): FakeRange {
  const insertedRange = (t: string): InsertedRange => {
    const contentControls: FakeContentControl[] = [];
    const r: InsertedRange = {
      text: t,
      font: {},
      insertText: vi.fn((next: string) => insertedRange(next)),
      insertContentControl: vi.fn(() => {
        const control: FakeContentControl = {};
        contentControls.push(control);
        return control;
      }),
      select: vi.fn(),
      contentControls,
    };
    inserted.push(r);
    return r;
  };
  const range: FakeRange = {
    text,
    load: vi.fn(),
    insertText: vi.fn((t: string) => insertedRange(t)),
    insertComment: vi.fn(),
    insertFootnote: vi.fn(() => ({ reference: { select: vi.fn() } })),
    getRange: vi.fn(() => range),
    select: vi.fn(),
    inserted,
  };
  // Testo del paragrafo dall'inizio fino alla fine della selezione (per decidere lo spazio).
  Object.assign(range, {
    paragraphs: {
      getLast: () => ({ getRange: () => ({ expandTo: () => ({ text: textBefore, load: vi.fn() }) }) }),
    },
  });
  return range;
}

export interface WordMock {
  selection: FakeRange;
  body: FakeRange & { search: ReturnType<typeof vi.fn>; insertParagraph: ReturnType<typeof vi.fn> };
  /** Range restituiti dalle ricerche, in ordine. */
  foundRanges: FakeRange[];
  /** Proprietà personalizzate del documento (customProperties.add). */
  customProperties: Record<string, unknown>;
  run: ReturnType<typeof vi.fn>;
  sync: ReturnType<typeof vi.fn>;
}

const normalize = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export function installWordMock(
  opts: { selectionText?: string; bodyText?: string; textBefore?: string } = {}
): WordMock {
  const selection = makeRange(opts.selectionText ?? "", [], opts.textBefore ?? opts.selectionText ?? "");
  const foundRanges: FakeRange[] = [];
  const bodyRange = makeRange(opts.bodyText ?? "");

  const body = Object.assign(bodyRange, {
    insertParagraph: vi.fn(),
    // Simula `body.search(snippet, { matchCase:false, ignoreSpace:true })`
    search: vi.fn((snippet: string) => {
      const items = normalize(bodyRange.text).includes(normalize(snippet)) ? [makeRange(snippet)] : [];
      foundRanges.push(...items);
      return { items, load: vi.fn() };
    }),
  });

  const sync = vi.fn(async () => undefined);
  const customProperties: Record<string, unknown> = {};
  const properties = {
    customProperties: {
      add: vi.fn((key: string, value: unknown) => {
        customProperties[key] = value;
      }),
    },
  };
  const context = { document: { getSelection: () => selection, body, properties }, sync };
  const run = vi.fn(async (cb: (ctx: typeof context) => Promise<unknown>) => cb(context));

  g.Word = {
    run,
    InsertLocation: { replace: "Replace", end: "End", start: "Start", after: "After", before: "Before" },
    RangeLocation: { start: "Start", end: "End", whole: "Whole" },
    SelectionMode: { start: "Start", end: "End", select: "Select" },
  };

  return { selection, body, foundRanges, customProperties, run, sync };
}

export interface DialogMock {
  handlers: Record<string, (arg: unknown) => void>;
  close: ReturnType<typeof vi.fn>;
}

export function installOfficeMock(opts: { dialogFails?: boolean; withUi?: boolean } = {}) {
  const dialog: DialogMock = {
    handlers: {},
    close: vi.fn(),
  };
  const displayDialogAsync = vi.fn(
    (_url: string, _options: unknown, cb: (r: { status: string; value?: unknown }) => void) => {
      if (opts.dialogFails) {
        cb({ status: "failed" });
        return;
      }
      cb({
        status: "succeeded",
        value: {
          close: dialog.close,
          addEventHandler: (type: string, h: (arg: unknown) => void) => {
            dialog.handlers[type] = h;
          },
        },
      });
    }
  );

  g.Office = {
    onReady: vi.fn((cb?: () => void) => {
      cb?.();
      return Promise.resolve({ host: "Word", platform: "PC" });
    }),
    context: opts.withUi === false ? {} : { ui: { displayDialogAsync, messageParent: vi.fn() } },
    AsyncResultStatus: { Succeeded: "succeeded", Failed: "failed" },
    EventType: { DialogMessageReceived: "dialogMessageReceived", DialogEventReceived: "dialogEventReceived" },
  };

  return { dialog, displayDialogAsync };
}

export function uninstallOfficeMocks() {
  delete g.Word;
  delete g.Office;
}
