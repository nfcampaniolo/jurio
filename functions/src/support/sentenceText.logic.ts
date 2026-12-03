import { Request, Response } from "express";
import { FieldValue } from "firebase-admin/firestore";
import { withSecureApiEndpoint, validateUserPlanAndLimits } from "../_utils";
import { getDb } from "../_deps";
import { logSafeError } from "../_logging";
import { extractRawPdfTextFromStorage } from "./pdfText";
import {
  buildReadableSentenceText,
  SENTENCE_TEXT_FORMAT_VERSION,
  type SentenceTextBlock,
} from "./sentenceText";

const db = getDb();
const DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

/** Cache lato server (collezione non esposta ai client: nessuna regola in firestore.rules). */
export const SENTENCE_TEXT_CACHE = "sentence_texts";
/** Margine sotto il limite di 1 MiB del documento Firestore. */
const MAX_CACHED_CHARS = 800_000;

export interface SentenceTextResponse {
  id: string;
  pages: number;
  blocks: SentenceTextBlock[];
}

async function readCache(id: string): Promise<SentenceTextResponse | null> {
  const snap = await db.collection(SENTENCE_TEXT_CACHE).doc(id).get();
  const data = snap.data();
  if (!data || data.version !== SENTENCE_TEXT_FORMAT_VERSION || !Array.isArray(data.blocks)) return null;
  return { id, pages: Number(data.pages ?? 0), blocks: data.blocks as SentenceTextBlock[] };
}

async function writeCache(result: SentenceTextResponse): Promise<void> {
  const size = result.blocks.reduce((n, b) => n + b.text.length, 0);
  if (size > MAX_CACHED_CHARS) return;
  try {
    await db.collection(SENTENCE_TEXT_CACHE).doc(result.id).set({
      version: SENTENCE_TEXT_FORMAT_VERSION,
      pages: result.pages,
      blocks: result.blocks,
      updatedAt: FieldValue.serverTimestamp(),
    });
  } catch (err) {
    // La cache è un'ottimizzazione: un errore di scrittura non deve far fallire la lettura.
    logSafeError("SENTENCE_TEXT_CACHE_WRITE", err);
  }
}

/**
 * Testo integrale di un provvedimento, ripulito dai timbri di pagina e anonimizzato.
 * Serve la pagina /giurisprudenza/:id quando il PDF originale non può essere mostrato.
 * Body: { id: string }. Risposta: { id, pages, blocks }.
 */
export async function executeGetSentenceText(req: Request, res: Response): Promise<void> {
  return withSecureApiEndpoint(req, res, async (uid) => {
    const id = typeof req.body?.id === "string" ? req.body.id.trim() : "";
    if (!DOC_ID_PATTERN.test(id)) {
      res.status(400).json({ error: "Bad Request", details: "Identificativo del provvedimento non valido." });
      return;
    }

    await validateUserPlanAndLimits(uid, "sentence_text");

    const sentence = await db.collection("sentences").doc(id).get();
    if (!sentence.exists) throw new Error("NOT_FOUND");

    const cached = await readCache(id);
    if (cached) {
      res.status(200).json(cached);
      return;
    }

    let extracted;
    try {
      extracted = await extractRawPdfTextFromStorage(`sentences/${id}.pdf`);
    } catch (err) {
      const code = err instanceof Error ? err.message : "";
      if (code === "FILE_NOT_FOUND") {
        res.status(404).json({ error: "Not Found", details: "Testo integrale non disponibile." });
        return;
      }
      if (code === "FILE_TOO_LARGE") {
        res.status(413).json({ error: "Payload Too Large", details: "Documento troppo grande da visualizzare." });
        return;
      }
      throw err;
    }

    const result: SentenceTextResponse = {
      id,
      pages: extracted.pages,
      blocks: buildReadableSentenceText(extracted.text),
    };
    await writeCache(result);
    res.status(200).json(result);
  });
}
