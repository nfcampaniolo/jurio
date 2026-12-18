export const getStripePublishableKey = (): string | undefined => {
  return import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY;
};

export function getStripe() {
  const env = import.meta.env as Record<string, unknown>;
  return {
    GET_PRICE_URL: String(env.VITE_GET_PRICE_URL ?? ""),
    STRIPE_CREATE_SESSION_URL: String(env.VITE_STRIPE_CREATE_SESSION_URL ?? ""),
  };
}
export const getVectorSearchUrl = (): string | undefined => {
  return import.meta.env.VITE_VECTOR_SEARCH;
};
export const getSupportUrl = (): string | undefined => {
  return import.meta.env.VITE_SUPPORT;
};
export const getChatUrl = (): string | undefined => {
  return import.meta.env.VITE_LEGAL_AGENT_ENDPOINT;
};
export const getReasonUrl = (): string | undefined => {
  return import.meta.env.VITE_REASON_ENDPOINT;
};
export const getText = (): string | undefined => {
  return import.meta.env.VITE_EXTRACT_DOCUMENT_TEXT_URL;
};
export function getAdminUrl() {
  const env = import.meta.env as Record<string, unknown>;
  return {
    ADMIN_MAINTENANCE_TASK_ENDPOINT: String(env.VITE_ADMIN_MAINTENANCE_TASK_ENDPOINT ?? ""),
    ADMIN_SUBSTITUTION_TASK_ENDPOINT: String(env.VITE_ADMIN_SUBSTITUTION_TASK_ENDPOINT ?? ""),
    ADMIN_CONTENT_UPLOAD_ENDPOINT: String(env.VITE_ADMIN_CONTENT_UPLOAD_ENDPOINT ?? ""),
  };
};
export function getAssign() {
  const env = import.meta.env as Record<string, unknown>;
  return {
    ASSIGN_SEAT_URL: String(env.VITE_ASSIGN_SEAT_URL ?? ""),
    SEND_INVITE_URL: String(env.VITE_SEND_INVITE_URL ?? ""),
    VERIFY_VOUCHER_URL: String(env.VITE_VERIFY_VOUCHER_URL ?? ""),
    SHARE_ALL_URL: String(env.VITE_SHARE_ALL_URL ?? ""),
    REMOVE_MEMBER_ENDPOINT: String(env.VITE_REMOVE_MEMBER_ENDPOINT ?? ""),
    DELETE_TEAM_ENDPOINT: String(env.VITE_DELETE_TEAM_ENDPOINT ?? ""),
    UPDATE_TEAM_SETTINGS_URL: String(env.VITE_UPDATE_TEAM_SETTINGS_URL ?? ""),
    CHANGE_MEMBER_ROLE_URL: String(env.VITE_CHANGE_MEMBER_ROLE_URL ?? ""),
  };
};

export function getCloudUrl() {
  const env = import.meta.env as Record<string, unknown>;
  return {
    LIST_CLOUD_ENDPOINT: String(env.VITE_LIST_CLOUD_ENDPOINT ?? ""),
    DOWNLOAD_CLOUD_ENDPOINT: String(env.VITE_DOWNLOAD_CLOUD_ENDPOINT ?? ""),
  };
};

export const getPrompt = (): string | undefined => {
  return import.meta.env.VITE_PROMPT_AGENT_ENDPOINT;
};
export const getFeedback = (): string | undefined => {
  return import.meta.env.VITE_FEEDBACK_ENDPOINT;
};
/** Testo integrale anonimizzato di un provvedimento (funzione getSentenceText). */
export const getSentenceTextEndpoint = (): string | undefined => {
  return import.meta.env.VITE_SENTENCE_TEXT_ENDPOINT;
};

export function getSessionUrl() {
  const env = import.meta.env as Record<string, unknown>;
  return {
    SYNC_USER_SESSION_ENDPOINT: String(env.VITE_SYNC_USER_SESSION_ENDPOINT ?? ""),
    FORCE_TAKEOVER_SESSION_ENDPOINT: String(env.VITE_FORCE_TAKEOVER_SESSION_ENDPOINT ?? ""),
  };
};
/**
 * Endpoint dell'accesso a Word tramite jurio.it (funzione wordAuth): esplicito o derivato
 * dall'URL Cloud Run di legalAgent dello stesso progetto, come fa l'add-in.
 */
export const getWordAuthUrl = (): string => {
  const explicit = import.meta.env.VITE_WORD_AUTH_ENDPOINT as string | undefined;
  if (explicit) return explicit;
  const legal = (import.meta.env.VITE_LEGAL_AGENT_ENDPOINT as string | undefined) ?? "";
  return legal.includes("://legalagent-") ? legal.replace("://legalagent-", "://wordauth-") : "";
};

/** Funzione deleteAccount: cancellazione dell'account lato server. */
export const getDeleteAccountUrl = (): string => String(import.meta.env.VITE_DELETE_ACCOUNT_URL ?? "");
