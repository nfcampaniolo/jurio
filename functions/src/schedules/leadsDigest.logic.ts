import { Timestamp } from "firebase-admin/firestore";
import { getDb } from "../_deps";
import { logSafeWarning } from "../_logging";
import { usageDayKey } from "../_serviceUsage";
import { dispatchMailAndNotification, getAuthEmailAndName, INTERNAL_TEAM_EMAIL } from "../email/_helper";
import {
  digestLeadCount,
  generateLeadsDigestEmail,
  leadsDigestSubject,
  type DigestLead,
  type LeadsDigestData,
} from "../email/internal/html";
import { mcpClientLabel } from "../email/onboarding/html";
import { daysUntil, formatRomeDate } from "../email/plans/time";
import { isPaidPlan, PAID_PROVIDERS, planLabel } from "../subscriptions/_catalog";
import { countMcpCalls30d, countMcpTokens, DAY_MS, toMillisOrNull } from "./_lifecycle";

/**
 * Riepilogo giornaliero interno dei contatti caldi, inviato al team solo se c'è qualcuno da segnalare:
 *  1. senza piano ma con richieste MCP rifiutate nelle ultime 24 ore (register.mcpDeniedLastAt)
 *  2. prove in scadenza entro 2 giorni
 *  3. prove attive con Jurio collegato a un assistente AI
 *  4. clienti paganti in scadenza entro 3 giorni
 * Un solo invio al giorno: il claim è il documento internal_digests/leads_<giorno>.
 *
 * Base giuridica: legittimo interesse (informativa privacy, "Seguito commerciale"). Chi si oppone non compare:
 * users.leadsDigestOptOut === true (impostato dal team su richiesta, il client non può scriverlo) oppure
 * users.marketingUnsubscribedAt (ha usato il link di disiscrizione delle email promozionali).
 */

const TRIAL_PLAN = "prova";
const ENDING_WITHIN_MS = 2 * DAY_MS;
const PAID_EXPIRING_WITHIN_MS = 3 * DAY_MS;
const DENIED_WITHIN_MS = DAY_MS;

type RegisterDoc = { id: string; data: FirebaseFirestore.DocumentData };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Attività sulla piattaforma web (contatori usage/{uid}/days) da una certa data. */
async function countWebActivity(uid: string, sinceMs: number): Promise<number> {
  try {
    const snap = await getDb().collection("usage").doc(uid).collection("days")
      .where("updatedAt", ">=", Timestamp.fromMillis(sinceMs))
      .get();
    let total = 0;
    snap.forEach((doc) => {
      const count = doc.data()?.count;
      if (typeof count === "number" && count > 0) total += count;
    });
    return total;
  } catch (error) {
    logSafeWarning("LEADS_DIGEST_WEB_USAGE_READ_FAILED", error);
    return 0;
  }
}

/** true se l'utente si è opposto al seguito commerciale; in caso di errore di lettura lo esclude per prudenza. */
export async function objectsToLeadsDigest(uid: string): Promise<boolean> {
  try {
    const data = (await getDb().collection("users").doc(uid).get()).data();
    return data?.leadsDigestOptOut === true || data?.marketingUnsubscribedAt != null;
  } catch (error) {
    logSafeWarning("LEADS_DIGEST_OPT_OUT_READ_FAILED", error);
    return true;
  }
}

async function withContact(uid: string, build: () => Omit<DigestLead, "email" | "name">): Promise<DigestLead | null> {
  if (await objectsToLeadsDigest(uid)) return null;
  const user = await getAuthEmailAndName(uid, "LEADS_DIGEST");
  if (!user) return null;
  return { email: user.email, name: user.name, ...build() };
}

const compact = <T>(items: Array<T | null>): T[] => items.filter((item): item is T => item !== null);

async function trialLead(doc: RegisterDoc, nowMs: number, connected: boolean): Promise<{ lead: DigestLead | null; activity: number }> {
  const startMs = toMillisOrNull(doc.data.start) ?? nowMs - 7 * DAY_MS;
  const expireMs = toMillisOrNull(doc.data.expire) ?? nowMs;
  const [mcpCalls, webActivity] = await Promise.all([
    connected ? countMcpCalls30d(doc.id, nowMs) : Promise.resolve(0),
    countWebActivity(doc.id, startMs),
  ]);
  const client = typeof doc.data.mcpFirstClient === "string" ? mcpClientLabel(doc.data.mcpFirstClient) : null;
  const daysLeft = daysUntil(expireMs, nowMs);

  const lead = await withContact(doc.id, () => ({
    status: "Prova",
    details: [
      connected
        ? `Collegato${client && client !== "il tuo assistente AI" ? ` a ${client}` : ""}: ${plural(mcpCalls, "richiesta MCP", "richieste MCP")}`
        : "MCP non collegato",
      `${plural(webActivity, "attività", "attività")} sulla piattaforma`,
      `Prova fino al ${formatRomeDate(expireMs)} (${daysLeft <= 1 ? "ultimo giorno" : `tra ${daysLeft} giorni`})`,
    ],
  }));
  return { lead, activity: mcpCalls + webActivity };
}

export async function buildLeadsDigest(now: Date = new Date()): Promise<LeadsDigestData> {
  const db = getDb();
  const nowMs = now.getTime();

  const [deniedSnap, trialSnap, paidSnap] = await Promise.all([
    db.collection("register").where("mcpDeniedLastAt", ">=", Timestamp.fromMillis(nowMs - DENIED_WITHIN_MS)).get(),
    db.collection("register").where("planId", "==", TRIAL_PLAN).get(),
    db.collection("register")
      .where("expire", ">=", Timestamp.fromMillis(nowMs))
      .where("expire", "<=", Timestamp.fromMillis(nowMs + PAID_EXPIRING_WITHIN_MS))
      .get(),
  ]);
  const docs = (snap: FirebaseFirestore.QuerySnapshot): RegisterDoc[] => snap.docs.map((d) => ({ id: d.id, data: d.data() }));

  // 1. Senza piano che provano ancora a usare MCP (chi nel frattempo ha comprato non compare)
  const deniedNoPlan = compact(await Promise.all(docs(deniedSnap)
    .filter((d) => d.data.planId === "nessuno" || !d.data.planId)
    .map((d) => withContact(d.id, () => {
      const previous = isPaidPlan(d.data.downgradedFromPlan) ? planLabel(d.data.downgradedFromPlan) : d.data.downgradedFromPlan === TRIAL_PLAN ? "prova" : null;
      const expireMs = toMillisOrNull(d.data.expire);
      const lastMs = toMillisOrNull(d.data.mcpDeniedLastAt);
      return {
        status: previous ? `Senza piano (era ${previous})` : "Senza piano",
        details: [
          ...(lastMs ? [`Ultima richiesta rifiutata il ${formatRomeDate(lastMs)}`] : []),
          ...(typeof d.data.mcpDeniedCount === "number" ? [`${plural(d.data.mcpDeniedCount, "richiesta rifiutata", "richieste rifiutate")} in totale`] : []),
          ...(expireMs ? [`Scaduto il ${formatRomeDate(expireMs)}`] : []),
        ],
      };
    }))));

  // 2-3. Prove attive: in scadenza (tutte, per attività) e collegate a MCP
  const activeTrials = docs(trialSnap).filter((d) => (toMillisOrNull(d.data.expire) ?? 0) > nowMs);
  const trialsEnding: Array<{ lead: DigestLead; activity: number }> = [];
  const trialsConnected: Array<{ lead: DigestLead; activity: number }> = [];
  let trialsNotConnected = 0;
  for (const trial of activeTrials) {
    const connected = Boolean(trial.data.mcpConnectedAt) || (await countMcpTokens(trial.id, 1)) > 0;
    const ending = (toMillisOrNull(trial.data.expire) ?? 0) - nowMs <= ENDING_WITHIN_MS;
    if (!ending && !connected) {
      trialsNotConnected++;
      continue;
    }
    const { lead, activity } = await trialLead(trial, nowMs, connected);
    if (lead) (ending ? trialsEnding : trialsConnected).push({ lead, activity });
  }
  const byActivity = (items: Array<{ lead: DigestLead; activity: number }>) =>
    items.sort((a, b) => b.activity - a.activity).map((item) => item.lead);

  // 4. Clienti paganti in scadenza (i membri di un team rinnova il titolare)
  const paidExpiring = compact(await Promise.all(docs(paidSnap)
    .filter((d) => isPaidPlan(d.data.planId) && PAID_PROVIDERS.has(d.data.provider))
    .map(async (d) => {
      const expireMs = toMillisOrNull(d.data.expire) ?? nowMs;
      const mcpCalls = await countMcpCalls30d(d.id, nowMs);
      return withContact(d.id, () => ({
        status: planLabel(d.data.planId),
        details: [
          `Scade il ${formatRomeDate(expireMs)}`,
          `${plural(mcpCalls, "richiesta MCP", "richieste MCP")} negli ultimi 30 giorni`,
        ],
      }));
    })));

  return {
    dateLabel: formatRomeDate(nowMs),
    deniedNoPlan,
    trialsEnding: byActivity(trialsEnding),
    trialsConnected: byActivity(trialsConnected),
    paidExpiring,
    trialsNotConnected,
  };
}

export interface LeadsDigestRunSummary {
  sent: boolean;
  reason?: "already_sent" | "no_leads";
  leads: number;
}

export async function sendLeadsDigest(now: Date = new Date()): Promise<LeadsDigestRunSummary> {
  const db = getDb();
  const digest = await buildLeadsDigest(now);
  const leads = digestLeadCount(digest);
  if (leads === 0) return { sent: false, reason: "no_leads", leads };

  // Claim del giorno: create() fallisce se il riepilogo di oggi è già partito
  const claimRef = db.collection("internal_digests").doc(`leads_${usageDayKey(now)}`);
  try {
    await claimRef.create({ createdAt: Timestamp.fromDate(now), leads });
  } catch {
    return { sent: false, reason: "already_sent", leads };
  }

  try {
    await dispatchMailAndNotification({
      to: INTERNAL_TEAM_EMAIL,
      subject: leadsDigestSubject(digest),
      html: generateLeadsDigestEmail(digest),
    });
  } catch (error) {
    await claimRef.delete().catch(() => undefined);
    throw error;
  }
  return { sent: true, leads };
}
