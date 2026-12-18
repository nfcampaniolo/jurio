import type { Request } from "express";
import { OAuth2Client } from "google-auth-library";

const oidcClient = new OAuth2Client();

export class TaskAuthError extends Error {
  constructor(readonly reason: "missing_token" | "invalid_token" | "wrong_service_account") {
    super(reason);
    this.name = "TaskAuthError";
  }
}

/**
 * Verifica il token OIDC che Cloud Tasks allega alla richiesta: firmato da Google, emesso per questo URL
 * (audience) e per il service account che crea le task. Le funzioni sono pubbliche (invoker "public"),
 * quindi senza questo controllo chiunque potrebbe chiamare l'endpoint.
 */
export async function requireCloudTasksOidc(
  req: Request,
  expected: { audience: string; serviceAccountEmail: string }
): Promise<void> {
  const header = req.headers.authorization;
  const token = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new TaskAuthError("missing_token");

  let payload: { email?: string; email_verified?: boolean } | undefined;
  try {
    const ticket = await oidcClient.verifyIdToken({ idToken: token, audience: expected.audience });
    payload = ticket.getPayload();
  } catch {
    throw new TaskAuthError("invalid_token");
  }

  if (payload?.email !== expected.serviceAccountEmail || payload?.email_verified !== true) {
    throw new TaskAuthError("wrong_service_account");
  }
}
