import { fetchWithSecurity } from "@/config/apiClient";
import { getSentenceTextEndpoint } from "@/config/env";

export type SentenceTextBlock =
  | { type: "heading"; text: string }
  | { type: "paragraph"; text: string };

export interface SentenceText {
  id: string;
  pages: number;
  blocks: SentenceTextBlock[];
}

/** Errore con lo stato HTTP, per distinguere "non disponibile" (404) dagli altri casi. */
export class SentenceTextError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "SentenceTextError";
    this.status = status;
  }
}

const isBlock = (value: unknown): value is SentenceTextBlock => {
  const b = value as SentenceTextBlock | null;
  return !!b && (b.type === "heading" || b.type === "paragraph") && typeof b.text === "string";
};

/** Testo integrale del provvedimento, ripulito e anonimizzato lato server. */
export async function fetchSentenceText(id: string): Promise<SentenceText> {
  const endpoint = getSentenceTextEndpoint();
  if (!endpoint) throw new SentenceTextError("Servizio non disponibile", 0);

  const response = await fetchWithSecurity(endpoint, { id });
  if (!response.ok) {
    throw new SentenceTextError(`Richiesta non riuscita (${response.status})`, response.status);
  }

  const data = (await response.json()) as Partial<SentenceText>;
  return {
    id: typeof data.id === "string" ? data.id : id,
    pages: typeof data.pages === "number" ? data.pages : 0,
    blocks: Array.isArray(data.blocks) ? data.blocks.filter(isBlock) : [],
  };
}
