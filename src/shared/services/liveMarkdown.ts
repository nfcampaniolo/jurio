/** Funzioni pure per mostrare in modo continuo un testo markdown che arriva a blocchi. */

/** Ritardo medio (secondi) tra il testo ricevuto e quello mostrato: assorbe le pause tra un blocco e l'altro. */
const LAG_SECONDS = 1;
/** Tempo (secondi) in cui la velocità si adegua: niente scatti quando arriva un blocco grande. */
const SPEED_EASING_SECONDS = 0.35;
const MIN_SPEED = 40;
/** A risposta conclusa la coda si mostra senza rallentare. */
const MIN_SPEED_ENDED = 240;
/** Oltre questa pausa (scheda in secondo piano) si mostra tutto. */
const MAX_FRAME_GAP_SECONDS = 1;

export interface RevealState {
  /** Caratteri mostrati; con decimali, per non perdere avanzamento tra un fotogramma e l'altro. */
  shown: number;
  /** Caratteri al secondo. */
  speed: number;
}

/** Avanzamento di un fotogramma: la velocità segue la quantità di testo in attesa. */
export function advanceReveal(state: RevealState, length: number, seconds: number, ended: boolean): RevealState {
  const waiting = length - state.shown;
  if (waiting <= 0) return { shown: length, speed: state.speed };
  if (seconds > MAX_FRAME_GAP_SECONDS) return { shown: length, speed: state.speed };
  const target = Math.max(ended ? MIN_SPEED_ENDED : MIN_SPEED, waiting / LAG_SECONDS);
  const eased = state.speed + (target - state.speed) * (1 - Math.exp(-seconds / SPEED_EASING_SECONDS));
  // Alla fine non si scende mai sotto la velocità raggiunta: niente coda al rallentatore.
  const speed = ended ? Math.max(eased, state.speed, MIN_SPEED_ENDED) : eased;
  return { shown: Math.min(length, state.shown + speed * seconds), speed };
}

/** Punto equivalente nel nuovo testo: la versione controllata può avere una premessa o note in più. */
export function carryReveal(shown: number, previous: string, next: string): number {
  if (next.startsWith(previous.slice(0, Math.floor(shown)))) return Math.min(shown, next.length);
  return Math.max(0, Math.min(next.length, shown + next.length - previous.length));
}

/** Taglia senza spezzare un carattere composto da due unità (emoji). */
export function sliceSafely(text: string, end: number): string {
  const code = text.charCodeAt(end - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? end - 1 : end);
}

/** Toglie o completa la sintassi ancora a metà in fondo al testo, che si vedrebbe grezza per un attimo. */
export function settleMarkdown(text: string): string {
  const blockStart = text.lastIndexOf("\n\n") + 1;
  const head = text.slice(0, blockStart);
  let tail = text.slice(blockStart);

  // Tabella: si mostrano solo righe complete, e solo quando c'è la riga che la rende una tabella.
  const tableAt = tail.search(/^[ \t]*\|/m);
  if (tableAt !== -1) {
    const before = tail.slice(0, tableAt);
    const rows = tail.slice(tableAt, tail.lastIndexOf("\n") + 1);
    return head + before + (rows.split("\n").length > 2 ? rows : "");
  }

  // Riga che per ora contiene solo il segno di titolo, elenco o citazione.
  tail = tail.replace(/(^|\n)[ \t]*(?:#{1,6}|[-*+>]|\d{1,3}[.)]?|[-*_]{2,})[ \t]*$/, "$1");
  // Collegamento di cui manca la fine dell'indirizzo.
  tail = tail.replace(/\[([^[\]\n]*)\]\([^()\s]*$/, "$1");

  // Grassetto aperto: si chiude, oppure si toglie se è appena iniziato.
  tail = tail.replace(/([^*])\*$/, "$1");
  if ((tail.match(/\*\*/g) ?? []).length % 2 === 1) {
    tail = /\*\*\s*$/.test(tail) ? tail.replace(/\*\*\s*$/, "") : `${tail.trimEnd()}**`;
  }
  return head + tail;
}

/** Divide ai titoli: le sezioni già concluse non si rielaborano a ogni aggiornamento. */
export function splitSections(text: string): string[] {
  const sections: string[] = [];
  let current: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s{0,3}(```|~~~)/.test(line)) fenced = !fenced;
    if (!fenced && /^#{1,6}\s/.test(line) && current.length > 0) {
      sections.push(current.join("\n"));
      current = [];
    }
    current.push(line);
  }
  sections.push(current.join("\n"));
  return sections;
}
