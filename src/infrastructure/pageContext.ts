/**
 * Pagina corrente come la vede Firebase Analytics: solo il modello della rotta
 * (es. /chat/:chatId), mai l'indirizzo reale.
 *
 * gtag.js invia con ogni evento indirizzo, titolo e referrer della pagina. Nell'app
 * l'indirizzo può contenere segreti e identificativi (?oobCode= del reset password e
 * della verifica email, ?session_id= di Stripe, ID di chat, fascicoli e documenti):
 * per questo li sostituiamo tutti con valori ripuliti, sia all'avvio
 * (optionalService.initAnalytics) sia a ogni cambio di pagina (analytics.trackPageView).
 */

export type PageParams = {
  page_location: string;
  page_path: string;
  page_title: string;
  page_referrer: string;
};

let current: PageParams | null = null;

/** Solo l'origine di un referrer esterno (es. https://www.google.com/), mai percorso o parametri. */
export function externalReferrerOrigin(referrer: string, ownOrigin: string): string {
  if (!referrer) return "";
  try {
    const origin = new URL(referrer).origin;
    return origin === ownOrigin || origin === "null" ? "" : `${origin}/`;
  } catch {
    return "";
  }
}

/** Registra il cambio di pagina e restituisce i parametri da inviare. */
export function setCurrentPage(pattern: string): PageParams {
  const origin = window.location.origin;
  const page_location = `${origin}${pattern}`;
  const page_referrer = current
    ? current.page_location
    : externalReferrerOrigin(document.referrer, origin);

  current = { page_location, page_path: pattern, page_title: pattern, page_referrer };
  return current;
}

/** Parametri della pagina corrente; prima del primo cambio di pagina, solo l'origine. */
export function currentPageParams(): PageParams {
  if (current) return current;
  const origin = window.location.origin;
  return { page_location: `${origin}/`, page_path: "/", page_title: "/", page_referrer: "" };
}

export function resetPageContext(): void {
  current = null;
}
