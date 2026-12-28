import { Request, Response } from "express";
import { info as logInfo } from "firebase-functions/logger";
import { FieldValue } from "firebase-admin/firestore";
import { pseudonymizeOutbound, withPseudonymization } from "../privacy/pseudonymization";
import { getOpenAIClient, authenticateRequest, applyFirestoreFilters, safeTruncateText, parseLimitParam, handleVectorSearchError } from "./_helper";
import { corsHandlerDomain, validateUserPlanAndLimits,  } from "../_utils";
import { incrementRagCounter } from "../genai/_utils";
import { SearchRequestBody, FilterInput, ScoredJurioItem, JurioSentenceDoc} from "./_interfaces";
import { getKeywordStems, calculateMatchScore, applyHighlightWithRegex, generateHighlightRegex } from "./_utils";
import { isRerankEnabled, rerankResults, type RerankOutcome } from "./_rerank";
import { getDb } from "../_deps";
import { legalGeminiFallbackFlow } from '../genai/supportAgent/flow';
import { logSafeError } from "../_logging";

const db = getDb();

export async function executeVectorSearchJurio(req: Request, res: Response): Promise<any> {
  return corsHandlerDomain(req, res, async () => {
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "POST") return res.status(405).send("Method Not Allowed");

    const startedAt = Date.now();
    try {
      const client = getOpenAIClient();
      const body = (req.body ?? {}) as SearchRequestBody;
      const queryText = typeof body.query === "string" ? body.query.trim() : "";

      if (!queryText || queryText.length > 1500) {
        return res.status(400).json({ error: "Bad Request: Invalid or excessively long 'query'" });
      }

      const limit = parseLimitParam(body.limit);
      const filters: FilterInput[] = Array.isArray(body.filters) ? body.filters : [];
      const collectionName = "sentences";

      let kwObjects = getKeywordStems(queryText);
      let originalKws = kwObjects.map((k: { original: string }) => k.original);
      let stemsList = kwObjects.map((k: { stem: string }) => k.stem);

      const totalKeywords = kwObjects.length;
      let minRequiredKeywords = Math.max(1, Math.ceil(totalKeywords * 0.8));

      // Autenticazione e Verifica Piano/Limiti in Parallelo con l'Embedding
      const { uid, isOAuthRequest } = await authenticateRequest(req);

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

      const baseQuery: FirebaseFirestore.Query<FirebaseFirestore.DocumentData> = db.collection(collectionName).select(
        "tipo_documento", "fonte", "logo_fonte", "organo_giudicante", "sezione", "materia", "tipo_massima",
        "numero_sentenza", "dataSentenza", "data_sentenza", "ecli", "urn",
        "tipo_ordinanza", "efficacia_temporale", "misura_disposta", "fumus_boni_iuris", "periculum_in_mora",
        "tipo_decreto", "contraddittorio", "autorita_monocratica", "contenuto_precettivo",
        "massima", "summary", "fattispecie_rilevante"
      );

      const appliedFilters = applyFirestoreFilters(baseQuery, filters);
      // Durata delle sole findNearest, per distinguere la ricerca vettoriale dal resto (embedding, fallback).
      let knnMs = 0;
      let knnCalls = 0;

      const performSearchAndScoring = async (vector: number[], currentKwObjects: any[]): Promise<ScoredJurioItem[]> => {
        const candidateLimit = Math.min(Math.max(limit * 2, 50), 100);
      
        const knnStartedAt = Date.now();
        const sSnap = await appliedFilters
          .findNearest({
            vectorField: "embedding",
            queryVector: FieldValue.vector(vector),
            limit: candidateLimit,
            distanceMeasure: "COSINE",
            distanceResultField: "distance"
          })
          .get();
        knnMs += Date.now() - knnStartedAt;
        knnCalls += 1;

        const maxScoringCandidates = Math.min(limit * 2, 40); 
        const candidateDocs = sSnap.docs.slice(0, maxScoringCandidates);

        return candidateDocs
          .map((doc: FirebaseFirestore.QueryDocumentSnapshot) => {
            const data = doc.data() as JurioSentenceDoc;
            const content = [data.summary, data.massima, data.fattispecie_rilevante]
              .filter(Boolean)
              .join(" ");

            const scores = calculateMatchScore(content, currentKwObjects, data);
            
            const distanceData = doc.data() as { distance?: number };
            const baseDistance = typeof distanceData.distance === "number" ? distanceData.distance : 0.8;

            let rankingDistance = scores.textMatchScore === 0
                ? baseDistance * 1.25
                : baseDistance * Math.pow(0.96, scores.textMatchScore);

            rankingDistance -= (scores.authorityBonus ?? 0) + (scores.recencyBonus ?? 0);
            rankingDistance = Math.max(0.001, rankingDistance);

            return {
              id: doc.id,
              url: `https://jurio.it/giurisprudenza/${doc.id}`,
              tipo_documento: data.tipo_documento || "sentenza",
              fonte: data.fonte || null,
              logo_fonte: data.logo_fonte || null,
              organo_giudicante: data.organo_giudicante || null,
              sezione: data.sezione || null,
              // Il client ricontrolla i filtri su questi campi: senza, scarterebbe tutti i risultati.
              materia: data.materia || null,
              tipo_massima: data.tipo_massima || null,
              numero_sentenza: data.numero_sentenza || null,
              dataSentenza: data.dataSentenza || data.data_sentenza || null,
              data_sentenza: data.data_sentenza || data.dataSentenza || null,
              ecli: data.ecli || null,
              urn: data.urn || null,
              tipo_ordinanza: data.tipo_ordinanza || null,
              efficacia_temporale: data.efficacia_temporale || null,
              misura_disposta: data.misura_disposta || null,
              fumus_boni_iuris: data.fumus_boni_iuris || null,
              periculum_in_mora: data.periculum_in_mora || null,
              tipo_decreto: data.tipo_decreto || null,
              contraddittorio: data.contraddittorio ?? null,
              autorita_monocratica: data.autorita_monocratica ?? null,
              contenuto_precettivo: data.contenuto_precettivo || null,
              massima: safeTruncateText(data.massima),
              summary: safeTruncateText(data.summary),
              fattispecie_rilevante: safeTruncateText(data.fattispecie_rilevante),
              _matchCount: Math.floor(scores.textMatchScore ?? 0),
              _distance: baseDistance,
              _rankingDistance: rankingDistance,
              _source: "direct" as const,
            };
          })
          .filter((item: ScoredJurioItem) => item._matchCount > 0 || item._distance <= 0.75)
          .sort((a: ScoredJurioItem, b: ScoredJurioItem) => a._rankingDistance - b._rankingDistance);
      };

      let scoredItems = await performSearchAndScoring(queryVector, kwObjects);

      let geminiResponsePayload: { sintesi: string, queryAlternativa: string } | null = null;
      const FALLBACK_THRESHOLD = 0.7; 
      const needsFallback = scoredItems.length === 0 || scoredItems[0]._rankingDistance > FALLBACK_THRESHOLD;

      if (needsFallback && !isOAuthRequest) {
        try {
          const fallbackResult = await withPseudonymization({ query: queryText }, () =>
            legalGeminiFallbackFlow({ query: queryText })
          );
          
          if (fallbackResult && typeof fallbackResult.sintesi === "string" && typeof fallbackResult.queryAlternativa === "string") {
            geminiResponsePayload = {
              sintesi: fallbackResult.sintesi,
              queryAlternativa: fallbackResult.queryAlternativa,
            };

            const altQueryText = fallbackResult.queryAlternativa;
            kwObjects = getKeywordStems(altQueryText); 
            originalKws = kwObjects.map((k: { original: string }) => k.original);
            stemsList = kwObjects.map((k: { stem: string }) => k.stem);
            minRequiredKeywords = Math.max(1, Math.ceil(kwObjects.length * 0.8));

            const altEmbeddingRes = await client.embeddings.create({
              model: "text-embedding-3-small",
              // Servizio esterno (OpenAI): i dati personali della query diventano segnaposto.
              input: pseudonymizeOutbound(`Contesto giuridico italiano: ${altQueryText}`),
              dimensions: 1536,
            });
            
            const altScoredItems = await performSearchAndScoring(altEmbeddingRes.data[0].embedding, kwObjects);

            if (altScoredItems.length > 0) {
              scoredItems = altScoredItems.map((item) => ({
                ...item,
                _source: "gemini_fallback",
              }));
            }
          }
        } catch (geminiErr) {
          logSafeError("SEARCH_GEMINI_FALLBACK_FAILED", geminiErr);
        }
      }

      const bestDistance = scoredItems.length > 0 ? scoredItems[0]._rankingDistance : null;

      // Riordino AI solo per la pagina Ricerca: via MCP i risultati li valuta già il modello dell'utente.
      let rerank: RerankOutcome = { items: scoredItems, pertinentIds: null, status: "off" };
      const rerankStartedAt = Date.now();
      if (body.rerank === true && !isOAuthRequest && isRerankEnabled()) {
        rerank = await rerankResults(queryText, scoredItems);
        scoredItems = rerank.items;
      }
      const rerankMs = Date.now() - rerankStartedAt;

      const highlightRegex = generateHighlightRegex(originalKws, stemsList);
      const limitedItems = scoredItems.slice(0, limit);

      const finalItems = limitedItems.map((item) => ({
        ...item,
        highlighted_massima: item.massima ? applyHighlightWithRegex(item.massima, highlightRegex) : null,
        highlighted_fattispecie: item.fattispecie_rilevante ? applyHighlightWithRegex(item.fattispecie_rilevante, highlightRegex) : null,
        highlighted_preview: item.summary ? applyHighlightWithRegex(item.summary, highlightRegex) : null,
      }));

      const isTopMatch = (item: ScoredJurioItem) =>
        rerank.pertinentIds ? rerank.pertinentIds.has(item.id) : item._matchCount >= minRequiredKeywords;
      const topMatches = finalItems.filter(isTopMatch);
      const regularMatches = finalItems.filter((item) => !isTopMatch(item));
      const extractedIds = finalItems.map((d) => d.id);
      
      if (extractedIds.length > 0) {
        incrementRagCounter(collectionName, extractedIds).catch(err => 
          logSafeError("SEARCH_RAG_COUNTER_UPDATE_FAILED", err)
        );
      }

      logSearchTiming({
        filterFields: filters.map((f) => (f && typeof f.field === "string" ? f.field : "?")),
        caller: isOAuthRequest ? "mcp" : "app",
        knnMs,
        knnCalls,
        totalMs: Date.now() - startedAt,
        fallback: geminiResponsePayload !== null,
        rerank: rerank.status,
        rerankMs,
        results: extractedIds.length,
      });

      return res.status(200).json({
        ids: extractedIds,
        topMatches,
        allMatches: regularMatches,
        status: geminiResponsePayload ? "GEMINI_FALLBACK" : "SUCCESS",
        webFallback: geminiResponsePayload,
        metadata: {
          total: scoredItems.length,
          keywords: originalKws,
          threshold: minRequiredKeywords,
          bestDistance,
        },
      });

    } catch (err: any) {
      return handleVectorSearchError(res, err, "JURIO-SEARCH");
    }
  });
}

/**
 * Tempi di ogni ricerca riuscita, per capire se le ricerche lente sono quelle senza filtro.
 * Solo i nomi dei campi filtrati: niente testo della query, valori dei filtri o utente.
 * In Cloud Logging: jsonPayload.message="SEARCH_TIMING".
 */
function logSearchTiming(fields: {
  filterFields: string[];
  caller: "mcp" | "app";
  knnMs: number;
  knnCalls: number;
  totalMs: number;
  fallback: boolean;
  rerank: RerankOutcome["status"];
  rerankMs: number;
  results: number;
}): void {
  const filterFields = fields.filterFields.slice(0, 10).map((field) => field.slice(0, 40));
  logInfo("SEARCH_TIMING", { ...fields, filterFields, filtered: filterFields.length > 0 });
}
