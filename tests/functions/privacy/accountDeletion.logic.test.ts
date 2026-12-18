import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const queried: Array<{ collection: string; field: string; value: unknown }> = [];
  const recursiveDeleted: string[] = [];
  const deleted: string[] = [];
  const state = {
    teams: { member: false, owner: false },
    docsByCollection: {} as Record<string, string[]>,
    coupons: ["BENVENUTO"],
    register: { start: { toMillis: () => 1_700_000_000_000 } } as Record<string, unknown> | null,
  };
  const ref = (path: string): Record<string, unknown> => ({
    path,
    delete: vi.fn(async () => { deleted.push(path); }),
    get: async () => (path === "register/uid-1" && state.register
      ? { exists: true, data: () => state.register }
      : { exists: false, data: () => undefined }),
    collection: (name: string) => ({ doc: (id: string) => ref(`${path}/${name}/${id}`) }),
  });
  const collection = (name: string) => ({
    doc: (id: string) => ref(`${name}/${id}`),
    listDocuments: async () => state.coupons.map((code) => ref(`${name}/${code}`)),
    where: (field: string, op: string, value: unknown) => {
      queried.push({ collection: name, field, value });
      const query = {
        limit: () => query,
        get: async () => {
          if (name === "teams") {
            const hit = field === "member_ids" ? state.teams.member : state.teams.owner;
            return { empty: !hit, docs: hit ? [{ id: "team-1" }] : [] };
          }
          const ids = state.docsByCollection[name] ?? [];
          return { size: ids.length, docs: ids.map((id) => ({ id, ref: ref(`${name}/${id}`) })) };
        },
      };
      return query;
    },
  });
  return {
    queried, recursiveDeleted, deleted, state,
    db: { collection, recursiveDelete: vi.fn(async (r: { path: string }) => { recursiveDeleted.push(r.path); }) },
    verifyIdToken: vi.fn(),
    deleteUser: vi.fn(),
    deleteFiles: vi.fn(),
    removeFromReports: vi.fn(async () => 2),
    recordTrialClaim: vi.fn(async () => true),
  };
});

vi.mock("@functions/_deps", () => ({
  getDb: () => mocks.db,
  getAdminAuth: () => ({ verifyIdToken: mocks.verifyIdToken, deleteUser: mocks.deleteUser }),
  getAdminStorage: () => ({ bucket: () => ({ deleteFiles: mocks.deleteFiles }) }),
}));
vi.mock("@functions/_utils", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  withSecureApiEndpoint: async (_req: unknown, _res: unknown, handler: (uid: string) => Promise<void>) => handler("uid-1"),
}));
vi.mock("@functions/privacy/reportPrivacy", () => ({ removeUserFromActivityReports: mocks.removeFromReports }));
vi.mock("@functions/privacy/trialClaims", () => ({ recordTrialClaimOnDeletion: mocks.recordTrialClaim }));

import { executeDeleteAccount, PER_USER_DOCUMENTS } from "@functions/privacy/accountDeletion.logic";
import { UnauthorizedError } from "@functions/_utils";

const nowSeconds = () => Math.floor(Date.now() / 1000);
const request = () => ({ headers: { authorization: "Bearer token-1" } });
const response = () => {
  const res = { status: vi.fn(), json: vi.fn() };
  res.status.mockReturnValue(res);
  return res;
};

describe("executeDeleteAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queried.length = 0;
    mocks.recursiveDeleted.length = 0;
    mocks.deleted.length = 0;
    mocks.state.teams = { member: false, owner: false };
    mocks.state.register = { start: { toMillis: () => 1_700_000_000_000 } };
    mocks.state.docsByCollection = {
      chats: ["c1"], fascicoli: ["f1"], documents: ["d1"], deep_analysis_sessions: ["s1"], oauth_tokens: ["t1"], mail: ["mail1"],
    };
    mocks.verifyIdToken.mockResolvedValue({ uid: "uid-1", email: "ada@example.it", auth_time: nowSeconds() - 60 });
    mocks.deleteUser.mockResolvedValue(undefined);
    mocks.deleteFiles.mockResolvedValue(undefined);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  it("cancella dati, file, report e infine l'utente in Authentication", async () => {
    const res = response();
    await executeDeleteAccount(request() as never, res as never);

    expect(mocks.verifyIdToken).toHaveBeenCalledWith("token-1", true);
    expect(mocks.recursiveDeleted).toEqual(expect.arrayContaining([
      "chats/c1", "fascicoli/f1", "documents/d1", "deep_analysis_sessions/s1", "oauth_tokens/t1",
      ...PER_USER_DOCUMENTS.map((name) => `${name}/uid-1`),
    ]));
    expect(mocks.queried).toEqual(expect.arrayContaining([
      { collection: "word_login_sessions", field: "uid", value: "uid-1" },
      { collection: "mail", field: "to", value: "ada@example.it" },
    ]));
    // I pagamenti restano: prova da conservare 10 anni.
    expect(mocks.queried.some((q) => q.collection === "stripeSessions")).toBe(false);
    expect(mocks.deleted).toEqual(expect.arrayContaining(["discount/BENVENUTO/userby/uid-1", "mail/mail1"]));
    expect(mocks.deleteFiles).toHaveBeenCalledWith({ prefix: "users/uid-1/" });
    expect(mocks.removeFromReports).toHaveBeenCalledWith("uid-1");
    expect(mocks.deleteUser).toHaveBeenCalledWith("uid-1");
    expect(mocks.deleteUser.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.deleteFiles.mock.invocationCallOrder[0]);
    expect(res.status).toHaveBeenCalledWith(200);
    // Il log non contiene identificativi.
    expect(JSON.stringify((console.log as unknown as { mock: { calls: unknown[] } }).mock.calls)).not.toContain("uid-1");
  });

  it("registra la prova gratuita già usata prima di cancellare register", async () => {
    await executeDeleteAccount(request() as never, response() as never);

    expect(mocks.recordTrialClaim).toHaveBeenCalledWith("ada@example.it", 1_700_000_000_000);
    expect(mocks.recordTrialClaim.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.db.recursiveDelete.mock.invocationCallOrder[0]);
  });

  it("senza register (registrazione mai completata) non registra nessuna prova", async () => {
    mocks.state.register = null;
    const res = response();

    await executeDeleteAccount(request() as never, res as never);

    expect(mocks.recordTrialClaim).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("rifiuta un login più vecchio di 5 minuti senza cancellare nulla", async () => {
    mocks.verifyIdToken.mockResolvedValue({ uid: "uid-1", auth_time: nowSeconds() - 10 * 60 });
    const res = response();

    await executeDeleteAccount(request() as never, res as never);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Forbidden", code: "requires-recent-login" });
    expect(mocks.db.recursiveDelete).not.toHaveBeenCalled();
    expect(mocks.recordTrialClaim).not.toHaveBeenCalled();
    expect(mocks.deleteUser).not.toHaveBeenCalled();
  });

  it("rifiuta chi fa ancora parte di un team", async () => {
    mocks.state.teams.owner = true;
    const res = response();

    await executeDeleteAccount(request() as never, res as never);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ error: "Conflict", code: "team-membership" });
    expect(mocks.db.recursiveDelete).not.toHaveBeenCalled();
  });

  it("un token revocato è un 401, non un errore del server", async () => {
    mocks.verifyIdToken.mockRejectedValue(Object.assign(new Error("revoked"), { code: "auth/id-token-revoked" }));

    // withSecureApiEndpoint (qui simulato) passa l'errore a handleApiError, che per UnauthorizedError risponde 401.
    await expect(executeDeleteAccount(request() as never, response() as never)).rejects.toBeInstanceOf(UnauthorizedError);
    expect(mocks.db.recursiveDelete).not.toHaveBeenCalled();
  });

  it("completa anche se l'utente in Authentication non esiste più (nuovo tentativo)", async () => {
    mocks.deleteUser.mockRejectedValue(Object.assign(new Error("missing"), { code: "auth/user-not-found" }));
    const res = response();

    await executeDeleteAccount(request() as never, res as never);

    expect(res.status).toHaveBeenCalledWith(200);
  });
});
