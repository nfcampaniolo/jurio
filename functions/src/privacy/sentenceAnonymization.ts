/**
 * Anonimizzazione dei campi di testo di un provvedimento della collezione `sentences`.
 *
 * La web app legge questi campi direttamente da Firestore: vanno salvati già anonimizzati.
 * Si applica in tre punti: alla massimazione generata da `reasoningAdmin`, nel trigger di
 * creazione delle sentenze (rete di sicurezza per gli altri canali di caricamento) e nello
 * script di recupero sui documenti esistenti (scripts/sentence-anonymization-backfill.mjs).
 *
 * Restano visibili, per scelta: magistrati (presidente, relatore), organo giudicante, numeri,
 * date, riferimenti normativi e i nomi usati come citazione di leggi e precedenti.
 */

import { anonimizzaTesto, partySurnamesOf } from "../mpc/anonimizza";

/** Campi di testo mostrati dalla pagina del provvedimento o restituiti agli assistenti AI. */
export const ANONYMIZED_SENTENCE_FIELDS = [
  "massima",
  "fattispecie_rilevante",
  "fatti",
  "sintesi",
  "summary",
  "nucleo",
  "questione_di_diritto",
  "ratio_decidendi",
  "obiter_dicta",
  "conclusioni",
  "misura_disposta",
  "contenuto_precettivo",
  "precedenti_richiamati",
] as const;

type Segment = { field: string; index: number | null; text: string };

function collectSegments(data: Record<string, unknown>): Segment[] {
  const segments: Segment[] = [];
  for (const field of ANONYMIZED_SENTENCE_FIELDS) {
    const value = data[field];
    if (typeof value === "string" && value.trim()) {
      segments.push({ field, index: null, text: value });
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (typeof item === "string" && item.trim()) segments.push({ field, index, text: item });
      });
    }
  }
  return segments;
}

/**
 * Anonimizza ogni campo di testo da solo (come il server MCP) e copre in tutti i campi i cognomi delle
 * parti trovati con le regole forti in uno qualsiasi: "Ricorso di Mario Pontrelli" nel summary →
 * "il Pontrelli" nella fattispecie. La regola debole "articolo + parola maiuscola" resta dentro il
 * singolo campo: sommata su tutto il documento scambierebbe per cognomi "il Registro", "lo Statuto".
 * Restituisce solo i campi che cambiano, con il nuovo valore; un oggetto vuoto se non c'è nulla da
 * coprire. Non modifica `data`.
 */
export function anonymizeSentenceFields(data: Record<string, unknown>): Record<string, unknown> {
  const segments = collectSegments(data);
  if (segments.length === 0) return {};

  const surnames = new Set(segments.flatMap((s) => partySurnamesOf(s.text)));
  const changes: Record<string, unknown> = {};
  for (const segment of segments) {
    const masked = anonimizzaTesto(segment.text, surnames);
    if (masked === segment.text) continue;
    if (segment.index === null) {
      changes[segment.field] = masked;
      continue;
    }
    const current = (changes[segment.field] as unknown[] | undefined) ?? [...(data[segment.field] as unknown[])];
    current[segment.index] = masked;
    changes[segment.field] = current;
  }
  return changes;
}
