import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/context/useAuth";
import { fetchWithSecurity } from "@/config/apiClient";
import { getRegisterPlanId } from "@/shared/services/user";
import { hasMcpPlan } from "../mcpPlan";

const CONNECTION_ERROR =
  "Si è verificato un errore durante la connessione. Riprova più tardi.";

/** Endpoint del server MCP sulla stessa origine (rewrite /mcp/** di Firebase Hosting). */
export const OAUTH_APPROVE_URL = "/mcp/authorize/approve";

const MAX_CLIENT_ID_LENGTH = 256;
const MAX_STATE_LENGTH = 2048;

/**
 * Piano dell'utente per l'avviso del consenso. "sconosciuto" se la lettura fallisce:
 * in quel caso niente avviso, il collegamento non dipende da questa lettura.
 */
export type OAuthPlanStatus = "caricamento" | "attivo" | "nessun_piano" | "sconosciuto";

type OAuthParams = {
  clientId: string | null;
  redirectUri: string | null;
  state: string | null;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  resource: string | null;
  validatedRedirectUri: string | null;
  urlError: string | null;
};

function parseOAuthParams(search: string): OAuthParams {
  const params = new URLSearchParams(search);

  const clientId = params.get("client_id");
  const redirectUri = params.get("redirect_uri");
  const state = params.get("state");
  const codeChallenge = params.get("code_challenge");
  const codeChallengeMethod = params.get(
    "code_challenge_method"
  );
  const resource = params.get("resource");

  let validatedRedirectUri: string | null = null;
  let urlError: string | null = null;

  if (!clientId) {
    urlError =
      "Richiesta non valida: manca il parametro 'client_id'.";
  } else if (!redirectUri) {
    urlError =
      "Richiesta non valida: manca il parametro 'redirect_uri'.";
  } else {
    try {
      const parsedUrl = new URL(redirectUri);

      if (
        parsedUrl.protocol !== "https:" &&
        parsedUrl.protocol !== "http:"
      ) {
        urlError = "Schema del redirect_uri non consentito.";
      } else if (parsedUrl.username || parsedUrl.password) {
        urlError =
          "L'indirizzo di reindirizzamento ('redirect_uri') fornito non è valido.";
      } else {
        validatedRedirectUri = parsedUrl.toString();
      }
    } catch {
      urlError =
        "L'indirizzo di reindirizzamento ('redirect_uri') fornito non è valido.";
    }
  }

  if (!urlError) {
    if (!codeChallenge) {
      urlError =
        "Richiesta non valida: manca il parametro 'code_challenge'.";
    } else if (codeChallengeMethod !== "S256") {
      urlError =
        "Richiesta non valida: code_challenge_method deve essere 'S256'.";
    } else if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) {
      urlError =
        "Richiesta non valida: code_challenge non valido.";
    }
  }

  if (
    !urlError &&
    clientId &&
    clientId.length > MAX_CLIENT_ID_LENGTH
  ) {
    urlError = "client_id non valido.";
  }

  if (resource && resource !== "https://jurio.it/mcp") {
    urlError = "La risorsa richiesta non è supportata.";
  }

  if (state && state.length > MAX_STATE_LENGTH) {
    urlError = "Parametro state non valido.";
  }

  return {
    clientId,
    redirectUri,
    state,
    codeChallenge,
    codeChallengeMethod,
    resource,
    validatedRedirectUri,
    urlError,
  };
}

export function useOAuthLogic() {
  const { user, status: authStatus } = useAuth();

  const [isAuthorizing, setIsAuthorizing] = useState(false);
  const [asyncError, setAsyncError] = useState<string | null>(null);

  // Mantiene stabili i parametri finché l'URL non cambia.
  const search = window.location.search;

  const oauth = useMemo(
    () => parseOAuthParams(search),
    [search]
  );

  const {
    clientId,
    redirectUri,
    state,
    codeChallenge,
    codeChallengeMethod,
    resource,
    validatedRedirectUri,
    urlError,
  } = oauth;

  const error = urlError || asyncError;

  // Piano letto da register (regola: solo il proprietario); stato per uid, così un cambio di account riparte da capo.
  const uid = authStatus === "authenticated" ? user?.uid ?? null : null;
  const [plan, setPlan] = useState<{ uid: string; status: Exclude<OAuthPlanStatus, "caricamento"> } | null>(null);

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    getRegisterPlanId(uid)
      .then((planId) => {
        if (!cancelled) setPlan({ uid, status: hasMcpPlan(planId) ? "attivo" : "nessun_piano" });
      })
      .catch(() => {
        if (!cancelled) setPlan({ uid, status: "sconosciuto" });
      });
    return () => {
      cancelled = true;
    };
  }, [uid]);

  const planStatus: OAuthPlanStatus = !uid
    ? "sconosciuto"
    : plan?.uid === uid
      ? plan.status
      : "caricamento";

  // Il consenso compare con l'avviso già deciso: niente salto della pagina quando arriva il piano.
  const isLoading =
    authStatus === "loading" || isAuthorizing || planStatus === "caricamento";

  /** Dominio a cui verrà mandato il codice: è ciò che l'utente deve riconoscere prima di autorizzare. */
  const destinationHost = useMemo(
    () => (validatedRedirectUri ? new URL(validatedRedirectUri).host : null),
    [validatedRedirectUri]
  );

  /**
   * Consenso esplicito: il codice di autorizzazione lo emette il server MCP, dopo aver verificato
   * l'utente e che redirect_uri sia registrato per il client. Qui si segue solo il redirect restituito.
   */
  const approve = useCallback(async () => {
    if (
      authStatus !== "authenticated" ||
      !user ||
      urlError ||
      !validatedRedirectUri ||
      !clientId ||
      !redirectUri ||
      !codeChallenge ||
      codeChallengeMethod !== "S256" ||
      isAuthorizing
    ) {
      return;
    }

    setIsAuthorizing(true);
    setAsyncError(null);

    try {
      const response = await fetchWithSecurity(OAUTH_APPROVE_URL, {
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        resource: resource || "https://jurio.it/mcp",
        ...(state ? { state } : {}),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        redirect_url?: unknown;
        error_description?: unknown;
      };

      if (!response.ok) {
        throw new Error(
          typeof payload.error_description === "string"
            ? payload.error_description
            : CONNECTION_ERROR
        );
      }

      // Difesa in profondità: si segue solo un redirect verso l'origine mostrata all'utente.
      const target =
        typeof payload.redirect_url === "string" ? new URL(payload.redirect_url) : null;
      if (!target || target.origin !== new URL(validatedRedirectUri).origin) {
        throw new Error(CONNECTION_ERROR);
      }

      window.location.replace(target.toString());
    } catch (err) {
      console.error(
        "[JURIO-OAUTH] Errore durante l'autorizzazione:",
        err
      );
      setAsyncError(
        err instanceof Error && err.message ? err.message : CONNECTION_ERROR
      );
      setIsAuthorizing(false);
    }
  }, [
    authStatus,
    user,
    urlError,
    validatedRedirectUri,
    clientId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod,
    resource,
    state,
    isAuthorizing,
  ]);

  /** Rifiuto: si torna al client con access_denied (RFC 6749 §4.1.2.1), senza emettere codici. */
  const deny = useCallback(() => {
    if (!validatedRedirectUri) return;
    const returnUrl = new URL(validatedRedirectUri);
    returnUrl.searchParams.set("error", "access_denied");
    if (state) {
      returnUrl.searchParams.set("state", state);
    }
    window.location.replace(returnUrl.toString());
  }, [validatedRedirectUri, state]);

  return {
    authStatus,
    isLoading,
    isAuthorizing,
    error,
    destinationHost,
    planStatus,
    approve,
    deny,
  };
}
