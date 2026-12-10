import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthEmailAndName: vi.fn(),
  dispatch: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@functions/_deps", () => ({ getDb: () => ({}), getAdminAuth: () => ({}) }));
vi.mock("@functions/email/_helper", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@functions/email/_helper")>()),
  getAuthEmailAndName: mocks.getAuthEmailAndName,
  dispatchMailAndNotification: mocks.dispatch,
}));

const { enqueueMarketingEmail } = await import("@functions/email/marketing/logic");
const { signUid } = await import("@functions/email/_unsubscribe");

const SECRET = "segreto-di-prova";

describe("email/marketing/logic", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("EMAIL_LINK_SECRET", SECRET);
    vi.stubEnv("GCLOUD_PROJECT", "jurio-it");
    mocks.getAuthEmailAndName.mockResolvedValue({ email: "ada@example.com", name: "Ada" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("non invia nulla a chi non ha un'email", async () => {
    mocks.getAuthEmailAndName.mockResolvedValue(null);

    await expect(enqueueMarketingEmail({ uid: "u", step: "winback_trial" })).resolves.toBe(false);
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it("accoda la proposta Word con List-Unsubscribe, reply-to e nessuna notifica in app", async () => {
    // Act
    await expect(enqueueMarketingEmail({ uid: "uid-1", step: "word_upsell", used: 9, limit: 10 })).resolves.toBe(true);

    // Assert
    const url = `https://jurio.it/email/disiscrizione?u=uid-1&t=${signUid("uid-1", SECRET)}`;
    const args = mocks.dispatch.mock.calls[0][0];
    expect(args).toMatchObject({
      to: "ada@example.com",
      replyTo: "contatti@jurio.it",
      subject: "Hai usato 9 delle 10 richieste AI di Word di questo mese",
      headers: {
        "List-Unsubscribe": `<${url}>, <mailto:contatti@jurio.it?subject=disiscrizione>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    });
    expect(args.html).toContain(`href="${url.replace("&", "&amp;")}"`);
    expect(args).not.toHaveProperty("notifications");
  });

  it("usa il nome commerciale del piano scaduto per gli ex clienti", async () => {
    await enqueueMarketingEmail({ uid: "uid-1", step: "winback_customer", previousPlanId: "word_m" });

    const args = mocks.dispatch.mock.calls[0][0];
    expect(args.subject).toBe("Jurio ti aspetta: la giurisprudenza anche nel tuo assistente AI");
    expect(args.html).toContain("Legal Integration mensile");
  });

  it("accoda il recupero delle prove", async () => {
    await enqueueMarketingEmail({ uid: "uid-1", step: "winback_trial" });

    expect(mocks.dispatch.mock.calls[0][0].subject).toBe("Hai provato Jurio: l'hai già collegato al tuo assistente AI?");
  });

  it("non invia senza il segreto dei link (niente email senza disiscrizione)", async () => {
    vi.stubEnv("EMAIL_LINK_SECRET", "");

    await expect(enqueueMarketingEmail({ uid: "uid-1", step: "winback_trial" })).rejects.toThrow("Missing EMAIL_LINK_SECRET");
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
});
