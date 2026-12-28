import { z } from 'genkit';

export const ConceptMapNodeSchema = z.object({
  id: z.string(),
  kind: z.enum([
    "quesito",
    "provvedimento",
    "dottrina",
    "web",
    "documento",
    "norma",
    "tesi",
  ]),
  source: z.enum([
    "internal",
    "doctrine",
    "web",
    "document",
    "reference",
    "system",
  ]),
  sourceId: z.string().nullable(),
  label: z.string(),
  url: z.string().nullable().optional(),
  resolved: z.boolean().default(true),
  used: z.boolean().default(true),
  metadata: z.record(z.any()).optional(),
});

export const ConceptMapEdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  type: z.enum([
    "rilevante_per",
    "cita",
    "richiama_norma",
    "supporta",
    "contrasta",
    "correlato",
  ]),
});

export const ConceptMapSchema = z.object({
  version: z.literal(1),
  quesito: z.string(),
  rootId: z.string(),
  nodes: z.array(ConceptMapNodeSchema).max(200),
  edges: z.array(ConceptMapEdgeSchema).max(500),
  sourceIds: z.array(z.string()).max(200),
  stats: z.object({
    provvedimenti: z.number(),
    dottrina: z.number(),
    web: z.number(),
    documenti: z.number(),
    norme: z.number(),
    tesi: z.number(),
    relazioni: z.number(),
  }),
});

export const PrecedenteMinimaleSchema = z.object({
  id: z.string().min(1).describe("TASSATIVO: Se fonte='web', inserisci l'URL completo. Se fonte='interna', inserisci ESCLUSIVAMENTE l'ID univoco del documento Firestore (es. hash alfanumerico dell'ID), MAI il numero della sentenza o la data."),
  fonte: z.enum(["interna", "web"]),
  gradoPertinenza: z.number().min(0).max(100),
  escluso: z.boolean().optional(),
  nuova: z.boolean().optional(),
});

export const PassaggioChiaveSchema = z.object({
  fonteId: z.string().describe("ID della fonte da cui è copiato il passaggio."),
  testo: z.string().describe("Passaggio copiato alla lettera, da 30 a 500 caratteri."),
});

export const OrientamentoSchema = z.object({
  titoloTesi: z.string().describe("Sintesi chiara dell'orientamento giuridico."),
  argomentazioneLogica: z.string().describe("Motivazione e ratio alla base di questo orientamento."),
  fonti: z.array(PrecedenteMinimaleSchema).describe("Sentenze e documenti che supportano specificamente QUESTA tesi."),
  passaggiChiave: z.array(PassaggioChiaveSchema).nullish().describe("Fino a 3 passaggi copiati ALLA LETTERA dal campo 'passaggi' delle fonti. Vuoto se nessuna fonte ha 'passaggi'."),
});

export const ResearchOutputSchema = z.object({
  inquadramento: z.object({
    qualificazioneGiuridica: z.string().describe("Qualificazione tecnica e sintetica."),
    fattispecieEstratta: z.string().describe("Sintesi dei fatti rilevanti."),
    normeRiferimento: z.array(z.string()).describe("Norme e articoli pertinenti."),
  }),
  mappaDialettica: z.object({
    orientamentoFavorevole: OrientamentoSchema.nullable().describe("La tesi che supporta la richiesta/posizione dell'utente."),
    orientamentoContrario: OrientamentoSchema.nullable().describe("La tesi avversa, orientamento minoritario ostile o rischi."),
    puntiAperti: z.array(z.string()).describe("Questioni irrisolte, vuoti normativi o oscillazioni non composte."),
  }),
  mappaConcettuale: ConceptMapSchema,
});

export const CoperturaSchema = z.object({
  dottrina: z.enum(["disattivata", "trovata", "nessun_risultato", "errore"]),
  orientamentoContrario: z.enum(["trovato", "non_trovato", "scartato_senza_fonti", "nessuna_fonte"]),
  allegati: z.number().int().min(0),
  /** Fonti la cui ricerca non è riuscita: l'assenza di risultati non significa assenza di precedenti. */
  ricercheNonRiuscite: z.array(z.string()).optional(),
  /** Decisioni di cui è stata letta la motivazione e norme lette da Normattiva. */
  motivazioniLette: z.number().int().min(0).optional(),
  normeLette: z.number().int().min(0).optional(),
});

export const ResearchOutputWithConceptMapSchema = ResearchOutputSchema.extend({
  mappaConcettuale: ConceptMapSchema,
  /** Cosa la ricerca ha coperto: distingue "nessun orientamento contrario trovato" da "nessuna fonte". */
  copertura: CoperturaSchema.optional(),
});

export const ResearchMappingSchema = ResearchOutputSchema.pick({
  inquadramento: true,
  mappaDialettica: true,
});

/** Mappa aggiornata da un approfondimento: il ritiro di una tesi va dichiarato, non dedotto da un null. */
export const RefineMappingSchema = ResearchMappingSchema.extend({
  tesiRitirate: z.array(z.object({
    orientamento: z.enum(["favorevole", "contrario"]),
    motivo: z.string().describe("Perché le fonti non sostengono più la tesi, in una frase."),
  })).nullish().describe("Solo le tesi esistenti che le fonti non sostengono più. Vuoto se nessuna."),
});

export const DeepAnalysisConfigSchema = z.object({
  /** Non più usato: resta per leggere le sessioni salvate. */
  confidenceLevel: z.number().min(0).max(100).default(80),
  sourceWeb: z.boolean().default(true),
  sourceInternalDB: z.boolean().default(true),
  sourceDoctrine: z.boolean().default(true),
  webLimit: z.number().int().min(1).max(10).default(5),
});

export const InquadramentoSchema = z
  .object({
    qualificazioneGiuridica: z.string().default(""),
    fattispecieEstratta: z.string().default(""),
    normeRiferimento: z.array(z.string()).default([]),
  })
  .passthrough();

const FonteDialetticaSchema = z
  .object({
    id: z.string(),
    fonte: z.enum(["web", "interna"]),
    gradoPertinenza: z.number(),
    escluso: z.boolean().optional(),
    nuova: z.boolean().optional(),
    tipoFonte: z.string().optional(),
    titolo: z.string().optional(),
    url: z.string().nullable().optional(),
    punteggioRicerca: z.number().nullable().optional(),
  })
  .passthrough();

export const MappaDialetticaSchema = z
  .object({
    orientamentoFavorevole: z
      .object({
        titoloTesi: z.string(),
        argomentazioneLogica: z.string(),
        fonti: z.array(FonteDialetticaSchema),
        passaggiChiave: z.array(PassaggioChiaveSchema).nullish(),
      })
      .nullable(),
    orientamentoContrario: z
      .object({
        titoloTesi: z.string(),
        argomentazioneLogica: z.string(),
        fonti: z.array(FonteDialetticaSchema),
        passaggiChiave: z.array(PassaggioChiaveSchema).nullish(),
      })
      .nullable(),
    puntiAperti: z.array(z.string()),
  })
  .passthrough();

export type ResearchSource = {
  nodeId: string;
  sourceId: string;
  source: "internal" | "doctrine" | "web" | "document";
  kind: "provvedimento" | "dottrina" | "web" | "documento";
  label: string;
  url: string | null;
  metadata: Record<string, any>;
  normeCitate: string[];
  precedentiCitati: Array<{
    numero: string;
    anno: number | null;
    sezione?: string;
  }>;
  /** Citazioni testuali dei precedenti richiamati ("Cass. civ., Sez. Un., 15 marzo 2022, n. 8500"). */
  precedentiRichiamati?: string[];
};

export const ReportSintesiSchema = z.object({
  titoloReport: z.string().describe("Un titolo formale e riassuntivo per il parere strategico."),
  executiveSummary: z.string().describe("Sintesi operativa in 2-3 frasi dell'esito dell'indagine. Qual è la risposta al quesito?"),
  contestoENorme: z.string().describe("Breve riassunto della fattispecie e delle norme di riferimento (Inquadramento)."),
  argomentazioniAzione: z.array(z.string()).describe("I punti di forza e le tesi a favore. DEVI citare l'ID delle fonti a supporto."),
  rischiEEccezioni: z.array(z.string()).describe("Le debolezze, i rischi e le tesi contrarie. DEVI citare l'ID delle fonti ostili."),
  conclusioniStrategiche: z.string().describe("Il suggerimento operativo finale. Come deve muoversi l'utente alla luce dei punti aperti?")
});

/** Report salvato: quello del modello più l'esito della verifica delle citazioni. */
export const ReportSintesiVerificatoSchema = ReportSintesiSchema.extend({
  /** Decisioni citate per estremi ma assenti dai dati della ricerca. */
  citazioniNonVerificate: z.array(z.string()).optional(),
});
