import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  users: {} as Record<string, Record<string, unknown>>,
  set: vi.fn(),
  failGet: false,
}));

vi.mock("@functions/_deps", () => ({
  getDb: () => ({
    collection: (name: string) => {
      if (name !== "users") throw new Error(`unexpected collection ${name}`);
      return {
        doc: (uid: string) => ({
          get: async () => {
            if (mocks.failGet) throw new Error("firestore down");
            return { exists: uid in mocks.users, data: () => mocks.users[uid] };
          },
          set: (...args: unknown[]) => mocks.set(uid, ...args),
        }),
      };
    },
  }),
}));

const { executeEmailUnsubscribe, unsubscribeFromMarketing } = await import("@functions/email/unsubscribe.logic");
const { signUid } = await import("@functions/email/_unsubscribe");

const SECRET = "segreto-di-prova";

function fakeRes() {
  const res = {
    statusCode: 0,
    body: "",
    headers: {} as Record<string, string>,
    set(name: string, value: string) { res.headers[name] = value; return res; },
    status(code: number) { res.statusCode = code; return res; },
    type() { return res; },
    send(body: string) { res.body = body; return res; },
  };
  return res;
}

async function call(method: string, query: Record<string, unknown>) {
  const res = fakeRes();
  await executeEmailUnsubscribe({ method, query } as never, res as never);
  return res;
}

describe("email/unsubscribe.logic", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.users = { "uid-1": { consents: { comms: true, marketing: true } } };
    mocks.failGet = false;
    vi.stubEnv("EMAIL_LINK_SECRET", SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("con GET mostra la conferma senza disiscrivere (i link vengono aperti anche dai filtri)", async () => {
    // Arrange
    const t = signUid("uid-1", SECRET);

    // Act
    const res = await call("GET", { u: "uid-1", t });

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Conferma la disiscrizione");
    expect(res.body).toContain(`<form method="POST" action="/email/disiscrizione?u=uid-1&amp;t=${t}">`);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(res.headers["X-Robots-Tag"]).toBe("noindex");
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("con POST (pulsante o one-click del client) disattiva solo il consenso marketing", async () => {
    // Act
    const res = await call("POST", { u: ["uid-1"], t: signUid("uid-1", SECRET) });

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Disiscrizione completata");
    expect(mocks.set).toHaveBeenCalledWith(
      "uid-1",
      { consents: { marketing: false }, marketingUnsubscribedAt: expect.anything() },
      { merge: true },
    );
  });

  it("risponde allo stesso modo per un utente inesistente, senza creare documenti", async () => {
    // Act
    const res = await call("POST", { u: "sconosciuto", t: signUid("sconosciuto", SECRET) });

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Disiscrizione completata");
    expect(mocks.set).not.toHaveBeenCalled();
    await expect(unsubscribeFromMarketing("sconosciuto")).resolves.toBe(false);
  });

  it.each([
    ["firma di un altro utente", { u: "uid-1", t: signUid("uid-2", SECRET) }],
    ["firma mancante", { u: "uid-1" }],
    ["uid mancante", { t: signUid("uid-1", SECRET) }],
  ])("rifiuta i link non validi (%s)", async (_label, query) => {
    // Act
    const res = await call("POST", query);

    // Assert
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("Link non valido");
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("accetta solo GET e POST", async () => {
    // Act
    const res = await call("DELETE", {});

    // Assert
    expect(res.statusCode).toBe(405);
    expect(res.headers.Allow).toBe("GET, POST");
  });

  it("segnala l'errore senza esporre dettagli se manca il segreto o Firestore non risponde", async () => {
    // Arrange
    const t = signUid("uid-1", SECRET);
    mocks.failGet = true;

    // Act
    const failed = await call("POST", { u: "uid-1", t });
    vi.stubEnv("EMAIL_LINK_SECRET", "");
    const noSecret = await call("GET", { u: "uid-1", t });

    // Assert
    expect(failed.statusCode).toBe(500);
    expect(noSecret.statusCode).toBe(500);
    expect(failed.body).toContain("contatti@jurio.it");
    expect(console.error).toHaveBeenCalledWith("EMAIL_UNSUBSCRIBE_FAILED", { errorType: "Error" });
    expect(console.error).toHaveBeenCalledWith("EMAIL_UNSUBSCRIBE_SECRET_MISSING", { errorType: "Error" });
  });
});
