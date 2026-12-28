import { Request, Response } from "express";
import { FieldValue, Timestamp, getFirestore } from "firebase-admin/firestore";
import { getDb, getAdmin, sanitize, getAdminAuth, getAdminStorage } from "../_deps";
import { calculateReportData, WORD_AI_MINUTES } from "../email/_helper";
import { addMcpUsage, EMPTY_MCP_USAGE, mcpUsageOfDay, type McpUsageSummary } from "../mpc/usageReport";
import { enqueueMonthlyUsageEmail, enqueueDowngradeEmail } from "../email/plans/logic";
import { SEZIONI_CASSAZIONE_CIVILE, SEZIONI_CASSAZIONE_PENALE } from "../_constants";
import { logSafeError, logSafeWarning } from "../_logging";
import { requireCloudTasksOidc } from "./_taskAuth";
import { downgradeTaskTarget } from "./schedule.logic";

export type DowngradeTxResult = {
  skipped: "user_not_found" | "register_not_found" | "no_current_expire" | "outdated_task" | null;
  alreadyDowngraded: boolean;
  alreadyEmailed: boolean;
  shouldSendEmail: boolean;
};

const db = getDb();

export async function computeAndSaveWeeklyStats() {
  const db = getFirestore();
  const coll = db.collection("sentences");

  // 1. Conteggi Base (eseguiti in parallelo)
  const [
    totalSnap,
    sentenzaSnap,
    ordinanzaSnap,
    decretoSnap,
    consiglioStatoSnap,
    cassazioneSnap,
    costituzionaleSnap,
    penaleSnap,
    civileSnap,
  ] = await Promise.all([
    coll.count().get(),
    coll.where("tipo_documento", "==", "sentenza").count().get(),
    coll.where("tipo_documento", "==", "ordinanza").count().get(),
    coll.where("tipo_documento", "==", "decreto").count().get(),
    coll.where("organo_giudicante", "==", "CONSIGLIO DI STATO").count().get(),
    coll.where("organo_giudicante", "==", "CORTE DI CASSAZIONE").count().get(),
    coll.where("organo_giudicante", "==", "CORTE COSTITUZIONALE").count().get(),
    coll.where("materia", "==", "Penale").count().get(),
    coll.where("materia", "==", "Civile").count().get(),
  ]);

  // 2. Prepariamo le Promise per le Sezioni Civili (restituendo coppia chiave-valore)
  const sezioniCiviliPromises = SEZIONI_CASSAZIONE_CIVILE.map(async (sezione) => {
    const snap = await coll.where("sezione", "==", sezione).count().get();
    return { sezione, count: snap.data().count };
  });

  // 3. Prepariamo le Promise per le Sezioni Penali
  const sezioniPenaliPromises = SEZIONI_CASSAZIONE_PENALE.map(async (sezione) => {
    const snap = await coll.where("sezione", "==", sezione).count().get();
    return { sezione, count: snap.data().count };
  });

  // 4. Prepariamo le Promise per gli Anni (Ultimi 11 anni, coerente con l'array)
  const currentYear = new Date().getFullYear();
  const yearsToCount = [
    currentYear, currentYear - 1, currentYear - 2, currentYear - 3, 
    currentYear - 4, currentYear - 5, currentYear - 6, currentYear - 7, 
    currentYear - 8, currentYear - 9, currentYear - 10
  ];

  const yearPromises = yearsToCount.map(async (year) => {
    const startOfYear = new Date(`${year}-01-01T00:00:00Z`);
    const endOfYear = new Date(`${year}-12-31T23:59:59.999Z`);
    const snap = await coll
      .where("dataSentenza", ">=", startOfYear)
      .where("dataSentenza", "<=", endOfYear)
      .count()
      .get();
    return { year: year.toString(), count: snap.data().count };
  });

  // 5. Eseguiamo tutte le Promise in parallelo preservando l'ordine posizionale
  const [sezioniCiviliResults, sezioniPenaliResults, yearResults] = await Promise.all([
    Promise.all(sezioniCiviliPromises),
    Promise.all(sezioniPenaliPromises),
    Promise.all(yearPromises),
  ]);

  // 6. Ricostruiamo gli oggetti finali rispettando rigorosamente l'ordine degli array originali
  const sezioniCiviliStats: Record<string, number> = {};
  for (const item of sezioniCiviliResults) {
    sezioniCiviliStats[item.sezione] = item.count;
  }

  const sezioniPenaliStats: Record<string, number> = {};
  for (const item of sezioniPenaliResults) {
    sezioniPenaliStats[item.sezione] = item.count;
  }

  const yearStats: Record<string, number> = {};
  for (const item of yearResults) {
    yearStats[item.year] = item.count;
  }

  // 7. Costruiamo l'oggetto finale
  const weeklyStats = {
    type: "weekly_sentences_stats",
    createdAt: new Date(),
    totale_documenti: totalSnap.data().count,
    totale_completi: totalSnap.data().count,
    per_tipo: {
      sentenza: sentenzaSnap.data().count,
      ordinanza: ordinanzaSnap.data().count,
      decreto: decretoSnap.data().count,
    },
    per_organo: {
      consiglio_di_stato: consiglioStatoSnap.data().count,
      corte_di_cassazione: cassazioneSnap.data().count,
      corte_costituzionale: costituzionaleSnap.data().count,
    },
    per_materia: {
      penale: penaleSnap.data().count,
      civile: civileSnap.data().count,
    },
    per_sezione_cassazione: {
      civili: sezioniCiviliStats,
      penali: sezioniPenaliStats,
    },
    per_anno: yearStats,
  };

  // 8. Salviamo aggiungendo un nuovo documento nella collection "metadocument"
  await db.collection("metadocument").add(weeklyStats);

  return weeklyStats;
}

export async function computeAndSaveMonthlyUsage() {
  const db = getDb();
  const admin = getAdmin();
  const auth = getAdminAuth(); // Aggiunto per recuperare l'email
  
  // 1. Calcolo del range temporale (mese precedente)
  const now = new Date();
  const firstDayOfCurrentMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const firstDayOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  
  // targetMonthStr per l'ID del documento (es. "2026_07")
  const year = firstDayOfLastMonth.getFullYear();
  const month = String(firstDayOfLastMonth.getMonth() + 1).padStart(2, '0');
  const targetMonthStr = `${year}_${month}`;

  // meseDescrittivo per l'email (es. "Luglio 2026")
  const formatter = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric' });
  const meseDescrittivoRaw = formatter.format(firstDayOfLastMonth);
  const meseDescrittivo = meseDescrittivoRaw.charAt(0).toUpperCase() + meseDescrittivoRaw.slice(1);

  // Creiamo i Timestamp
  const startTimestamp = admin.firestore.Timestamp.fromDate(firstDayOfLastMonth);
  const endTimestamp = admin.firestore.Timestamp.fromDate(firstDayOfCurrentMonth);

  console.log(`📊 Estrazione usage per il mese: ${targetMonthStr} (${meseDescrittivo})`);

  // 2. Recupero dei dati usando Collection Group
  const daysSnapshot = await db.collectionGroup('days')
    .where('updatedAt', '>=', startTimestamp)
    .where('updatedAt', '<', endTimestamp)
    .get();

  // 3. Aggregazione dei dati in memoria
  const usageByUser: Record<string, Record<string, number>> = {};
  // Canali esterni (stessa sottocollezione "days"): chiamate MCP e azioni AI dell'add-in Word per utente
  const mcpByUser: Record<string, McpUsageSummary> = {};
  const wordActionsByUser: Record<string, Record<string, number>> = {};

  daysSnapshot.forEach((doc) => {
    const path = doc.ref.path;
    if (path.startsWith('mcp_usage/') || path.startsWith('word_usage/')) {
      const channelUid = doc.ref.parent.parent?.id;
      if (!channelUid) return;
      const data = doc.data();
      if (path.startsWith('mcp_usage/')) {
        mcpByUser[channelUid] = addMcpUsage(mcpByUser[channelUid] ?? EMPTY_MCP_USAGE, mcpUsageOfDay(data));
      } else {
        const actions = data.actions && typeof data.actions === 'object' ? data.actions as Record<string, unknown> : {};
        const target = wordActionsByUser[channelUid] ??= {};
        for (const action of Object.keys(WORD_AI_MINUTES)) {
          const n = actions[action];
          if (typeof n === 'number' && n > 0) target[action] = (target[action] || 0) + n;
        }
      }
      return;
    }

    // Sicurezza: controlla che siamo effettivamente sotto usage/
    if (!path.startsWith('usage/')) return;

    const data = doc.data();
    const count = typeof data.count === 'number' ? data.count : 0;
    
    const uid = doc.ref.parent.parent?.id; 
    if (!uid) return;

    // Estrae dinamicamente tutto ciò che c'è dopo il primo '_' (es. "legal_agent")
    const firstUnderscoreIndex = doc.id.indexOf('_');
    const serviceName = firstUnderscoreIndex !== -1 
      ? doc.id.substring(firstUnderscoreIndex + 1) 
      : 'unknown_service';

    if (!usageByUser[uid]) {
      usageByUser[uid] = {};
    }
    
    usageByUser[uid][serviceName] = (usageByUser[uid][serviceName] || 0) + count;
  });

  // Chi nel mese ha usato solo l'MCP o Word non ha contatori `usage`: riceve comunque il resoconto
  for (const channelUid of [...Object.keys(mcpByUser), ...Object.keys(wordActionsByUser)]) {
    usageByUser[channelUid] ??= {};
  }

  // Array per immagazzinare i report da spedire DOPO il commit al DB
  const emailTasks: Array<{ uid: string; reportData: any }> = [];
  const globalUsageByService: Record<string, { utilizzi_totali: number; utenti_attivi: number }> = {};
  // Task 9: l'utente admin (test e manutenzione) falsa i totali; si riportano anche senza di lui e per piano.
  const usageWithoutAdmin: Record<string, { utilizzi_totali: number; utenti_attivi: number }> = {};
  const usageByPlan: Record<string, Record<string, { utilizzi_totali: number; utenti_attivi: number }>> = {};
  const addUsage = (target: Record<string, { utilizzi_totali: number; utenti_attivi: number }>, service: string, count: number) => {
    target[service] ??= { utilizzi_totali: 0, utenti_attivi: 0 };
    target[service].utilizzi_totali += count;
    target[service].utenti_attivi += 1;
  };

  // Totali per canale (senza admin): quanti usano Jurio da un assistente AI o da Word
  const channelTotals = {
    mcp: { chiamate: 0, ricerche_riuscite: 0, utenti_attivi: 0 },
    word: { azioni_ai: 0, utenti_attivi: 0 },
  };

  // 4. Salvataggio in batch in register/{uid}/usage/{YYYY_MM}
  const batches: Promise<any>[] = [];
  let currentBatch = db.batch();
  let operationCount = 0;
  let utentiProcessati = 0;

  for (const [uid, servicesRecord] of Object.entries(usageByUser)) {
    // 4.1 Verifica che l'utente esista in 'register' scartando ad es. gli IP
    const registerDoc = await db.collection('register').doc(uid).get();
    if (!registerDoc.exists) {
      continue; // Salta questo uid se non è un utente registrato
    }

    // 4.2 Aggregazione globale per servizio (solo utenti registrati), anche senza admin e per piano attuale
    const planId = String(registerDoc.data()?.planId ?? "sconosciuto");
    for (const [serviceName, serviceCountRaw] of Object.entries(servicesRecord)) {
      const serviceCount = typeof serviceCountRaw === "number" ? serviceCountRaw : 0;
      if (serviceCount <= 0) continue;

      addUsage(globalUsageByService, serviceName, serviceCount);
      if (planId !== "admin") addUsage(usageWithoutAdmin, serviceName, serviceCount);
      addUsage(usageByPlan[planId] ??= {}, serviceName, serviceCount);
    }

    // 4.3 Prepariamo i dati per il DB
    const usageDocRef = db.collection('register').doc(uid).collection('usage').doc(targetMonthStr);
    const mcpUsage = mcpByUser[uid] ?? EMPTY_MCP_USAGE;
    const payload = sanitize({
      ...servicesRecord,
      // Per la pagina Utilizzi (stesso calcolo del resoconto): ricerche MCP riuscite e quota MCP di "research"
      ...(mcpUsage.calls > 0 ? { mcp_searches: mcpUsage.searches, mcp_research_calls: mcpUsage.researchCalls } : {}),
      _updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    currentBatch.set(usageDocRef, payload, { merge: true });

    // 4.4 Prepariamo i dati per l'email sfruttando la funzione pura
    const reportData = calculateReportData(servicesRecord, meseDescrittivo, {
      mcp: mcpUsage,
      wordActions: wordActionsByUser[uid] || {},
    });
    if (planId !== "admin") {
      const mcpCalls = mcpUsage.calls;
      const wordCount = Object.values(wordActionsByUser[uid] || {}).reduce((sum, n) => sum + n, 0);
      if (mcpCalls > 0) {
        channelTotals.mcp.chiamate += mcpCalls;
        channelTotals.mcp.ricerche_riuscite += mcpUsage.searches;
        channelTotals.mcp.utenti_attivi += 1;
      }
      if (wordCount > 0) { channelTotals.word.azioni_ai += wordCount; channelTotals.word.utenti_attivi += 1; }
    }
    
    // Accodiamo l'email solo se l'utente ha usato effettivamente qualcosa
    if (reportData.totalTimeSavedMinutes > 0 || reportData.haFattoPrompting || reportData.interazioniCount > 0) {
      emailTasks.push({ uid, reportData });
    }

    operationCount++;
    utentiProcessati++;

    if (operationCount === 500) { // Firestore WriteBatch limite max è 500
      batches.push(currentBatch.commit());
      currentBatch = db.batch();
      operationCount = 0;
    }
  }

  // Commit finale per i documenti residui
  if (operationCount > 0) {
    batches.push(currentBatch.commit());
  }

  // Aspettiamo che TUTTI i dati statistici siano scritti su Firestore
  await Promise.all(batches);

  // 5. Salvataggio del report aggregato globale su Cloud Storage
  const sortedServices = (record: Record<string, { utilizzi_totali: number; utenti_attivi: number }>) => Object.entries(record)
    .sort(([, left], [, right]) => right.utilizzi_totali - left.utilizzi_totali)
    .map(([servizio, metriche]) => ({ servizio, ...metriche }));
  const totalOf = (record: Record<string, { utilizzi_totali: number }>) =>
    Object.values(record).reduce((sum, m) => sum + m.utilizzi_totali, 0);
  const serviziOrdinatiPerUtilizzo = sortedServices(globalUsageByService);

  const globalUsageReport = {
    type: "monthly_global_usage_by_service",
    mese_id: targetMonthStr,
    mese_descrittivo: meseDescrittivo,
    generato_il: new Date().toISOString(),
    guida_lettura: [
      "'servizi' somma gli utilizzi di tutti gli utenti registrati; 'senza_admin' esclude gli utenti con piano admin (test e manutenzione: il servizio 'admin' è la manutenzione); 'per_piano' divide per piano attuale dell'utente al momento del report.",
      "Gli utilizzi di legal_agent sono riconciliati con le risposte salvate nel report delle conversazioni ('riconciliazione_legal_agent').",
      "'canali_senza_admin' conta le chiamate MCP e le azioni AI dell'add-in Word degli utenti registrati (esclusi gli admin); sono già incluse nei contatori 'research', 'research_agent' e 'review_agent' di 'servizi'. 'ricerche_riuscite' sono le chiamate MCP di ricerca andate a buon fine, la base del tempo risparmiato nei resoconti.",
    ],
    utenti_registrati_processati: utentiProcessati,
    utilizzi_totali: totalOf(globalUsageByService),
    servizi: serviziOrdinatiPerUtilizzo,
    senza_admin: { utilizzi_totali: totalOf(usageWithoutAdmin), servizi: sortedServices(usageWithoutAdmin) },
    canali_senza_admin: channelTotals,
    per_piano: Object.fromEntries(Object.keys(usageByPlan).sort((a, b) => a.localeCompare(b)).map((plan) => [
      plan, { utilizzi_totali: totalOf(usageByPlan[plan]), servizi: sortedServices(usageByPlan[plan]) },
    ])),
  };

  try {
    const storage = getAdminStorage();
    const bucket = storage.bucket();
    const reportPath = `reports/usage/monthly/${targetMonthStr}.json`;
    const latestPath = "reports/usage/monthly/latest.json";

    await Promise.all([
      bucket.file(reportPath).save(JSON.stringify(globalUsageReport, null, 2), {
        contentType: "application/json",
        metadata: { cacheControl: "public, max-age=3600" },
      }),
      bucket.file(latestPath).save(JSON.stringify(globalUsageReport, null, 2), {
        contentType: "application/json",
        metadata: { cacheControl: "public, max-age=3600" },
      }),
    ]);

    console.log(`📁 Report globale utilizzi salvato su Storage: ${reportPath}`);
  } catch (error) {
    logSafeError("MONTHLY_USAGE_GLOBAL_REPORT_UPLOAD_FAILED", error);
    throw error;
  }

  console.log(`✅ DB Aggiornato. Procedo all'invio di ${emailTasks.length} email.`);

  // 6. Invio delle email (Fase 2)
  for (const task of emailTasks) {
    try {
      // Otteniamo l'email dell'utente da Firebase Auth
      const userRecord = await auth.getUser(task.uid);
      if (userRecord.email) {
        await enqueueMonthlyUsageEmail({
          email: userRecord.email,
          reportData: task.reportData
        });
      }
    } catch (error) {
      // In caso l'utente sia stato cancellato da Auth o non abbia un'email
      console.warn("Impossibile inviare l'email: utente non trovato in Auth");
    }
  }

  return { 
    utenti_processati: utentiProcessati, 
    email_accodate: emailTasks.length,
    servizi_aggregati: serviziOrdinatiPerUtilizzo.length,
  };
}

/**
 * L'email di scadenza è già partita per questa scadenza?
 * Nuovo schema: `downgradeEmailSentFor` = expireSec. Per i documenti precedenti basta `downgradeEmailSentAt`
 * successivo alla scadenza (un invio fatto dopo la scadenza riguarda per forza questa scadenza o una successiva).
 */
export function downgradeEmailCoversExpiry(user: Record<string, unknown> | undefined, expireSec: number): boolean {
  if (!user) return false;
  if (typeof user.downgradeEmailSentFor === "number") return user.downgradeEmailSentFor === expireSec;
  const sentAt = user.downgradeEmailSentAt as { toMillis?: () => number; getTime?: () => number } | undefined;
  const sentMs = typeof sentAt?.toMillis === "function"
    ? sentAt.toMillis()
    : typeof sentAt?.getTime === "function" ? sentAt.getTime() : null;
  return sentMs !== null && sentMs >= expireSec * 1000;
}

/** Margine sull'orologio: Cloud Tasks non consegna prima di scheduleTime, ma gli orologi possono differire. */
const DOWNGRADE_CLOCK_SKEW_MS = 60_000;

export async function executeTasksDowngrade(req: Request, res: Response): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).send("Method Not Allowed");
    return;
  }

  // Solo Cloud Tasks, con il service account che crea le task di downgrade.
  try {
    const target = downgradeTaskTarget();
    await requireCloudTasksOidc(req, { audience: target.url, serviceAccountEmail: target.serviceAccountEmail });
  } catch (authError) {
    logSafeWarning("TASKS_DOWNGRADE_UNAUTHORIZED", authError);
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const uid = typeof req.body?.uid === "string" ? req.body.uid.trim() : "";
    const expireSec =
      typeof req.body?.expireSec === "number" && Number.isFinite(req.body.expireSec)
        ? req.body.expireSec
        : null;

    if (!uid) {
      res.status(400).json({ error: "Missing uid" });
      return;
    }
    if (!expireSec) {
      res.status(400).json({ error: "Missing expireSec" });
      return;
    }

    const userRef = db.collection("users").doc(uid);
    const registerRef = db.collection("register").doc(uid);

    // 1. Guard anti-task-obsoleto: confronta expireSec con register.expire attuale
    const regSnap = await registerRef.get();
    if (!regSnap.exists) {
      res.status(200).json({ ok: true, skipped: "register_not_found" });
      return;
    }

    const reg = regSnap.data() as any;
    const currentExpire: Timestamp | null = reg?.expire instanceof Timestamp ? reg.expire : null;

    if (!currentExpire) {
      res.status(200).json({ ok: true, skipped: "no_current_expire" });
      return;
    }

    const currentExpireSec = Math.floor(currentExpire.toMillis() / 1000);
    // Piano in scadenza: serve a distinguere la fine della prova dalla scadenza di un piano pagato
    const previousPlanId: string | null =
      typeof reg?.planId === "string" && reg.planId !== "nessuno"
        ? reg.planId
        : typeof reg?.downgradedFromPlan === "string" ? reg.downgradedFromPlan : null;
    if (currentExpireSec !== expireSec) {
      res.status(200).json({ ok: true, skipped: "outdated_task" });
      return;
    }

    // Mai prima della scadenza: 425 fa ritentare Cloud Tasks, che riprova dopo la scadenza.
    if (currentExpire.toMillis() > Date.now() + DOWNGRADE_CLOCK_SKEW_MS) {
      res.status(425).json({ ok: false, skipped: "not_expired_yet" });
      return;
    }

    // 2. Downgrade + claim email in modo consistente in transazione
    const txOut = await db.runTransaction(async (tx): Promise<DowngradeTxResult> => {
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists) {
        return {
          skipped: "user_not_found",
          alreadyDowngraded: false,
          alreadyEmailed: false,
          shouldSendEmail: false,
        };
      }

      const user = userSnap.data() as any;
      const alreadyDowngraded = user?.status === "nessuno";
      // L'email è legata alla singola scadenza: chi ha fatto la prova e poi ha comprato
      // deve ricevere anche l'avviso di scadenza del piano pagato
      const alreadyEmailed = downgradeEmailCoversExpiry(user, expireSec);

      if (!alreadyDowngraded) {
        tx.set(userRef, { status: "nessuno", downgradedAt: FieldValue.serverTimestamp() }, { merge: true });
        tx.set(registerRef, {
          planId: "nessuno",
          downgradedAt: FieldValue.serverTimestamp(),
          ...(previousPlanId ? { downgradedFromPlan: previousPlanId } : {}),
        }, { merge: true });
      }

      let shouldSendEmail = false;
      if (!alreadyEmailed) {
        tx.set(userRef, { downgradeEmailSentAt: FieldValue.serverTimestamp(), downgradeEmailSentFor: expireSec }, { merge: true });
        shouldSendEmail = true;
      }

      return {
        skipped: null,
        alreadyDowngraded,
        alreadyEmailed,
        shouldSendEmail,
      };
    });

    // Account cancellato (users rimosso, register rimasto): 200 perché Cloud Tasks non ritenti
    // fino a 100 volte una task che non potrà mai riuscire.
    if (txOut.skipped === "user_not_found") {
      res.status(200).json({ ok: true, skipped: "user_not_found" });
      return;
    }

    // 3. Side-effect fuori transaction (idempotenza garantita dal claim in tx)
    if (txOut.shouldSendEmail) {
      await enqueueDowngradeEmail({ uid, previousPlanId });
    }

    res.status(200).json({
      ok: true,
      skipped: txOut.skipped,
      alreadyDowngraded: txOut.alreadyDowngraded,
      alreadyEmailed: txOut.alreadyEmailed,
    });
  } catch (e) {
    logSafeError("TASKS_DOWNGRADE_FAILED", e);
    res.status(500).json({ error: "Internal error" });
  }
}
