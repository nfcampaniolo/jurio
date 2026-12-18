import { beforeEach, describe, expect, it } from "vitest";
import {
  currentPageParams,
  externalReferrerOrigin,
  resetPageContext,
  setCurrentPage,
} from "@/infrastructure/pageContext";
import { routePattern } from "@/routes/routePattern";

/**
 * A Firebase Analytics arrivano solo modelli di rotta: niente oobCode, session_id Stripe o ID.
 */

describe("routePattern", () => {
  it.each([
    ["/chat/AbC123xyz", "/chat/:chatId"],
    ["/documento/9f8e7d", "/documento/:id"],
    ["/fascicolo/f1/t2", "/fascicolo/:fascicoloId/:threadId?"],
    ["/guida/accesso", "/guida/:slug"],
    ["/", "/"],
  ])("%s → %s", (pathname, pattern) => {
    expect(routePattern(pathname)).toBe(pattern);
  });

  it("le pagine sconosciute hanno un nome fisso", () => {
    expect(routePattern("/qualcosa/che/non/esiste/abc")).toBe("/pagina-non-trovata");
  });
});

describe("pageContext", () => {
  beforeEach(() => {
    resetPageContext();
  });

  it("l'indirizzo inviato è solo origine + modello, senza parametri", () => {
    const page = setCurrentPage("/chat/:chatId");

    expect(page.page_location).toBe(`${window.location.origin}/chat/:chatId`);
    expect(page.page_title).toBe("/chat/:chatId");
    expect(page.page_location).not.toContain("?");
  });

  it("il referrer di una pagina interna è la pagina precedente ripulita", () => {
    setCurrentPage("/documento/:id");
    const page = setCurrentPage("/chat/:chatId");

    expect(page.page_referrer).toBe(`${window.location.origin}/documento/:id`);
  });

  it("di un referrer esterno resta solo l'origine", () => {
    expect(externalReferrerOrigin("https://www.google.com/search?q=avvocato+mario+rossi", "https://jurio.it")).toBe(
      "https://www.google.com/"
    );
    expect(externalReferrerOrigin("https://jurio.it/reset?oobCode=x", "https://jurio.it")).toBe("");
    expect(externalReferrerOrigin("non un url", "https://jurio.it")).toBe("");
    expect(externalReferrerOrigin("", "https://jurio.it")).toBe("");
  });

  it("prima del primo cambio di pagina invia solo l'origine", () => {
    expect(currentPageParams()).toEqual({
      page_location: `${window.location.origin}/`,
      page_path: "/",
      page_title: "/",
      page_referrer: "",
    });
  });
});
