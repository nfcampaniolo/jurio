import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const mocks = vi.hoisted(() => ({ verifyIdToken: vi.fn() }));
// La libreria va simulata nella copia che usa functions (functions/node_modules), non in quella della radice.
const sourceRequire = createRequire(resolve(process.cwd(), "functions/src/schedules/_taskAuth.ts"));
vi.doMock(sourceRequire.resolve("google-auth-library"), () => ({
  OAuth2Client: vi.fn(function OAuth2Client() {
    return { verifyIdToken: mocks.verifyIdToken };
  }),
}));

const { requireCloudTasksOidc, TaskAuthError } = await import("@functions/schedules/_taskAuth");

const expected = {
  audience: "https://europe-west1-jurio-it.cloudfunctions.net/tasksDowngrade",
  serviceAccountEmail: "tasks@jurio-it.iam.gserviceaccount.com",
};
const request = (authorization?: string) => ({ headers: authorization ? { authorization } : {} }) as never;
const ticket = (payload: Record<string, unknown>) => ({ getPayload: () => payload });

describe("requireCloudTasksOidc", () => {
  beforeEach(() => vi.clearAllMocks());

  it("accepts a Google-signed token for this URL and the task service account", async () => {
    mocks.verifyIdToken.mockResolvedValue(ticket({ email: expected.serviceAccountEmail, email_verified: true }));

    await expect(requireCloudTasksOidc(request("Bearer good-token"), expected)).resolves.toBeUndefined();
    expect(mocks.verifyIdToken).toHaveBeenCalledWith({ idToken: "good-token", audience: expected.audience });
  });

  it("rejects a missing or non-Bearer Authorization header without verifying", async () => {
    await expect(requireCloudTasksOidc(request(), expected)).rejects.toMatchObject({ reason: "missing_token" });
    await expect(requireCloudTasksOidc(request("Basic abc"), expected)).rejects.toBeInstanceOf(TaskAuthError);
    expect(mocks.verifyIdToken).not.toHaveBeenCalled();
  });

  it("rejects tokens Google does not validate (signature, expiry or audience)", async () => {
    mocks.verifyIdToken.mockRejectedValue(new Error("Wrong recipient, payload audience != requiredAudience"));
    await expect(requireCloudTasksOidc(request("Bearer other-audience"), expected)).rejects.toMatchObject({ reason: "invalid_token" });
  });

  it.each([
    ["another service account", { email: "attacker@evil.iam.gserviceaccount.com", email_verified: true }],
    ["an unverified email", { email: expected.serviceAccountEmail, email_verified: false }],
    ["no email claim", {}],
  ])("rejects a valid token issued to %s", async (_case, payload) => {
    mocks.verifyIdToken.mockResolvedValue(ticket(payload));
    await expect(requireCloudTasksOidc(request("Bearer t"), expected)).rejects.toMatchObject({ reason: "wrong_service_account" });
  });
});
