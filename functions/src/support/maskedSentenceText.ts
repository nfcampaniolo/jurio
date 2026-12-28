/**
 * Testo integrale anonimizzato di un provvedimento della collezione `sentences`: unica fonte per la pagina
 * /giurisprudenza/:id (getSentenceText), per il tool readFullText della chat e per il server MCP
 * (extractDocumentText), così lo stesso provvedimento esce mascherato allo stesso modo ovunque.
 *
 * Il risultato si salva in `sentence_texts` (collezione non esposta ai client: nessuna regola in
 * firestore.rules) insieme ai cognomi delle parti trovati nel testo integrale. L'intestazione del PDF
 * ("proposto da ROSSI MARIO, nato a…") è la fonte più affidabile per i nomi: i cognomi servono a coprire le
 * parti anche nei campi della massimazione (vedi `anonymizeSentenceFields`). Contengono dati personali:
 * non vanno mai restituiti ai client.
 *
 * La cache vale finché `SENTENCE_TEXT_FORMAT_VERSION` non cambia: dopo una modifica al filtro il testo si
 * ricalcola alla prima lettura.
 */

import { FieldValue } from "firebase-admin/firestore";
import { getDb } from "../_deps";
import { logSafeError } from "../_logging";
import { partySurnamesOf } from "../mpc/anonimizza";
import { extractRawPdfTextFromStorage, MAX_PDF_SIZE_BYTES } from "./pdfText";
import {
  anonymizeBlocks,
  formatSentenceText,
  SENTENCE_TEXT_FORMAT_VERSION,
  type SentenceTextBlock,
} from "./sentenceText";

/** Cache lato server del testo anonimizzato, un documento per provvedimento (stesso id di `sentences`). */
export const SENTENCE_TEXT_CACHE = "sentence_texts";
/** Margine sotto il limite di 1 MiB del documento Firestore. */
const MAX_CACHED_CHARS = 800_000;
/** Un testo con più cognomi di così è un elenco anomalo (es. un registro): se ne salvano i primi. */
const MAX_PARTY_SURNAMES = 300;

export interface MaskedSentenceText {
  id: string;
  pages: number;
  blocks: SentenceTextBlock[];
  /** Cognomi delle parti trovati nel testo integrale con le regole forti. Solo per uso lato server. */
  partySurnames: string[];
}

export interface MaskedSentenceTextOptions {
  /** Dimensione massima del PDF da estrarre (default 30MB): oltre, "FILE_TOO_LARGE". */
  maxPdfBytes?: number;
  /** Salva il risultato in cache (default sì). Gli script in sola lettura passano false. */
  writeCache?: boolean;
}

/** Pulizia, ricomposizione dei paragrafi e anonimizzazione del testo estratto dal PDF. Non fa I/O. */
export function buildMaskedSentenceText(raw: string): Pick<MaskedSentenceText, "blocks" | "partySurnames"> {
  const formatted = formatSentenceText(raw);
  const plain = formatted.map((block) => block.text).join("\n\n");
  const partySurnames = [...new Set(partySurnamesOf(plain))].slice(0, MAX_PARTY_SURNAMES);
  return { blocks: anonymizeBlocks(formatted), partySurnames };
}

/** Testo semplice, a paragrafi separati da una riga vuota (per la chat e il server MCP). */
export function maskedSentencePlainText(result: Pick<MaskedSentenceText, "blocks">): string {
  return result.blocks.map((block) => block.text).join("\n\n");
}

async function readCache(id: string): Promise<MaskedSentenceText | null> {
  const snap = await getDb().collection(SENTENCE_TEXT_CACHE).doc(id).get();
  const data = snap.data();
  if (
    !data ||
    data.version !== SENTENCE_TEXT_FORMAT_VERSION ||
    !Array.isArray(data.blocks) ||
    !Array.isArray(data.partySurnames)
  ) {
    return null;
  }
  return {
    id,
    pages: Number(data.pages ?? 0),
    blocks: data.blocks as SentenceTextBlock[],
    partySurnames: (data.partySurnames as unknown[]).filter((w): w is string => typeof w === "string"),
  };
}

async function writeCache(result: MaskedSentenceText): Promise<void> {
  const size = result.blocks.reduce((n, b) => n + b.text.length, 0);
  if (size > MAX_CACHED_CHARS) return;
  try {
    await getDb().collection(SENTENCE_TEXT_CACHE).doc(result.id).set({
      version: SENTENCE_TEXT_FORMAT_VERSION,
      pages: result.pages,
      blocks: result.blocks,
      partySurnames: result.partySurnames,
      updatedAt: FieldValue.serverTimestamp(),
    });
  } catch (err) {
    // La cache è un'ottimizzazione: un errore di scrittura non deve far fallire la lettura.
    logSafeError("SENTENCE_TEXT_CACHE_WRITE", err);
  }
}

/**
 * Testo integrale anonimizzato del provvedimento `id`, dalla cache o dal PDF `sentences/<id>.pdf`.
 * Non controlla che il provvedimento esista in `sentences` né i limiti del piano: lo fanno i chiamanti.
 * Lancia "FILE_NOT_FOUND" se il PDF manca e "FILE_TOO_LARGE" oltre `maxPdfBytes`.
 */
export async function getMaskedSentenceText(
  id: string,
  options: MaskedSentenceTextOptions = {}
): Promise<MaskedSentenceText> {
  const cached = await readCache(id);
  if (cached) return cached;

  const extracted = await extractRawPdfTextFromStorage(`sentences/${id}.pdf`, options.maxPdfBytes ?? MAX_PDF_SIZE_BYTES);
  const result: MaskedSentenceText = { id, pages: extracted.pages, ...buildMaskedSentenceText(extracted.text) };
  if (options.writeCache !== false) await writeCache(result);
  return result;
}
