import { Request, Response } from "express";
import { Timestamp } from "firebase-admin/firestore";
import { 
  withSecureApiEndpoint, 
  validateUserPlanAndLimits,
} from "../_utils";
import { corsHandlerDomain, requireAppCheck, consumePerMinuteFeature, consumeDailyFeature } from "../_utils";
import { JURIO_USAGE_LIMITS } from "../_constants";
import { getDb, getAdminAuth } from "../_deps";
import { GetRegisterResponse, GetPriceRequestBody, GetPriceResponse, ApplyCouponRequestBody, ApplyCouponResponse } from "./_interfaces";
import { enqueueWelcomeEmail } from "../email/comms/logic";
import { tryScheduleDowngradeTask } from "../schedules/schedule.logic";
import { logSafeError } from "../_logging";
import { isActiveClaim, trialClaimData, trialClaimRefFor } from "../privacy/trialClaims";

const db = getDb();

export async function executeGetRegister(req: Request, res: Response): Promise<any> {
  return withSecureApiEndpoint(req, res, async (uid): Promise<void> => {
    // 1. Controllo documento register (se esiste) e validazione rate limit/quote per feature "register"
    const ref = db.collection("register").doc(uid);
    const existingSnap = await ref.get();
    // Email del nuovo utente: serve a verificare se ha già usato la prova (privacy/trialClaims.ts).
    let email: string | null = null;

    if (existingSnap.exists) {
      // Per una registrazione già completata, applica il normale controllo piano e quote.
      await validateUserPlanAndLimits(uid, "register", existingSnap);
    } else {
      // Gli account email/password devono aver confermato l'indirizzo prima di
      // attivare la prova. Gli utenti già registrati (register/{uid} esistente)
      // non sono toccati da questo controllo.
      const userRecord = await getAdminAuth().getUser(uid);
      if (userRecord.email && !userRecord.emailVerified) {
        res.status(403).json({ error: "EMAIL_NOT_VERIFIED", details: "Conferma il tuo indirizzo email per completare la registrazione." });
        return;
      }
      email = userRecord.email ?? null;

      // Un nuovo utente non ha ancora un piano in register/{uid}; applica
      // direttamente il limite globale previsto per la feature "register".
      const limits = JURIO_USAGE_LIMITS.register?.global ?? { perMinute: 5, perDay: 20 };
      await Promise.all([
        consumePerMinuteFeature(uid, "register", limits.perMinute),
        consumeDailyFeature(uid, "register", limits.perDay),
      ]);
    }

    // 2. Transazione Atomica su Firestore per la creazione del trial di 7 giorni
    const out = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists) {
        const data = snap.data() ?? {};
        return {
          created: false,
          uid,
          start: data.start ?? null,
          expireSec: typeof data.expireSec === "number" ? data.expireSec : null,
        };
      }
      
      const start = Timestamp.now();
      const userRef = db.collection("users").doc(uid);

      // Prova già usata con questa email (anche da un account poi cancellato): l'account nasce
      // senza piano, come una prova scaduta.
      const claimRef = trialClaimRefFor(email);
      const claimSnap = claimRef ? await tx.get(claimRef) : null;
      if (claimSnap?.exists && isActiveClaim(claimSnap.data())) {
        tx.set(ref, { uid, start, planId: "nessuno", downgradedFromPlan: "prova", trialAlreadyUsed: true }, { merge: true });
        tx.set(userRef, { status: "nessuno" }, { merge: true });
        return { created: true, uid, start, expireSec: null, trialAlreadyUsed: true };
      }

      const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
      const expire = Timestamp.fromMillis(start.toMillis() + SEVEN_DAYS_MS);
      const expireSec = Math.floor(expire.toMillis() / 1000);
      
      // A) Crea document register/{uid}
      tx.set(
        ref,
        { uid, start, expire, expireSec, planId: "prova" },
        { merge: true }
      );

      // B) Aggiorna status in users/{uid}
      tx.set(userRef, { status: "prova" }, { merge: true });

      // C) Registra la prova (impronta dell'email, 24 mesi)
      if (claimRef) tx.set(claimRef, trialClaimData(start.toMillis()));

      return { created: true, uid, start, expireSec };
    }) as GetRegisterResponse;

    // 3. Task Asincroni Post-Creazione (Email di benvenuto e trial): non per chi ha già usato la prova
    if (out.created && !out.trialAlreadyUsed) {
      Promise.allSettled([
        enqueueWelcomeEmail({ uid }),
      ]).catch(emailErr => {
        logSafeError("REGISTRATION_EMAIL_ENQUEUE_FAILED", emailErr);
      });
    }

    // 4. Pianificazione Task Downgrade su Cloud Tasks
    if (out.created && typeof out.expireSec === "number") {
      try {
        await tryScheduleDowngradeTask(uid, out.expireSec);
      } catch (taskErr) {
        logSafeError("REGISTRATION_DOWNGRADE_TASK_SCHEDULE_FAILED", taskErr);
      }
    }

    // 5. Risposta al Client
    res.status(200).json(out);
  });
}

export async function executeGetPrice(req: Request, res: Response): Promise<void> {
  return corsHandlerDomain(req, res, async (): Promise<void> => {
    // 1. CORS e Metodo HTTP
    if (req.method === "OPTIONS") { 
      res.status(204).end(); 
      return; 
    }
    if (req.method !== "POST") { 
      res.status(405).json({ error: "Method Not Allowed" }); 
      return; 
    }

    try {
      // 2. Verifica AppCheck (Protezione da scraper/client non autorizzati)
      try {
        await requireAppCheck(req);
      } catch (appCheckError) {
        console.warn("[JURIO-PRICE] Fallimento AppCheck");
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      // 3. Rate Limiting basato su IP (Anti-Scraping / DoS)
      const clientIp = (req.ip || req.socket?.remoteAddress || "unknown").replace(/[^a-fA-F0-9:.]/g, "");
      const limits = JURIO_USAGE_LIMITS.stripe_checkout?.global ?? { perMinute: 5, perDay: 100 };

      try {
        await Promise.all([
          consumePerMinuteFeature(`ip_${clientIp}`, "stripe_checkout", limits.perMinute),
          consumeDailyFeature(`ip_${clientIp}`, "stripe_checkout", limits.perDay),
        ]);
      } catch (rateLimitError: unknown) {
        console.warn("[JURIO-PRICE] Rate limit superato");
        res.status(429).json({ error: "Too Many Requests" });
        return;
      }

      // 4. Sanitizzazione e Type-Safety Input
      const body = (req.body ?? {}) as GetPriceRequestBody;
      const rawId = typeof body.id === "string" ? body.id : "";

      if (!rawId.trim()) {
        res.status(400).json({ error: "Bad Request: Missing or invalid 'id'" });
        return;
      }

      // Sanitizzazione dell'ID del piano
      const planId = rawId.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").substring(0, 50);

      if (!planId) {
        res.status(400).json({ error: "Bad Request: Invalid plan ID format" });
        return;
      }

      // 5. Lettura da Firestore (Collection 'plans')
      const snap = await db.collection("plans").doc(planId).get();

      if (!snap.exists) {
        res.status(404).json({ error: "Not Found: Plan not found" });
        return;
      }

      const data = snap.data() as {
        price?: unknown;
        currency?: unknown;
      };

      const price = typeof data?.price === "number" ? data.price : null;
      if (price === null) {
        console.error(`[JURIO-PRICE] Formato prezzo non valido nel DB per il piano: ${planId}`);
        res.status(500).json({ error: "Internal Server Error" });
        return;
      }

      const currency = typeof data?.currency === "string" && data.currency.trim() 
        ? data.currency.trim().toUpperCase().substring(0, 3) 
        : "EUR";

      // 6. Risposta al Client
      const responsePayload: GetPriceResponse = {
        id: planId,
        price,
        currency,
      };

      res.status(200).json(responsePayload);

    } catch (err: unknown) {
      // 7. Anti Information Disclosure
      const msg = err instanceof Error ? err.message : "Internal error";
      logSafeError("PRICE_LOOKUP_FAILED", msg);
      
      res.status(500).json({ error: "Internal Server Error" });
    }
  });
}

export async function executeApplyDiscountCoupon(req: Request, res: Response): Promise<any> {
  return withSecureApiEndpoint(req, res, async (uid): Promise<void> => {
    // 1. Controllo utente nel DB e validazione unificata piano/limiti per la feature "apply_coupon"
    const userRef = db.collection("register").doc(uid);
    const userSnap = await userRef.get();
    
    if (!userSnap.exists) {
      res.status(404).json({ error: "Not Found: Utente non trovato" });
      return;
    }

    await validateUserPlanAndLimits(uid, "apply_coupon", userSnap);

    // 2. Validazione e Sanitizzazione Input
    const body = (req.body ?? {}) as ApplyCouponRequestBody;
    const couponCodeRaw = typeof body.couponCode === "string" ? body.couponCode : "";

    if (!couponCodeRaw.trim()) {
      res.status(400).json({ error: "Bad Request: Codice coupon mancante o non valido" });
      return;
    }

    // Normalizzazione e sanitizzazione rigorosa per prevenire injection nel path di Firestore
    const normalizedCode = couponCodeRaw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").substring(0, 50);

    if (!normalizedCode) {
      res.status(400).json({ error: "Bad Request: Formato codice coupon non valido" });
      return;
    }

    // 3. Verifica se l'utente ha già un coupon attivo sul proprio account
    const existingCoupon = userSnap.get("coupon");
    if (existingCoupon) {
      res.status(400).json({ error: "Conflict: Hai già un coupon attivo sul tuo account." });
      return;
    }

    // 4. Controllo esistenza coupon nella collection 'discount'
    const couponRef = db.collection("discount").doc(normalizedCode);
    const couponSnap = await couponRef.get();

    if (!couponSnap.exists) {
      res.status(404).json({ error: "Not Found: Codice promozionale non valido." });
      return;
    }

    const couponData = couponSnap.data() ?? {};

    // 5. Controllo Scadenza Coupon
    const expireField = couponData.expire;
    if (expireField) {
      const expireDate = typeof expireField.toDate === "function" 
        ? expireField.toDate() 
        : new Date(expireField);
        
      if (expireDate < new Date()) {
        res.status(400).json({ error: "Bad Request: Questo coupon è scaduto." });
        return;
      }
    }

    // 6. Preparazione Mappa Coupon da Salvare
    const stripeCouponId = typeof couponData.stripeCustomerId === "string" ? couponData.stripeCustomerId : "";
    const discountPercentage = typeof couponData.discount === "number" ? couponData.discount : 0;
    const durationLabel = typeof couponData.durationLabel === "string" ? couponData.durationLabel : "Applicato con successo";

    const couponMapToSave: Record<string, unknown> = {
      id: stripeCouponId,
      name: normalizedCode,
      discount: discountPercentage,
    };
    
    if (expireField) {
      couponMapToSave.expire = expireField;
    }

    // 7. Salvataggio su Firestore
    await userRef.update({
      coupon: couponMapToSave
    });

    // 8. Risposta di Successo
    const responsePayload: ApplyCouponResponse = {
      status: "SUCCESS",
      coupon: {
        code: normalizedCode,
        percentage: discountPercentage,
        durationLabel: durationLabel
      }
    };

    res.status(200).json(responsePayload);
  });
}
