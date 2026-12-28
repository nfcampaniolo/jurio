/**
 * Anonimizzazione dei campi di testo di un provvedimento della collezione `sentences`.
 *
 * La web app legge questi campi direttamente da Firestore: vanno salvati già anonimizzati.
 * Si applica in tre punti: alla massimazione generata da `reasoningAdmin`, nel trigger di
 * creazione delle sentenze (rete di sicurezza per gli altri canali di caricamento) e nello
 * recupero una tantum sui documenti esistenti (script rimosso dal repo dopo l'esecuzione, è nella cronologia git).
 *
 * Restano visibili, per scelta: magistrati (presidente, relatore), organo giudicante, numeri,
 * date, riferimenti normativi e i nomi usati come citazione di leggi e precedenti.
 */

import { anonimizzaTesto, partySurnamesOf } from "../mpc/anonimizza";

/**
 * Campi di testo mostrati dalla web app. Esclusi:
 * - `summary`: serve solo all'embedding e alla ricerca della chat, non viene mostrato (al più come
 *   anteprima se mancano massima e fattispecie);
 * - `precedenti_richiamati`: contiene solo citazioni, e i nomi nelle citazioni restano visibili come
 *   nelle banche dati giuridiche.
 */
export const ANONYMIZED_SENTENCE_FIELDS = [
  "massima",
  "fattispecie_rilevante",
  "fatti",
  "sintesi",
  "nucleo",
  "questione_di_diritto",
  "ratio_decidendi",
  "obiter_dicta",
  "conclusioni",
  "misura_disposta",
  "contenuto_precettivo",
] as const;

/**
 * Campi letti solo per trovare i cognomi delle parti, senza modificarli: il summary cita spesso le parti
 * per esteso ("ricorso di Ugo Brambillotti") mentre la fattispecie le richiama solo per cognome.
 */
const SURNAME_SOURCE_FIELDS = ["summary"] as const;

/** Campi da leggere per anonimizzare un documento (es. con `select()` negli script). */
export const SENTENCE_FIELDS_TO_READ = [...ANONYMIZED_SENTENCE_FIELDS, ...SURNAME_SOURCE_FIELDS];

type Segment = { field: string; text: string };

function collectSegments(data: Record<string, unknown>, fields: readonly string[]): Segment[] {
  return fields.flatMap((field) => {
    const value = data[field];
    return typeof value === "string" && value.trim() ? [{ field, text: value }] : [];
  });
}

/**
 * Anonimizza ogni campo di testo da solo (come il server MCP) e copre in tutti i campi i cognomi delle
 * parti trovati con le regole forti in uno qualsiasi, summary compreso: "Ricorso di Ugo Brambillotti" nel summary →
 * "il Brambillotti" nella fattispecie. `fullTextSurnames` sono i cognomi trovati nel testo integrale (intestazione
 * "proposto da BRAMBILLOTTI UGO", vedi `getMaskedSentenceText` o `partySurnamesOf` sul testo dato al modello):
 * la fonte più affidabile, perché la massimazione spesso richiama le parti solo per cognome. La regola debole "articolo + parola maiuscola" resta dentro il
 * singolo campo: sommata su tutto il documento scambierebbe per cognomi "il Registro", "lo Statuto".
 * Restituisce solo i campi che cambiano, con il nuovo valore; un oggetto vuoto se non c'è nulla da
 * coprire. Non modifica `data`.
 */
export function anonymizeSentenceFields(
  data: Record<string, unknown>,
  fullTextSurnames: Iterable<string> = []
): Record<string, unknown> {
  const segments = collectSegments(data, ANONYMIZED_SENTENCE_FIELDS);
  if (segments.length === 0) return {};

  const sources = [...segments, ...collectSegments(data, SURNAME_SOURCE_FIELDS)];
  const surnames = new Set([...fullTextSurnames, ...sources.flatMap((s) => partySurnamesOf(s.text))]);
  const changes: Record<string, unknown> = {};
  for (const segment of segments) {
    const masked = anonimizzaTesto(segment.text, surnames);
    if (masked !== segment.text) changes[segment.field] = masked;
  }
  return changes;
}
