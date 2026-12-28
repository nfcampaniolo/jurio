import { Request, Response } from "express";
import * as admin from "firebase-admin";
import { refundDailyFeature, validateUserPlanAndLimits, withSecureApiEndpoint } from "../../_utils";
import { getDb, sanitize } from "../../_deps";
import { legalAgentFlow } from "./flow";
import { extractMetadataFromThread } from "../supportAgent/_metadata";
import { logSafeError } from "../../_logging";
import { FREE_HISTORY_MESSAGES, isFreeModeEnabled, RECENT_MESSAGES } from "./_freeContext";
import { 
  setupLegalAgentSse, 
  sendLegalAgentSse, 
  sendLegalAgentSseRaw, 
  persistLegalAgentConversation, 
  migrateChatToFascicolo,
  processFascicoloDocs
} from "./_utils";

const db = getDb();

export async function executeLegalAgent(req: Request, res: Response): Promise<any> {
  return withSecureApiEndpoint(req, res, async (uid): Promise<void> => {
    let clientDisconnected = false;
    const freeMode = isFreeModeEnabled();
    // Consulente libero: se il browser chiude la connessione ("Interrompi") si ferma anche il modello.
    const abort = new AbortController();

    req.on("aborted", () => {
      clientDisconnected = true;
    });

    res.on("close", () => {
      clientDisconnected = true;
      if (freeMode) abort.abort();
    });

    const body = req.body ?? {};
    const {
      prompt,
      context,
      filters,
      docs,
      metadatiFascicolo,
      action,
      old_chat_uuid,
      new_fascicolo_uuid,
      title,
      continuation,
      replaceMessageId,
    } = body;

    // --- Azione: Migrazione Chat a Fascicolo ---
    if (action === "migrate") {
      if (!old_chat_uuid || !new_fascicolo_uuid) {
        res.status(400).json({ error: "Identificativi mancanti per migrazione" });
        return;
      }
      await migrateChatToFascicolo({
        uid,
        oldChatId: old_chat_uuid,
        newFascicoloId: new_fascicolo_uuid,
        title,
      });
      // Predispone i metadati del caso dall'intera chat importata; un errore non blocca la conversione.
      // Attesa limitata: la risposta non deve restare bloccata sulla chiamata al modello.
      const extraction = extractMetadataFromThread(new_fascicolo_uuid, old_chat_uuid).catch((error) => {
        logSafeError("LEGAL_AGENT_METADATA_MIGRATION_FAILED", error);
      });
      await Promise.race([extraction, new Promise((resolve) => setTimeout(resolve, 8000))]);
      res.status(200).json({ success: true });
      return;
    }

    // --- Validazioni di base ---
    if (typeof prompt !== "string" || !prompt.trim()) {
      res.status(400).json({ error: "Bad Request", details: "Parametro 'prompt' mancante." });
      return;
    }

    if (prompt.length > 20_000) {
      res.status(413).json({ error: "Payload Too Large", details: "La richiesta è troppo lunga." });
      return;
    }

    const isFascicolo = context?.type === "fascicolo";
    const fascicoloId = isFascicolo ? context?.fascicolo_uuid ?? null : null;
    const parentId = isFascicolo ? context?.fascicolo_uuid : context?.chat_uuid;
    const threadId = isFascicolo ? context?.thread_uuid ?? null : null;

    if (typeof parentId !== "string" || !parentId.trim()) {
      res.status(400).json({ error: "Bad Request", details: "Identificativo sessione mancante." });
      return;
    }

    if (isFascicolo && !threadId) {
      res.status(400).json({ error: "Bad Request", details: "Thread del fascicolo mancante." });
      return;
    }

    if (replaceMessageId !== undefined && (typeof replaceMessageId !== "string" || !/^[\w-]{1,128}$/.test(replaceMessageId))) {
      res.status(400).json({ error: "Bad Request", details: "Risposta da rigenerare non valida." });
      return;
    }

    // --- Normalizzazione Dati ---
    const normalizedDocs = Array.isArray(docs)
      ? docs.filter((value: unknown): value is string => typeof value === "string" && value.trim().length > 0).slice(0, 50)
      : [];
    const normalizedFilters = Array.isArray(filters) ? filters : [];
    const normalizedMetadata = (metadatiFascicolo && typeof metadatiFascicolo === "object" && !Array.isArray(metadatiFascicolo))
      ? metadatiFascicolo
      : {};

    const messagesRef = isFascicolo
      ? db.collection("fascicoli").doc(parentId).collection("threads").doc(threadId!).collection("messages")
      : db.collection("chats").doc(parentId).collection("messages");

    // Recupero parallelo di utente, conversazione e cronologia
    const [userSnap, parentSnap, historySnap] = await Promise.all([
      db.collection("register").doc(uid).get(),
      db.collection(isFascicolo ? "fascicoli" : "chats").doc(parentId).get(),
      messagesRef.orderBy("timestamp", "desc").limit((freeMode ? FREE_HISTORY_MESSAGES : RECENT_MESSAGES) + (replaceMessageId ? 2 : 0)).get()
    ]);

    if (!userSnap.exists) {
      throw new Error("NOT_FOUND");
    }

    // La cronologia va al modello e il salvataggio scrive il proprietario: la conversazione dev'essere dell'utente.
    // Una conversazione nuova non esiste ancora: la crea il primo salvataggio.
    const owner = parentSnap.exists ? parentSnap.data()?.user : undefined;
    if (owner && owner !== uid) {
      throw new Error("Accesso alla conversazione negato.");
    }

    const backgroundTasks: Promise<void>[] = [];

    if (isFascicolo && fascicoloId && normalizedDocs.length > 0) {
      backgroundTasks.push(
        processFascicoloDocs(fascicoloId, normalizedDocs).catch((error) => {
          logSafeError("LEGAL_AGENT_DOCUMENT_PROCESSING_FAILED", error);
        })
      );
    }
    
    // "Rigenera": solo l'ultima risposta, con la domanda salvata. I due messaggi non entrano nella cronologia.
    const replaced = replaceMessageId ? historySnap.docs.slice(0, 2) : [];
    let requestPrompt = prompt.trim();
    if (replaceMessageId) {
      const [answer, question] = replaced;
      const savedPrompt = String(question?.data().content ?? "").trim();
      if (answer?.id !== replaceMessageId || answer.data().role !== "model" || question?.data().role !== "user" || !savedPrompt) {
        res.status(409).json({ error: "Conflict", details: "Si può rigenerare solo l'ultima risposta." });
        return;
      }
      requestPrompt = savedPrompt;
    }

    // Validazione piano e limiti
    const usageConsumedAt = new Date();
    await validateUserPlanAndLimits(uid, "legal_agent", userSnap);

    const dbHistory = historySnap.docs
      .slice(replaced.length)
      .map((doc: admin.firestore.QueryDocumentSnapshot) => {
        const data = doc.data();
        const role = String(data.role ?? "user");
        // Numeri dei provvedimenti tra le fonti salvate: restano verificati nei turni successivi e nel "Continua".
        const decisioni = role === "model" && Array.isArray(data.sources)
          ? data.sources
            .map((source: { numero_sentenza?: unknown; identificativo?: unknown } | null) => source?.numero_sentenza ?? source?.identificativo)
            .filter((value: unknown): value is string => typeof value === "string")
          : [];
        return {
          role,
          content: String(data.content ?? ""),
          ...(decisioni.length > 0 ? { decisioni } : {}),
        };
      })
      .reverse();

    const isFirstMessage = historySnap.empty;

    // Avvio dello streaming Server-Sent Events
    setupLegalAgentSse(res);
    sendLegalAgentSse(res, { status: "Avvio dell'agente legale..." });
    const modelMessageId = messagesRef.doc().id;
    // Se l'utente interrompe, il browser rilegge con questo id la parte salvata.
    if (freeMode) sendLegalAgentSse(res, { messaggioId: modelMessageId });

    try {
      const flowStream = legalAgentFlow.stream({
        prompt: requestPrompt,
        filters: normalizedFilters,
        docs: normalizedDocs,
        history: dbHistory,
        isFirstMessage,
        userId: uid,
        fascicoloId,
        metadatiFascicolo: normalizedMetadata,
        fascicoloTitolo: isFascicolo && typeof context?.title === "string" ? context.title : null,
        continuation: continuation === true,
        planId: String(userSnap.data()?.planId ?? "") || undefined,
      }, ...(freeMode ? [{ abortSignal: abort.signal }] : []));

      for await (const chunk of flowStream.stream) {
        // Consulente libero: dopo l'interruzione si attende la chiusura del flow, che restituisce il testo già scritto.
        if (clientDisconnected || res.writableEnded) {
          if (freeMode) continue;
          break;
        }
        sendLegalAgentSse(res, { message: chunk });
      }

      if (clientDisconnected && !freeMode) {
        // Nessuna risposta consegnata né salvata: l'utilizzo viene restituito (riconciliazione task 9).
        console.warn("[legalAgent] Client disconnesso prematuramente", JSON.stringify({ esito: "client_disconnesso" }));
        await refundDailyFeature(uid, "legal_agent", usageConsumedAt).catch((error) => {
          logSafeError("LEGAL_AGENT_USAGE_REFUND_FAILED", error);
        });
        return;
      }

      // La telemetria resta sul server: va sul messaggio salvato, non al browser.
      const { telemetria, ...finalOutput } = await flowStream.output;
      const sanitizedResult = sanitize(finalOutput);

      // Prima si salva, poi si consegna: il browser riceve l'id del messaggio per il feedback sulla risposta (task 9).
      const saved = await persistLegalAgentConversation({
        uid,
        prompt: requestPrompt,
        result: sanitizedResult,
        messagesRef,
        parentId,
        isFascicolo,
        threadId,
        isFirstMessage,
        contextTitle: context?.title,
        requestedAt: usageConsumedAt,
        telemetria,
        modelMessageId,
        ...(replaced.length > 0 ? { replacedRefs: replaced.map((doc) => doc.ref) } : {}),
      }).then(() => true, (error) => {
        logSafeError("LEGAL_AGENT_PERSISTENCE_FAILED", error);
        return false;
      });
      // Una riga per richiesta riuscita: con le righe "client_disconnesso" e i rimborsi riconcilia utilizzi e risposte.
      console.log("[legalAgent] Request outcome", JSON.stringify({
        esito: saved ? "salvata" : "non_salvata", ...(clientDisconnected ? { interrotta: true } : {}),
      }));

      if (!res.writableEnded && !clientDisconnected) {
        sendLegalAgentSse(res, { result: saved ? { ...sanitizedResult, messaggioId: modelMessageId } : sanitizedResult });
        sendLegalAgentSseRaw(res, "[DONE]");
        res.end();
      }

      await Promise.all(backgroundTasks);
    } catch (streamErr) {
      const msg = streamErr instanceof Error ? streamErr.message : "Internal error";
      if (abort.signal.aborted) console.warn("[legalAgent] Client disconnesso prematuramente", JSON.stringify({ esito: "client_disconnesso" }));
      else logSafeError("LEGAL_AGENT_STREAM_FAILED", streamErr);

      // Nessuna risposta consegnata: l'utilizzo scalato da validateUserPlanAndLimits viene restituito.
      await refundDailyFeature(uid, "legal_agent", usageConsumedAt).catch((error) => {
        logSafeError("LEGAL_AGENT_USAGE_REFUND_FAILED", error);
      });

      if (abort.signal.aborted) return;

      // Se gli header SSE sono già partiti, inviamo l'errore come evento SSE
      if (res.headersSent && !res.writableEnded) {
        try {
          sendLegalAgentSse(res, { error: { message: msg } });
          res.end();
        } catch (_) {
          if (!res.writableEnded) res.end();
        }
        return;
      }
      
      // Altrimenti rilanciamo l'errore per farlo catturare dal wrapper standard
      throw streamErr;
    }
  });
}