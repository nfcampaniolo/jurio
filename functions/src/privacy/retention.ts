/**
 * Durate di conservazione dei dati personali (art. 5.1.e GDPR), in un solo punto.
 * Le stesse durate vanno riportate nell'informativa privacy: se ne cambi una, aggiorna anche quella.
 */
export const RETENTION = {
  /** Documenti `mail` (destinatari e testo delle email): bastano per gestire una mancata consegna. TTL su `expireAt`. */
  mailDays: 30,
  /** Registro attività del team (`teams/{id}/activity`). TTL su `expireAt`. */
  teamActivityDays: 365,
  /** Chat e deep analysis non aperte né modificate da 24 mesi: cancellate dal cron di conservazione. */
  inactiveConversationDays: 730,
  /** Preavviso via email prima della cancellazione per inattività. */
  inactivityNoticeDays: 30,
  /** Deep analysis mai portate a termine (bozze, avvio fallito) senza modifiche da 30 giorni. */
  unfinishedDeepAnalysisDays: 30,
  /** Report mensili di attività in Storage (reports/conversations, reports/deep_analysis). */
  activityReportDays: 90,
  /** Impronta dell'email di chi ha usato la prova gratuita (anche dopo la cancellazione dell'account). TTL su `expireAt`. */
  trialClaimDays: 730,
} as const;

export const DAY_MS = 24 * 60 * 60 * 1000;

export const daysToMs = (days: number): number => days * DAY_MS;
