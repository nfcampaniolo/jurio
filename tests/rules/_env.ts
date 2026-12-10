import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";

/**
 * Ambiente condiviso dai test delle regole. Gira solo dentro `npm run test:rules`,
 * che avvia gli emulatori Firestore e Storage con un progetto "demo-" (nessun accesso a dev o prod).
 */
export const RULES_PROJECT_ID = "demo-jurio";

export async function createRulesEnv(): Promise<RulesTestEnvironment> {
  const root = process.cwd();
  return initializeTestEnvironment({
    projectId: RULES_PROJECT_ID,
    firestore: { rules: readFileSync(resolve(root, "firestore.rules"), "utf8") },
    storage: { rules: readFileSync(resolve(root, "storage.rules"), "utf8") },
  });
}

/** Scrive documenti Firestore ignorando le regole (preparazione dei dati di test). */
export async function seedFirestore(
  env: RulesTestEnvironment,
  docs: Record<string, Record<string, unknown>>,
): Promise<void> {
  await env.withSecurityRulesDisabled(async (ctx: RulesTestContext) => {
    const db = ctx.firestore();
    await Promise.all(Object.entries(docs).map(([path, data]) => db.doc(path).set(data)));
  });
}

/** Utente autenticato con email verificata. */
export function as(env: RulesTestEnvironment, uid: string): RulesTestContext {
  return env.authenticatedContext(uid, { email: `${uid}@example.test`, email_verified: true });
}
