import { Request, Response } from "express";
import { FieldValue } from "firebase-admin/firestore";
import { withSecureApiEndpoint, validateUserPlanAndLimits } from "../_utils";
import { getDb } from "../_deps";

const db = getDb();

interface SubmitFeedbackRequestBody {
  isThumbsUp?: unknown;
  notes?: unknown;
  ids?: unknown;
  /** Risposta dell'agente valutata (task 9): il voto si salva sul messaggio e finisce nel report mensile. */
  risposta?: unknown;
}

const MAX_NOTES_CHARS = 2000;
const FIRESTORE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export interface AnswerRef {
  messaggioId: string;
  chatId?: string;
  fascicoloId?: string;
  threadId?: string;
}

/** Riferimento alla risposta: id del messaggio più la chat, oppure fascicolo e thread. Null se malformato. */
export function parseAnswerRef(value: unknown): AnswerRef | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = (key: string) => (typeof raw[key] === "string" && FIRESTORE_ID.test(raw[key] as string) ? (raw[key] as string) : undefined);
  const messaggioId = id("messaggioId");
  if (!messaggioId) return null;
  const chatId = id("chatId");
  const fascicoloId = id("fascicoloId");
  const threadId = id("threadId");
  if (chatId && !fascicoloId) return { messaggioId, chatId };
  if (fascicoloId && threadId && !chatId) return { messaggioId, fascicoloId, threadId };
  return null;
}

/**
 * Salva voto e motivo sul messaggio dell'assistente. Può votare il proprietario della chat o del fascicolo
 * (e chi vede il fascicolo condiviso); vale l'ultimo voto. Restituisce false se la risposta non esiste o non è accessibile.
 */
async function saveAnswerFeedback(uid: string, ref: AnswerRef, isThumbsUp: boolean, notes: string): Promise<boolean> {
  const parentRef = ref.chatId ? db.collection("chats").doc(ref.chatId) : db.collection("fascicoli").doc(ref.fascicoloId!);
  const messageRef = ref.chatId
    ? parentRef.collection("messages").doc(ref.messaggioId)
    : parentRef.collection("threads").doc(ref.threadId!).collection("messages").doc(ref.messaggioId);
  const [parentSnap, messageSnap] = await Promise.all([parentRef.get(), messageRef.get()]);
  const parent = parentSnap.data();
  const canAccess = parent?.user === uid || (Array.isArray(parent?.visibleTo) && parent.visibleTo.includes(uid));
  if (!parentSnap.exists || !canAccess || !messageSnap.exists || messageSnap.data()?.role !== "model") return false;
  await messageRef.update({
    feedback: {
      voto: isThumbsUp ? "su" : "giu",
      motivo: notes || null,
      uid,
      aggiornatoIl: FieldValue.serverTimestamp(),
    },
  });
  return true;
}

export async function executeSubmitFeedback(req: Request, res: Response): Promise<any> {
  return withSecureApiEndpoint(req, res, async (uid): Promise<void> => {
    const userSnap = await db.collection("register").doc(uid).get();
    if (!userSnap.exists) {
      res.status(404).json({ error: "Not Found" });
      return;
    }

    await validateUserPlanAndLimits(uid, "feedback", userSnap);
    
    // 2. Sanitizzazione e Type-Safety Input
    const body = (req.body ?? {}) as SubmitFeedbackRequestBody;
    
    const isThumbsUp = typeof body.isThumbsUp === "boolean" ? body.isThumbsUp : null;
    if (isThumbsUp === null) {
      res.status(400).json({ error: "Bad Request: Missing or invalid 'isThumbsUp'" });
      return;
    }

    // Troncamento delle note per evitare storage abuse nei reclami
    const rawNotes = typeof body.notes === "string" ? body.notes.trim() : "";
    const MAX_SAFE_NOTES = typeof MAX_NOTES_CHARS === "number" ? MAX_NOTES_CHARS : 2000;
    
    if (rawNotes.length > MAX_SAFE_NOTES) {
      res.status(413).json({ error: "Payload Too Large: Notes length exceeds maximum limit" });
      return;
    }

    const notes = rawNotes.substring(0, MAX_SAFE_NOTES); 

    // Voto sulla risposta: salvato anche se la risposta non ha fonti (prima andava perso).
    const answerRef = body.risposta === undefined ? null : parseAnswerRef(body.risposta);
    if (body.risposta !== undefined && !answerRef) {
      res.status(400).json({ error: "Bad Request: invalid 'risposta'" });
      return;
    }
    if (answerRef && !(await saveAnswerFeedback(uid, answerRef, isThumbsUp, notes))) {
      res.status(404).json({ error: "Not Found: risposta non trovata" });
      return;
    }
    
    // Pulizia degli ID in arrivo
    const rawIds = Array.isArray(body.ids) ? body.ids : [];
    
    // Protezione DB: max 30 ID processabili in una singola richiesta
    if (rawIds.length > 30) {
      res.status(400).json({ error: "Bad Request: Too many IDs provided in a single request (Max 30)." });
      return;
    }

    // Sanitizziamo gli ID (max 300 caratteri in caso siano URL completi)
    const ids = rawIds
      .filter(id => typeof id === "string")
      .map(id => (id as string).trim().substring(0, 300))
      .filter(id => id.length > 0);
    
    if (ids.length === 0) {
      res.status(200).json({ success: true, message: answerRef ? "Feedback sulla risposta registrato." : "Nessun ID valido fornito." });
      return;
    }

    // 3. Logica Feedback Positivo
    if (isThumbsUp) {
      const validDbIds = ids.filter(id => !id.includes("/") && /^[a-zA-Z0-9_-]+$/.test(id));
      
      if (validDbIds.length === 0) {
        res.status(200).json({ success: true, message: "Feedback ignorato: IDs non validi o link esterni." });
        return;
      }

      const refs = validDbIds.map(id => db.collection("sentences").doc(id));
      const snaps = await db.getAll(...refs);
      const batch = db.batch();
      
      let updatedCount = 0;
      snaps.forEach(snap => {
        if (snap.exists) {
          batch.update(snap.ref, { feedbacks: FieldValue.increment(1) });
          updatedCount++;
        }
      });

      if (updatedCount > 0) {
        await batch.commit();
      }

      res.status(200).json({ success: true, message: `Feedback positivo registrato per ${updatedCount} documenti.` });
      return;
    } 
    
    // 4. Logica Feedback Negativo (Reclamo)
    else {
      await db.collection("complaints").add({
        uid: uid,
        urls: ids, 
        reason: notes,    
        ...(answerRef ? { risposta: answerRef } : {}),
        status: "pending",  
        createdAt: FieldValue.serverTimestamp()
      });

      res.status(200).json({ success: true, message: "Reclamo registrato con successo." });
      return;
    }
  });
}