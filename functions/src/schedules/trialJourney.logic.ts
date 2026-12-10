import { FieldValue } from "firebase-admin/firestore";
import { getDb } from "../_deps";
import { logSafeError } from "../_logging";
import type { TrialJourneyStep } from "../email/_interfaces";
import {
  enqueueMcpConnectedEmail,
  enqueueTrialConnectEmail,
  enqueueTrialEndingEmail,
} from "../email/onboarding/logic";
import {
  countMcpCalls30d,
  countMcpTokens,
  DAY_MS,
  isCommsOptOut,
  LIFECYCLE_COOLDOWN_MS,
  toMillisOrNull,
} from "./_lifecycle";

/**
 * Percorso di prova centrato su MCP (il benvenuto parte alla registrazione, la fine prova dal task di downgrade):
 *  - trial_connect: da 18 ore a 4 giorni dopo l'inizio, solo se Jurio non è collegato a un assistente AI
 *  - trial_ending:  negli ultimi 2,5 giorni di prova
 *  - mcp_connected: in tempo reale, al primo collegamento OAuth (recordFirstMcpConnection)
 *
 * Regole: solo register con planId "prova" (chi compra esce dal percorso), una sola volta per step,
 * niente invii a chi ha disattivato le comunicazioni, al massimo un'email programmata ogni 20 ore.
 * Stato in register/{uid}: lifecycleEmails.<step>, lastLifecycleEmailAt, mcpConnectedAt.
 */

const TRIAL_PLAN = "prova";
const CONNECT_AFTER_MS = 18 * 60 * 60 * 1000;
const CONNECT_UNTIL_MS = 4 * DAY_MS;
const ENDING_WITHIN_MS = 2.5 * DAY_MS;

export interface TrialCandidate {
  startMs: number;
  expireMs: number;
  lifecycleEmails?: Record<string, unknown>;
  lastLifecycleEmailMs: number | null;
  /** true se sappiamo già che Jurio è collegato (register.mcpConnectedAt). */
  mcpConnected: boolean;
}

/** Quale email del percorso spetta oggi (null = nessuna). Funzione pura. */
export function pickTrialStep(c: TrialCandidate, nowMs: number): TrialJourneyStep | null {
  const msLeft = c.expireMs - nowMs;
  if (msLeft <= 0) return null;
  if (c.lastLifecycleEmailMs !== null && nowMs - c.lastLifecycleEmailMs < LIFECYCLE_COOLDOWN_MS) return null;

  const sent = c.lifecycleEmails ?? {};
  if (msLeft <= ENDING_WITHIN_MS) return sent.trial_ending ? null : "trial_ending";

  const elapsed = nowMs - c.startMs;
  if (!c.mcpConnected && !sent.trial_connect && elapsed >= CONNECT_AFTER_MS && elapsed <= CONNECT_UNTIL_MS) {
    return "trial_connect";
  }
  return null;
}

export interface TrialJourneyRunSummary {
  trials: number;
  sent: Record<TrialJourneyStep, number>;
  skippedConnected: number;
  skippedOptOut: number;
  failed: number;
}

/** Segna che l'utente ha già collegato Jurio (per chi si è collegato prima di questo tracciamento). */
async function markConnected(ref: FirebaseFirestore.DocumentReference): Promise<void> {
  await ref.set({ mcpConnectedAt: FieldValue.serverTimestamp() }, { merge: true });
}

export async function sendTrialJourneyEmails(now: Date = new Date()): Promise<TrialJourneyRunSummary> {
  const db = getDb();
  const nowMs = now.getTime();
  const summary: TrialJourneyRunSummary = {
    trials: 0,
    sent: { trial_connect: 0, trial_ending: 0 },
    skippedConnected: 0,
    skippedOptOut: 0,
    failed: 0,
  };

  const snap = await db.collection("register").where("planId", "==", TRIAL_PLAN).get();

  for (const doc of snap.docs) {
    const data = doc.data();
    const startMs = toMillisOrNull(data.start);
    const expireMs = toMillisOrNull(data.expire);
    if (startMs === null || expireMs === null) continue;
    summary.trials++;

    const step = pickTrialStep({
      startMs,
      expireMs,
      lifecycleEmails: data.lifecycleEmails,
      lastLifecycleEmailMs: toMillisOrNull(data.lastLifecycleEmailAt),
      mcpConnected: Boolean(data.mcpConnectedAt),
    }, nowMs);
    if (!step) continue;

    const uid = doc.id;
    try {
      // Collegamento avvenuto prima che lo registrassimo su register: lo si ricava dai token OAuth
      const tokens = await countMcpTokens(uid, 1);
      const mcpConnected = Boolean(data.mcpConnectedAt) || tokens > 0;
      if (tokens > 0 && !data.mcpConnectedAt) await markConnected(doc.ref);
      if (step === "trial_connect" && mcpConnected) {
        summary.skippedConnected++;
        continue;
      }

      const userSnap = await db.collection("users").doc(uid).get();
      if (isCommsOptOut(userSnap.data())) {
        summary.skippedOptOut++;
        continue;
      }

      const claimed = await db.runTransaction(async (tx) => {
        const fresh = (await tx.get(doc.ref)).data() ?? {};
        if (fresh.planId !== TRIAL_PLAN || fresh.lifecycleEmails?.[step]) return false;
        tx.set(doc.ref, {
          lifecycleEmails: { [step]: FieldValue.serverTimestamp() },
          lastLifecycleEmailAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        return true;
      });
      if (!claimed) continue;

      try {
        const sent = step === "trial_connect"
          ? await enqueueTrialConnectEmail({ uid })
          : await enqueueTrialEndingEmail({
            uid,
            expireMs,
            mcpCalls: mcpConnected ? await countMcpCalls30d(uid, nowMs) : 0,
            mcpConnected,
          }, nowMs);
        if (sent) summary.sent[step]++;
      } catch (error) {
        // Libera il claim: l'email verrà ritentata al prossimo giro
        await doc.ref.update({ [`lifecycleEmails.${step}`]: FieldValue.delete() }).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      summary.failed++;
      logSafeError("TRIAL_JOURNEY_EMAIL_FAILED", error);
    }
  }

  return summary;
}

export type FirstConnectionOutcome = "sent" | "not_first" | "already_recorded" | "opted_out" | "no_register" | "no_email" | "error";

/**
 * Da chiamare dopo l'emissione di un token OAuth MCP. Al primo collegamento in assoluto dell'utente
 * registra mcpConnectedAt e invia l'email "Jurio è collegato". Non lancia mai: il login OAuth non
 * deve fallire per un'email.
 */
export async function recordFirstMcpConnection(uid: string, client: string): Promise<FirstConnectionOutcome> {
  try {
    const db = getDb();
    const registerRef = db.collection("register").doc(uid);

    // Più di un token: l'utente si era già collegato prima (anche prima di questo tracciamento)
    const firstEver = (await countMcpTokens(uid, 2)) <= 1;

    const userSnap = firstEver ? await db.collection("users").doc(uid).get() : null;
    const optedOut = isCommsOptOut(userSnap?.data());
    const sendEmail = firstEver && !optedOut;

    const claim = await db.runTransaction(async (tx) => {
      const snap = await tx.get(registerRef);
      if (!snap.exists) return { outcome: "no_register" as const };
      const data = snap.data() ?? {};
      if (data.mcpConnectedAt) return { outcome: "already_recorded" as const };
      tx.set(registerRef, {
        mcpConnectedAt: FieldValue.serverTimestamp(),
        mcpFirstClient: client,
        ...(sendEmail ? {
          lifecycleEmails: { mcp_connected: FieldValue.serverTimestamp() },
          lastLifecycleEmailAt: FieldValue.serverTimestamp(),
        } : {}),
      }, { merge: true });
      return {
        outcome: "claimed" as const,
        trialExpireMs: data.planId === TRIAL_PLAN ? toMillisOrNull(data.expire) : null,
      };
    });

    if (claim.outcome !== "claimed") return claim.outcome;
    if (!firstEver) return "not_first";
    if (optedOut) return "opted_out";

    const sent = await enqueueMcpConnectedEmail({ uid, client, trialExpireMs: claim.trialExpireMs });
    return sent ? "sent" : "no_email";
  } catch (error) {
    logSafeError("MCP_FIRST_CONNECTION_FAILED", error);
    return "error";
  }
}
