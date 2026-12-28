import { useRef, useState } from "react";
import { toast } from "react-hot-toast";
import { v4 as uuidv4 } from "uuid";
import { ensureAnonAuth } from "@/features/auth/hooks/auth";
import { getDb } from "@/infrastructure/db";
import { buildGenkitFilters } from "@/features/search/hooks/searchBarTypes";
import { getChatUrl } from "@/config/env";
import { readPlanDenialReason } from "@/shared/services/planDenial";
import type { AttachedDocument, Message, SessionType } from "@/interfaces/interfaces";
import type { User } from "firebase/auth";
import type { AgentState } from "./useLegalChat";

const LEGAL_AGENT_ENDPOINT = getChatUrl();

/** Testo del pulsante "Continua": il backend lo riconosce dal prefisso (CONTINUE_PROMPT_PREFIX nel flow). */
export const CONTINUE_PROMPT = "Continua la risposta precedente dal punto in cui si è interrotta.";

/** Il testo in arrivo si mostra a intervalli: un aggiornamento per ogni frammento rifarebbe il markdown troppe volte. */
const LIVE_REFRESH_MS = 60;
/** Attesa prima del primo testo: una premessa seguita da una ricerca viene ritirata senza che si veda. */
const FIRST_TEXT_DELAY_MS = 400;
/** Dopo "Interrompi" il server controlla le citazioni e salva la parte scritta: si rilegge fino a questo numero di volte. */
const STOPPED_ANSWER_READS = 5;
const STOPPED_ANSWER_DELAY_MS = 700;

interface AgentRequest {
  prompt: string;
  docs: string[];
  filters: ReturnType<typeof buildGenkitFilters>;
  continuation: boolean;
}

export interface FilterState {
  filterGrado: string;
  filterSezione: string;
  filterTipo: string;
  filterTipologia: string;
  startDate: string;
  endDate: string;
}

export interface MessagingProps {
  user: User | null;
  inputValue: string;
  attachedDocs: AttachedDocument[];
  activeQuote: string[];
  activeFiltersCount: number;
  filterState: FilterState;
  sessionType: SessionType;
  chatId?: string;
  threadId?: string;
  fascicoloId?: string;
  sessionTitle: string;
  activeThreadId: string | null;
  isStreaming: boolean;
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  setInputValue: React.Dispatch<React.SetStateAction<string>>;
  setAgentState: React.Dispatch<React.SetStateAction<AgentState>>;
  setAgentStatusText: React.Dispatch<React.SetStateAction<string>>;
  setShowFilters: React.Dispatch<React.SetStateAction<boolean>>;
  setDenyOpen: React.Dispatch<React.SetStateAction<boolean>>;
  /** Spiegazione del server quando il piano non include il Consulente. */
  setDenyReason?: (reason: string | null) => void;
  setSessionTitle: React.Dispatch<React.SetStateAction<string>>;
  setThreadTitle: React.Dispatch<React.SetStateAction<string>>;
  setThreads: React.Dispatch<React.SetStateAction<{id: string, title: string, createdAt: Date}[]>>;
}

export const useChatMessaging = ({
  user, inputValue, attachedDocs, activeQuote, activeFiltersCount, filterState,
  sessionType, chatId, threadId, fascicoloId, sessionTitle, activeThreadId,
  isStreaming, setMessages, setInputValue, setAgentState, setAgentStatusText,
  setShowFilters, setDenyOpen, setDenyReason, setSessionTitle, setThreadTitle, setThreads
}: MessagingProps) => {
  const abortRef = useRef<AbortController | null>(null);
  /** Ultima richiesta inviata: "Rigenera" la ripete con gli stessi allegati e filtri. */
  const lastRequestRef = useRef<{ messageId: string; request: AgentRequest } | null>(null);
  /** Risposta che si può rigenerare: l'ultima ricevuta in questa sessione. */
  const [regenerableId, setRegenerableId] = useState<string | null>(null);

  const handleSendMessage = async () => {
    if (!LEGAL_AGENT_ENDPOINT || ((!inputValue.trim() && attachedDocs.length === 0 && (!activeQuote || activeQuote.length === 0)) || isStreaming)) return;
    if (activeFiltersCount > 2) { 
      toast.error("Puoi attivare al massimo 2 filtri contemporaneamente."); 
      setShowFilters(true); 
      return; 
    }

    let prompt = inputValue;
    let docs = attachedDocs.map(d => d.id);
    if (activeQuote && activeQuote.length > 0) {
      prompt = `${inputValue}\n\n[Testo selezionato in riferimento]:\n"""\n${activeQuote.join("\n\n")}\n"""`;
      docs = [];
    }
    setMessages(prev => [...prev, { id: uuidv4(), role: "user", content: inputValue, timestamp: new Date() }]);
    setInputValue("");
    await sendToAgent({ prompt, docs, filters: buildGenkitFilters(filterState), continuation: false });
  };

  /** Pulsante "Continua" su una risposta interrotta: stessi allegati, nessuna citazione, nessun filtro da validare. */
  const handleContinue = async () => {
    if (!LEGAL_AGENT_ENDPOINT || isStreaming) return;
    setMessages(prev => [...prev, { id: uuidv4(), role: "user", content: CONTINUE_PROMPT, timestamp: new Date() }]);
    await sendToAgent({
      prompt: CONTINUE_PROMPT, docs: attachedDocs.map(d => d.id), filters: buildGenkitFilters(filterState), continuation: true,
    });
  };

  /** Ripete l'ultima domanda e sostituisce la risposta; se quella precedente non era stata salvata, è un nuovo tentativo. */
  const handleRegenerate = async (message: Message) => {
    const last = lastRequestRef.current;
    if (!LEGAL_AGENT_ENDPOINT || isStreaming || last?.messageId !== message.id) return;
    await sendToAgent(last.request, message);
  };

  /** Chiude la connessione: il server ferma il modello e salva la parte già scritta. */
  const handleStop = () => abortRef.current?.abort();

  const messageRef = async (messageId: string) => {
    const { doc } = await import("firebase/firestore");
    const db = await getDb();
    const thread = threadId || activeThreadId;
    return fascicoloId
      ? doc(db, "fascicoli", fascicoloId, "threads", String(thread), "messages", messageId)
      : doc(db, "chats", String(chatId), "messages", messageId);
  };

  /** La parte salvata dal server ha le citazioni controllate: sostituisce il testo mostrato al momento dello stop. */
  const readStoppedAnswer = async (messageId: string): Promise<Partial<Message> | null> => {
    const { getDoc } = await import("firebase/firestore");
    for (let attempt = 0; attempt < STOPPED_ANSWER_READS; attempt++) {
      await new Promise(resolve => setTimeout(resolve, STOPPED_ANSWER_DELAY_MS));
      try {
        const snap = await getDoc(await messageRef(messageId));
        const data = snap.exists() ? snap.data() : null;
        if (data) return { content: String(data.content ?? ""), sources: data.sources ?? [], incomplete: data.incomplete === true, firestoreId: messageId };
      } catch {
        // Prima risposta della chat: finché il server non la salva, le regole negano la lettura.
      }
    }
    return null;
  };

  const sendToAgent = async (request: AgentRequest, replacing?: Message) => {
    if (!LEGAL_AGENT_ENDPOINT) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setRegenerableId(null);
    setAgentState("connecting");
    setAgentStatusText("");
    const agentMsgId = uuidv4();
    const placeholder: Message = { id: agentMsgId, role: "model", content: "", timestamp: new Date() };
    setMessages(prev => replacing
      ? prev.map(msg => msg.id === replacing.id ? placeholder : msg)
      : [...prev, placeholder]);
    lastRequestRef.current = { messageId: agentMsgId, request };

    const updateAnswer = (patch: Partial<Message>) =>
      setMessages(prev => prev.map(msg => msg.id === agentMsgId ? { ...msg, ...patch } : msg));
    /** Rimette la risposta precedente se quella nuova non è arrivata: sul server non è stata toccata. */
    const restorePrevious = () => {
      if (!replacing) return false;
      setMessages(prev => prev.map(msg => msg.id === agentMsgId ? replacing : msg));
      lastRequestRef.current = { messageId: replacing.id, request };
      setRegenerableId(request.continuation ? null : replacing.id);
      return true;
    };
    const allowRegenerate = () => setRegenerableId(request.continuation ? null : agentMsgId);

    let liveText = "";
    let isTextShown = false;
    let savedMessageId: string | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const showLiveText = () => {
      refreshTimer = null;
      isTextShown = liveText.length > 0;
      updateAnswer({ content: liveText, streamed: true });
    };
    const cancelRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = null;
    };

    try {
      await ensureAnonAuth();
      const { getSecurityTokens } = await import("@/infrastructure/security");
      const { authToken, appCheckToken } = await getSecurityTokens();

      let attualiMetadati: Record<string, unknown> = {};
      if (fascicoloId) {
        try {
          const { doc, getDoc } = await import("firebase/firestore");
          const db = await getDb();
          const fascicoloSnap = await getDoc(doc(db, "fascicoli", fascicoloId));
          if (fascicoloSnap.exists() && fascicoloSnap.data().metadati) attualiMetadati = fascicoloSnap.data().metadati;
        } catch (error) { console.warn("⚠️ Impossibile recuperare i metadati del fascicolo:", error); }
      }

      const payload = {
        prompt: request.prompt, userId: user?.uid, filters: request.filters, docs: request.docs,
        fascicoloId: fascicoloId || null, metadatiFascicolo: attualiMetadati, continuation: request.continuation,
        ...(replacing?.firestoreId ? { replaceMessageId: replacing.firestoreId } : {}),
        context: { type: sessionType, chat_uuid: chatId || null, thread_uuid: threadId || null, fascicolo_uuid: fascicoloId || null, title: sessionTitle }
      };

      const headers: HeadersInit = { "Content-Type": "application/json", Authorization: `Bearer ${authToken}` };
      if (appCheckToken) headers["X-Firebase-AppCheck"] = appCheckToken;

      const response = await fetch(LEGAL_AGENT_ENDPOINT, { method: "POST", headers, body: JSON.stringify(payload), signal: controller.signal });
      if (response.status === 403) {
        const reason = await readPlanDenialReason(response);
        setDenyReason?.(reason);
        setDenyOpen(true);
        throw new Error(reason ?? "Accesso negato o piano scaduto.");
      }
      if (!response.ok || !response.body) throw new Error(`Errore Server: ${response.status}`);

      setAgentState("streaming");
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let partialText = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const chunkStr = buffer.slice(0, boundary).trim();
          buffer = buffer.slice(boundary + 2);
          
          if (chunkStr.startsWith("data:")) {
            const dataStr = chunkStr.slice(5).trim();
            
            if (dataStr === "[DONE]") { 
              setAgentState("idle"); 
              return; 
            }
            if (!dataStr) {
              boundary = buffer.indexOf("\n\n");
              continue;
            }

            // Isola il parsing JSON per evitare che blocchi gli errori di logica
            let parsed;
            try {
              parsed = JSON.parse(dataStr);
            } catch (err) {
              console.error("Errore parsing chunk JSON ignorato:", err);
              boundary = buffer.indexOf("\n\n");
              continue; // Salta il chunk se è corrotto ma prosegue il ciclo
            }

            // 1. SE IL SERVER CI NOTIFICA UN ERRORE, LO LANCIAMO VERSO IL CATCH ESTERNO
            if (parsed.error) {
              throw new Error(parsed.error.message || "Errore imprevisto durante l'analisi giuridica.");
            }
              
            // 2. Intercetta gli status di Root (es: Avvio dell'agente legale...)
            if (parsed.status) {
              setAgentStatusText(parsed.status);
            }

            // Id con cui il server salverà la risposta: serve a rileggerla dopo "Interrompi".
            if (typeof parsed.messaggioId === "string") savedMessageId = parsed.messaggioId;

            // 3. "delta" è testo da mostrare subito; "text" (percorso precedente) resta di riserva per la risposta finale
            if (parsed.message) {
              if (typeof parsed.message === "object") {
                if (parsed.message.status) setAgentStatusText(parsed.message.status);
                if (parsed.message.text) partialText += parsed.message.text;
                if (parsed.message.reset) {
                  liveText = "";
                  cancelRefresh();
                  showLiveText();
                }
                if (parsed.message.delta) {
                  liveText += parsed.message.delta;
                  refreshTimer ??= setTimeout(showLiveText, isTextShown ? LIVE_REFRESH_MS : FIRST_TEXT_DELAY_MS);
                }
              } else if (typeof parsed.message === "string") {
                partialText += parsed.message;
              }
            }

            // 4. Risultato finale
            if (parsed.result) {
              cancelRefresh();
              if (parsed.result.titoloGenerato) {
                if (sessionType === "temporanea") setSessionTitle(parsed.result.titoloGenerato);
                else if (sessionType === "fascicolo") {
                  setThreadTitle(parsed.result.titoloGenerato);
                  setThreads(prev => prev.map(t => t.id === (threadId || activeThreadId) ? { ...t, title: parsed.result.titoloGenerato } : t));
                }
              }
              setMessages(prev => prev.map(msg => msg.id === agentMsgId ? { 
                ...msg, 
                content: parsed.result.risposta || partialText || liveText || msg.content, 
                sources: parsed.result.fonti || [],
                incomplete: parsed.result.incompleta === true,
                streamed: liveText.length > 0,
                firestoreId: typeof parsed.result.messaggioId === "string" ? parsed.result.messaggioId : undefined,
              } : msg));
              allowRegenerate();
            }
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch (error: unknown) {
      cancelRefresh();
      if (controller.signal.aborted) {
        if (liveText.trim() && savedMessageId) {
          updateAnswer({ content: liveText, streamed: true });
          setAgentStatusText("Controllo delle citazioni...");
          const saved = await readStoppedAnswer(savedMessageId);
          updateAnswer(saved ?? { content: `${liveText}\n\n_Risposta interrotta e non salvata: citazioni non controllate._` });
          allowRegenerate();
        } else if (!restorePrevious()) {
          updateAnswer({ content: "_Risposta interrotta._" });
          allowRegenerate();
        }
        setAgentState("idle");
        return;
      }
      console.error("🚨 ERRORE CHAT:", error);
      
      const errorMessage = error instanceof Error ? error.message : "Connessione fallita o errore sconosciuto.";
      
      // 👈 MOSTRA IL TOAST VISIBILE IN ALTO
      toast.error(errorMessage);
      
      setAgentState("error");
      if (!restorePrevious()) {
        updateAnswer({ content: `⚠️ Si è verificato un errore:\n\n*${errorMessage}*`, streamed: false });
        allowRegenerate();
      }
      
      setTimeout(() => setAgentState("idle"), 5000);
    } finally { 
      if (abortRef.current === controller) abortRef.current = null;
      setAgentStatusText(""); 
    }
  };

  return { handleSendMessage, handleContinue, handleRegenerate, handleStop, regenerableId };
};