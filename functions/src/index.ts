import { onRequest } from "firebase-functions/v2/https";
import { logSafeError } from "./_logging";
import { setGlobalOptions } from "firebase-functions/v2/options";
import { onDocumentCreated, onDocumentWritten } from "firebase-functions/v2/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";

// Ogni funzione viene distribuita come servizio Cloud Run separato, ma tutti caricano questo file.
// Per questo i moduli della logica si importano dentro l'handler (import dinamico): ogni container
// carica solo ciò che gli serve, invece di genai, pdf, Stripe ecc. per tutte le funzioni.
// Accorcia l'avvio a freddo; Node mette in cache il modulo dopo il primo import.

// Tetto alle istanze delle funzioni AI: contro picchi anomali, cicli e abusi che moltiplicherebbero
// i costi (Cloud Run e chiamate ai modelli). Con la CPU predefinita (1) ogni istanza serve fino a
// 80 richieste insieme: 10 istanze sono 800 richieste contemporanee per funzione. I job del deep
// analysis rimasti in coda li riprende recoverDeepAnalysisJobs.
const AI_MAX_INSTANCES = 10;
const ADMIN_AI_MAX_INSTANCES = 3;

setGlobalOptions({
  region: "europe-west1",
  timeoutSeconds: 300,
  memory: "1GiB",
  invoker: "public"
});

// ============================================================================
// MCP
// ============================================================================

export const jurioMcpServer = onRequest(
  { maxInstances: AI_MAX_INSTANCES, timeoutSeconds: 300, memory: "512MiB" },
  async (req, res) => {
    const { app } = await import("./mpc/app.js");
    app(req, res);
  }
);

// ============================================================================
// RESEARCH
// ============================================================================

export const vectorSearchJurio = onRequest(
  {
    maxInstances: AI_MAX_INSTANCES,
    secrets: ["OPENAI_API_KEY", "GOOGLE_GENAI_API_KEY"],
    timeoutSeconds: 75,
    memory: "2GiB",
    cpu: 1,
    concurrency: 80
  },
  async (req, res) => {
    const { executeVectorSearchJurio } = await import("./research/sentences.logic.js");
    return executeVectorSearchJurio(req, res);
  }
);

export const vectorSearchDoctrine = onRequest(
  {
    maxInstances: AI_MAX_INSTANCES,
    secrets: ["OPENAI_API_KEY"], 
    timeoutSeconds: 75,
    memory: "1GiB",
    cpu: 1,
    concurrency: 80
  },
  async (req, res) => {
    const { executeVectorSearchDoctrine } = await import("./research/doctrine.logic.js");
    return executeVectorSearchDoctrine(req, res);
  }
);

// ============================================================================
// GENAI 
// ============================================================================

export const legalAgent = onRequest(
  {
    maxInstances: AI_MAX_INSTANCES,
    secrets: ["GOOGLE_GENAI_API_KEY", "OPENAI_API_KEY", "TAVILY_API_KEY"],
    memory: "2GiB",
    concurrency: 80,
  },
  async (req, res) => {
    const { executeLegalAgent } = await import("./genai/legalAgent/logic.js");
    return executeLegalAgent(req, res);
  }
);

export const deepAnalysisAgent = onRequest(
  {
    maxInstances: AI_MAX_INSTANCES,
    secrets: [
      "GOOGLE_GENAI_API_KEY",
      "OPENAI_API_KEY",
      "TAVILY_API_KEY",
    ],
    timeoutSeconds: 540,
    memory: "2GiB",
    concurrency: 80,
  },
   async (req, res) => {
    const { executeDeepAnalysis } = await import("./genai/deepAnalysisAgent/logic.js");
    return executeDeepAnalysis(req, res);
  }
);

export const processDeepAnalysis = onDocumentWritten(
  {
    maxInstances: AI_MAX_INSTANCES,
    document: "deep_analysis_sessions/{sessionId}",
    secrets: ["GOOGLE_GENAI_API_KEY", "OPENAI_API_KEY", "TAVILY_API_KEY"],
    timeoutSeconds: 540,
    memory: "2GiB",
    retry: false,
  },
  async (event) => {
    const job = event.data?.after.data()?.job;
    if (!job || job.status !== "queued") return;
    const { processDeepAnalysisJob } = await import("./genai/deepAnalysisAgent/logic.js");
    await processDeepAnalysisJob(event.params.sessionId);
  }
);

export const recoverDeepAnalysisJobs = onSchedule(
  {
    schedule: "every 5 minutes",
    timeoutSeconds: 540,
    memory: "1GiB",
  },
  async () => {
    const [{ getDb }, { processDeepAnalysisJob }] = await Promise.all([
      import("./_deps.js"),
      import("./genai/deepAnalysisAgent/logic.js"),
    ]);
    const db = getDb();
    const [queued, processing] = await Promise.all([
      db.collection("deep_analysis_sessions")
        .where("job.status", "==", "queued")
        .limit(10)
        .get(),
      db.collection("deep_analysis_sessions")
        .where("job.status", "==", "processing")
        .limit(10)
        .get(),
    ]);
    const candidates = [
      ...queued.docs,
      ...processing.docs.filter((snapshot) => {
        const startedAt = snapshot.data().job?.startedAt;
        return !startedAt || Date.now() - startedAt.toMillis() >= 10 * 60 * 1000;
      }),
    ];
    for (const session of candidates) {
      await processDeepAnalysisJob(session.id);
    }
  }
);

export const support = onRequest(
  {
    maxInstances: AI_MAX_INSTANCES, 
    secrets: ["GOOGLE_GENAI_API_KEY", "OPENAI_API_KEY"],
    timeoutSeconds: 300,
    memory: "1GiB",
    concurrency: 80,
  }, 
  async (req, res) => {
    const { executeSupport } = await import("./genai/supportAgent/logic.js");
    return executeSupport(req, res);
  }
);

export const reasoning = onRequest(
  {
    maxInstances: AI_MAX_INSTANCES, 
    secrets: ["GOOGLE_GENAI_API_KEY"],
    timeoutSeconds: 300, 
    memory: "1GiB",
  },
  async (req, res) => {
    const { executeReasoning } = await import("./genai/documentAnalysisAgent/logic.js");
    return executeReasoning(req, res);
  }
);

export const promptAgent = onRequest(
  {
    maxInstances: AI_MAX_INSTANCES, 
    secrets: ["GOOGLE_GENAI_API_KEY", "OPENAI_API_KEY"],
    timeoutSeconds: 300,
    memory: "1GiB",
  }, 
  async (req, res) => {
    const { executePromptAgent } = await import("./genai/promptAgent/logic.js");
    return executePromptAgent(req, res);
  }
);

export const enhancePromptAgent = onRequest(
  {
    maxInstances: AI_MAX_INSTANCES, 
    secrets: ["GOOGLE_GENAI_API_KEY"],
    timeoutSeconds: 60,
    memory: "512MiB",
  }, 
  async (req, res) => {
    const { executeEnhancePromptAgent } = await import("./genai/promptAgent/logic.js");
    return executeEnhancePromptAgent(req, res);
  }
);

export const wordAgent = onRequest(
  {
    maxInstances: AI_MAX_INSTANCES, 
    secrets: ["GOOGLE_GENAI_API_KEY", "OPENAI_API_KEY", "TAVILY_API_KEY"],
    timeoutSeconds: 300,
    memory: "1GiB"
  }, 
  async (req, res) => {
    const { executeWordAgent } = await import("./genai/wordAgent/logic.js");
    return executeWordAgent(req, res);
  }
);

// Accesso all'add-in Word tramite jurio.it (autorizzazione dal browser + token personalizzato)
export const wordAuth = onRequest(
  {
    timeoutSeconds: 30,
    // Prima del caricamento su richiesta dei moduli ogni funzione caricava l'intero index (~280 MiB) e sotto
    // 512 MiB il container non partiva. Ora carica solo wordLogin.logic: si può riprovare a ridurre la memoria.
    memory: "512MiB",
    concurrency: 80,
  },
  async (req, res) => {
    const { executeWordAuth } = await import("./auth/wordLogin.logic.js");
    return executeWordAuth(req, res);
  }
);

export const adminDoctrineUpload = onRequest(
  {
    maxInstances: ADMIN_AI_MAX_INSTANCES,
    secrets: ["GOOGLE_GENAI_API_KEY", "OPENAI_API_KEY"],
    timeoutSeconds: 1200,
    memory: "4GiB",
    invoker: "public",
  },
  async (req, res) => {
    const { executeAdminDoctrineUpload } = await import("./genai/documentAnalysisAgent/logic.js");
    return executeAdminDoctrineUpload(req, res);
  }
);

export const generateEmbedding = onRequest(
  {
    maxInstances: AI_MAX_INSTANCES, 
    secrets: ["OPENAI_API_KEY"],
    timeoutSeconds: 60,
    memory: "512MiB",
  },
  async (req, res) => {
    const { executeGenerateEmbedding } = await import("./genai/supportAgent/logic.js");
    return executeGenerateEmbedding(req, res);
  }
);

// ============================================================================
// SUPPORT
// ============================================================================

export const speechToTextAgent = onRequest(
  {
    maxInstances: AI_MAX_INSTANCES,
    timeoutSeconds: 300,
    memory: "1GiB",
  },
  async (req, res) => {
    const { executeSpeechToTextAgent } = await import("./support/textAgents.logic.js");
    return executeSpeechToTextAgent(req, res);
  }
);

export const extractDocumentText = onRequest(
  {
    maxInstances: AI_MAX_INSTANCES, 
    timeoutSeconds: 120,
    memory: "1GiB",
  }, 
  async (req, res) => {
    const { executeExtractDocumentText } = await import("./support/textAgents.logic.js");
    return executeExtractDocumentText(req, res);
  }
);

export const getSentenceText = onRequest(
  {
    timeoutSeconds: 60,
    memory: "1GiB",
  },
  async (req, res) => {
    const { executeGetSentenceText } = await import("./support/sentenceText.logic.js");
    return executeGetSentenceText(req, res);
  }
);

export const submitFeedback = onRequest(
  { 
    timeoutSeconds: 60,
    memory: "512MiB",
  },
  async (req, res) => {
    const { executeSubmitFeedback } = await import("./support/feedback.logic.js");
    return executeSubmitFeedback(req, res);
  }
);

// ============================================================================
// ADMIN
// ============================================================================

export const adminMaintenanceTask = onRequest(
  { 
    timeoutSeconds: 540,
    memory: "1GiB",
  }, 
  async (req, res) => {
    const { executeAdminMaintenanceTask } = await import("./admin/admin.logic.js");
    return executeAdminMaintenanceTask(req, res);
  }
);

export const adminMergeCategoryTask = onRequest(
  { 
    timeoutSeconds: 300, 
    memory: "2GiB",
  }, 
  async (req, res) => {
    const { executeAdminMergeCategoryTask } = await import("./admin/admin.logic.js");
    return executeAdminMergeCategoryTask(req, res);
  }
);

export const adminUploadManualContentTask = onRequest(
  { 
    timeoutSeconds: 30, 
    memory: "512MiB",
  }, 
  async (req, res) => {
    const { executeAdminUploadManualContentTask } = await import("./admin/admin.logic.js");
    return executeAdminUploadManualContentTask(req, res);
  }
);

export const sendAdminNotification = onRequest(
  { 
    timeoutSeconds: 300, 
    memory: "1GiB",
  },
  async (req, res) => {
    const { executeSendAdminNotification } = await import("./admin/admin.logic.js");
    return executeSendAdminNotification(req, res);
  }
);

export const reasoningAdmin = onRequest(
  {
    maxInstances: ADMIN_AI_MAX_INSTANCES, 
    secrets: ["DEEPSEEK_API_KEY", "OPENAI_API_KEY"],
    timeoutSeconds: 300, 
    memory: "1GiB",
  },
  async (req, res) => {
    const { executeReasoningAdmin } = await import("./admin/reason.logic.js");
    return executeReasoningAdmin(req, res);
  }
);

// ============================================================================
// TRIGGERS
// ============================================================================

export const processDocumentEmbedding = onDocumentCreated(
  {
    document: "documents/{docId}", 
    secrets: ["OPENAI_API_KEY", "DEEPSEEK_API_KEY"],
    timeoutSeconds: 120,
    memory: "512MiB"
  },
  async (event) => {
    const { handleEmbeddingDocumentCreation } = await import("./triggers/embedding.logic.js");
    return handleEmbeddingDocumentCreation(event);
  }
);

export const processSentenceEmbedding = onDocumentCreated(
  {
    document: "sentences/{docId}", 
    secrets: ["OPENAI_API_KEY", "DEEPSEEK_API_KEY"],
    timeoutSeconds: 120,
    memory: "512MiB"
  },
  async (event) => {
    // Prima l'anonimizzazione dei campi di testo (rete di sicurezza per i caricamenti che non passano da
    // reasoningAdmin), poi l'embedding. Solo per "sentences": la dottrina usa lo stesso handler di embedding.
    const { handleSentenceAnonymization } = await import("./triggers/sentenceAnonymization.logic.js");
    await handleSentenceAnonymization(event);
    const { handleEmbeddingCreation } = await import("./triggers/embedding.logic.js");
    return handleEmbeddingCreation(event);
  }
);

export const processDoctrineEmbedding = onDocumentCreated(
  {
    document: "doctrine/{docId}", 
    secrets: ["OPENAI_API_KEY", "DEEPSEEK_API_KEY"],
    timeoutSeconds: 120,
    memory: "512MiB"
  },
  async (event) => {
    const { handleEmbeddingCreation } = await import("./triggers/embedding.logic.js");
    return handleEmbeddingCreation(event);
  }
);

export const processManualEmbedding = onDocumentCreated(
  {
    document: "manual/{docId}", 
    secrets: ["OPENAI_API_KEY", "DEEPSEEK_API_KEY"],
    timeoutSeconds: 120,
    memory: "512MiB"
  },
  async (event) => {
    const { handleEmbeddingManualCreation } = await import("./triggers/embedding.logic.js");
    return handleEmbeddingManualCreation(event);
  }
);

// I chunk dei documenti li scrive solo il server: allineati al documento, cancellati con lui.
export const syncDocumentChunks = onDocumentWritten(
  {
    document: "documents/{docId}",
    timeoutSeconds: 120,
    memory: "512MiB",
  },
  async (event) => {
    const { handleDocumentWritten } = await import("./triggers/documentChunks.logic.js");
    return handleDocumentWritten(event);
  }
);

// Registro dei consensi dell'account: a ogni cambio di users.consents un evento con data, origine e versioni.
export const recordAccountConsents = onDocumentWritten(
  {
    document: "users/{userId}",
    timeoutSeconds: 60,
    memory: "256MiB",
  },
  async (event) => {
    const { handleAccountConsentsWritten } = await import("./privacy/accountConsents.logic.js");
    return handleAccountConsentsWritten(event);
  }
);

export const processFileCreation = onDocumentWritten(
  {
    document: "fascicoli/{fascicoloId}", 
    timeoutSeconds: 60,
    memory: "512MiB"
  },
  async (event) => {
    const { handleFileCreation } = await import("./triggers/triggers.logic.js");
    return handleFileCreation(event);
  }
);

export const generateStaticStatsJson = onDocumentCreated(
  {
    document: "metadocument/{docId}",
    memory: "512MiB",
  },
  async (event) => {
    const { handleGenerateStaticStatsJson } = await import("./triggers/triggers.logic.js");
    return handleGenerateStaticStatsJson(event);
  }
);

export const processContacts = onDocumentCreated(
  {
    document: "contacts/{docId}", 
    timeoutSeconds: 120,
    memory: "512MiB"
  },
  async (event) => {
    const { handleProcessContacts } = await import("./triggers/triggers.logic.js");
    return handleProcessContacts(event);
  }
);

export const updateMetadataFromChat = onDocumentCreated(
  {
    maxInstances: AI_MAX_INSTANCES,
    document: "fascicoli/{fascicoloId}/threads/{threadId}/messages/{messageId}",
    timeoutSeconds: 300,
    memory: "512MiB",
    secrets: ["GOOGLE_GENAI_API_KEY"],
  },
  async (event) => {
    const { executeUpdateMetadataFromChat } = await import("./genai/supportAgent/logic.js");
    return executeUpdateMetadataFromChat(event);
  }
);

// ============================================================================
// SCHEDULES & TASKS
// ============================================================================

export const weeklySentencesStatsCron = onSchedule(
  {
    schedule: "0 2 * * 0",
    timeZone: "Europe/Rome",
    timeoutSeconds: 60,
    memory: "512MiB",
    retryCount: 3,
  },
  async (event) => {
    console.log(`⏰ Inizio task schedulato: calcolo statistiche settimanali: ${event}`);
    try {
      const { computeAndSaveWeeklyStats } = await import("./schedules/tasks.logic.js");
      const stats = await computeAndSaveWeeklyStats();
      console.log(`✅ Statistiche salvate con successo. Totale documenti: ${stats.totale_documenti}`);
    } catch (error) {
      logSafeError("WEEKLY_SENTENCE_STATS_FAILED", error);
      throw error; 
    }
  }
);

export const monthlyUsageStatsCron = onSchedule(
  {
    schedule: "0 2 1 * *",
    timeZone: "Europe/Rome",
    timeoutSeconds: 540,
    memory: "1GiB",
    retryCount: 3,
  },
  async (event) => {
    console.log(`⏰ Inizio task schedulato: consolidamento usage mensile: ${event.scheduleTime}`);
    try {
      const { computeAndSaveMonthlyUsage } = await import("./schedules/tasks.logic.js");
      const stats = await computeAndSaveMonthlyUsage();
      console.log(`✅ Consolidamento usage completato. Utenti processati: ${stats.utenti_processati}`);
    } catch (error) {
      logSafeError("MONTHLY_USAGE_CONSOLIDATION_FAILED", error);
      throw error;
    }

    // Report di attività (chat/fascicoli e deep analysis): un loro errore non rilancia,
    // altrimenti il retry ripeterebbe il consolidamento e rimanderebbe le email agli utenti
    try {
      const { computeAndSaveMonthlyActivityReports } = await import("./schedules/activityReports.logic.js");
      const reports = await computeAndSaveMonthlyActivityReports();
      console.log(`✅ Report attività ${reports.mese_id} salvati: ${reports.conversazioni.path}, ${reports.deep_analysis.path}`);
    } catch (error) {
      logSafeError("MONTHLY_ACTIVITY_REPORTS_FAILED", error);
    }
  }
);

// Conservazione dei dati (privacy/retention.ts): chat e deep analysis inattive da 24 mesi (con preavviso),
// bozze di deep analysis ferme da 30 giorni, report mensili oltre 90 giorni. Idempotente, nessun retry.
export const retentionCron = onSchedule(
  {
    schedule: "30 3 * * *",
    timeZone: "Europe/Rome",
    timeoutSeconds: 540,
    memory: "512MiB",
  },
  async () => {
    const { runRetention } = await import("./schedules/retention.logic.js");
    const summary = await runRetention();
    console.log(`[RETENTION_DONE] ${JSON.stringify(summary)}`);
  }
);

// Promemoria di rinnovo dei piani pagati (14 e 3 giorni prima, 7 giorni dopo la scadenza).
// Nessun retry automatico: ogni invio è già idempotente e un promemoria mancato si recupera il giorno dopo.
export const renewalRemindersCron = onSchedule(
  {
    schedule: "30 9 * * *",
    timeZone: "Europe/Rome",
    timeoutSeconds: 300,
    memory: "256MiB",
  },
  async () => {
    try {
      const { sendRenewalReminders } = await import("./schedules/renewal.logic.js");
      const summary = await sendRenewalReminders();
      console.log(`✅ Promemoria di rinnovo: ${JSON.stringify(summary)}`);
    } catch (error) {
      logSafeError("RENEWAL_REMINDERS_CRON_FAILED", error);
      throw error;
    }
  }
);

// Percorso di prova MCP: "collega Jurio" (giorno 1, se non collegato) e "la prova sta per finire" (giorno 5).
// Stesse regole dei rinnovi: invii idempotenti, nessun retry automatico.
export const trialJourneyCron = onSchedule(
  {
    schedule: "0 10 * * *",
    timeZone: "Europe/Rome",
    timeoutSeconds: 300,
    memory: "256MiB",
  },
  async () => {
    try {
      const { sendTrialJourneyEmails } = await import("./schedules/trialJourney.logic.js");
      const summary = await sendTrialJourneyEmails();
      console.log(`✅ Percorso di prova: ${JSON.stringify(summary)}`);
    } catch (error) {
      logSafeError("TRIAL_JOURNEY_CRON_FAILED", error);
      throw error;
    }
  }
);

// Riepilogo interno dei contatti caldi (a contatti@jurio.it), solo nei giorni in cui c'è qualcuno da segnalare.
export const leadsDigestCron = onSchedule(
  {
    schedule: "30 8 * * *",
    timeZone: "Europe/Rome",
    timeoutSeconds: 300,
    memory: "256MiB",
  },
  async () => {
    try {
      const { sendLeadsDigest } = await import("./schedules/leadsDigest.logic.js");
      const summary = await sendLeadsDigest();
      console.log(`✅ Riepilogo contatti: ${JSON.stringify(summary)}`);
    } catch (error) {
      logSafeError("LEADS_DIGEST_CRON_FAILED", error);
      throw error;
    }
  }
);

export const marketingEmailsCron = onSchedule(
  {
    schedule: "0 11 * * *",
    timeZone: "Europe/Rome",
    timeoutSeconds: 300,
    memory: "256MiB",
    secrets: ["EMAIL_LINK_SECRET"],
  },
  async () => {
    try {
      const { sendMarketingEmails } = await import("./schedules/marketing.logic.js");
      const summary = await sendMarketingEmails();
      console.log(`✅ Email promozionali: ${JSON.stringify(summary)}`);
    } catch (error) {
      logSafeError("MARKETING_EMAILS_CRON_FAILED", error);
      throw error;
    }
  }
);

// Disiscrizione dalle email promozionali (rewrite di hosting /email/disiscrizione)
export const emailUnsubscribe = onRequest(
  {
    timeoutSeconds: 30,
    memory: "256MiB",
    secrets: ["EMAIL_LINK_SECRET"],
  },
  async (req, res) => {
    const { executeEmailUnsubscribe } = await import("./email/unsubscribe.logic.js");
    return executeEmailUnsubscribe(req, res);
  }
);

// Errori JavaScript e violazioni CSP dal browser (rewrite /client-error e /csp-report in firebase.json)
export const clientReports = onRequest(
  {
    timeoutSeconds: 10,
    memory: "256MiB",
    maxInstances: 3,
  },
  async (req, res) => {
    const { executeClientReports } = await import("./monitoring/clientReports.logic.js");
    return executeClientReports(req, res);
  }
);

// Cancellazione dell'account lato server: dati in Firestore e Storage, report mensili e utente in Authentication.
export const deleteAccount = onRequest(
  {
    secrets: ["TRIAL_CLAIM_SECRET"],
    timeoutSeconds: 540,
    memory: "512MiB",
    maxInstances: 5,
  },
  async (req, res) => {
    const { executeDeleteAccount } = await import("./privacy/accountDeletion.logic.js");
    return executeDeleteAccount(req, res);
  }
);

// Registro dei consensi cookie (rewrite /consent in firebase.json, chiamato da public/cookie-consent.js)
export const consentLog = onRequest(
  {
    timeoutSeconds: 10,
    memory: "256MiB",
    maxInstances: 3,
  },
  async (req, res) => {
    const { executeConsentLog } = await import("./privacy/consentLog.logic.js");
    return executeConsentLog(req, res);
  }
);

// Stessi segreti di chi crea le task (getRegister, stripeWebhook): audience e service account del token OIDC
// si verificano con i valori con cui le task sono state create.
export const tasksDowngrade = onRequest(
  { secrets: ["PROJECT_ID", "TASK_SERVICE_ACCOUNT"] },
  async (req, res) => {
    const { executeTasksDowngrade } = await import("./schedules/tasks.logic.js");
    return executeTasksDowngrade(req, res);
  }
);

// ============================================================================
// SUBSCRIPTION & PAYMENTS
// ============================================================================

export const getRegister = onRequest(
  { 
    secrets: ["PROJECT_ID", "TASK_SERVICE_ACCOUNT", "TRIAL_CLAIM_SECRET"],
    timeoutSeconds: 60,
    memory: "512MiB",
  },
  async (req, res) => {
    const { executeGetRegister } = await import("./subscriptions/subscription.logic.js");
    return executeGetRegister(req, res);
  }
);

export const getPrice = onRequest(
  {
    timeoutSeconds: 30,
    memory: "512MiB",
  },
  async (req, res) => {
    const { executeGetPrice } = await import("./subscriptions/subscription.logic.js");
    return executeGetPrice(req, res);
  }
);

export const applyDiscountCoupon = onRequest(
  {
    timeoutSeconds: 30, 
    memory: "512MiB",
  },
  async (req, res) => {
    const { executeApplyDiscountCoupon } = await import("./subscriptions/subscription.logic.js");
    return executeApplyDiscountCoupon(req, res);
  }
);

export const payWithStripeCreateCheckoutSession = onRequest(
  { 
    invoker: "public", 
    secrets: ["STRIPE_SECRET_KEY"],
    timeoutSeconds: 60,
    memory: "512MiB",
  },
  async (req, res) => {
    const { executePayWithStripeCreateCheckoutSession } = await import("./subscriptions/payments.logic.js");
    return executePayWithStripeCreateCheckoutSession(req, res);
  }
);

export const stripeWebhook = onRequest(
  { 
    invoker: "public", 
    secrets: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "PROJECT_ID", "TASK_SERVICE_ACCOUNT"],
    timeoutSeconds: 60,
    memory: "512MiB",
  },
  async (req, res): Promise<void> => {
    const { executeStripeWebhook } = await import("./subscriptions/payments.logic.js");
    return executeStripeWebhook(req, res);
  }
);

// ============================================================================
// TEAM FUNCTIONS
// ============================================================================

export const assignTeamSeat = onRequest(
  {
    timeoutSeconds: 60,
    memory: "512MiB"
  },
  async (req, res) => {
    const { executeAssignTeamSeat } = await import("./team/teammembers.logic.js");
    return executeAssignTeamSeat(req, res);
  }
);

export const verifyVoucher = onRequest(
  {
    timeoutSeconds: 30,
    memory: "512MiB",
  },
  async (req, res) => {
    const { executeVerifyVoucher } = await import("./team/teamsharing.logic.js");
    return executeVerifyVoucher(req, res);
  }
);

export const removeTeamMember = onRequest(
  {
    timeoutSeconds: 60,
    memory: "512MiB",
  },
  async (req, res) => {
    const { executeRemoveTeamMember } = await import("./team/teammembers.logic.js");
    return executeRemoveTeamMember(req, res);
  }
);

export const deleteTeam = onRequest(
  {
    timeoutSeconds: 300,
    memory: "1GiB",
  },
  async (req, res) => {
    const { executeDeleteTeam } = await import("./team/teammanagement.logic.js");
    return executeDeleteTeam(req, res);
  }
);

export const updateTeamSettings = onRequest(
  {
    timeoutSeconds: 30,
    memory: "512MiB",
  },
  async (req, res) => {
    const { executeUpdateTeamSettings } = await import("./team/teammanagement.logic.js");
    return executeUpdateTeamSettings(req, res);
  }
);

export const changeTeamMemberRole = onRequest(
  {
    timeoutSeconds: 30,
    memory: "512MiB",
  },
  async (req, res) => {
    const { executeChangeTeamMemberRole } = await import("./team/teammembers.logic.js");
    return executeChangeTeamMemberRole(req, res);
  }
);

export const sendVerificationEmail = onRequest(
  {
    timeoutSeconds: 30,
    memory: "512MiB",
  },
  async (req, res) => {
    const { executeSendVerificationEmail } = await import("./auth/emailVerification.logic.js");
    return executeSendVerificationEmail(req, res);
  }
);

export const sendPasswordResetEmail = onRequest(
  {
    timeoutSeconds: 30,
    memory: "512MiB",
  },
  async (req, res) => {
    const { executeSendPasswordResetEmail } = await import("./auth/passwordReset.logic.js");
    return executeSendPasswordResetEmail(req, res);
  }
);

export const sendTeamInviteEmail = onRequest(
  {
    timeoutSeconds: 30,
    memory: "512MiB",
  },
  async (req, res) => {
    const { executeSendTeamInviteEmail } = await import("./team/teamsharing.logic.js");
    return executeSendTeamInviteEmail(req, res);
  }
);

export const shareAllTeamDocuments = onRequest(
  {
    timeoutSeconds: 300,
    memory: "1GiB", 
  },
  async (req, res) => {
    const { executeShareAllTeamDocuments } = await import("./team/teammanagement.logic.js");
    return executeShareAllTeamDocuments(req, res);
  }
);

// ============================================================================
// CLOUD INTEGRATIONS
// ============================================================================

export const listCloudFiles = onRequest(
  { 
    timeoutSeconds: 60, 
    memory: "1GiB",
  },
  async (req, res) => {
    const { executeListCloudFiles } = await import("./cloud/googledrive.logic.js");
    return executeListCloudFiles(req, res);
  }
);

export const downloadCloudFile = onRequest(
  { 
    timeoutSeconds: 120, 
    memory: "1GiB",
  },
  async (req, res) => {
    const { executeDownloadCloudFile } = await import("./cloud/googledrive.logic.js");
    return executeDownloadCloudFile(req, res);
  }
);