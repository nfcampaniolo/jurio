import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthEmailAndName: vi.fn(),
  dispatch: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../../functions/src/_deps", () => ({ getDb: () => ({}), getAdminAuth: () => ({}) }));
vi.mock("../../../../functions/src/email/_helper", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../functions/src/email/_helper")>()),
  getAuthEmailAndName: mocks.getAuthEmailAndName,
  dispatchMailAndNotification: mocks.dispatch,
}));

const {
  enqueueMcpConnectedEmail,
  enqueueTrialConnectEmail,
  enqueueTrialEndingEmail,
} = await import("../../../../functions/src/email/onboarding/logic");

const EXPIRE = Date.UTC(2026, 11, 17, 10);

describe("onboarding email logic", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthEmailAndName.mockResolvedValue({ email: "ada@example.com", name: "Ada" });
  });

  it("non invia nulla agli utenti senza email", async () => {
    mocks.getAuthEmailAndName.mockResolvedValue(null);

    await expect(enqueueTrialConnectEmail({ uid: "u" })).resolves.toBe(false);
    await expect(enqueueMcpConnectedEmail({ uid: "u", client: "claude", trialExpireMs: null })).resolves.toBe(false);
    await expect(enqueueTrialEndingEmail({ uid: "u", expireMs: EXPIRE, mcpCalls: 0, mcpConnected: false })).resolves.toBe(false);
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it("accoda l'invito a collegare Jurio con reply-to e notifica", async () => {
    await expect(enqueueTrialConnectEmail({ uid: "u1" })).resolves.toBe(true);

    expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({
      to: "ada@example.com",
      replyTo: "contatti@jurio.it",
      subject: "Collega Jurio al tuo assistente AI in 2 minuti",
      html: expect.stringContaining("Hai già provato Jurio"),
      notifications: expect.objectContaining({ user: "u1", type: "account" }),
    }));
  });

  it("nomina il client collegato nell'oggetto e la fine prova nel testo", async () => {
    await enqueueMcpConnectedEmail({ uid: "u1", client: "claude", trialExpireMs: EXPIRE });
    await enqueueMcpConnectedEmail({ uid: "u2", client: "unknown", trialExpireMs: null });

    expect(mocks.dispatch).toHaveBeenNthCalledWith(1, expect.objectContaining({
      subject: "Jurio è collegato a Claude: 3 ricerche da provare",
      html: expect.stringContaining("17 dicembre 2026"),
    }));
    expect(mocks.dispatch).toHaveBeenNthCalledWith(2, expect.objectContaining({
      subject: "Jurio è collegato al tuo assistente AI: 3 ricerche da provare",
      notifications: expect.objectContaining({
        message: "Il collegamento al tuo assistente AI è attivo: nomina Jurio nelle tue richieste per cercare la giurisprudenza in chat.",
      }),
    }));
  });

  it("calcola i giorni residui della prova, mai meno di uno", async () => {
    await enqueueTrialEndingEmail({ uid: "u1", expireMs: EXPIRE, mcpCalls: 9, mcpConnected: true }, EXPIRE - 1.5 * 86_400_000);
    await enqueueTrialEndingEmail({ uid: "u1", expireMs: EXPIRE, mcpCalls: 0, mcpConnected: false }, EXPIRE - 1000);

    expect(mocks.dispatch).toHaveBeenNthCalledWith(1, expect.objectContaining({
      subject: "La tua prova di Jurio termina tra 2 giorni",
      html: expect.stringContaining(">9</div>"),
      notifications: expect.objectContaining({ type: "billing", link: "/profilo/piani" }),
    }));
    expect(mocks.dispatch).toHaveBeenNthCalledWith(2, expect.objectContaining({
      subject: "La tua prova di Jurio termina domani",
    }));
  });
});
