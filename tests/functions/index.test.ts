import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => unknown;
  const handlerNames = [
    "executeVectorSearchJurio",
    "executeVectorSearchDoctrine",
    "executeLegalAgent",
    "executeDeepAnalysis",
    "handleDeepAnalysisDispatch",
    "dispatchStuckDeepAnalysisJobs",
    "executeSupport",
    "executeUpdateMetadataFromChat",
    "executeGenerateEmbedding",
    "executeReasoning",
    "executeAdminDoctrineUpload",
    "executePromptAgent",
    "executeEnhancePromptAgent",
    "executeWordAgent",
    "executeWordAuth",
    "executeSpeechToTextAgent",
    "executeExtractDocumentText",
    "executeSubmitFeedback",
    "executeGetSentenceText",
    "executeAdminMaintenanceTask",
    "executeAdminMergeCategoryTask",
    "executeAdminUploadManualContentTask",
    "executeSendAdminNotification",
    "executeReasoningAdmin",
    "executeAssignTeamSeat",
    "executeRemoveTeamMember",
    "executeVerifyVoucher",
    "executeSendTeamInviteEmail",
    "executeSendVerificationEmail",
    "executeSendPasswordResetEmail",
    "executeDeleteTeam",
    "executeShareAllTeamDocuments",
    "executeUpdateTeamSettings",
    "executeChangeTeamMemberRole",
    "executeClientReports",
    "executeConsentLog",
    "executeListCloudFiles",
    "executeDownloadCloudFile",
    "handleEmbeddingCreation",
    "handleSentenceAnonymization",
    "handleEmbeddingDocumentCreation",
    "handleEmbeddingManualCreation",
    "handleGenerateStaticStatsJson",
    "handleFileCreation",
    "handleDocumentWritten",
    "handleAccountConsentsWritten",
    "handleProcessContacts",
    "executeTasksDowngrade",
    "computeAndSaveWeeklyStats",
    "sendRenewalReminders",
    "sendTrialJourneyEmails",
    "sendLeadsDigest",
    "sendMarketingEmails",
    "executeEmailUnsubscribe",
    "computeAndSaveMonthlyUsage",
    "computeAndSaveMonthlyActivityReports",
    "executePayWithStripeCreateCheckoutSession",
    "executeStripeWebhook",
    "executeGetRegister",
    "executeGetPrice",
    "executeApplyDiscountCoupon",
  ];
  const handlers = Object.fromEntries(handlerNames.map((name) => [name, vi.fn()]));
  const app = vi.fn();
  const registrations: Array<{ kind: string; options: unknown; handler: Handler }> = [];
  const globalOptions = { value: undefined as unknown };

  function register(kind: string, args: unknown[]) {
    const options = typeof args[0] === "function" ? {} : args[0];
    const handler = (typeof args[0] === "function" ? args[0] : args[1]) as Handler;
    const registration = { kind, options, handler };
    registrations.push(registration);
    return registration;
  }

  return { handlers, app, registrations, globalOptions, register };
});

vi.mock("../../functions/node_modules/firebase-functions/lib/esm/v2/providers/https.mjs", () => ({
  onRequest: vi.fn((...args: unknown[]) => mocks.register("request", args)),
}));
vi.mock("../../functions/node_modules/firebase-functions/lib/esm/v2/options.mjs", () => ({
  setGlobalOptions: vi.fn((options: unknown) => { mocks.globalOptions.value = options; }),
}));
vi.mock("../../functions/node_modules/firebase-functions/lib/esm/v2/providers/firestore.mjs", () => ({
  onDocumentCreated: vi.fn((...args: unknown[]) => ({ ...mocks.register("document", args), event: "created" })),
  onDocumentWritten: vi.fn((...args: unknown[]) => ({ ...mocks.register("document", args), event: "written" })),
}));
vi.mock("../../functions/node_modules/firebase-functions/lib/esm/v2/providers/scheduler.mjs", () => ({
  onSchedule: vi.fn((...args: unknown[]) => mocks.register("schedule", args)),
}));

vi.mock("../../functions/src/mpc/app", () => ({ app: mocks.app }));
vi.mock("../../functions/src/research/sentences.logic", () => ({
  executeVectorSearchJurio: mocks.handlers.executeVectorSearchJurio,
}));
vi.mock("../../functions/src/research/doctrine.logic", () => ({
  executeVectorSearchDoctrine: mocks.handlers.executeVectorSearchDoctrine,
}));
vi.mock("../../functions/src/genai/legalAgent/logic", () => ({
  executeLegalAgent: mocks.handlers.executeLegalAgent,
}));
vi.mock("../../functions/src/genai/deepAnalysisAgent/logic", () => ({
  executeDeepAnalysis: mocks.handlers.executeDeepAnalysis,
  handleDeepAnalysisDispatch: mocks.handlers.handleDeepAnalysisDispatch,
}));
vi.mock("../../functions/src/genai/deepAnalysisAgent/_jobs", () => ({
  dispatchStuckDeepAnalysisJobs: mocks.handlers.dispatchStuckDeepAnalysisJobs,
}));
vi.mock("../../functions/src/genai/supportAgent/logic", () => ({
  executeSupport: mocks.handlers.executeSupport,
  executeUpdateMetadataFromChat: mocks.handlers.executeUpdateMetadataFromChat,
  executeGenerateEmbedding: mocks.handlers.executeGenerateEmbedding,
}));
vi.mock("../../functions/src/genai/documentAnalysisAgent/logic", () => ({
  executeReasoning: mocks.handlers.executeReasoning,
  executeAdminDoctrineUpload: mocks.handlers.executeAdminDoctrineUpload,
}));
vi.mock("../../functions/src/genai/promptAgent/logic", () => ({
  executePromptAgent: mocks.handlers.executePromptAgent,
  executeEnhancePromptAgent: mocks.handlers.executeEnhancePromptAgent,
}));
vi.mock("../../functions/src/genai/wordAgent/logic", () => ({
  executeWordAgent: mocks.handlers.executeWordAgent,
}));
vi.mock("../../functions/src/auth/wordLogin.logic", () => ({
  executeWordAuth: mocks.handlers.executeWordAuth,
}));
vi.mock("../../functions/src/support/textAgents.logic", () => ({
  executeSpeechToTextAgent: mocks.handlers.executeSpeechToTextAgent,
  executeExtractDocumentText: mocks.handlers.executeExtractDocumentText,
}));
vi.mock("../../functions/src/support/sentenceText.logic", () => ({
  executeGetSentenceText: mocks.handlers.executeGetSentenceText,
}));
vi.mock("../../functions/src/support/feedback.logic", () => ({
  executeSubmitFeedback: mocks.handlers.executeSubmitFeedback,
}));
vi.mock("../../functions/src/admin/admin.logic", () => ({
  executeAdminMaintenanceTask: mocks.handlers.executeAdminMaintenanceTask,
  executeAdminMergeCategoryTask: mocks.handlers.executeAdminMergeCategoryTask,
  executeAdminUploadManualContentTask: mocks.handlers.executeAdminUploadManualContentTask,
  executeSendAdminNotification: mocks.handlers.executeSendAdminNotification,
}));
vi.mock("../../functions/src/admin/reason.logic", () => ({
  executeReasoningAdmin: mocks.handlers.executeReasoningAdmin,
}));
vi.mock("../../functions/src/team/teammembers.logic", () => ({
  executeAssignTeamSeat: mocks.handlers.executeAssignTeamSeat,
  executeRemoveTeamMember: mocks.handlers.executeRemoveTeamMember,
  executeChangeTeamMemberRole: mocks.handlers.executeChangeTeamMemberRole,
}));
vi.mock("../../functions/src/team/teamsharing.logic", () => ({
  executeVerifyVoucher: mocks.handlers.executeVerifyVoucher,
  executeSendTeamInviteEmail: mocks.handlers.executeSendTeamInviteEmail,
}));
vi.mock("../../functions/src/auth/emailVerification.logic", () => ({
  executeSendVerificationEmail: mocks.handlers.executeSendVerificationEmail,
}));
vi.mock("../../functions/src/auth/passwordReset.logic", () => ({
  executeSendPasswordResetEmail: mocks.handlers.executeSendPasswordResetEmail,
}));
vi.mock("../../functions/src/team/teammanagement.logic", () => ({
  executeDeleteTeam: mocks.handlers.executeDeleteTeam,
  executeShareAllTeamDocuments: mocks.handlers.executeShareAllTeamDocuments,
  executeUpdateTeamSettings: mocks.handlers.executeUpdateTeamSettings,
}));
vi.mock("../../functions/src/monitoring/clientReports.logic", () => ({
  executeClientReports: mocks.handlers.executeClientReports,
}));
vi.mock("../../functions/src/privacy/consentLog.logic", () => ({
  executeConsentLog: mocks.handlers.executeConsentLog,
}));
vi.mock("../../functions/src/cloud/googledrive.logic", () => ({
  executeListCloudFiles: mocks.handlers.executeListCloudFiles,
  executeDownloadCloudFile: mocks.handlers.executeDownloadCloudFile,
}));
vi.mock("../../functions/src/triggers/embedding.logic", () => ({
  handleEmbeddingCreation: mocks.handlers.handleEmbeddingCreation,
  handleEmbeddingDocumentCreation: mocks.handlers.handleEmbeddingDocumentCreation,
  handleEmbeddingManualCreation: mocks.handlers.handleEmbeddingManualCreation,
}));
vi.mock("../../functions/src/triggers/documentChunks.logic", () => ({
  handleDocumentWritten: mocks.handlers.handleDocumentWritten,
}));
vi.mock("../../functions/src/privacy/accountConsents.logic", () => ({
  handleAccountConsentsWritten: mocks.handlers.handleAccountConsentsWritten,
}));
vi.mock("../../functions/src/triggers/sentenceAnonymization.logic", () => ({
  handleSentenceAnonymization: mocks.handlers.handleSentenceAnonymization,
}));
vi.mock("../../functions/src/triggers/triggers.logic", () => ({
  handleGenerateStaticStatsJson: mocks.handlers.handleGenerateStaticStatsJson,
  handleFileCreation: mocks.handlers.handleFileCreation,
  handleProcessContacts: mocks.handlers.handleProcessContacts,
}));
vi.mock("../../functions/src/schedules/tasks.logic", () => ({
  executeTasksDowngrade: mocks.handlers.executeTasksDowngrade,
  computeAndSaveWeeklyStats: mocks.handlers.computeAndSaveWeeklyStats,
  computeAndSaveMonthlyUsage: mocks.handlers.computeAndSaveMonthlyUsage,
}));
vi.mock("../../functions/src/schedules/leadsDigest.logic", () => ({
  sendLeadsDigest: mocks.handlers.sendLeadsDigest,
}));
vi.mock("../../functions/src/schedules/marketing.logic", () => ({
  sendMarketingEmails: mocks.handlers.sendMarketingEmails,
}));
vi.mock("../../functions/src/email/unsubscribe.logic", () => ({
  executeEmailUnsubscribe: mocks.handlers.executeEmailUnsubscribe,
}));
vi.mock("../../functions/src/schedules/trialJourney.logic", () => ({
  sendTrialJourneyEmails: mocks.handlers.sendTrialJourneyEmails,
}));
vi.mock("../../functions/src/schedules/renewal.logic", () => ({
  sendRenewalReminders: mocks.handlers.sendRenewalReminders,
}));
vi.mock("../../functions/src/schedules/activityReports.logic", () => ({
  computeAndSaveMonthlyActivityReports: mocks.handlers.computeAndSaveMonthlyActivityReports,
}));
vi.mock("../../functions/src/subscriptions/payments.logic", () => ({
  executePayWithStripeCreateCheckoutSession: mocks.handlers.executePayWithStripeCreateCheckoutSession,
  executeStripeWebhook: mocks.handlers.executeStripeWebhook,
}));
vi.mock("../../functions/src/subscriptions/subscription.logic", () => ({
  executeGetRegister: mocks.handlers.executeGetRegister,
  executeGetPrice: mocks.handlers.executeGetPrice,
  executeApplyDiscountCoupon: mocks.handlers.executeApplyDiscountCoupon,
}));

let functions: typeof import("@functions/index");

beforeAll(async () => {
  functions = await import("@functions/index");
});

const requestDispatches: Array<[keyof typeof functions, keyof typeof mocks.handlers]> = [
  ["vectorSearchJurio", "executeVectorSearchJurio"],
  ["vectorSearchDoctrine", "executeVectorSearchDoctrine"],
  ["legalAgent", "executeLegalAgent"],
  ["deepAnalysisAgent", "executeDeepAnalysis"],
  ["support", "executeSupport"],
  ["reasoning", "executeReasoning"],
  ["promptAgent", "executePromptAgent"],
  ["enhancePromptAgent", "executeEnhancePromptAgent"],
  ["wordAgent", "executeWordAgent"],
  ["wordAuth", "executeWordAuth"],
  ["adminDoctrineUpload", "executeAdminDoctrineUpload"],
  ["generateEmbedding", "executeGenerateEmbedding"],
  ["speechToTextAgent", "executeSpeechToTextAgent"],
  ["extractDocumentText", "executeExtractDocumentText"],
  ["getSentenceText", "executeGetSentenceText"],
  ["submitFeedback", "executeSubmitFeedback"],
  ["adminMaintenanceTask", "executeAdminMaintenanceTask"],
  ["adminMergeCategoryTask", "executeAdminMergeCategoryTask"],
  ["adminUploadManualContentTask", "executeAdminUploadManualContentTask"],
  ["sendAdminNotification", "executeSendAdminNotification"],
  ["reasoningAdmin", "executeReasoningAdmin"],
  ["tasksDowngrade", "executeTasksDowngrade"],
  ["getRegister", "executeGetRegister"],
  ["getPrice", "executeGetPrice"],
  ["applyDiscountCoupon", "executeApplyDiscountCoupon"],
  ["payWithStripeCreateCheckoutSession", "executePayWithStripeCreateCheckoutSession"],
  ["stripeWebhook", "executeStripeWebhook"],
  ["assignTeamSeat", "executeAssignTeamSeat"],
  ["verifyVoucher", "executeVerifyVoucher"],
  ["removeTeamMember", "executeRemoveTeamMember"],
  ["deleteTeam", "executeDeleteTeam"],
  ["sendTeamInviteEmail", "executeSendTeamInviteEmail"],
  ["sendVerificationEmail", "executeSendVerificationEmail"],
  ["sendPasswordResetEmail", "executeSendPasswordResetEmail"],
  ["shareAllTeamDocuments", "executeShareAllTeamDocuments"],
  ["updateTeamSettings", "executeUpdateTeamSettings"],
  ["changeTeamMemberRole", "executeChangeTeamMemberRole"],
  ["clientReports", "executeClientReports"],
  ["consentLog", "executeConsentLog"],
  ["listCloudFiles", "executeListCloudFiles"],
  ["downloadCloudFile", "executeDownloadCloudFile"],
  ["emailUnsubscribe", "executeEmailUnsubscribe"],
];

describe("functions/src/index", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sets the expected Firebase Functions global deployment options", () => {
    // Arrange / Act
    const options = mocks.globalOptions.value;

    // Assert
    expect(options).toEqual({
      region: "europe-west1",
      timeoutSeconds: 300,
      memory: "1GiB",
      invoker: "public",
    });
  });

  it("registers every exported Firebase function with a valid trigger handler", () => {
    // Arrange
    const exportedRegistrations = Object.entries(functions).filter(([name]) => name !== "default");

    // Act / Assert
    expect(exportedRegistrations).toHaveLength(63);
    for (const [name, registration] of exportedRegistrations) {
      const registrationDetails = registration as unknown as { kind: string; handler: unknown };
      expect(registrationDetails, `${name} is registered`).toMatchObject({
        kind: expect.stringMatching(/^(request|document|schedule)$/),
      });
      expect(typeof registrationDetails.handler, `${name} has a handler`).toBe("function");
    }
  });

  it.each([
    "jurioMcpServer", "vectorSearchJurio", "vectorSearchDoctrine", "legalAgent", "deepAnalysisAgent",
    "startDeepAnalysisJob", "support", "reasoning", "promptAgent", "enhancePromptAgent", "wordAgent",
    "generateEmbedding", "speechToTextAgent", "extractDocumentText", "updateMetadataFromChat",
  ] as const)("%s ha un tetto di 10 istanze (costi delle funzioni AI)", (exportName) => {
    const registration = functions[exportName] as unknown as { options: Record<string, unknown> };
    expect(registration.options).toMatchObject({ maxInstances: 10 });
  });

  it.each(["adminDoctrineUpload", "reasoningAdmin"] as const)("%s (admin) ha un tetto di 3 istanze", (exportName) => {
    const registration = functions[exportName] as unknown as { options: Record<string, unknown> };
    expect(registration.options).toMatchObject({ maxInstances: 3 });
  });

  it("forwards MCP requests to the lazily loaded app with the dedicated resource options", async () => {
    // Arrange
    const registration = functions.jurioMcpServer as unknown as {
      options: unknown;
      handler: (req: unknown, res: unknown) => Promise<void>;
    };
    const req = { method: "POST" };
    const res = {};

    // Act
    await registration.handler(req, res);

    // Assert
    expect(registration.options).toEqual({ maxInstances: 10, timeoutSeconds: 300, memory: "512MiB" });
    expect(mocks.app).toHaveBeenCalledWith(req, res);
  });

  it.each(requestDispatches)("forwards %s requests to %s", async (exportName, mockName) => {
    // Arrange
    const req = { method: "POST" };
    const res = {};
    const handlerMock = mocks.handlers[mockName];
    handlerMock.mockResolvedValueOnce("completed");
    const registration = functions[exportName] as unknown as { handler: (req: unknown, res: unknown) => unknown };

    // Act
    const result = await registration.handler(req, res);

    // Assert
    expect(result).toBe("completed");
    expect(handlerMock).toHaveBeenCalledWith(req, res);
  });

  it.each([
    ["processDocumentEmbedding", "handleEmbeddingDocumentCreation"],
    ["processSentenceEmbedding", "handleEmbeddingCreation"],
    ["processDoctrineEmbedding", "handleEmbeddingCreation"],
    ["processManualEmbedding", "handleEmbeddingManualCreation"],
    ["processFileCreation", "handleFileCreation"],
    ["syncDocumentChunks", "handleDocumentWritten"],
    ["recordAccountConsents", "handleAccountConsentsWritten"],
    ["startDeepAnalysisJob", "handleDeepAnalysisDispatch"],
  ] as const)("dispatches %s document events to %s", async (exportName, mockName) => {
    // Arrange
    const event = { id: "event-1" };
    const handlerMock = mocks.handlers[mockName];
    handlerMock.mockResolvedValueOnce("processed");
    const registration = functions[exportName] as unknown as { handler: (event: unknown) => unknown };

    // Act
    const result = await registration.handler(event);

    // Assert
    expect(result).toBe("processed");
    expect(handlerMock).toHaveBeenCalledWith(event);
  });

  it("anonymizes new sentences before embedding them, but not doctrine", async () => {
    // Arrange
    const order: string[] = [];
    mocks.handlers.handleSentenceAnonymization.mockImplementation(async () => { order.push("anonymize"); });
    mocks.handlers.handleEmbeddingCreation.mockImplementation(async () => { order.push("embed"); });
    const sentence = functions.processSentenceEmbedding as unknown as { handler: (event: unknown) => unknown };
    const doctrine = functions.processDoctrineEmbedding as unknown as { handler: (event: unknown) => unknown };

    // Act
    await sentence.handler({ id: "s-1" });
    await doctrine.handler({ id: "d-1" });

    // Assert
    expect(order).toEqual(["anonymize", "embed", "embed"]);
    expect(mocks.handlers.handleSentenceAnonymization).toHaveBeenCalledTimes(1);
    expect(mocks.handlers.handleSentenceAnonymization).toHaveBeenCalledWith({ id: "s-1" });
  });

  it.each([
    ["generateStaticStatsJson", "handleGenerateStaticStatsJson"],
    ["processContacts", "handleProcessContacts"],
    ["updateMetadataFromChat", "executeUpdateMetadataFromChat"],
  ] as const)("dispatches %s events to %s", async (exportName, mockName) => {
    // Arrange
    const event = { params: { id: "event-2" } };
    const handlerMock = mocks.handlers[mockName];
    handlerMock.mockResolvedValueOnce("processed");
    const registration = functions[exportName] as unknown as { handler: (event: unknown) => unknown };

    // Act
    const result = await registration.handler(event);

    // Assert
    expect(result).toBe("processed");
    expect(handlerMock).toHaveBeenCalledWith(event);
  });

  it("avvia il deep analysis solo alla creazione di un avvio, non a ogni scrittura della sessione", () => {
    const registration = functions.startDeepAnalysisJob as unknown as { kind: string; event: string; options: Record<string, unknown> };
    expect(registration).toMatchObject({ kind: "document", event: "created" });
    expect(registration.options).toMatchObject({
      document: "deep_analysis_sessions/{sessionId}/job_dispatches/{dispatchId}",
      secrets: ["GOOGLE_GENAI_API_KEY", "OPENAI_API_KEY", "TAVILY_API_KEY"],
      timeoutSeconds: 540,
      memory: "2GiB",
      retry: false,
    });
    expect(functions).not.toHaveProperty("processDeepAnalysis");
  });

  it("il recupero dei job fermi crea nuovi avvii, leggero e senza chiavi API", async () => {
    const registration = functions.recoverDeepAnalysisJobs as unknown as {
      options: Record<string, unknown>;
      handler: () => Promise<unknown>;
    };

    await registration.handler();

    expect(registration.options).toEqual({ schedule: "every 5 minutes", timeoutSeconds: 60, memory: "256MiB" });
    expect(mocks.handlers.dispatchStuckDeepAnalysisJobs).toHaveBeenCalledTimes(1);
  });

  it("schedules weekly and monthly jobs with their timezone and retry configuration", () => {
    // Arrange
    const weekly = functions.weeklySentencesStatsCron as unknown as { options: Record<string, unknown> };
    const monthly = functions.monthlyUsageStatsCron as unknown as { options: Record<string, unknown> };

    // Act / Assert
    expect(weekly.options).toMatchObject({
      schedule: "0 2 * * 0",
      timeZone: "Europe/Rome",
      timeoutSeconds: 60,
      retryCount: 3,
    });
    expect(monthly.options).toMatchObject({
      schedule: "0 2 1 * *",
      timeZone: "Europe/Rome",
      timeoutSeconds: 540,
      memory: "1GiB",
      retryCount: 3,
    });
  });

  it("schedules renewal reminders daily in the morning, without automatic retries", () => {
    // Arrange
    const renewal = functions.renewalRemindersCron as unknown as { options: Record<string, unknown> };

    // Act / Assert
    expect(renewal.options).toMatchObject({ schedule: "30 9 * * *", timeZone: "Europe/Rome" });
    expect(renewal.options).not.toHaveProperty("retryCount");
  });

  it("runs renewal reminders, logs the summary and rethrows failures", async () => {
    // Arrange
    const registration = functions.renewalRemindersCron as unknown as { handler: (event: unknown) => Promise<void> };
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = new Error("renewal failed");
    mocks.handlers.sendRenewalReminders
      .mockResolvedValueOnce({ candidates: 2, sent: { before_14: 1, before_3: 1, after_7: 0 } })
      .mockRejectedValueOnce(failure);

    // Act
    await registration.handler({});
    const second = registration.handler({});

    // Assert
    expect(log).toHaveBeenCalledWith(expect.stringContaining("\"candidates\":2"));
    await expect(second).rejects.toBe(failure);
    expect(errorLog).toHaveBeenCalledWith("RENEWAL_REMINDERS_CRON_FAILED", { errorType: "Error" });
  });

  it("schedules the trial journey daily at 10, runs it, logs the summary and rethrows failures", async () => {
    // Arrange
    const registration = functions.trialJourneyCron as unknown as {
      options: Record<string, unknown>;
      handler: (event: unknown) => Promise<void>;
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = new Error("journey failed");
    mocks.handlers.sendTrialJourneyEmails
      .mockResolvedValueOnce({ trials: 4, sent: { trial_connect: 1, trial_ending: 1 } })
      .mockRejectedValueOnce(failure);

    // Act
    await registration.handler({});
    const second = registration.handler({});

    // Assert
    expect(registration.options).toMatchObject({ schedule: "0 10 * * *", timeZone: "Europe/Rome" });
    expect(registration.options).not.toHaveProperty("retryCount");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("\"trials\":4"));
    await expect(second).rejects.toBe(failure);
    expect(errorLog).toHaveBeenCalledWith("TRIAL_JOURNEY_CRON_FAILED", { errorType: "Error" });
  });

  it("schedules the leads digest at 8:30, runs it, logs the summary and rethrows failures", async () => {
    // Arrange
    const registration = functions.leadsDigestCron as unknown as {
      options: Record<string, unknown>;
      handler: (event: unknown) => Promise<void>;
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = new Error("digest failed");
    mocks.handlers.sendLeadsDigest
      .mockResolvedValueOnce({ sent: true, leads: 3 })
      .mockRejectedValueOnce(failure);

    // Act
    await registration.handler({});
    const second = registration.handler({});

    // Assert
    expect(registration.options).toMatchObject({ schedule: "30 8 * * *", timeZone: "Europe/Rome" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("\"leads\":3"));
    await expect(second).rejects.toBe(failure);
    expect(errorLog).toHaveBeenCalledWith("LEADS_DIGEST_CRON_FAILED", { errorType: "Error" });
  });

  it("schedules marketing emails at 11 with the link secret, runs them, logs the summary and rethrows failures", async () => {
    // Arrange
    const registration = functions.marketingEmailsCron as unknown as {
      options: Record<string, unknown>;
      handler: (event: unknown) => Promise<void>;
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = new Error("marketing failed");
    mocks.handlers.sendMarketingEmails
      .mockResolvedValueOnce({ candidates: 5, sent: { word_upsell: 1, winback_customer: 0, winback_trial: 2 } })
      .mockRejectedValueOnce(failure);

    // Act
    await registration.handler({});
    const second = registration.handler({});

    // Assert
    expect(registration.options).toMatchObject({
      schedule: "0 11 * * *",
      timeZone: "Europe/Rome",
      secrets: ["EMAIL_LINK_SECRET"],
    });
    expect(registration.options).not.toHaveProperty("retryCount");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("\"candidates\":5"));
    await expect(second).rejects.toBe(failure);
    expect(errorLog).toHaveBeenCalledWith("MARKETING_EMAILS_CRON_FAILED", { errorType: "Error" });
  });

  it("gives tasksDowngrade the same task secrets as the functions that create the tasks", () => {
    // Il token OIDC si verifica con audience e service account con cui la task è stata creata.
    const secretsOf = (name: string) =>
      ((functions as unknown as Record<string, { options: { secrets?: string[] } }>)[name].options.secrets ?? []);
    for (const creator of ["getRegister", "stripeWebhook"]) {
      expect(secretsOf(creator)).toEqual(expect.arrayContaining(["PROJECT_ID", "TASK_SERVICE_ACCOUNT"]));
    }
    expect(secretsOf("tasksDowngrade")).toEqual(["PROJECT_ID", "TASK_SERVICE_ACCOUNT"]);
  });

  it("gives the unsubscribe endpoint the link secret and small resources", () => {
    // Arrange
    const registration = functions.emailUnsubscribe as unknown as { options: Record<string, unknown> };

    // Act / Assert
    expect(registration.options).toEqual({ timeoutSeconds: 30, memory: "256MiB", secrets: ["EMAIL_LINK_SECRET"] });
  });

  it("runs the weekly aggregation and logs the successful document count", async () => {
    // Arrange
    mocks.handlers.computeAndSaveWeeklyStats.mockResolvedValueOnce({ totale_documenti: 23 });
    const registration = functions.weeklySentencesStatsCron as unknown as { handler: (event: unknown) => Promise<void> };
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    // Act
    await registration.handler({ scheduleTime: "2026-10-18T02:00:00Z" });

    // Assert
    expect(mocks.handlers.computeAndSaveWeeklyStats).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("23"));
  });

  it("logs and rethrows weekly aggregation failures", async () => {
    // Arrange
    const failure = new Error("weekly failed");
    mocks.handlers.computeAndSaveWeeklyStats.mockRejectedValueOnce(failure);
    const registration = functions.weeklySentencesStatsCron as unknown as { handler: (event: unknown) => Promise<void> };
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);

    // Act
    const result = registration.handler({});

    // Assert
    await expect(result).rejects.toBe(failure);
    expect(errorLog).toHaveBeenCalledWith("WEEKLY_SENTENCE_STATS_FAILED", { errorType: "Error" });
  });

  it("runs the monthly usage aggregation and logs the processed user count", async () => {
    // Arrange
    mocks.handlers.computeAndSaveMonthlyUsage.mockResolvedValueOnce({ utenti_processati: 8 });
    const registration = functions.monthlyUsageStatsCron as unknown as { handler: (event: unknown) => Promise<void> };
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    // Act
    await registration.handler({ scheduleTime: "2026-10-01T02:00:00Z" });

    // Assert
    expect(mocks.handlers.computeAndSaveMonthlyUsage).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("8"));
  });

  it("logs and rethrows monthly aggregation failures", async () => {
    // Arrange
    const failure = new Error("monthly failed");
    mocks.handlers.computeAndSaveMonthlyUsage.mockRejectedValueOnce(failure);
    const registration = functions.monthlyUsageStatsCron as unknown as { handler: (event: unknown) => Promise<void> };
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);

    // Act
    const result = registration.handler({ scheduleTime: "2026-10-01T02:00:00Z" });

    // Assert
    await expect(result).rejects.toBe(failure);
    expect(errorLog).toHaveBeenCalledWith("MONTHLY_USAGE_CONSOLIDATION_FAILED", { errorType: "Error" });
  });

  it("generates the activity reports after the monthly usage consolidation", async () => {
    // Arrange
    const order: string[] = [];
    mocks.handlers.computeAndSaveMonthlyUsage.mockImplementationOnce(async () => {
      order.push("usage");
      return { utenti_processati: 2 };
    });
    mocks.handlers.computeAndSaveMonthlyActivityReports.mockImplementationOnce(async () => {
      order.push("reports");
      return {
        mese_id: "2026_10",
        conversazioni: { path: "reports/conversations/monthly/2026_10.json" },
        deep_analysis: { path: "reports/deep_analysis/monthly/2026_10.json" },
      };
    });
    const registration = functions.monthlyUsageStatsCron as unknown as { handler: (event: unknown) => Promise<void> };
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    // Act
    await registration.handler({ scheduleTime: "2026-11-01T02:00:00Z" });

    // Assert
    expect(order).toEqual(["usage", "reports"]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("reports/deep_analysis/monthly/2026_10.json"));
  });

  it("logs activity report failures without rethrowing, so the retry does not resend usage emails", async () => {
    // Arrange
    mocks.handlers.computeAndSaveMonthlyUsage.mockResolvedValueOnce({ utenti_processati: 2 });
    mocks.handlers.computeAndSaveMonthlyActivityReports.mockRejectedValueOnce(new Error("reports failed"));
    const registration = functions.monthlyUsageStatsCron as unknown as { handler: (event: unknown) => Promise<void> };
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);

    // Act
    await registration.handler({ scheduleTime: "2026-11-01T02:00:00Z" });

    // Assert
    expect(errorLog).toHaveBeenCalledWith("MONTHLY_ACTIVITY_REPORTS_FAILED", { errorType: "Error" });
  });

  it("skips the activity reports when the usage consolidation fails", async () => {
    // Arrange
    mocks.handlers.computeAndSaveMonthlyUsage.mockRejectedValueOnce(new Error("usage failed"));
    const registration = functions.monthlyUsageStatsCron as unknown as { handler: (event: unknown) => Promise<void> };
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    // Act
    const result = registration.handler({});

    // Assert
    await expect(result).rejects.toThrow("usage failed");
    expect(mocks.handlers.computeAndSaveMonthlyActivityReports).not.toHaveBeenCalled();
  });
});
