import { Request, Response } from "express";
import { withSecureApiEndpoint, validateUserPlanAndLimits } from "../_utils";
import { getDb } from "../_deps";
import { getMaskedSentenceText, SENTENCE_TEXT_CACHE } from "./maskedSentenceText";
import type { SentenceTextBlock } from "./sentenceText";

const db = getDb();
const DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export { SENTENCE_TEXT_CACHE };

export interface SentenceTextResponse {
  id: string;
  pages: number;
  blocks: SentenceTextBlock[];
}

/**
 * Testo integrale di un provvedimento, ripulito dai timbri di pagina e anonimizzato.
 * Serve la pagina /giurisprudenza/:id quando il PDF originale non può essere mostrato.
 * Body: { id: string }. Risposta: { id, pages, blocks } (mai i cognomi delle parti salvati in cache).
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

    let masked;
    try {
      masked = await getMaskedSentenceText(id);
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

    const result: SentenceTextResponse = { id, pages: masked.pages, blocks: masked.blocks };
    res.status(200).json(result);
  });
}
