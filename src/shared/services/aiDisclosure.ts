/**
 * Trasparenza sui contenuti generati dall'intelligenza artificiale (AI Act, art. 50).
 *
 * - Art. 50(1): chi usa la chat e gli strumenti di analisi sa che sta usando un sistema di AI
 *   (AI_INTERACTION_NOTICE, mostrato sotto il campo di input e nei report).
 * - Art. 50(2): i testi generati sono riconoscibili come tali anche da una macchina:
 *   - nella pagina, con gli attributi AI_CONTENT_ATTRIBUTES sul contenitore;
 *   - quando si copiano, con una versione HTML che porta `<meta name="generator">` e gli stessi
 *     attributi (il testo semplice resta identico, per non sporcare gli atti dell'utente);
 *   - nel PDF stampato, con una nota visibile (vedi ReportSintesi).
 *   L'add-in Word marca il documento con una proprietà personalizzata e i commenti con un prefisso
 *   (word/src/tools/word.ts); il testo inserito resta testo normale.
 *
 * Il razionale e i limiti di queste misure sono in compilance/ai-act/ (nota di classificazione).
 */

export const AI_GENERATOR = "Jurio (intelligenza artificiale)";
export const AI_INTERACTION_NOTICE =
  "Jurio usa l'intelligenza artificiale: le risposte possono contenere errori. Verifica sempre fonti e citazioni.";

/** Nota sui documenti generati (report, PDF esportati). */
export const AI_DOCUMENT_NOTICE =
  "Documento generato con l'intelligenza artificiale (Jurio): può contenere errori. Verifica fonti e citazioni prima di usarlo.";

export const AI_CONTENT_ATTRIBUTES = {
  "data-ai-generated": "true",
  "data-generator": "Jurio",
} as const;

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);

/** Versione HTML di un testo generato, marcata per chi la incolla o la elabora. */
export function aiGeneratedHtml(text: string): string {
  return (
    `<meta name="generator" content="${escapeHtml(AI_GENERATOR)}">` +
    `<div data-ai-generated="true" data-generator="Jurio">${escapeHtml(text).replace(/\r?\n/g, "<br>")}</div>`
  );
}

/**
 * Copia negli appunti un testo generato dall'AI: testo semplice invariato più la versione HTML marcata.
 * Dove il browser non supporta gli appunti con più formati, copia solo il testo.
 */
export async function copyAiGeneratedText(text: string): Promise<void> {
  const clipboard = navigator.clipboard;
  if (typeof ClipboardItem !== "undefined" && typeof clipboard?.write === "function") {
    try {
      await clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([aiGeneratedHtml(text)], { type: "text/html" }),
        }),
      ]);
      return;
    } catch {
      // Alcuni browser rifiutano l'HTML negli appunti: si ripiega sul testo semplice.
    }
  }
  await clipboard.writeText(text);
}
