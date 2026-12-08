/* global Response */
import { fetchWithSecurity } from "../firebase/functions";
import { WORD_AGENT_URL } from "../config/env";
import { httpErrorMessage } from "../tools/sse";

/**
 * Piattaforma Office (PC, Mac, OfficeOnline, ...) per il tracciamento d'uso lato server (word_usage).
 * Nessun dato dell'utente o del documento; assente se Office non è pronto.
 */
export function officePlatform(): string | undefined {
  try {
    const platform =
      typeof Office === "undefined" ? undefined : Office.context?.diagnostics?.platform;
    return typeof platform === "string" && platform ? platform : undefined;
  } catch {
    return undefined;
  }
}

function withClient(body: Record<string, unknown>): Record<string, unknown> {
  const client = officePlatform();
  return client ? { ...body, client } : body;
}

/** Chiamata JSON (azioni senza AI: usage, prompts, search). Lancia un Error leggibile in caso di errore. */
export async function postWordAgent<T>(body: Record<string, unknown>): Promise<T> {
  const response: Response = await fetchWithSecurity(WORD_AGENT_URL, withClient(body));
  if (!response.ok) throw new Error(await httpErrorMessage(response));
  return (await response.json()) as T;
}

/** Avvia un'azione AI: la risposta è uno stream SSE da leggere con readSseStream. */
export function startWordAgentStream(body: Record<string, unknown>): Promise<Response> {
  return fetchWithSecurity(WORD_AGENT_URL, withClient(body));
}

export type PianoWord = "essential" | "word" | "business" | "prova" | "admin" | "nessuno";

export interface UsageResponse {
  piano: PianoWord;
  ai: { limiteMensile: number | null; usateMese: number };
}

export type SearchMode = "semantic" | "exact" | "legal_reference";

export interface RisultatoRicerca {
  id: string;
  titolo: string;
  organo: string;
  sezione: string;
  numero: string;
  ecli: string;
  massima: string;
  tipoMassima: string | null;
  score?: number;
  url?: string;
}

export interface SearchResponse {
  risultati: RisultatoRicerca[];
  messaggio: string | null;
}

export interface PromptOption {
  id: string;
  titolo: string;
  obiettivo: string;
}

/** Istruzioni di scrittura o playbook: pubblici di Jurio e personali dell'utente. */
export interface SavedPromptsResponse {
  jurio: PromptOption[];
  personali: PromptOption[];
}

/** Tipo di risposta atteso: decide il campo mostrato nel modulo delle informazioni mancanti. */
export type TipoDomanda = "testo_breve" | "testo_lungo" | "scelta" | "data" | "importo";

export interface Domanda {
  id: string;
  domanda: string;
  tipo: TipoDomanda;
  opzioni?: string[];
  obbligatoria: boolean;
}

/** Documento di Jurio da cui sono arrivati estratti per la risposta. */
export interface DocumentoUsato {
  id: string;
  nome: string;
}

/** Esito "domande" della redazione con fonti: servono informazioni prima di redigere. */
export interface RichiestaInformazioni {
  motivo: string;
  domande: Domanda[];
  /** Giro di domande corrente (1 = primo) e massimo previsto: dopo l'ultimo si redige comunque. */
  giro: number;
  maxGiri: number;
}

/** Domanda già posta e risposta dell'avvocato ("" se lasciata vuota: non verrà riproposta). */
export interface InformazioneFornita {
  domanda: string;
  risposta: string;
}

export type StatoDocumento = "pronto" | "in_elaborazione" | "errore";

/** Documento caricato su Jurio (proprio o condiviso), selezionabile nella redazione con fonti. */
export interface DocumentoJurio {
  id: string;
  nome: string;
  /** ISO 8601 o null. */
  data: string | null;
  stato: StatoDocumento;
  fascicoli: { id: string; titolo: string }[];
}

export interface DocumentsResponse {
  documenti: DocumentoJurio[];
  max: number;
}
