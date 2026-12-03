import { randomUUID } from "node:crypto";
import { z } from 'genkit';
import { ai } from "../_config";
import { internalDatabaseSearch, userFileSearch, webSearch } from "../tools/index";
import {
  Domanda,
  FonteSchema,
  InformazioneGiro,
  MAX_DOMANDE,
  RichiestaInformazioni,
  RichiestaInformazioniSchema,
  ReviewListSchema,
} from "./_schema";
import {
  buildAskSystemPrompt,
  buildCaseLawSummaryPrompt,
  buildQuoteQuestionsPrompt,
  buildQuoteSystemPrompt,
  formatAdditionalInformation,
  formatUnansweredQuestions,
  buildRedraftSystemPrompt,
  buildReviewSystemPrompt,
  formatReviewCriteria,
  formatWritingInstructions,
  SENZA_FONTI_MARKER,
} from "./_prompts";
import { RisultatoRicerca, searchJurioDatabase, titoloProvvedimento } from "./_search";
import { logSafeError } from "../../_logging";

/**
 * Modello per strumento. `undefined` = predefinito di _config (gemini-3.5-flash, thinking LOW):
 * serve agli strumenti che chiamano i tool e citano fonti, dove conta il rispetto delle regole.
 * Il lite solo per compiti di pura trasformazione del testo, senza tool.
 */
export const WORD_LITE_MODEL = "vertexai/gemini-3.5-flash-lite";
export const WORD_MODELS: Record<"quote" | "quoteQuestions" | "review" | "redraft" | "ask" | "caseLawPlan", string | undefined> = {
  quote: undefined,
  quoteQuestions: WORD_LITE_MODEL,
  review: undefined,
  redraft: undefined,
  ask: undefined,
  caseLawPlan: WORD_LITE_MODEL,
};

/**
 * Giri massimi di chiamate agli strumenti per richiesta. Il default di Genkit (5) interrompe la
 * revisione con un playbook (molte clausole da verificare) con "Exceeded maximum tool call iterations".
 * La revisione ne ha di più; tutte restano ben dentro il timeout di wordAgent (300 s).
 */
export const WORD_MAX_TURNS = { quote: 8, review: 12, redraft: 8, ask: 8 } as const;

const DocumentoUsatoSchema = z.object({ id: z.string(), nome: z.string() });

/** Documenti di Jurio scelti nel pannello, già letti e autorizzati dal chiamante (vedi _documents.ts). */
const DocumentiLettiSchema = z
  .object({
    testo: z.string().nullable(),
    usati: z.array(DocumentoUsatoSchema),
    avvisi: z.array(z.string()),
  })
  .nullable()
  .optional()
  .describe("Estratti dei documenti dell'utente già letti e autorizzati dal chiamante.");

export const wordQuoteFlow = ai.defineFlow(
  {
    name: 'wordQuoteFlow',
    inputSchema: z.object({
      contesto: z.string().min(1).describe("Il testo evidenziato in Word o il concetto digitato dall'utente."),
      promptIndirizzamento: z.string().optional().describe("Eventuale direttiva specifica."),
      istruzioni: z
        .object({ titolo: z.string(), testo: z.string() })
        .nullable()
        .optional()
        .describe("Istruzioni di scrittura (type 'scrittura') già caricate e autorizzate dal chiamante."),
      informazioni: z
        .array(z.object({ domanda: z.string(), risposta: z.string() }))
        .optional()
        .describe("Risposte dell'avvocato alle domande sulle informazioni mancanti."),
      documenti: DocumentiLettiSchema,
      filters: z.array(z.any()).optional(),
      userId: z.string(),
    }),
    outputSchema: z.object({
      testoQuote: z.string(),
      fonti: z.array(FonteSchema),
      /** true = nessuna fonte pertinente: testo redatto solo su concetto e istruzioni. */
      senzaFonti: z.boolean(),
      /** Documenti dell'utente da cui sono arrivati estratti, e avvisi sulla loro lettura. */
      documentiUsati: z.array(z.object({ id: z.string(), nome: z.string() })).optional(),
      avvisiDocumenti: z.array(z.string()).optional(),
    }),
  },
  async (input, { sendChunk }) => {
    sendChunk({ status: "Ricerca nel database..." });

    // Isolamento degli input dell'utente con Delimitatori XML per evitare Prompt Injection
    let userPrompt = `<CONTESTO_GIURIDICO>\n${input.contesto}\n</CONTESTO_GIURIDICO>`;

    if (input.istruzioni?.testo.trim()) {
      userPrompt += `\n${formatWritingInstructions(input.istruzioni.titolo, input.istruzioni.testo.trim())}`;
    }

    if (input.documenti?.testo) {
      userPrompt += `\n${input.documenti.testo}`;
    }

    const informazioni = (input.informazioni ?? []).filter((i) => i.risposta.trim());
    if (informazioni.length > 0) {
      userPrompt += `\n${formatAdditionalInformation(informazioni)}`;
    }

    if (input.promptIndirizzamento?.trim()) {
      userPrompt += `\n<ISTRUZIONE_UTENTE>\n${input.promptIndirizzamento.trim()}\n</ISTRUZIONE_UTENTE>`;
    }

    const messages = [
      { role: "system" as const, content: [{ text: buildQuoteSystemPrompt() }] },
      { role: "user" as const, content: [{ text: userPrompt }] },
    ];

    try {
      const response = await ai.generate({
        model: WORD_MODELS.quote,
        maxTurns: WORD_MAX_TURNS.quote,
        messages: messages as any,
        tools: [internalDatabaseSearch], 
        context: {
          userId: input.userId,
          uiFilters: Array.isArray(input.filters) ? input.filters : []
        },
        onChunk: (chunk) => {
          const toolName = chunk.content?.find((p: any) => p.toolRequest)?.toolRequest?.name;
          if (toolName) sendChunk({ status: "Analisi sentenze trovate..." });
        }
      });

      const fontiFinali = estraiFontiDalRisultato(response);
      const rawText = rimuoviIdInterni(response.text ?? "");
      const marcato = rawText.includes(SENZA_FONTI_MARKER) || rawText.includes("NESSUN_RISULTATO");
      const testo = rawText.replace(SENZA_FONTI_MARKER, "").replace("NESSUN_RISULTATO", "").trim();

      // Testo vuoto: l'add-in lo mostra come errore, mai come testo da inserire nel documento.
      const meta = {
        documentiUsati: input.documenti?.usati ?? [],
        avvisiDocumenti: input.documenti?.avvisi ?? [],
      };
      if (!testo) return { testoQuote: "", fonti: [], senzaFonti: true, ...meta };

      // Senza fonti pertinenti (o se il tool non ne ha restituite) il testo si basa solo sul prompt: niente fonti mostrate.
      if (marcato || fontiFinali.length === 0) {
        return { testoQuote: testo, fonti: [], senzaFonti: true, ...meta };
      }

      return { testoQuote: testo, fonti: fontiFinali, senzaFonti: false, ...meta };

    } catch (error) {
      logSafeError("WORD_QUOTE_FLOW_FAILED", error);
      throw new Error("Si è verificato un errore durante la ricerca o la generazione della citazione.");
    }
  }
);

/** Ripulisce le domande del modello: tipi coerenti, id univoci, al massimo MAX_DOMANDE. */
export function normalizzaDomande(domande: Domanda[]): Domanda[] {
  const visti = new Set<string>();
  return domande
    .filter((d) => d?.domanda?.trim())
    .slice(0, MAX_DOMANDE)
    .map((d, i) => {
      let id = (d.id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || `d${i + 1}`;
      if (visti.has(id)) id = `${id}_${i + 1}`;
      visti.add(id);
      const opzioni = (d.opzioni ?? []).map((o) => o.trim()).filter(Boolean).slice(0, 5);
      const scelta = d.tipo === "scelta" && opzioni.length >= 2;
      return {
        id,
        domanda: d.domanda.trim(),
        tipo: d.tipo === "scelta" && !scelta ? "testo_breve" : d.tipo,
        ...(scelta ? { opzioni } : {}),
        obbligatoria: !!d.obbligatoria,
      };
    });
}

/**
 * Prima della redazione: chiede se mancano elementi essenziali (modello lite, senza tool né ricerca).
 * Restituisce le domande da porre all'avvocato, oppure null se si può redigere subito.
 */
const chiaveDomanda = (d: string) => d.toLowerCase().replace(/[^a-z0-9àèéìòù]+/g, " ").trim();

export async function valutaInformazioniMancanti(input: {
  contesto: string;
  istruzioni?: { titolo: string; testo: string } | null;
  promptIndirizzamento?: string;
  /** Domande dei giri precedenti con le risposte ("" = lasciata senza risposta). */
  informazioni?: InformazioneGiro[];
  /** Estratti dei documenti dell'utente (<DOCUMENTI_UTENTE>), per non chiedere dati già presenti. */
  documenti?: string | null;
}): Promise<RichiestaInformazioni | null> {
  let userPrompt = `<CONTESTO_GIURIDICO>\n${input.contesto}\n</CONTESTO_GIURIDICO>`;
  if (input.istruzioni?.testo.trim()) {
    userPrompt += `\n${formatWritingInstructions(input.istruzioni.titolo, input.istruzioni.testo.trim())}`;
  }
  if (input.promptIndirizzamento?.trim()) {
    userPrompt += `\n<ISTRUZIONE_UTENTE>\n${input.promptIndirizzamento.trim()}\n</ISTRUZIONE_UTENTE>`;
  }
  const precedenti = input.informazioni ?? [];
  const risposte = precedenti.filter((i) => i.risposta.trim());
  const senzaRisposta = precedenti.filter((i) => !i.risposta.trim()).map((i) => i.domanda);
  if (risposte.length > 0) userPrompt += `\n${formatAdditionalInformation(risposte)}`;
  if (senzaRisposta.length > 0) userPrompt += `\n${formatUnansweredQuestions(senzaRisposta)}`;
  if (input.documenti) userPrompt += `\n${input.documenti}`;

  const response = await ai.generate({
    model: WORD_MODELS.quoteQuestions,
    system: buildQuoteQuestionsPrompt(),
    prompt: userPrompt,
    output: { schema: RichiestaInformazioniSchema },
  });
  const out = response?.output;
  if (!out?.servonoInformazioni) return null;
  // Mai riproporre una domanda già posta in un giro precedente.
  const giaPoste = new Set(precedenti.map((i) => chiaveDomanda(i.domanda)));
  const domande = normalizzaDomande((out.domande ?? []).filter((d) => !giaPoste.has(chiaveDomanda(d?.domanda ?? ""))));
  if (domande.length === 0) return null;
  return { motivo: (out.motivo ?? "").trim() || "Per redigere un testo efficace servono alcune informazioni.", domande };
}

export const wordReviewFlow = ai.defineFlow(
  {
    name: 'wordReviewFlow',
    inputSchema: z.object({
      chunks: z.array(z.string()).describe("L'array dei frammenti di testo da analizzare inviati dal Frontend."),
      promptIndirizzamento: z.string().optional().describe("Eventuali direttive specifiche dell'avvocato."),
      criteri: z
        .object({ titolo: z.string(), testo: z.string() })
        .nullable()
        .optional()
        .describe("Prompt Jurio o playbook dell'utente da applicare, già caricato e autorizzato dal chiamante."),
      userId: z.string(),
    }),
    outputSchema: ReviewListSchema,
  },
  async (input, { sendChunk }) => {
    sendChunk({ message: { status: "Lettura dell'atto e individuazione tesi critiche..." } });

    let contestoDocumento = `<TESTO_DOCUMENTO>\n`;
    input.chunks.forEach((chunk, index) => {
      if (chunk.trim()) {
        contestoDocumento += `[BLOCCO ${index + 1}]\n${chunk}\n\n`;
      }
    });
    contestoDocumento += `</TESTO_DOCUMENTO>`;

    if (input.promptIndirizzamento?.trim()) {
      contestoDocumento += `\n<ISTRUZIONI_SPECIFICHE>\n${input.promptIndirizzamento}\n</ISTRUZIONI_SPECIFICHE>`;
    }
    if (input.criteri?.testo.trim()) {
      contestoDocumento += `\n${formatReviewCriteria(input.criteri.titolo, input.criteri.testo)}`;
    }

    const messages = [
      { role: "system" as const, content: [{ text: buildReviewSystemPrompt() }] },
      { role: "user" as const, content: [{ text: contestoDocumento }] },
    ];

    try {
      const response = await ai.generate({
        model: WORD_MODELS.review,
        maxTurns: WORD_MAX_TURNS.review,
        messages: messages as any,
        tools: [internalDatabaseSearch, webSearch], 
        context: { userId: input.userId },
        output: { schema: ReviewListSchema },
        onChunk: (chunk) => {
          const toolReq = chunk.content?.find((p: any) => p.toolRequest)?.toolRequest;
          if (toolReq) {
            const toolName = toolReq.name;
            const args = toolReq.input as any;
            const queryStr = args.query ? `"${args.query}"` : "argomento";
            
            if (toolName === 'internalDatabaseSearch') {
              sendChunk({ message: { status: `Ricerca in archivio: ${queryStr}...` } });
            }
            if (toolName === 'webSearch') {
              sendChunk({ message: { status: `Ricerca web di conferma: ${queryStr}...` } });
            }
          }
        }
      });
      sendChunk({ message: { status: "Stesura dell'analisi e assegnazione semafori..." } });

      if (!response.output || !response.output.tesi) {
        console.warn("[GUARDRAIL] L'AI ha restituito un output nullo o vuoto. Forzo un array tesi vuoto.");
        return { tesi: [] };
      }

      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

      const tesiNormalizzate = response.output.tesi.map((item, index) => {
        const fontiPulite = (item.fonti || []).filter((f: any) => {
          const rawId = f.id !== undefined && f.id !== null ? String(f.id).trim() : "";
          const isValid = rawId !== "" && uuidRegex.test(rawId);
          
          if (!isValid) {
            console.warn(`[GUARDRAIL] Fonte scartata per assenza di ID valido:`, f);
          }
          
          return isValid;
        });

        return {
          ...item,
          id: item.id || `tesi_${Date.now()}_${index}`,
          fonti: fontiPulite,
          testoOriginale: item.testoOriginale
        };
      });

      type ReviewOutput = z.infer<typeof ReviewListSchema>;
  
      return { tesi: tesiNormalizzate } as ReviewOutput;

    } catch (error) {
      logSafeError("WORD_REVIEW_FLOW_FAILED", error);
      throw new Error("Si è verificato un errore durante l'analisi di conformità.");
    }
  }
);

export const wordRedraftFlow = ai.defineFlow(
  {
    name: 'wordRedraftFlow',
    inputSchema: z.object({
      text: z.string().min(1).describe("Il testo selezionato in Word da riscrivere."),
      promptDirettiva: z.string().optional().describe("La direttiva di riscrittura dell'avvocato."),
      fascicoloId: z.string().nullable().optional().describe("Fascicolo di contesto, già verificato dal chiamante."),
      documenti: DocumentiLettiSchema,
      userId: z.string(),
    }),
    outputSchema: z.object({
      risultato: z.string(),
      fonti: z.array(FonteSchema),
      documentiUsati: z.array(DocumentoUsatoSchema),
      avvisiDocumenti: z.array(z.string()),
    }),
  },
  async (input, { sendChunk }) => {
    sendChunk({ status: "Analisi del testo e ricerca dei precedenti..." });

    const hasFascicolo = Boolean(input.fascicoloId);
    let userPrompt = `<TESTO_DA_RISCRIVERE>\n${input.text}\n</TESTO_DA_RISCRIVERE>`;
    if (input.promptDirettiva?.trim()) {
      userPrompt += `\n<DIRETTIVA>\n${input.promptDirettiva.trim()}\n</DIRETTIVA>`;
    }
    const testoDocumenti = input.documenti?.testo ?? null;
    if (testoDocumenti) userPrompt += `\n${testoDocumenti}`;

    const messages = [
      { role: "system" as const, content: [{ text: buildRedraftSystemPrompt(hasFascicolo, Boolean(testoDocumenti)) }] },
      { role: "user" as const, content: [{ text: userPrompt }] },
    ];

    try {
      const response = await ai.generate({
        model: WORD_MODELS.redraft,
        maxTurns: WORD_MAX_TURNS.redraft,
        messages: messages as any,
        tools: hasFascicolo ? [internalDatabaseSearch, userFileSearch] : [internalDatabaseSearch],
        context: { userId: input.userId, fascicoloId: input.fascicoloId ?? undefined },
        onChunk: (chunk) => {
          const toolName = chunk.content?.find((p: any) => p.toolRequest)?.toolRequest?.name;
          if (toolName === "userFileSearch") sendChunk({ status: "Consultazione dei documenti del fascicolo..." });
          else if (toolName) sendChunk({ status: "Verifica giurisprudenziale..." });
        },
      });

      sendChunk({ status: "Stesura della proposta..." });
      const risultato = rimuoviIdInterni(response.text ?? "");
      if (!risultato) {
        throw new Error("EMPTY_REDRAFT");
      }

      return {
        risultato,
        fonti: estraiFontiDalRisultato(response),
        documentiUsati: input.documenti?.usati ?? [],
        avvisiDocumenti: input.documenti?.avvisi ?? [],
      };
    } catch (error) {
      logSafeError("WORD_REDRAFT_FLOW_FAILED", error);
      throw new Error("Si è verificato un errore durante la riscrittura.");
    }
  }
);

const AskTurnSchema = z.object({ role: z.enum(["user", "model"]), text: z.string() });

/** Domande sul documento. Nessuna persistenza: la cronologia arriva dal pannello e lì resta. */
export const wordAskFlow = ai.defineFlow(
  {
    name: "wordAskFlow",
    inputSchema: z.object({
      domanda: z.string().min(1),
      documento: z.string().optional(),
      cronologia: z.array(AskTurnSchema).optional(),
      fascicoloId: z.string().nullable().optional().describe("Fascicolo di contesto, già verificato dal chiamante."),
      documenti: DocumentiLettiSchema,
      userId: z.string(),
    }),
    outputSchema: z.object({
      risposta: z.string(),
      fonti: z.array(FonteSchema),
      documentiUsati: z.array(DocumentoUsatoSchema),
      avvisiDocumenti: z.array(z.string()),
    }),
  },
  async (input, { sendChunk }) => {
    sendChunk({ status: "Lettura del documento..." });
    const hasDocument = Boolean(input.documento?.trim());

    const storia = (input.cronologia ?? []).map((turn) => ({
      role: turn.role,
      content: [{ text: turn.text }],
    }));
    let domanda = `<DOMANDA>\n${input.domanda.trim()}\n</DOMANDA>`;
    if (hasDocument) domanda = `<DOCUMENTO>\n${input.documento}\n</DOCUMENTO>\n${domanda}`;
    const testoDocumenti = input.documenti?.testo ?? null;
    if (testoDocumenti) domanda = `${testoDocumenti}\n${domanda}`;
    const hasFascicolo = Boolean(input.fascicoloId);

    const messages = [
      { role: "system" as const, content: [{ text: buildAskSystemPrompt(hasDocument, { hasFascicolo, hasDocumenti: Boolean(testoDocumenti) }) }] },
      ...storia,
      { role: "user" as const, content: [{ text: domanda }] },
    ];

    try {
      const response = await ai.generate({
        model: WORD_MODELS.ask,
        maxTurns: WORD_MAX_TURNS.ask,
        messages: messages as any,
        tools: hasFascicolo ? [internalDatabaseSearch, userFileSearch] : [internalDatabaseSearch],
        context: { userId: input.userId, uiFilters: [], fascicoloId: input.fascicoloId ?? undefined },
        onChunk: (chunk) => {
          const toolName = chunk.content?.find((p: any) => p.toolRequest)?.toolRequest?.name;
          if (toolName === "userFileSearch") sendChunk({ status: "Consultazione dei documenti del fascicolo..." });
          else if (toolName) sendChunk({ status: "Ricerca nella banca dati Jurio..." });
        },
      });
      const risposta = rimuoviIdInterni(response.text ?? "");
      if (!risposta) throw new Error("EMPTY_ASK");
      return {
        risposta,
        fonti: estraiFontiDalRisultato(response),
        documentiUsati: input.documenti?.usati ?? [],
        avvisiDocumenti: input.documenti?.avvisi ?? [],
      };
    } catch (error) {
      logSafeError("WORD_ASK_FLOW_FAILED", error);
      throw new Error("Si è verificato un errore durante la risposta.");
    }
  }
);

const CaseLawPlanSchema = z.object({
  sintesi: z.string(),
  query: z.array(z.string()).min(1).max(3),
});

/** Una sola chiamata al modello (sintesi + query), poi ricerca semantica senza AI. */
export const wordCaseLawFlow = ai.defineFlow(
  {
    name: "wordCaseLawFlow",
    inputSchema: z.object({ documento: z.string().min(1), userId: z.string() }),
    outputSchema: z.object({
      sintesi: z.string(),
      query: z.array(z.string()),
      risultati: z.array(z.any()),
    }),
  },
  async (input, { sendChunk }) => {
    sendChunk({ status: "Sintesi del documento..." });
    let piano: z.infer<typeof CaseLawPlanSchema>;
    const pianifica = async (model: string | undefined) => {
      const response = await ai.generate({
        model,
        system: buildCaseLawSummaryPrompt(),
        prompt: `<DOCUMENTO>\n${input.documento}\n</DOCUMENTO>`,
        output: { schema: CaseLawPlanSchema },
      });
      if (!response?.output?.sintesi || !response.output.query?.length) throw new Error("EMPTY_CASE_LAW_PLAN");
      return response.output;
    };
    try {
      // Con il lite, in caso di errore o output incompleto si ripiega una volta sul modello predefinito.
      piano = WORD_MODELS.caseLawPlan
        ? await pianifica(WORD_MODELS.caseLawPlan).catch((liteError: unknown) => {
            logSafeError("WORD_CASE_LAW_SUMMARY_LITE_FAILED", liteError);
            return pianifica(undefined);
          })
        : await pianifica(undefined);
    } catch (error) {
      logSafeError("WORD_CASE_LAW_SUMMARY_FAILED", error);
      throw new Error("Si è verificato un errore durante la sintesi del documento.");
    }

    sendChunk({ status: "Ricerca dei precedenti pertinenti..." });
    const query = piano.query.map((q) => q.trim()).filter(Boolean).slice(0, 3);
    const esiti = await Promise.all(
      query.map((q) =>
        searchJurioDatabase({ mode: "semantic", query: q, userId: input.userId, limit: 8 }).catch((error) => {
          logSafeError("WORD_CASE_LAW_SEARCH_FAILED", error);
          return { risultati: [] as RisultatoRicerca[], messaggio: null };
        })
      )
    );

    const unici = new Map<string, RisultatoRicerca>();
    for (const r of esiti.flatMap((e) => e.risultati)) {
      const prev = unici.get(r.id);
      if (!prev || (r.score ?? 0) > (prev.score ?? 0)) unici.set(r.id, r);
    }
    const risultati = [...unici.values()].sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 12);
    return { sintesi: piano.sintesi.trim(), query, risultati };
  }
);

export function estraiFontiDalRisultato(response: any) {
  const fontiUniche = new Map<string, any>();
  
  try {
    const resultMessages = response.request?.messages || response.messages || [];
    
    resultMessages.forEach((msg: any) => {
      if (msg.role !== 'tool') return;
      
      const content = msg.content || [];
      content.forEach((part: any) => {
        const output = part.toolResponse?.output;
        if (!output) return;

        const items: any[] = Array.isArray(output) ? output : (output.topMatches || []);

        items.forEach((fonte: any) => {
          if (!fonte || fonte.error || fonte.messaggio) return; 
          
          const key = String(fonte.documento_id ?? fonte.id ?? fonte.numero_sentenza ?? randomUUID());
          if (!fontiUniche.has(key)) fontiUniche.set(key, fonte);
        });
      });
    });
  } catch (parseError) {
    logSafeError("WORD_REVIEW_SOURCE_PARSING_FAILED", parseError);
  }

  return Array.from(fontiUniche.values())
    .map((f) => {
      const titolo = titoloFonte(f);
      if (!titolo) return null;
      let rawScore = f.score ?? null;
      if (rawScore === null && f._distance !== undefined) {
        rawScore = 1 - f._distance;
      }
      return {
        id: String(f.documento_id ?? f.id ?? "id-non-disponibile"),
        titolo,
        url: f.link ?? f.url ?? f.urn ?? undefined,
        score: rawScore !== null ? Math.round(rawScore * 100) / 100 : undefined,
      };
    })
    .filter((f): f is NonNullable<typeof f> => f !== null)
    .slice(0, 5);
}

const testo = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * Titolo leggibile della fonte dai campi restituiti dal tool (organo, sezione, numero/anno, ECLI).
 * Se non c'è nessun campo utile la fonte viene scartata: niente "Documento senza titolo".
 */
function titoloFonte(f: any): string | null {
  const esplicito = testo(f.titolo);
  if (esplicito) return esplicito;
  const organo = testo(f.court) || testo(f.organo_giudicante);
  const sezione = testo(f.sezione);
  const numero = testo(f.caseNumber) || testo(f.numero_sentenza);
  if (organo || sezione) return titoloProvvedimento({ organo, sezione, numero });
  return numero || testo(f.ecli) || null;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const MD = "[*_`]*"; // eventuale formattazione markdown attorno all'etichetta o all'ID
const ETICHETTA = "(?:id|documento_id|identificativo)";
/** "(id: <uuid>)" o "[<uuid>]" */
const ID_TRA_PARENTESI = new RegExp("[ \\t]*[(\\[][ \\t]*" + MD + "(?:" + ETICHETTA + ")?" + MD + "[ \\t]*[:=]?[ \\t]*" + MD + UUID + MD + "[ \\t]*[)\\]]", "gi");
/** ", id: <uuid>" o "**ID:** <uuid>" */
const ID_ETICHETTATO = new RegExp("[,;]?[ \\t]*" + MD + "\\b" + ETICHETTA + "\\b[ \\t]*[:=]?" + MD + "[ \\t]*[:=]?[ \\t]*" + MD + UUID + MD, "gi");
const ID_NUDO = new RegExp("[ \\t]*" + MD + "\\b" + UUID + "\\b" + MD, "gi");

/** Gli identificativi interni (UUID Firestore) non devono comparire nel testo: si citano solo gli estremi. */
export function rimuoviIdInterni(text: string): string {
  return text
    .replace(ID_TRA_PARENTESI, "")
    .replace(ID_ETICHETTATO, "")
    .replace(ID_NUDO, "")
    .replace(/[ \t]*\([ \t]*[,;]?[ \t]*\)/g, "") // parentesi rimaste vuote
    .replace(/^[ \t]*[-*•][ \t]*$/gm, "") // voci di elenco rimaste vuote
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
