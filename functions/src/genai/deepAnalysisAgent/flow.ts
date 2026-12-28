import { z } from 'genkit';
import { ai, CFG } from "../_config";
import { extractRequestFilters, type RequestFilters } from "../tools/_retrieval";
import { buildConceptMap, sanitizeConceptMapForSynthesis, mergeConceptMaps, sourcesFromConceptMap } from "./_helper";
import { cleanCitations, findUnverifiedDecisions, NO_SOURCE_NOTE, verifyQuotes } from "./_citations";
import { matchCited, mostCited, readNorms, readReasoning, type NormaLetta } from "./_deepReading";
import { rankSources } from "./_rerank";
import { validaFonti, extractResearchSources, extractKnownSourceIds } from "./_utils";
import { DeepAnalysisConfigSchema, ResearchSource, ConceptMapSchema, ResearchOutputWithConceptMapSchema, InquadramentoSchema, MappaDialetticaSchema, ResearchMappingSchema, RefineMappingSchema, ReportSintesiSchema, ReportSintesiVerificatoSchema} from "./_schema";
import { userFileSearch, internalDatabaseSearch, doctrineSearch, webSearch, readAttachedDocumentsInOrder } from "../tools/index";
import { extractNormReferences } from "./_attachments";
import { reportDeepAnalysisProgress } from "./_progress";
import { logSafeError } from "../../_logging";
import {
  createDeepAnalysisCorrelationId,
  getSafeErrorType,
  logDeepAnalysisEvent,
  type DeepAnalysisPhase,
} from "./_observability";
import { getDb } from "../../_deps";
import {
  generateWithVertexRetry,
  VertexAiTemporarilyUnavailableError,
} from "./_vertexRetry";
import {
  buildResearchAnalysisSystemPrompt,
  buildResearchMappingSystemPrompt,
  buildRefineMappingSystemPrompt,
  buildSynthesisReportSystemPrompt,
} from "./_prompts";

const ResearchQueryPlanSchema = z.object({
  internalDatabaseSearch: z
    .object({
      searchType: z.enum(["semantic", "exact", "legal_reference"]),
      query: z.string().min(1).max(3000),
      caseNumber: z.string().max(100).optional(),
    })
    .nullable(),
  doctrineSearch: z
    .object({
      query: z.string().min(3).max(4000),
      subject: z.string().max(100).optional(),
      guidanceType: z.string().max(100).optional(),
      limit: z.number().int().min(1).max(10).optional(),
    })
    .nullable(),
  webSearch: z
    .object({
      query: z.string().min(3).max(3000),
      focus: z.enum(["institutional", "editorial", "all"]),
    })
    .nullable(),
  // Ricerca in contraddittorio: facoltativi, così un piano incompleto non blocca l'indagine.
  ricercaFavorevole: z.string().max(3000).nullish()
    .describe("Massima ipotetica di una decisione che accoglie la posizione di chi pone il quesito."),
  ricercaContraria: z.string().max(3000).nullish()
    .describe("Massima ipotetica di una decisione che respinge quella posizione."),
  giurisdizione: z.enum(["civile", "penale", "amministrativa"]).nullish(),
  norme: z.array(z.string().max(200)).nullish().describe("Da 1 a 4 articoli decisivi, es. 'art. 1957 c.c.'."),
});

const normalizedDocsSchema = z
  .array(
    z.union([
      z.string(),
      z.object({
        id: z.string(),
      }),
    ])
  )
  .optional()
  .default([])
  .transform((items) =>
    Array.from(
      new Set(
        items
          .map((item) => (typeof item === "string" ? item : item.id))
          .map((id) => id.trim())
          .filter(Boolean)
      )
    ).slice(0, 50)
  );

type ResearchQueryPlan = z.infer<typeof ResearchQueryPlanSchema>;
type ExternalSearchName =
  | "internalDatabaseSearch"
  | "doctrineSearch"
  | "webSearch";
/** Ricerche parallele nella banca dati: la query principale, le due tesi e le Sezioni Unite. */
type SearchLane = "principale" | "favorevole" | "contraria" | "sezioni_unite";
type ResearchSearchRequest =
  | {
      name: "internalDatabaseSearch";
      input: NonNullable<ResearchQueryPlan["internalDatabaseSearch"]>;
      ricerca?: SearchLane;
      sezione?: string;
    }
  | { name: "doctrineSearch"; input: NonNullable<ResearchQueryPlan["doctrineSearch"]> }
  | { name: "webSearch"; input: NonNullable<ResearchQueryPlan["webSearch"]> }
  | { name: "userFileSearch"; input: { query: string } };
type ExternalSearchRequest = Exclude<
  ResearchSearchRequest,
  { name: "userFileSearch" }
>;

/** Sezione che compone i contrasti: una ricerca dedicata evita che resti fuori dai primi risultati. */
const NOMOFILACTIC_SECTION = {
  civile: "SEZIONI UNITE CIVILI",
  penale: "SEZIONI UNITE PENALI",
  amministrativa: "PLENARIA",
} as const;
const NOMOFILACTIC_LIMIT = 5;
const MAX_CITED_DECISIONS = 3;

const LANE_LABELS: Record<SearchLane, string> = {
  principale: "banca dati",
  favorevole: "banca dati, tesi favorevole",
  contraria: "banca dati, tesi contraria",
  sezioni_unite: "banca dati, Sezioni Unite",
};
const TOOL_LABELS: Record<ResearchSearchRequest["name"], string> = {
  internalDatabaseSearch: "banca dati",
  doctrineSearch: "dottrina",
  webSearch: "web",
  userFileSearch: "allegati",
};
const searchLabel = (search: ResearchSearchRequest) =>
  search.name === "internalDatabaseSearch" ? LANE_LABELS[search.ricerca ?? "principale"] : TOOL_LABELS[search.name];

/** Provvedimenti o fonti restituiti, senza i messaggi "nessun risultato". */
function countResults(output: unknown): number | undefined {
  if (!Array.isArray(output)) return undefined;
  return output.filter((item) => item && typeof item === "object" && !("message" in item) && !("error" in item)).length;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "errore sconosciuto");
}

async function generateResearchMapping<T extends typeof ResearchMappingSchema>(
  schema: T,
  systemPrompt: string,
  userPrompt: string,
  phase: DeepAnalysisPhase,
  failureMessage: string,
  correlationId: string
): Promise<z.infer<T> | undefined> {
  const startedAt = Date.now();
  try {
    const generateWithModel = (model: string, maxAttempts: number) =>
      generateWithVertexRetry(
        () =>
          ai.generate({
            model,
            messages: [
              { role: "system", content: [{ text: systemPrompt }] },
              { role: "user", content: [{ text: userPrompt }] },
            ],
            output: { schema },
            config: { thinkingConfig: { thinkingLevel: "LOW" } },
          }),
        async () => undefined,
        maxAttempts
      );
    // La mappa è il passaggio che pesa e confronta le fonti: modello completo, con il lite solo come ripiego.
    // Due tentativi e non tre: il job ha 540 secondi in tutto.
    const response = await generateWithModel("vertexai/gemini-3.5-flash", 2).catch((fullError: unknown) => {
      logSafeError("DEEP_ANALYSIS_MAPPING_FULL_FAILED", fullError);
      return generateWithModel("vertexai/gemini-3.5-flash-lite", 2);
    });
    const rawMapping = response?.output
      ? (schema.parse(response.output) as z.infer<T>)
      : undefined;

    logDeepAnalysisEvent("phase_finished", {
      correlationId,
      phase,
      status: "completed",
      durationMs: Date.now() - startedAt,
    });
    return rawMapping;
  } catch (error: unknown) {
    logDeepAnalysisEvent("phase_failed", {
      correlationId,
      phase,
      status: "failed",
      durationMs: Date.now() - startedAt,
      errorType: getSafeErrorType(error),
    });
    logSafeError("DEEP_ANALYSIS_MAPPING_FAILED", error);
    throw new Error(`${failureMessage}: ${getErrorMessage(error)}`);
  }
}

async function collectResearchSources(params: {
  prompt: string;
  directive?: string;
  docs: string[];
  knownIds?: string[];
  userId: string;
  action: "start_research" | "refine_research";
  sessionId?: string;
  correlationId: string;
  config: z.infer<typeof DeepAnalysisConfigSchema>;
}): Promise<CollectedResearch> {
  const { prompt, directive, docs, knownIds, userId, action, sessionId, correlationId, config } = params;
  const { sourceWeb, sourceInternalDB, sourceDoctrine, webLimit } = config;
  const hasUserDocs = docs.length > 0;
  const enabledNames: ExternalSearchName[] = [
    sourceInternalDB ? "internalDatabaseSearch" : null,
    sourceDoctrine ? "doctrineSearch" : null,
    sourceWeb ? "webSearch" : null,
  ].filter((name): name is ExternalSearchName => name !== null);

  const [attachedSummaries, attachedText] = await Promise.all([
    loadAttachedDocumentSummaries(docs, userId),
    loadAttachedDocumentText(docs, userId),
  ]);
  const attachedContext = attachedSummaries
    .map((item) =>
      [item.fileName, item.summary, item.legalIssues]
        .filter(Boolean)
        .join(" — ")
        .slice(0, 2500)
    )
    .join("\n\n");
  // Un quesito generico ("sul documento allegato") non contiene il tema: lo si ricava dall'allegato
  const searchBase = attachedContext
    ? `${directive ?? prompt}\n${attachedContext}`
    : directive ?? prompt;

  let plan: ResearchQueryPlan = {
    internalDatabaseSearch: null,
    doctrineSearch: null,
    webSearch: null,
  };
  const searchText = directive ? `${prompt}\n${directive}` : prompt;
  const requestFilters = extractRequestFilters(searchText);

  if (enabledNames.length > 0) {
    await reportDeepAnalysisProgress(
      sessionId,
      "planning",
      "Sto preparando le query per le fonti abilitate."
    );

    const plannerPrompt = buildResearchAnalysisSystemPrompt({
      prompt: directive ? `${prompt}\n\nDirettiva di approfondimento: ${directive}` : prompt,
      requiredTools: enabledNames,
      hasUserDocs,
      docsLength: docs.length,
      docs,
      knownIds,
      attachedContext,
    });

    const planningStartedAt = Date.now();
    try {
      const response = await generateWithVertexRetry(() => ai.generate({
        // Pianificazione di query strutturate: il modello lite è più rapido e stabile
        model: "vertexai/gemini-3.5-flash-lite",
        messages: [
          { role: "system", content: [{ text: plannerPrompt }] },
          {
            role: "user",
            content: [
              {
                text: directive
                  ? `Prepara le query per l'approfondimento richiesto: "${directive}"`
                  : `Prepara le query di ricerca per il quesito: "${prompt}"`,
              },
            ],
          },
        ],
        output: { schema: ResearchQueryPlanSchema },
      }), async (retryNumber, delayMs) => {
        await reportDeepAnalysisProgress(
          sessionId,
          "planning",
          `Vertex AI è momentaneamente occupato. Nuovo tentativo ${retryNumber}/2 tra ${Math.round(delayMs / 1000)} secondi.`
        );
      });

      if (!response?.output) {
        throw new Error("Il pianificatore non ha restituito query strutturate.");
      }
      plan = ResearchQueryPlanSchema.parse(response.output);
      logDeepAnalysisEvent("phase_finished", {
        correlationId,
        action,
        phase: "query_planning",
        status: "completed",
        durationMs: Date.now() - planningStartedAt,
      });
    } catch (error) {
      logDeepAnalysisEvent("phase_failed", {
        correlationId,
        action,
        phase: "query_planning",
        status: "failed",
        durationMs: Date.now() - planningStartedAt,
        errorType: getSafeErrorType(error),
      });
      logSafeError("DEEP_ANALYSIS_QUERY_PLANNING_FAILED", error);
      throw new Error(
        `Errore durante la pianificazione delle ricerche: ${
          error instanceof Error ? error.message : "errore sconosciuto"
        }`
      );
    }
  }

  // Ogni fonte abilitata viene interrogata (in parallelo): con la query del pianificatore o, se l'ha omessa,
  // con il quesito. Il vecchio limite di due ricerche esterne escludeva sempre la dottrina con le tre fonti
  // attive (task 8: dottrina a zero in 5 sessioni su 5).
  const fallbackQuery = (maxLength: number) => makeBoundedSearchQuery(searchBase, maxLength);
  // Il ramo indicato dall'utente nel quesito prevale su quello dedotto dal pianificatore.
  const jurisdiction = requestFilters.jurisdiction ?? plan.giurisdizione ?? null;
  const semanticLane = (ricerca: SearchLane, query: string | null | undefined, sezione?: string): ExternalSearchRequest | null =>
    sourceInternalDB && query && query.trim().length >= 3
      ? { name: "internalDatabaseSearch", input: { searchType: "semantic", query }, ricerca, ...(sezione ? { sezione } : {}) }
      : null;
  const mainQuery = plan.internalDatabaseSearch?.searchType === "semantic"
    ? plan.internalDatabaseSearch.query
    : fallbackQuery(3000);

  const selectedExternal: ExternalSearchRequest[] = [
    sourceInternalDB
      ? {
          name: "internalDatabaseSearch" as const,
          input: plan.internalDatabaseSearch ?? { searchType: "semantic" as const, query: fallbackQuery(3000) },
          ricerca: "principale" as const,
        }
      : null,
    semanticLane("favorevole", plan.ricercaFavorevole),
    semanticLane("contraria", plan.ricercaContraria),
    jurisdiction ? semanticLane("sezioni_unite", mainQuery, NOMOFILACTIC_SECTION[jurisdiction]) : null,
    sourceDoctrine
      ? { name: "doctrineSearch" as const, input: plan.doctrineSearch ?? { query: fallbackQuery(4000) } }
      : null,
    sourceWeb
      ? { name: "webSearch" as const, input: plan.webSearch ?? { query: fallbackQuery(3000), focus: "all" as const } }
      : null,
  ].filter((candidate): candidate is ExternalSearchRequest => candidate !== null);

  const searches: ResearchSearchRequest[] = [
    ...selectedExternal,
    ...(hasUserDocs
      ? [
          {
            name: "userFileSearch" as const,
            input: {
              query: makeBoundedSearchQuery(
                directive ? `${prompt}\n${directive}\n${attachedContext}` : `${prompt}\n${attachedContext}`,
                4000
              ),
            },
          },
        ]
      : []),
  ];

  const sourceNames = searches.map(({ name }) => name);
  await reportDeepAnalysisProgress(
    sessionId,
    "searching",
    searches.length
      ? `Ricerca in corso: ${searches.map(searchLabel).join("; ")}${hasUserDocs ? ` (${docs.length} allegati)` : ""}.`
      : "Nessuna fonte esterna selezionata; preparo la mappa dai dati disponibili."
  );

  const context = {
    userId,
    docs,
    webLimit,
    // Stessi criteri e soglie dell'agente: date, giurisdizione ed esclusioni del quesito; i provvedimenti
    // sotto CFG.relevance.minScore sono scartati dallo strumento, i risultati web sotto minWebScore qui.
    requestFilters,
    minWebScore: CFG?.relevance?.minWebScore,
    includeReasoning: true,
    sourceWeb,
    sourceInternalDB,
    sourceDoctrine,
    requiredTools: [...sourceNames],
  };

  let completedSearches = 0;
  let progressWrites = Promise.resolve();
  const results = await Promise.all(
    searches.map(async (search) => {
      const startedAt = Date.now();
      try {
        const searchLane = search.name === "internalDatabaseSearch" ? search.ricerca : undefined;
        let output = await executeResearchTool(search, context);
        // Gli strumenti non lanciano: restituiscono { error }. Un errore passeggero merita un secondo tentativo.
        let attempt = 1;
        if (hasToolError(output)) {
          attempt = 2;
          output = await executeResearchTool(search, context);
        }
        const failed = hasToolError(output);
        logDeepAnalysisEvent(failed ? "tool_search_failed" : "tool_search_finished", {
          correlationId,
          action,
          phase: "tool_search",
          status: failed ? "failed" : "completed",
          tool: search.name,
          searchLane,
          attempt,
          durationMs: Date.now() - startedAt,
          resultCount: countResults(output),
        });
        return {
          label: searchLabel(search),
          toolResponse: {
            name: search.name,
            // Quale ricerca ha trovato il provvedimento: serve a scegliere le motivazioni da leggere.
            output: searchLane && Array.isArray(output)
              ? output.map((item) => (item && typeof item === "object" ? { ...item, _ricerca: searchLane } : item))
              : output,
          },
        };
      } catch (error) {
        logDeepAnalysisEvent("tool_search_failed", {
          correlationId,
          action,
          phase: "tool_search",
          status: "failed",
          tool: search.name,
          durationMs: Date.now() - startedAt,
          errorType: getSafeErrorType(error),
        });
        logSafeError("DEEP_ANALYSIS_TOOL_FAILED", error);
        return {
          label: searchLabel(search),
          toolResponse: {
            name: search.name,
            output: { error: `Errore durante la ricerca con ${search.name}.` },
          },
        };
      } finally {
        completedSearches += 1;
        const completedCount = completedSearches;
        progressWrites = progressWrites.then(() =>
          reportDeepAnalysisProgress(
            sessionId,
            "searching",
            `Completata ricerca: ${searchLabel(search)} (${completedCount}/${searches.length}).`
          )
        );
        await progressWrites;
      }
    })
  );

  await reportDeepAnalysisProgress(
    sessionId,
    "sources_ready",
    `Ricerca completata: ${results.length} ricerche eseguite.`
  );

  // Norme citate nell'atto: dal testo letto e dalle questioni giuridiche estratte al caricamento.
  const attachedNorms = extractNormReferences(
    [attachedText, ...attachedSummaries.map((item) => item.legalIssues)].join("\n")
  );
  const summariesWithNorms = attachedSummaries.map((item, index) => ({
    ...item,
    norme: Array.from(new Set([...item.norme, ...(index === 0 ? attachedNorms : [])])),
  }));
  const found = extractResearchSources([
    {
      content: [
        ...results.map((result) => ({ toolResponse: result.toolResponse })),
        ...(summariesWithNorms.length
          ? [{ toolResponse: { name: "attachedDocuments", output: summariesWithNorms } }]
          : []),
      ],
    },
  ]);
  const doctrineResult = results.find((result) => result.toolResponse.name === "doctrineSearch");
  logDeepAnalysisEvent("phase_finished", {
    correlationId,
    action,
    phase: "tool_search",
    status: "completed",
    sourceCount: found.length,
  });

  const errori = results.filter((result) => hasToolError(result.toolResponse.output)).map((result) => result.label);
  // Zero fonti con la banca dati fuori uso non è un'indagine senza precedenti: meglio fallire e far riprovare.
  if (found.length === 0 && errori.some((label) => label.startsWith(LANE_LABELS.principale))) {
    throw new Error("La ricerca nella banca dati non è riuscita: nessuna fonte reperita.");
  }

  // In un approfondimento le decisioni già in mappa non vanno rivalutate né rilette.
  const known = new Set(knownIds ?? []);
  const fresh = found.filter((source) => source.kind !== "provvedimento" || !known.has(source.sourceId));
  const { sources, letture, norme } = await selectAndRead({
    found: fresh,
    // Con un quesito generico ("sull'atto allegato") il tema sta nell'allegato.
    question: (attachedContext ? `${searchText}\n${attachedContext}` : searchText).slice(0, 6_000),
    norms: [...extractNormReferences(searchText), ...(plan.norme ?? [])],
    known,
    context,
    sessionId,
    correlationId,
    action,
  });

  return {
    sources,
    attachedText,
    errori,
    norme,
    motivazioniLette: letture,
    ricercaContraria: results.some((result) =>
      result.label === LANE_LABELS.contraria && !hasToolError(result.toolResponse.output)),
    doctrine: !sourceDoctrine
      ? "disattivata"
      : sources.some((source) => source.kind === "dottrina")
        ? "trovata"
        : hasToolError(doctrineResult?.toolResponse.output)
          ? "errore"
          : "nessun_risultato",
  };
}

type DoctrineOutcome = "disattivata" | "trovata" | "nessun_risultato" | "errore";
interface CollectedResearch {
  sources: ResearchSource[];
  /** Testo degli allegati letto per intero (fino a ATTACHED_TEXT_MAX_CHARS), vuoto senza allegati. */
  attachedText: string;
  doctrine: DoctrineOutcome;
  /** Ricerche non riuscite, con il nome mostrato all'utente. */
  errori: string[];
  norme: NormaLetta[];
  motivazioniLette: number;
  /** La ricerca dedicata alle tesi contrarie è stata eseguita con successo. */
  ricercaContraria: boolean;
}

type SearchContext = Parameters<typeof executeResearchTool>[1];

/** Riordina i provvedimenti, poi legge in parallelo motivazioni, norme e precedenti più richiamati. */
async function selectAndRead(params: {
  found: ResearchSource[];
  question: string;
  norms: string[];
  known: ReadonlySet<string>;
  context: SearchContext;
  sessionId?: string;
  correlationId: string;
  action: "start_research" | "refine_research";
}): Promise<{ sources: ResearchSource[]; letture: number; norme: NormaLetta[] }> {
  const { found, question, norms, known, context, sessionId, correlationId, action } = params;

  const rankStartedAt = Date.now();
  const ranked = await rankSources(question, found);
  if (ranked.status !== "off") {
    logDeepAnalysisEvent(ranked.status === "failed" ? "phase_failed" : "phase_finished", {
      correlationId,
      action,
      phase: "rerank",
      status: ranked.status === "failed" ? "failed" : "completed",
      durationMs: Date.now() - rankStartedAt,
      sourceCount: ranked.sources.length,
      discardedCount: ranked.discarded,
    });
  }

  await reportDeepAnalysisProgress(
    sessionId,
    "reading",
    "Sto leggendo le motivazioni delle decisioni principali e il testo delle norme."
  );
  const readStartedAt = Date.now();
  const [letture, norme, cited] = await Promise.all([
    readReasoning(ranked.sources, question),
    readNorms(norms),
    findCitedDecisions(ranked.sources, known, context),
  ]);
  logDeepAnalysisEvent("phase_finished", {
    correlationId,
    action,
    phase: "deep_reading",
    status: "completed",
    durationMs: Date.now() - readStartedAt,
    fullTextCount: letture,
    normCount: norme.length,
    citedCount: cited.length,
  });
  return { sources: [...ranked.sources, ...cited], letture, norme };
}

/** Le decisioni più richiamate dai provvedimenti trovati, se presenti in banca dati e identificabili senza dubbi. */
async function findCitedDecisions(
  sources: ResearchSource[],
  known: ReadonlySet<string>,
  context: SearchContext
): Promise<ResearchSource[]> {
  const present = new Set([...known, ...sources.map((source) => source.sourceId)]);
  const found = await Promise.all(mostCited(sources, MAX_CITED_DECISIONS).map(async (decision) => {
    try {
      const output = await internalDatabaseSearch(
        { searchType: "exact", query: `${decision.numero}/${decision.anno}` },
        { context }
      );
      const match = matchCited(decision, Array.isArray(output) ? output.filter((item) => item?.id) : []);
      return match ? [{ ...match, _ricerca: "richiamata", _score: null }] : [];
    } catch (error) {
      logSafeError("DEEP_ANALYSIS_CITED_FAILED", error);
      return [];
    }
  }));
  return extractResearchSources([{ content: [{ toolResponse: { output: found.flat() } }] }])
    .filter((source) => !present.has(source.sourceId));
}

const ATTACHED_TEXT_MAX_CHARS = 30_000;

function hasToolError(output: unknown): boolean {
  const items = Array.isArray(output) ? output : [output];
  return items.some((item) => typeof (item as { error?: unknown } | null)?.error === "string");
}

// Testo integrale degli allegati, nell'ordine dell'atto: l'inquadramento si basa sull'atto, non solo sugli estratti simili al quesito.
async function loadAttachedDocumentText(docs: string[], userId: string): Promise<string> {
  if (docs.length === 0) return "";
  try {
    const read = await readAttachedDocumentsInOrder(docs, userId, ATTACHED_TEXT_MAX_CHARS);
    return read.text;
  } catch (error) {
    logSafeError("DEEP_ANALYSIS_ATTACHED_TEXT_FAILED", error);
    return "";
  }
}

// Riassunto e questioni giuridiche dell'allegato, sempre disponibili anche se la ricerca per paragrafi non trova nulla
async function loadAttachedDocumentSummaries(docs: string[], userId: string) {
  const ids = Array.from(new Set(docs.filter((id) => id && !id.includes("/")))).slice(0, 10);
  if (ids.length === 0) return [];

  try {
    const db = getDb();
    const snaps = await db.getAll(...ids.map((id) => db.collection("documents").doc(id)));
    return snaps.flatMap((snap) => {
      const data = snap.data();
      if (!data) return [];
      const visibleTo = Array.isArray(data.visibleTo) ? data.visibleTo : [];
      if (data.user !== userId && !visibleTo.includes(userId)) return [];
      return [{
        _type: "document_summary",
        documentId: snap.id,
        fileName: data.nome_file ?? "",
        summary: data.summary ?? "",
        legalIssues: data.extract_legal_issues ?? "",
        norme: Array.isArray(data.riferimenti_normativi)
          ? data.riferimenti_normativi.filter((item: unknown): item is string => typeof item === "string").slice(0, 20)
          : [] as string[],
      }];
    });
  } catch (error) {
    logSafeError("DEEP_ANALYSIS_ATTACHED_SUMMARY_FAILED", error);
    return [];
  }
}

function executeResearchTool(
  search: ResearchSearchRequest,
  context: {
    userId: string;
    docs: string[];
    webLimit: number;
    includeReasoning?: boolean;
    sourceWeb: boolean;
    sourceInternalDB: boolean;
    sourceDoctrine: boolean;
    requiredTools: string[];
    requestFilters?: RequestFilters;
    minWebScore?: number;
  }
): Promise<unknown> {
  switch (search.name) {
    case "internalDatabaseSearch":
      return internalDatabaseSearch(search.input, {
        context: search.ricerca && search.ricerca !== "principale"
          ? {
              ...context,
              // Un'indagine conta come una ricerca, non come quattro.
              researchQuotaCovered: true,
              ...(search.sezione
                ? {
                    uiFilters: [{ field: "sezione", operator: "==", value: search.sezione }],
                    dbLimit: NOMOFILACTIC_LIMIT,
                  }
                : {}),
            }
          : context,
      });
    case "doctrineSearch":
      return doctrineSearch(search.input, { context });
    case "webSearch":
      return webSearch(search.input, { context });
    case "userFileSearch":
      return userFileSearch(search.input, { context });
  }
}

/** La fonte come la vede il modello: senza i campi tecnici. */
function sourceForPrompt(source: ResearchSource) {
  const { type: _type, ...metadata } = source.metadata;
  return {
    id: source.sourceId,
    kind: source.kind,
    label: source.label,
    url: source.url,
    metadata,
    normeCitate: source.normeCitate,
  };
}

type RawMapping = z.infer<typeof ResearchMappingSchema>;

// Una tesi è accettata solo se collegata a fonti realmente reperite: gli id sconosciuti vengono scartati
function groundMapping(rawMapping: RawMapping, allSources: ResearchSource[]) {
  const ground = (
    orientamento: RawMapping["mappaDialettica"]["orientamentoFavorevole"]
  ) => {
    if (!orientamento) return null;
    const known = new Set(allSources.map((source) => source.sourceId));
    const fonti = validaFonti(orientamento.fonti ?? [], allSources).filter(
      (fonte: { id?: unknown }) => typeof fonte.id === "string" && known.has(fonte.id)
    ) as NonNullable<typeof orientamento>["fonti"];
    return fonti.length > 0
      ? {
          titoloTesi: orientamento.titoloTesi,
          argomentazioneLogica: orientamento.argomentazioneLogica,
          fonti,
          passaggiChiave: verifyQuotes(orientamento.passaggiChiave, allSources),
        }
      : null;
  };

  const favorevole = ground(rawMapping.mappaDialettica.orientamentoFavorevole);
  const contrario = ground(rawMapping.mappaDialettica.orientamentoContrario);
  const puntiAperti = [...(rawMapping.mappaDialettica.puntiAperti ?? [])];
  const scartato =
    (rawMapping.mappaDialettica.orientamentoFavorevole && !favorevole) ||
    (rawMapping.mappaDialettica.orientamentoContrario && !contrario);
  if (scartato) {
    puntiAperti.unshift(
      "Tesi non riportate: alcune tesi non sono state riportate perché non supportate da fonti reperite: è consigliabile affinare la ricerca."
    );
  }

  return {
    mappaDialettica: {
      orientamentoFavorevole: favorevole,
      orientamentoContrario: contrario,
      puntiAperti,
    } as z.infer<typeof MappaDialetticaSchema>,
    totaleFonti:
      (favorevole?.fonti.length ?? 0) + (contrario?.fonti.length ?? 0),
  };
}

export type ContrarioStatus = "trovato" | "non_trovato" | "scartato_senza_fonti" | "nessuna_fonte";

/**
 * Cosa la mappa copre e cosa no, in forma leggibile (punti aperti) e per i report (stato).
 * "non_trovato": il modello non ha individuato una tesi contraria tra le fonti reperite. Anche con la ricerca
 * dedicata non è la prova che non esista.
 */
export function describeCoverage(params: {
  sources: ResearchSource[];
  doctrine: DoctrineOutcome;
  contrarioProposto: boolean;
  contrario: unknown;
  allegati: number;
  /** Eseguita con successo la ricerca dedicata alle tesi contrarie. */
  ricercaContraria?: boolean;
  /** Ricerche non riuscite (la dottrina ha un avviso proprio). */
  errori?: string[];
}): {
  stato: {
    dottrina: DoctrineOutcome;
    orientamentoContrario: ContrarioStatus;
    allegati: number;
    ricercheNonRiuscite?: string[];
  };
  avvisi: string[];
} {
  const avvisi: string[] = [];
  const orientamentoContrario: ContrarioStatus = params.contrario
    ? "trovato"
    : params.sources.length === 0
      ? "nessuna_fonte"
      : params.contrarioProposto
        ? "scartato_senza_fonti"
        : "non_trovato";
  if (orientamentoContrario === "non_trovato") {
    avvisi.push(
      `Orientamento contrario: nessuno risulta dalle ${params.sources.length} fonti reperite. ${params.ricercaContraria
        ? "È stata eseguita anche una ricerca dedicata alle tesi contrarie; l'esito non esclude che ne esistano fuori dalla banca dati."
        : "La ricerca non ha cercato specificamente tesi contrarie: per verificarle esegui un approfondimento con una direttiva sulle tesi contrarie."}`
    );
  }
  if (params.doctrine === "nessun_risultato") {
    avvisi.push("Dottrina: nella banca dati di dottrina non risultano contributi pertinenti al quesito.");
  } else if (params.doctrine === "errore") {
    avvisi.push("Dottrina: la ricerca nella banca dati di dottrina non è riuscita; la mappa non contiene dottrina.");
  }
  const errori = (params.errori ?? []).filter((label) => label !== TOOL_LABELS.doctrineSearch);
  if (errori.length > 0) {
    avvisi.push(
      `Ricerche non riuscite: ${errori.join("; ")}. La mappa può essere incompleta: ripeti l'indagine o esegui un approfondimento.`
    );
  }
  return {
    stato: {
      dottrina: params.doctrine,
      orientamentoContrario,
      allegati: params.allegati,
      ...(errori.length > 0 ? { ricercheNonRiuscite: errori } : {}),
    },
    avvisi,
  };
}

/** Avvisi scritti dal sistema su una ricerca: a ogni approfondimento si ricalcolano, non si accumulano. */
const SYSTEM_NOTICE =
  /^(?:Orientamento contrario: nessuno risulta|Dottrina: (?:nella|la ricerca)|Ricerche non riuscite:|Tesi non riportate:|Alcune tesi non sono state riportate|Le fonti reperite non risultano pertinenti|Nessuna fonte pertinente è stata reperita)/;

function makeBoundedSearchQuery(value: string, maxLength: number): string {
  const query = value.trim().slice(0, maxLength);
  return query.length >= 3 ? query : `${query} ricerca`;
}

export const researchAnalysisFlow = ai.defineFlow(
  {
    name: "researchAnalysisFlow",
    inputSchema: z.object({
      prompt: z.string().min(1).max(20_000),
      docs: normalizedDocsSchema,
      userId: z.string().min(1),
      config: DeepAnalysisConfigSchema.optional().default({}),
      sessionId: z.string().optional(),
      correlationId: z.string().optional(),
    }),
    outputSchema: ResearchOutputWithConceptMapSchema,
  },
  async ({ prompt, docs, userId, config, sessionId, correlationId: inputCorrelationId }) => {
    const correlationId = createDeepAnalysisCorrelationId(inputCorrelationId);
    try {
      const collected = await collectResearchSources({
        prompt,
        docs,
        userId,
        action: "start_research",
        sessionId,
        correlationId,
        config,
      });
      const allSources = collected.sources;
      await reportDeepAnalysisProgress(
        sessionId,
        "mapping",
        `Sto organizzando ${allSources.length} fonti nella mappa dialettica.`
      );

    const mappingSystemPrompt = buildResearchMappingSystemPrompt({
      prompt,
      allSources: allSources.map(sourceForPrompt),
      attachedText: collected.attachedText,
      norme: collected.norme,
    });

    const mappingUserPrompt =
      "Genera l'inquadramento e la mappa dialettica in formato strutturato.";
    let rawMapping = await generateResearchMapping(
      ResearchMappingSchema,
      mappingSystemPrompt,
      mappingUserPrompt,
      "research_mapping",
      "Errore durante la generazione della mappa dialettica",
      correlationId
    );

    if (!rawMapping) {
      throw new Error("Output della mappa dialettica vuoto.");
    }

    let grounded = groundMapping(rawMapping, allSources);

    // Fonti reperite ma nessuna collegata alle tesi: nuovo tentativo con istruzioni più esplicite
    if (grounded.totaleFonti === 0 && allSources.length > 0) {
      console.warn("[DeepAnalysisResearch] Mappa senza fonti collegate: nuovo tentativo.");
      const retried = await generateResearchMapping(
        ResearchMappingSchema,
        mappingSystemPrompt,
        `${mappingUserPrompt}\nATTENZIONE: il tentativo precedente non ha collegato alcuna fonte alle tesi. Valuta massima, contenuto ed estratti di ciascuna fonte dell'elenco e associa a ogni tesi gli ID pertinenti. Se nessuna fonte è pertinente per un orientamento, restituisci null per quell'orientamento.`,
        "research_mapping_retry",
        "Errore durante la generazione della mappa dialettica",
        correlationId
      );
      if (retried) {
        rawMapping = retried;
        grounded = groundMapping(retried, allSources);
      }
    }

    if (grounded.totaleFonti === 0) {
      grounded.mappaDialettica.puntiAperti.unshift(
        allSources.length > 0
          ? "Le fonti reperite non risultano pertinenti al quesito: riformula la domanda o amplia le fonti."
          : "Nessuna fonte pertinente è stata reperita con i parametri impostati."
      );
    }

    const mappedMappaDialettica = grounded.mappaDialettica;
    const copertura = describeCoverage({
      sources: allSources,
      doctrine: collected.doctrine,
      contrarioProposto: Boolean(rawMapping.mappaDialettica.orientamentoContrario),
      contrario: mappedMappaDialettica.orientamentoContrario,
      allegati: docs.length,
      ricercaContraria: collected.ricercaContraria,
      errori: collected.errori,
    });
    const statoCopertura = {
      ...copertura.stato,
      motivazioniLette: collected.motivazioniLette,
      normeLette: collected.norme.length,
    };
    mappedMappaDialettica.puntiAperti.push(...copertura.avvisi);

    const mappaConcettuale = buildConceptMap({
      prompt,
      sources: allSources,
      mappaDialettica: mappedMappaDialettica,
      normeRiferimento: rawMapping.inquadramento.normeRiferimento,
      normeLette: collected.norme,
    });

    logDeepAnalysisEvent("phase_finished", {
      correlationId,
      action: "start_research",
      phase: "coverage",
      status: "completed",
      sourceCount: allSources.length,
      coverage: copertura.stato,
    });

    return {
      inquadramento: rawMapping.inquadramento,
      mappaDialettica: mappedMappaDialettica,
      mappaConcettuale,
      copertura: statoCopertura,
    };
    } catch (error) {
      await reportDeepAnalysisProgress(
        sessionId,
        "research",
        "La ricerca non è riuscita. Riprova tra poco.",
        "error"
      );
      throw error;
    }
  }
);

export const refineResearchFlow = ai.defineFlow(
  {
    name: "refineResearchFlow",
    inputSchema: z.object({
      originalPrompt: z.string().min(1).max(20_000),
      direttivaHitl: z.string().min(1).max(4_000),
      currentInquadramento: InquadramentoSchema,
      currentMappaDialettica: MappaDialetticaSchema,
      currentMappaConcettuale: ConceptMapSchema.nullable().optional(),
      docs: normalizedDocsSchema,
      userId: z.string().min(1),
      config: DeepAnalysisConfigSchema.optional().default({}),
      sessionId: z.string().optional(),
      correlationId: z.string().optional(),
    }),
    outputSchema: ResearchOutputWithConceptMapSchema,
  },
  async ({
    originalPrompt,
    direttivaHitl,
    currentInquadramento,
    currentMappaDialettica,
    currentMappaConcettuale,
    docs,
    userId,
    config,
    sessionId,
    correlationId: inputCorrelationId,
  }) => {
    const correlationId = createDeepAnalysisCorrelationId(inputCorrelationId);
    const knownIds = extractKnownSourceIds(
      currentMappaConcettuale,
      currentMappaDialettica
    );

    const collected = await collectResearchSources({
      prompt: originalPrompt,
      directive: direttivaHitl,
      docs,
      knownIds,
      userId,
      action: "refine_research",
      sessionId,
      correlationId,
      config,
    });
    const { sources: allSources, attachedText } = collected;

    const knownSet = new Set(knownIds);
    const newSources = allSources.filter(
      (source: ResearchSource) => !knownSet.has(source.sourceId)
    );

    type Orientamento = NonNullable<z.infer<typeof MappaDialetticaSchema>["orientamentoFavorevole"]>;
    const currentFonti = [
      ...(currentMappaDialettica.orientamentoFavorevole?.fonti ?? []),
      ...(currentMappaDialettica.orientamentoContrario?.fonti ?? []),
    ];
    const excludedIds = new Set(currentFonti.filter((fonte) => fonte.escluso).map((fonte) => fonte.id));
    // Fonti già in mappa, con massime e passaggi: senza, il modello non può riesaminare le tesi esistenti.
    const knownSources = sourcesFromConceptMap(currentMappaConcettuale);
    const activeSources = [...knownSources, ...newSources].filter((source) => !excludedIds.has(source.sourceId));
    const usableIds = new Set([
      ...activeSources.map((source) => source.sourceId),
      // Sessioni salvate senza mappa concettuale.
      ...knownIds.filter((id) => !excludedIds.has(id)),
    ]);
    const withoutExcluded = (orientamento: Orientamento | null) =>
      orientamento && { ...orientamento, fonti: orientamento.fonti.filter((fonte) => !fonte.escluso) };

    const mappingSystemPrompt = buildRefineMappingSystemPrompt({
      originalPrompt,
      direttivaHitl,
    });

    await reportDeepAnalysisProgress(
      sessionId,
      "mapping",
      `Integro ${newSources.length} nuove fonti nella mappa dialettica.`
    );

    const rawMapping = await generateResearchMapping(
      RefineMappingSchema,
      mappingSystemPrompt,
      JSON.stringify({
        currentInquadramento,
        currentMappaDialettica: {
          ...currentMappaDialettica,
          orientamentoFavorevole: withoutExcluded(currentMappaDialettica.orientamentoFavorevole),
          orientamentoContrario: withoutExcluded(currentMappaDialettica.orientamentoContrario),
        },
        fontiAcquisite: activeSources.filter((source) => knownSet.has(source.sourceId)).map(sourceForPrompt),
        nuoveFonti: newSources.map(sourceForPrompt),
        ...(collected.norme.length ? { testoNorme: collected.norme } : {}),
        ...(attachedText ? { testoAllegati: attachedText } : {}),
      }),
      "refine_mapping",
      "Errore durante l'aggiornamento della mappa dialettica",
      correlationId
    );

    if (!rawMapping) {
      throw new Error("Output della mappa dialettica vuoto.");
    }

    const newIds = new Set(newSources.map((source: ResearchSource) => source.sourceId));
    const avvisiTesi: string[] = [];

    /** La tesi aggiornata conta solo se ha fonti reali; il ritiro solo se il modello lo dichiara. */
    const updateThesis = (
      key: "favorevole" | "contrario",
      current: Orientamento | null,
      incoming: RawMapping["mappaDialettica"]["orientamentoFavorevole"]
    ): Orientamento | null => {
      if (!incoming) {
        const ritiro = (rawMapping.tesiRitirate ?? []).find((item) => item.orientamento === key);
        if (!current || !ritiro) return current;
        avvisiTesi.push(`Tesi ritirata dopo l'approfondimento: «${current.titoloTesi}». ${ritiro.motivo}`);
        return null;
      }

      const incomingFonti = (validaFonti(incoming.fonti, activeSources) as Orientamento["fonti"])
        .filter((fonte) => usableIds.has(fonte.id));
      if (incomingFonti.length === 0) {
        if (!current) {
          avvisiTesi.push(
            "Tesi non riportate: alcune tesi non sono supportate da fonti reperite, è consigliabile affinare la ricerca."
          );
        }
        return current;
      }

      const merged = new Map((current?.fonti ?? []).map((fonte) => [fonte.id, fonte]));
      for (const fonte of incomingFonti) {
        const existing = merged.get(fonte.id);
        merged.set(fonte.id, existing
          ? { ...existing, ...fonte, escluso: existing.escluso ?? false, nuova: existing.nuova ?? false }
          : { ...fonte, nuova: newIds.has(fonte.id) });
      }
      const passaggi = [
        ...verifyQuotes(incoming.passaggiChiave, activeSources),
        ...(current?.passaggiChiave ?? []).filter((item) => !excludedIds.has(item.fonteId)),
      ];
      return {
        titoloTesi: incoming.titoloTesi,
        argomentazioneLogica: incoming.argomentazioneLogica,
        fonti: Array.from(merged.values()),
        passaggiChiave: Array.from(new Map(passaggi.map((item) => [item.testo, item])).values()).slice(0, 6),
      };
    };

    const mergedFav = updateThesis(
      "favorevole", currentMappaDialettica.orientamentoFavorevole, rawMapping.mappaDialettica.orientamentoFavorevole);
    const mergedCont = updateThesis(
      "contrario", currentMappaDialettica.orientamentoContrario, rawMapping.mappaDialettica.orientamentoContrario);

    const copertura = describeCoverage({
      sources: [...knownSources, ...newSources],
      doctrine: knownSources.some((source) => source.kind === "dottrina") ? "trovata" : collected.doctrine,
      contrarioProposto: Boolean(rawMapping.mappaDialettica.orientamentoContrario),
      contrario: mergedCont,
      allegati: docs.length,
      ricercaContraria: collected.ricercaContraria,
      errori: collected.errori,
    });

    const mergedMappaDialettica = {
      orientamentoFavorevole: mergedFav,
      orientamentoContrario: mergedCont,
      puntiAperti: Array.from(
        new Set([
          ...avvisiTesi,
          // Gli avvisi delle ricerche precedenti si ricalcolano: "nessun contrario" non sopravvive a una tesi trovata.
          ...(currentMappaDialettica.puntiAperti ?? []).filter((punto) => !SYSTEM_NOTICE.test(punto)),
          ...(rawMapping.mappaDialettica.puntiAperti ?? []).filter((punto) => !SYSTEM_NOTICE.test(punto)),
          ...copertura.avvisi,
        ])
      ),
    };

    const mergedInquadramento = {
      qualificazioneGiuridica:
        rawMapping.inquadramento.qualificazioneGiuridica ||
        currentInquadramento.qualificazioneGiuridica,
      fattispecieEstratta:
        rawMapping.inquadramento.fattispecieEstratta ||
        currentInquadramento.fattispecieEstratta,
      normeRiferimento: rawMapping.inquadramento.normeRiferimento?.length
        ? rawMapping.inquadramento.normeRiferimento
        : currentInquadramento.normeRiferimento,
    };

    const newConceptMap = buildConceptMap({
      prompt: originalPrompt,
      // Anche le fonti già note: le tesi aggiornate vanno collegate a tutte le loro fonti.
      sources: [...knownSources, ...newSources],
      mappaDialettica: mergedMappaDialettica,
      normeRiferimento: mergedInquadramento.normeRiferimento,
      normeLette: collected.norme,
    });

    const finalConceptMap = mergeConceptMaps(
      currentMappaConcettuale,
      newConceptMap
    );

    const passaggiLetti = finalConceptMap.nodes.filter((node) => Array.isArray(node.metadata?.passaggi)).length;
    const normeLette = finalConceptMap.nodes.filter((node) => node.metadata?.origine === "normattiva").length;
    logDeepAnalysisEvent("phase_finished", {
      correlationId,
      action: "refine_research",
      phase: "coverage",
      status: "completed",
      sourceCount: finalConceptMap.sourceIds.length,
      coverage: copertura.stato,
    });

    return {
      inquadramento: mergedInquadramento,
      mappaDialettica: mergedMappaDialettica,
      mappaConcettuale: finalConceptMap,
      copertura: { ...copertura.stato, motivazioniLette: passaggiLetti, normeLette },
    };
  }
);

type Report = z.infer<typeof ReportSintesiSchema>;

/** Toglie gli identificativi inesistenti e segnala le decisioni citate ma assenti dai dati. */
function verifyReport(
  report: Report,
  sources: { ids: Set<string>; nodeToSource: Map<string, string>; evidence: string }
): { report: z.infer<typeof ReportSintesiVerificatoSchema>; removed: number } {
  let removed = 0;
  const clean = (text: string) => {
    const result = cleanCitations(text, sources);
    removed += result.removed;
    // Un'affermazione che poggiava solo su fonti inventate resta leggibile, ma dichiarata.
    return result.removed > 0 && result.valid === 0 ? `${result.text} ${NO_SOURCE_NOTE}` : result.text;
  };
  const cleaned: Report = {
    titoloReport: clean(report.titoloReport),
    executiveSummary: clean(report.executiveSummary),
    contestoENorme: clean(report.contestoENorme),
    argomentazioniAzione: report.argomentazioniAzione.map(clean),
    rischiEEccezioni: report.rischiEEccezioni.map(clean),
    conclusioniStrategiche: clean(report.conclusioniStrategiche),
  };
  const citazioniNonVerificate = findUnverifiedDecisions(
    Object.values(cleaned).flat(),
    sources.evidence
  );
  return { report: { ...cleaned, ...(citazioniNonVerificate.length ? { citazioniNonVerificate } : {}) }, removed };
}

export const generateSynthesisReportFlow = ai.defineFlow(
  {
    name: "generateSynthesisReportFlow",
    inputSchema: z.object({
      quesitoOriginale: z.string().min(1).max(20_000),
      inquadramento: InquadramentoSchema,
      mappaDialettica: MappaDialetticaSchema,
      mappaConcettuale: ConceptMapSchema.nullable().optional(),
      userId: z.string().min(1),
      sessionId: z.string().optional(),
      correlationId: z.string().optional(),
    }),
    outputSchema: ReportSintesiVerificatoSchema,
  },
  async ({
    quesitoOriginale,
    inquadramento,
    mappaDialettica,
    mappaConcettuale,
    sessionId,
    correlationId: inputCorrelationId,
  }) => {
    const correlationId = createDeepAnalysisCorrelationId(inputCorrelationId);

    const tutteLeFonti = [
      ...(mappaDialettica.orientamentoFavorevole?.fonti ?? []),
      ...(mappaDialettica.orientamentoContrario?.fonti ?? []),
    ];
    const excludedIds = new Set(tutteLeFonti.filter((fonte) => fonte.escluso).map((fonte) => fonte.id));

    type Orientamento = z.infer<typeof MappaDialetticaSchema>["orientamentoFavorevole"];
    /** Senza le fonti escluse; una tesi rimasta senza fonti non entra nella sintesi. */
    const activeThesis = (orientamento: Orientamento): Orientamento => {
      if (!orientamento) return null;
      const fonti = orientamento.fonti.filter((fonte) => !excludedIds.has(fonte.id));
      if (fonti.length === 0 && orientamento.fonti.length > 0) return null;
      return {
        ...orientamento,
        fonti,
        passaggiChiave: (orientamento.passaggiChiave ?? []).filter((item) => !excludedIds.has(item.fonteId)),
      };
    };

    const mappaFiltrata = {
      orientamentoFavorevole: activeThesis(mappaDialettica.orientamentoFavorevole),
      orientamentoContrario: activeThesis(mappaDialettica.orientamentoContrario),
      puntiAperti: Array.from(new Set(mappaDialettica.puntiAperti ?? [])),
    };

    const conceptMap = sanitizeConceptMapForSynthesis(mappaConcettuale, excludedIds);
    const fontiEscluse = Array.from(
      new Set(tutteLeFonti.filter((fonte) => excludedIds.has(fonte.id)).map((fonte) => fonte.titolo ?? "Fonte"))
    );

    const datiAnalisiJSON = JSON.stringify(
      {
        inquadramento,
        mappaDialettica: mappaFiltrata,
        mappaConcettuale: conceptMap,
        // Solo il nome: l'argomentazione delle tesi può ancora nominarle.
        ...(fontiEscluse.length ? { fontiEscluse } : {}),
      },
      null,
      2
    );

    const systemPrompt = buildSynthesisReportSystemPrompt(quesitoOriginale);
    const synthesisStartedAt = Date.now();

    try {
      await reportDeepAnalysisProgress(
        sessionId,
        "synthesis",
        "Sto redigendo la sintesi strategica sulle fonti verificate."
      );
      const response = await generateWithVertexRetry(
        () =>
          ai.generate({
            messages: [
              {
                role: "system",
                content: [
                  {
                    text: systemPrompt,
                  },
                ],
              },
              {
                role: "user",
                content: [
                  {
                    text: `DATI CONSOLIDATI DELLA RICERCA:\n\n${datiAnalisiJSON}`,
                  },
                ],
              },
            ],
            output: {
              schema: ReportSintesiSchema,
            },
          }),
        async (retryNumber, delayMs) => {
          await reportDeepAnalysisProgress(
            sessionId,
            "synthesis",
            `Vertex AI è momentaneamente occupato. Nuovo tentativo ${retryNumber}/2 tra ${Math.round(delayMs / 1000)} secondi.`
          );
        }
      );
      logDeepAnalysisEvent("phase_finished", {
        correlationId,
        phase: "synthesis",
        status: "completed",
        durationMs: Date.now() - synthesisStartedAt,
      });

      if (!response?.output) {
        throw new Error("Generazione del report fallita: output vuoto.");
      }

      const { report, removed } = verifyReport(ReportSintesiSchema.parse(response.output), {
        ids: new Set([
          ...tutteLeFonti.map((fonte) => fonte.id).filter((id) => !excludedIds.has(id)),
          ...(conceptMap?.sourceIds ?? []),
          ...(conceptMap?.nodes ?? []).flatMap((node) => (node.url ? [node.url] : [])),
        ]),
        nodeToSource: new Map(
          (conceptMap?.nodes ?? []).flatMap((node) => {
            if (node.sourceId) return [[node.id, node.sourceId] as const];
            // Norme: il modello può usare l'id del nodo o l'URL senza la data di vigenza.
            return node.url ? [[node.id, node.url] as const, [node.url.replace(/!vig=.*$/, ""), node.url] as const] : [];
          })
        ),
        // Il quesito può citare decisioni che l'utente conosce già.
        evidence: `${quesitoOriginale}\n${JSON.stringify({ inquadramento, mappaFiltrata, conceptMap })}`,
      });
      logDeepAnalysisEvent("phase_finished", {
        correlationId,
        phase: "citation_check",
        status: "completed",
        removedCitations: removed,
        unverifiedDecisions: report.citazioniNonVerificate?.length ?? 0,
      });
      return report;
    } catch (err: unknown) {
      logDeepAnalysisEvent("phase_failed", {
        correlationId,
        phase: "synthesis",
        status: "failed",
        durationMs: Date.now() - synthesisStartedAt,
        errorType: getSafeErrorType(err),
      });
      logSafeError("DEEP_ANALYSIS_SYNTHESIS_FAILED", err);
      if (err instanceof VertexAiTemporarilyUnavailableError) {
        throw err;
      }
      throw new Error(
        `Errore nella stesura del report: ${getErrorMessage(err)}`
      );
    }
  }
);
