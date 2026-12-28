import { z } from "zod";
import { ai, CFG } from "../_config";
import { getSafeLimit, normalizeQuery, passesUiFilters, isSafeHttpUrl, getDistance, applyUiFilters, variantiNumeroSentenza, formatSentenceDate, isIdentifiableSentence } from "./_utils";
import { safeIncrementRagCounter, mapToObject, createEmbedding, createResearchEmbedding} from "./_helper";
import { toolErrorText } from "../../_errors";
import { makeRiferimentiNormativiKeys } from "../../_riferimenti_normativi";
import {
  describeRequestFilters, extractRequestFilters, hasRequestFilters, mergeRequestFilters, passesRequestFilters,
  romeDayStart, stripExclusionClauses, type RequestFilters,
} from "./_retrieval";
import { getDb } from "../../_deps";
import { logSafeError } from "../../_logging";

const db = getDb();
const MAX_VECTOR_FETCH = Math.max(CFG.limits.vectorFetchLimit, 10);
const MAX_RATIO_CHARS = 1_500;

/** Campi in più per il Deep Analysis (context.includeReasoning): la chat non li riceve, per non allungare il contesto. */
function reasoningFields(data: FirebaseFirestore.DocumentData, context: Record<string, unknown> | undefined) {
  if (context?.includeReasoning !== true) return {};
  const strings = (value: unknown, max: number) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, max) : [];
  return {
    // La massima è anonimizzata, il summary no.
    massima: typeof data.massima === "string" ? data.massima : "",
    ratio: typeof data.ratio_decidendi === "string" ? data.ratio_decidendi.slice(0, MAX_RATIO_CHARS) : "",
    precedentiRichiamati: strings(data.precedenti_richiamati, 15),
    riferimenti_normativi: strings(data.riferimenti_normativi, 10),
  };
}

export const internalDatabaseSearch = ai.defineTool(
  {
    name: "internalDatabaseSearch",
    description:
      "Searches the internal database for Italian case law and legal precedents. " +
      "Use 'exact' for explicit sentence numbers, ECLI, or URN identifiers. " +
      "Use 'legal_reference' for statutory references (e.g., specific law articles or codes). " +
      "Use 'semantic' for broad legal concepts, factual scenarios, and general precedents.",
    inputSchema: z.object({
      searchType: z
        .enum(["semantic", "exact", "legal_reference"])
        .describe("The strategy to use for querying the database."),
      query: z
        .string()
        .max(3000)
        .optional()
        .describe("The search query or statutory reference in Italian."),
      caseNumber: z
        .string()
        .max(100)
        .optional()
        .describe("The exact case sentence number, ECLI, or URN."),
    }),
    outputSchema: z.any(),
  },
  async (input, { context }) => {
    try {
      const { searchType, query, caseNumber } = input;
      const userId = context?.userId;
      const safeLimit = getSafeLimit(context?.dbLimit, 10, CFG.limits.maxDbLimit);
      const finalQuery = normalizeQuery(query || caseNumber);

      if (!finalQuery) {
        return [
          {
            message:
              "È necessario specificare una query o il numero della sentenza.",
          },
        ];
      }

      const uiFilters = context?.uiFilters ?? [];

      // ----------------------------------------------------------------------
      // 1. RICERCA PUNTUALE (EXACT)
      // ----------------------------------------------------------------------
      if (searchType === "exact") {
        const identifier = finalQuery;
        const variantiNumero = variantiNumeroSentenza(identifier);

        const sentencesRef = db.collection("sentences");

        const [snapNumero, snapEcli, snapUrn] = await Promise.all([
          variantiNumero.length > 0
            ? sentencesRef
                .where("numero_sentenza", "in", variantiNumero)
                .limit(Math.max(safeLimit, 5))
                .get()
            : sentencesRef.where("numero_sentenza", "==", identifier).limit(5).get(),
          sentencesRef
            .where("ecli", "==", identifier)
            .limit(5)
            .get(),
          sentencesRef
            .where("urn", "==", identifier)
            .limit(5)
            .get(),
        ]);

        const uniqueDocs = new Map<
          string,
          FirebaseFirestore.QueryDocumentSnapshot
        >();

        [...snapNumero.docs, ...snapEcli.docs, ...snapUrn.docs].forEach(
          (doc) => {
            uniqueDocs.set(doc.id, doc);
          }
        );

        if (uniqueDocs.size === 0) {
          return [
            {
              message: `Nessuna sentenza trovata nel database interno per "${identifier}".`,
            },
          ];
        }

        const filteredDocs = Array.from(uniqueDocs.values()).filter((doc) =>
          passesUiFilters(doc.data(), uiFilters)
        );

        const resultDocs = filteredDocs.slice(0, safeLimit);

        await safeIncrementRagCounter(
          "sentences",
          resultDocs.map((doc) => doc.id)
        );

        return resultDocs.map((doc) => {
          const data = doc.data();
          return {
            id: doc.id,
            caseNumber: data.numero_sentenza ?? "",
            court: data.organo_giudicante ?? "",
            sezione: data.sezione ?? "",
            dataSentenza: formatSentenceDate(data.dataSentenza),
            // Solo sintesi/massima generate in fase di caricamento: non è il testo del provvedimento.
            lettura: "snippet",
            ecli: data.ecli ?? "",
            urn: data.urn ?? "",
            summary: data.summary || data.massima || "",
            tipoMassima: data.tipo_massima ?? null,
            sourceUrl: isSafeHttpUrl(data.sourceUrl) ? data.sourceUrl : null,
            _distance: 0,
            _score: 1,
            _type: "giurisprudenza_puntuale",
            ...reasoningFields(data, context),
            sourceType: "case_law",
          };
        });
      }

      // ----------------------------------------------------------------------
      // 2. RICERCA NORMATIVA (LEGAL_REFERENCE)
      // ----------------------------------------------------------------------
      if (searchType === "legal_reference") {
        const keys = makeRiferimentiNormativiKeys(finalQuery);

        if (keys.length === 0) {
          return [
            {
              message: `Non è stato possibile estrarre un riferimento normativo valido da "${finalQuery}".`,
            },
          ];
        }

        let baseQuery = db
          .collection("sentences")
          .where("riferimenti_normativi_key", "array-contains-any", keys.slice(0, 5));

        baseQuery = applyUiFilters(
          baseQuery as FirebaseFirestore.Query,
          uiFilters
        );

        const snapshot = await baseQuery.limit(safeLimit).get();

        if (snapshot.empty) {
          return [
            {
              message: `Nessun provvedimento trovato per il riferimento normativo: ${keys.join(", ")}.`,
            },
          ];
        }

        await safeIncrementRagCounter(
          "sentences",
          snapshot.docs.map((doc) => doc.id)
        );

        return snapshot.docs.filter((doc) => isIdentifiableSentence(doc.data())).map((doc) => {
          const data = doc.data();
          return {
            ...mapToObject(doc, keys),
            id: doc.id,
            caseNumber: data.numero_sentenza ?? "",
            court: data.organo_giudicante ?? "",
            sezione: data.sezione ?? "",
            dataSentenza: formatSentenceDate(data.dataSentenza),
            // Solo sintesi/massima generate in fase di caricamento: non è il testo del provvedimento.
            lettura: "snippet",
            summary: data.summary || data.massima || "",
            tipoMassima: data.tipo_massima ?? null,
            sourceUrl: isSafeHttpUrl(data.sourceUrl) ? data.sourceUrl : null,
            _distance: 0,
            _score: 1,
            _type: "giurisprudenza_normativa",
            ...reasoningFields(data, context),
            sourceType: "case_law",
          };
        });
      }

      // ----------------------------------------------------------------------
      // 3. RICERCA SEMANTICA (SEMANTIC)
      // ----------------------------------------------------------------------
      if (!userId) {
        return [
          {
            error: "Autenticazione mancante.",
          },
        ];
      }

      // Criteri della richiesta (date, giurisdizione, esclusioni): dal contesto (testo dell'utente) e dalla query.
      const requestFilters = mergeRequestFilters(
        context?.requestFilters as RequestFilters | undefined,
        extractRequestFilters(finalQuery)
      );
      const filtered = hasRequestFilters(requestFilters);
      // Le frasi di esclusione avvicinerebbero l'embedding proprio alle materie escluse.
      const embeddingQuery = stripExclusionClauses(finalQuery) || finalQuery;
      const minScore = Number.isFinite(context?.minScore) ? Number(context.minScore) : CFG.relevance?.minScore ?? 0;

      // Ricerche parallele della stessa indagine: la quota "research" si consuma una volta sola.
      const queryVector = context?.researchQuotaCovered === true
        ? await createEmbedding(embeddingQuery)
        : await createResearchEmbedding(userId, embeddingQuery);

      let baseQuery = db.collection("sentences") as FirebaseFirestore.Query;
      baseQuery = applyUiFilters(baseQuery, uiFilters);
      // Intervallo di date applicato prima della ricerca vettoriale (indice dataSentenza + embedding), solo se
      // non ci sono filtri UI: altre combinazioni potrebbero non avere un indice. Altrimenti si filtra dopo.
      const hasUiFilters = Array.isArray(uiFilters) && uiFilters.length > 0;
      if (!hasUiFilters && requestFilters.dateFrom) {
        baseQuery = baseQuery.where("dataSentenza", ">=", romeDayStart(requestFilters.dateFrom));
      }
      if (!hasUiFilters && requestFilters.dateBefore) {
        baseQuery = baseQuery.where("dataSentenza", "<", romeDayStart(requestFilters.dateBefore));
      }

      const vectorQuery = (baseQuery as any).findNearest({
        vectorField: "embedding",
        queryVector,
        // Con criteri da verificare dopo la ricerca servono più candidati.
        limit: filtered ? 50 : Math.min(Math.max(safeLimit * 2, MAX_VECTOR_FETCH), 50),
        distanceMeasure: "COSINE",
        distanceThreshold: CFG.ragDistance.sentence,
        distanceResultField: "__ragDistance",
      });

      const snapshot = await vectorQuery.get();

      if (snapshot.empty) {
        return [
          {
            message: "Nessun precedente semanticamente rilevante trovato.",
          },
        ];
      }

      const results = snapshot.docs
        .filter((doc: any) => isIdentifiableSentence(doc.data()) && passesRequestFilters(doc.data(), requestFilters))
        .map((doc: any) => {
          const data = doc.data();
          const rawDistance = getDistance(doc, queryVector);

          return {
            id: doc.id,
            caseNumber: data.numero_sentenza ?? "",
            court: data.organo_giudicante ?? "",
            sezione: data.sezione ?? "",
            dataSentenza: formatSentenceDate(data.dataSentenza),
            // Solo sintesi/massima generate in fase di caricamento: non è il testo del provvedimento.
            lettura: "snippet",
            summary: data.summary || data.massima || "",
            tipoMassima: data.tipo_massima ?? null,
            sourceUrl: isSafeHttpUrl(data.sourceUrl) ? data.sourceUrl : null,
            // Norme richiamate dal provvedimento (estratte al caricamento): nodi "norma" della mappa del Deep Analysis.
            riferimenti_normativi: Array.isArray(data.riferimenti_normativi)
              ? data.riferimenti_normativi.filter((ref: unknown) => typeof ref === "string").slice(0, 10)
              : [],
            _distance: rawDistance,
            _score: Math.max(0, 1 - rawDistance),
            ecli: data.ecli ?? "",
            _type: "giurisprudenza_semantica",
            ...reasoningFields(data, context),
            sourceType: "case_law",
          };
        })
        .filter((item: any) => item._distance <= CFG.ragDistance.sentence && item._score >= minScore)
        .slice(0, safeLimit);

      console.log("[internalDatabaseSearch] Semantic", JSON.stringify({
        candidates: snapshot.docs.length,
        returned: results.length,
        maxScore: results.length > 0 ? Number(results[0]._score.toFixed(3)) : null,
        filters: filtered ? describeRequestFilters(requestFilters) : null,
        excludedClauseRemoved: embeddingQuery !== finalQuery,
      }));

      if (results.length === 0) {
        return [
          {
            message: filtered
              ? `Nessun precedente pertinente trovato con i criteri richiesti (${describeRequestFilters(requestFilters)}).`
              : "Nessun precedente semanticamente rilevante trovato.",
          },
        ];
      }

      await safeIncrementRagCounter(
        "sentences",
        results.map((item: any) => item.id)
      );

      return results;
    } catch (error) {
      logSafeError("INTERNAL_DATABASE_SEARCH_FAILED", error);
      return [
        {
          error: toolErrorText(error, "Errore temporaneo durante la ricerca nel database giurisprudenziale."),
        },
      ];
    }
  }
);

export const analyzeDistinguishingFacts = ai.defineTool(
  {
    name: "analyzeDistinguishingFacts",
    description:
      "Searches for factually similar legal precedents to perform legal distinguishing. " +
      "Use this when comparing the user's specific factual scenario " +
      "against cases previously analyzed by Italian jurisprudence.",
    inputSchema: z.object({
      query: z
        .string()
        .min(10)
        .max(5000)
        .describe(
          "Detailed description in Italian of the factual circumstances of the case."
        ),
    }),
    outputSchema: z.any(),
  },
  async (input, { context }) => {
    try {
      const userId = context?.userId;

      if (!userId) {
        return [
          {
            error: "Autenticazione mancante.",
          },
        ];
      }

      const finalQuery = normalizeQuery(input.query);
      const queryVector = await createResearchEmbedding(userId, finalQuery);

      const baseQuery = applyUiFilters(
        db.collection("sentences") as FirebaseFirestore.Query,
        context?.uiFilters ?? []
      );

      const vectorQuery = (baseQuery as any).findNearest({
        vectorField: "embedding",
        queryVector,
        limit: CFG.limits.maxDistinguishLimit,
        distanceMeasure: "COSINE",
        distanceThreshold: CFG.ragDistance.distinguish,
        distanceResultField: "__ragDistance",
      });

      const snapshot = await vectorQuery.get();

      if (snapshot.empty) {
        return [
          {
            message: "Nessun precedente fattualmente simile trovato.",
          },
        ];
      }

      const results = snapshot.docs
        .filter((doc: any) => isIdentifiableSentence(doc.data()))
        .map((doc: any) => {
          const data = doc.data();
          const distance = getDistance(doc, queryVector);

          return {
            id: doc.id,
            caseNumber: data.numero_sentenza ?? "",
            court: data.organo_giudicante ?? "",
            sezione: data.sezione ?? "",
            dataSentenza: formatSentenceDate(data.dataSentenza),
            // Solo sintesi/massima generate in fase di caricamento: non è il testo del provvedimento.
            lettura: "snippet",
            caseFacts:
              data.fattispecie_rilevante ||
              "Fatti non separati - deducibili dalla massima",
            legalPrinciple: data.massima || data.summary || "",
            sourceUrl: isSafeHttpUrl(data.sourceUrl) ? data.sourceUrl : null,
            _distance: distance,
            _score: Math.max(0, 1 - distance),
            _type: "giurisprudenza_distinguish",
            sourceType: "case_law",
          };
        })
        .filter((item: any) => item._distance <= CFG.ragDistance.distinguish);

      return results;
    } catch (error) {
      logSafeError("DISTINGUISHING_FACTS_ANALYSIS_FAILED", error);
      return [
        {
          error: toolErrorText(error, "Errore temporaneo durante l'analisi della fattispecie."),
        },
      ];
    }
  }
);
