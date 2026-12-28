export type NotificationType = 
  | "billing"
  | "team"
  | "account"
  | "report"
  | "support"
  | "system";

export type EnqueuePurchaseEmailArgs = {
  uid: string;
  provider: "paypal" | "stripe";
  orderId: string;          
  paidValue: number;
  paidCurrency: string;
  /** Giorni residui del piano precedente convertiti nel nuovo periodo. */
  credit?: { days: number; fromPlanId: string };
};

export type QueuePurchasePayPalArgs = {
  requestId: string;
  uid: string;
  orderId: string; 
  paidValue: number;
  paidCurrency: string;
};

export type QueuePurchaseStripeArgs = {
  requestId: string;
  uid: string;
  sessionId: string; 
  paidValue: number;
  paidCurrency: string;
};

export type EnqueueEmailArgs = {
  uid: string;
};

export type EnqueueEmailArgsContact = {
  nome: string, 
  id: string, 
  subject: string, 
  message: string,
  email: string
};

export interface NotificationPayload {
  user: string;
  title: string;
  message: string;
  type?: NotificationType;
  link?: string;
}

export interface DispatchMailArgs {
  to?: string | string[];
  bcc?: string | string[];
  cc?: string | string[];
  from?: string;
  /** Indirizzo a cui arrivano le risposte (l'estensione firestore-send-email lo passa come Reply-To). */
  replyTo?: string;
  /** Header aggiuntivi (es. List-Unsubscribe): l'estensione firestore-send-email li passa al messaggio. */
  headers?: Record<string, string>;
  subject: string;
  html: string;
  /** Versione testo; se assente viene ricavata dall'HTML. */
  text?: string;
  notifications?: NotificationPayload | NotificationPayload[]; // Supporta notifica singola o multipla
}

export interface EnqueueVoucherEmailArgs {
  email: string;
  voucherCode: string;
  teamName?: string;
}

export interface EnqueueTeamEmailArgs {
  email: string;
  teamName?: string;
}

export interface EnqueueCloseTeamEmailArgs {
  email: string | string[]; 
  teamName?: string;
}

export interface MonthlyUsageReportData {
  mese: string; 
  haFattoPrompting: boolean; 
  interazioniCount: number; 
  ricerca: { count: number; timeSavedMinutes: number }; 
  analisi: { count: number; timeSavedMinutes: number }; 
  sintesi: { count: number; timeSavedMinutes: number }; 
  deepAnalysis: { count: number; timeSavedMinutes: number }; 
  /** Ricerche riuscite dal proprio assistente AI tramite MCP (assente nei report precedenti). */
  mcp?: { count: number; timeSavedMinutes: number };
  /** Azioni AI nell'add-in Word (assente nei report precedenti). */
  word?: { count: number; timeSavedMinutes: number };
  totalTimeSavedMinutes: number;
}

export interface EnqueueMonthlyUsageEmailArgs {
  email: string | string[];
  reportData: MonthlyUsageReportData;
}
export interface EnqueueEmailVerificationArgs {
  email: string;
  verificationUrl: string;
}

export interface EnqueuePasswordResetArgs {
  email: string;
  resetUrl: string;
}

export interface EnqueueDowngradeEmailArgs {
  uid: string;
  /** Piano attivo prima della scadenza: "prova" per la fine del periodo di prova. */
  previousPlanId?: string | null;
}

export type RenewalStep = "before_14" | "before_3" | "after_7";

export interface EnqueueRenewalReminderArgs {
  uid: string;
  step: RenewalStep;
  planId: string;
  expireMs: number;
  /** Chiamate agli strumenti MCP negli ultimi 30 giorni (0 se nessuna o non disponibile). */
  mcpCalls30d: number;
}

export type TrialJourneyStep = "trial_connect" | "trial_ending";

export interface EnqueueMcpConnectedArgs {
  uid: string;
  /** Client OAuth normalizzato (es. "claude", "chatgpt"); "unknown" se non dichiarato. */
  client: string;
  /** Scadenza della prova, se l'utente è in prova. */
  trialExpireMs: number | null;
}

export interface EnqueueTrialEndingArgs {
  uid: string;
  expireMs: number;
  mcpCalls: number;
  mcpConnected: boolean;
}

export type MarketingStep = "word_upsell" | "winback_customer" | "winback_trial";

export type EnqueueMarketingArgs =
  | { uid: string; step: "word_upsell"; used: number; limit: number }
  | { uid: string; step: "winback_customer"; previousPlanId: string }
  | { uid: string; step: "winback_trial" };
