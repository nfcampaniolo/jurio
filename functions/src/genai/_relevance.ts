/**
 * Soglie di pertinenza (punteggio = 1 - distanza coseno), in un modulo senza dipendenze: le usano sia
 * l'agente (tramite CFG.relevance) sia i report mensili, che non devono inizializzare Genkit.
 * Valori iniziali da calibrare sui log "[legalAgentFlow] Retrieval confidence": a novembre i risultati
 * usati andavano da 0,52 a 0,69.
 */
export const RELEVANCE = {
  /** Sotto questo punteggio massimo la ricerca interna non basta: l'agente prova anche il web. */
  confidentScore: 0.60,
  /** Provvedimenti sotto questo punteggio non vengono restituiti. */
  minScore: 0.55,
  /** Punteggio Tavily (0-1) minimo per considerare pertinente un risultato web. */
  minWebScore: 0.5,
} as const;
