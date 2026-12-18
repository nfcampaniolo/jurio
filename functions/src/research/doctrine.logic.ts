import { Request, Response } from "express";
import { FieldValue } from "firebase-admin/firestore";
import { pseudonymizeOutbound } from "../privacy/pseudonymization";
import { getOpenAIClient, authenticateRequest, applyFirestoreFilters, safeTruncateText, parseLimitParam, handleVectorSearchError } from "./_helper";
import { corsHandlerDomain, validateUserPlanAndLimits } from "../_utils";
import { getDb } from "../_deps";
import { calculateMatchScore, getKeywordStems } from "./_utils";

const db = getDb();

/**
 * Distanza coseno massima per considerare pertinente un documento di dottrina. Più larga della soglia della chat
 * (RAG_DISTANCE.doctrine = 0.68) perché qui il riordino per parole chiave scarta già i candidati deboli,
 * ma uguale al tetto usato dalla ricerca delle sentenze: oltre è rumore.
 */
export const DOCTRINE_MAX_DISTANCE = 0.75;
/** Quota di parole chiave del quesito che un documento deve contenere per avere pertinenza "alta" (come le sentenze). */
const FULL_MATCH_RATIO = 0.8;

export async function executeVectorSearchDoctrine(req: Request, res: Response): Promise<any> {
  return corsHandlerDomain(req, res, async () => {
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "POST") return res.status(405).send("Method Not Allowed");

    try {
      const client = getOpenAIClient();
      const body = (req.body ?? {}) as any; 
      const queryText = typeof body.query === "string" ? body.query.trim() : "";

      if (!queryText || queryText.length > 1500) {
        return res.status(400).json({ error: "Bad Request: Invalid 'query'" });
      }

      const limit = parseLimitParam(body.limit);
      const filters: any[] = Array.isArray(body.filters) ? body.filters : [];
      const collectionName = "doctrine";

      // Autenticazione e Verifica Piano/Limiti in Parallelo con l'Embedding
      const { uid } = await authenticateRequest(req);

      const kwObjects = getKeywordStems(queryText);
      const minRequiredKeywords = Math.max(1, Math.ceil(kwObjects.length * FULL_MATCH_RATIO));
      // Più candidati del richiesto: il riordino per parole chiave può far salire documenti che il solo vettore metteva in fondo.
      const candidateLimit = Math.min(Math.max(limit * 4, 30), 60);

      const [, embeddingPromiseResult] = await Promise.all([
        validateUserPlanAndLimits(uid, "research"),
        client.embeddings.create({
          model: "text-embedding-3-small",
          // Servizio esterno (OpenAI): i dati personali della query diventano segnaposto.
          input: pseudonymizeOutbound(`Contesto giuridico italiano dottrinale: ${queryText}`),
          dimensions: 1536,
        }),
      ]);

      const queryVector = embeddingPromiseResult.data[0].embedding;

      const baseQuery = db.collection(collectionName).select(
        "tipo_documento", "origine", "numero_anno", "data_documento", 
        "tematica", "questione_di_diritto", "orientamento", "tipo_orientamento", 
        "materia", "norme_citate", "precedenti_citati", "sintesi", "url_pdf", "document_base_id"
      );

      const appliedFilters = applyFirestoreFilters(baseQuery, filters);

      const sSnap = await appliedFilters
        .findNearest({
          vectorField: "embedding",
          queryVector: FieldValue.vector(queryVector),
          limit: candidateLimit,
          distanceMeasure: "COSINE",
          distanceThreshold: DOCTRINE_MAX_DISTANCE,
          distanceResultField: "distance"
        })
        .get();

      const ranked = sSnap.docs
        .map((doc: any) => {
          const data = doc.data();
          const distance = typeof data.distance === "number" ? data.distance : 1;
          const content = [
            data.tematica,
            data.questione_di_diritto,
            data.orientamento,
            data.sintesi,
            Array.isArray(data.norme_citate) ? data.norme_citate.join(" ") : "",
          ]
            .filter((part) => typeof part === "string" && part)
            .join(" ");
          const matchScore = calculateMatchScore(content, kwObjects).textMatchScore;
          const matchCount = Math.floor(matchScore);
          // Stesso criterio delle sentenze: ogni parola chiave trovata avvicina il documento, nessuna lo allontana.
          const rankingDistance = matchScore === 0 ? distance * 1.25 : distance * Math.pow(0.96, matchScore);

          return {
            id: doc.id,
            document_base_id: data.document_base_id || null,
            url_pdf: data.url_pdf || null,
            tipo_documento: data.tipo_documento || "dottrina",
            origine: data.origine || null,
            numero_anno: data.numero_anno || null,
            data_documento: data.data_documento || null,
            tematica: data.tematica || null,
            questione_di_diritto: data.questione_di_diritto || null,
            orientamento: data.orientamento || null,
            tipo_orientamento: data.tipo_orientamento || null,
            materia: data.materia || null,
            norme_citate: data.norme_citate || [],
            precedenti_citati: data.precedenti_citati || [],
            sintesi: safeTruncateText(data.sintesi),
            pertinenza: matchCount >= minRequiredKeywords ? "alta" as const : "parziale" as const,
            _matchCount: matchCount,
            _distance: typeof data.distance === "number" ? data.distance : null,
            _rankingDistance: rankingDistance,
          };
        })
        // Il filtro lato server sulla distanza c'è già; questo copre i documenti senza distanza restituita.
        .filter((item: { _distance: number | null }) => item._distance !== null && item._distance <= DOCTRINE_MAX_DISTANCE)
        .sort((a: { _rankingDistance: number }, b: { _rankingDistance: number }) => a._rankingDistance - b._rankingDistance);

      const results = ranked.slice(0, limit);

      return res.status(200).json({ results });

    } catch (err: any) {
      return handleVectorSearchError(res, err, "JURIO-SEARCH-DOCTRINE");
    }
  });
}