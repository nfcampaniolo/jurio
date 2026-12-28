export type SessionStatus = "draft" | "review" | "completed";

export const LIMITE_MASSIMO_DOCUMENTI = 10;

export interface DeepAnalysisConfig {
  /** Non più usato: presente nelle sessioni salvate in passato. */
  confidenceLevel?: number;
  sourceWeb: boolean;
  sourceInternalDB: boolean;
}

export interface PrecedenteReperito {
  id: string;
  fonte: "interna" | "web";
  tipoFonte?: "provvedimento" | "dottrina" | "documento" | "web";
  titolo?: string;
  url?: string;
  gradoPertinenza: number;
  escluso?: boolean;
  nuova?: boolean;
  organo?: string;
  numeroProvvedimento?: string;
  anno?: number;
  massimaUfficiale?: string;
  ratioDecidendi?: string;
  sezione?: string;
  dataSentenza?: string;
}

export interface PassaggioChiave {
  fonteId: string;
  testo: string;
}

export interface OrientamentoDialettico {
  titoloTesi: string;
  argomentazioneLogica: string;
  fonti: PrecedenteReperito[];
  passaggiChiave?: PassaggioChiave[] | null;
}

export interface MappaDialettica {
  orientamentoFavorevole: OrientamentoDialettico | null;
  orientamentoContrario: OrientamentoDialettico | null;
  puntiAperti: string[];
}

export interface CorrenteInterpretativa {
  orientamento: "Prevalente" | "Minoritario" | "Contrasto Giurisprudenziale";
  tesiSostenuta: string;
  fondamentoLogico: string;
  sentenzeCardine: string[];
}

export interface SintesiStrategica {
  titoloReport: string;
  executiveSummary: string;
  contestoENorme: string;
  argomentazioniAzione: string[];
  rischiEEccezioni: string[];
  conclusioniStrategiche: string;
  /** Decisioni citate per estremi ma assenti dai dati della ricerca. */
  citazioniNonVerificate?: string[];
}

export interface DeepAnalysisSession {
  id: string;
  userId: string;
  title: string;
  status: SessionStatus;
  job?: {
    id: string;
    action: "start_research" | "refine_research" | "generate_synthesis";
    status: "queued" | "processing" | "completed" | "failed";
    createdAt?: Date;
    startedAt?: Date;
    completedAt?: Date;
  };
  progress?: {
    phase: string;
    message: string;
    status: "running" | "completed" | "error";
    updatedAt?: Date;
  };
  
  promptOriginale: string;
  documentiAllegati: string[];
  configurazione: DeepAnalysisConfig;
  
  inquadramento?: {
    qualificazioneGiuridica: string;
    fattispecieEstratta: string;
    normeRiferimento: string[];
  };
  
  // Nuova struttura della mappa dialettica
  mappaDialettica?: MappaDialettica;
  
  mappaConcettuale?: {
    nodes?: {
      id: string;
      sourceId?: string | null;
      kind?: string;
      label?: string;
      url?: string | null;
      metadata?: Record<string, unknown>;
    }[];
  };

  // Campo di compatibilità retroattiva (opzionale)
  precedentiReperiti?: PrecedenteReperito[];
  
  correntiInterpretative?: CorrenteInterpretativa[];
  sintesiStrategica?: SintesiStrategica;
  createdAt: Date;
  updatedAt: Date;
}

export interface DocumentoAllegato {
  id: string;
  name: string;
  metadata: string;
  type: string;
  dataSentenza?: {
    type: string;
    seconds: number;
    nanoseconds: number;
  };
  user: string;
  [key: string]: unknown;
}

export interface LogStep {
  id: string;
  timestamp: string;
  message: string;
  status: "pending" | "success" | "error";
}

export type Player = "X" | "O";
export type Cell = Player | null;
export type GameResult = "X" | "O" | "draw" | null;