import { useState, useRef, useEffect, useCallback } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "react-hot-toast";
import { v4 as uuidv4 } from "uuid";
import type { Timestamp } from "firebase/firestore";

import type { SessionType, Source, Message, AttachedDocument, PastFascicolo, PastChat, DBThreadPayload, AnswerFeedbackContext } from "@/interfaces/interfaces";
import { useAuth } from "@/context/useAuth";
import { listDocumentsByUser, listFascicoliByUser, listChatsByUser, fetchChatMessages, fetchFascicoloData, fetchSingleThreadMessages } from "@/shared/services/document";
import { getChatUrl } from "@/config/env";

// Import dei sotto-hook
import { useEntityOperations } from "../../document/hooks/useEntityOperations";
import { useFileProcessor } from "./useFileProcessor";
import { useChatMessaging } from "./useChatMessaging";

const LEGAL_AGENT_ENDPOINT = getChatUrl();
export type AgentState = 'idle' | 'connecting' | 'streaming' | 'error';

export const useLegalChat = (initialData?: {
  docs?: AttachedDocument[];
  title?: string;
  isNewFascicolo?: boolean;
}) => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { chatId, fascicoloId, threadId } = useParams();
  const isNewFascicolo = Boolean(initialData?.isNewFascicolo);
  const routeEntityKey = chatId ? `chat:${chatId}` : fascicoloId ? `fascicolo:${fascicoloId}` : null;

  // Stati
  // Parte già dal tipo giusto in base alla rotta, per evitare il passaggio dalla schermata di selezione (flash)
  const [sessionType, setSessionType] = useState<SessionType>(chatId ? 'temporanea' : fascicoloId ? 'fascicolo' : 'seleziona');
  const [sessionTitle, setSessionTitle] = useState(initialData?.title || "");
  const [threadTitle, setThreadTitle] = useState(""); 
  const [isSetupComplete, setIsSetupComplete] = useState(Boolean(chatId || fascicoloId));
  const [isConverting, setIsConverting] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputValue, setInputValue] = useState("");
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [agentState, setAgentState] = useState<AgentState>('idle'); 
  const [agentStatusText, setAgentStatusText] = useState<string>(""); 
  const isStreaming = agentState === 'connecting' || agentState === 'streaming';
  const [showFilters, setShowFilters] = useState(false);
  const [showDocsModal, setShowDocsModal] = useState(false);
  const [attachedDocs, setAttachedDocs] = useState<AttachedDocument[]>(initialData?.docs || []);
  const [threads, setThreads] = useState<{id: string, title: string, createdAt: Date}[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);

  // Filtri
  const [filterGrado, setFilterGrado] = useState("");
  const [filterSezione, setFilterSezione] = useState("");
  const [filterTipo, setFilterTipo] = useState("");
  const [filterTipologia, setFilterTipologia] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const filterState = { filterGrado, filterSezione, filterTipo, filterTipologia, startDate, endDate };
  const setFilterState = { setFilterGrado, setFilterSezione, setFilterTipo, setFilterTipologia, setStartDate, setEndDate };
  const activeFiltersCount = [filterGrado, filterSezione, filterTipo, filterTipologia, startDate, endDate].filter(Boolean).length;
  
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollFrameRef = useRef<number | null>(null);
  useEffect(() => {
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
    scrollFrameRef.current = requestAnimationFrame(() => {
      messagesEndRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
      scrollFrameRef.current = null;
    });
    return () => {
      if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
    };
  }, [messages.length, activeThreadId, chatId, fascicoloId, threadId]);

  // DB States
  const [archiveDocs, setArchiveDocs] = useState<AttachedDocument[]>([]);
  const [pastFascicoli, setPastFascicoli] = useState<PastFascicolo[]>([]);
  const [pastChats, setPastChats] = useState<PastChat[]>([]);
  // Parte da true se c'è un utente: evita il flash lista vuota -> spinner -> lista
  const [isLoadingData, setIsLoadingData] = useState(Boolean(user?.uid));
  const [isLoadingSession, setIsLoadingSession] = useState(Boolean(routeEntityKey && !isNewFascicolo));
  const [hasLoadedFascicoli, setHasLoadedFascicoli] = useState(false);
  const [isProcessingFiles, setIsProcessingFiles] = useState(false);
  const [showTitleModal, setShowTitleModal] = useState(false);
  const [denyOpen, setDenyOpen] = useState(false);
  // Spiegazione del server quando la funzione non è nel piano: il modale la mostra e si può chiudere.
  const [denyReason, setDenyReason] = useState<string | null>(null);
  const closeDeny = () => { setDenyOpen(false); setDenyReason(null); };
  const [activeQuote, setActiveQuote] = useState<string[]>([]);
  const [isReadOnly, setIsReadOnly] = useState<boolean>(false);

  // --- HOOKS INIETTATI ---
  const { renameFascicolo, renameChat, deleteChat, deleteFascicolo, deleteThread, renameThread: renameThreadInList, handleToggleFascicoloLink, handleDeleteDocumento, handleRenameDocumento } = useEntityOperations({
    archiveDocs, setPastFascicoli, setPastChats, setThreads, setArchiveDocs
  });

  const renameThread = async (parentId: string, targetThreadId: string, newTitle: string) => {
    if (targetThreadId === activeThreadId && newTitle.trim()) setThreadTitle(newTitle.trim());
    await renameThreadInList(parentId, targetThreadId, newTitle);
  };

  const { processFilesParallel } = useFileProcessor({
    user, setIsProcessingFiles, setAttachedDocs, setArchiveDocs, setDenyOpen, setDenyReason
  });

  const { handleSendMessage, handleContinue, handleRegenerate, handleStop, regenerableId } = useChatMessaging({
    user, inputValue, attachedDocs, activeQuote, activeFiltersCount, filterState,
    sessionType, chatId, threadId, fascicoloId, sessionTitle, activeThreadId,
    isStreaming, setMessages, setInputValue, setAgentState, setAgentStatusText,
    setShowFilters, setDenyOpen, setDenyReason, setSessionTitle, setThreadTitle, setThreads
  });

  // Prefetch del fascicolo in parallelo all'elenco utente, invece che in sequenza dopo di esso
  const fascicoloPrefetchRef = useRef<Map<string, Promise<DBThreadPayload[]>>>(new Map());
  useEffect(() => {
    if (!user?.uid || !fascicoloId || isNewFascicolo) return;
    if (!fascicoloPrefetchRef.current.has(fascicoloId)) {
      fascicoloPrefetchRef.current.set(fascicoloId, fetchFascicoloData(fascicoloId, threadId ?? null));
    }
    // threadId volutamente fuori dalle dipendenze: serve solo al primo prefetch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid, fascicoloId, isNewFascicolo]);

  // --- Inizializzazione Dati Base ---
  // Le tre liste sono indipendenti: non facciamo aspettare il caricamento
  // della chat/fascicolo al completamento della lista documenti o delle altre liste.
  useEffect(() => {
    if (!user?.uid) return;

    let cancelled = false;
    setIsLoadingData(true);
    setHasLoadedFascicoli(false);

    const docsTask = listDocumentsByUser(user.uid)
      .then((docsRes) => {
        if (cancelled) return;
        setArchiveDocs(docsRes.map(doc => ({
          id: String(doc.id),
          name: doc.nome_file || "Documento senza nome",
          metadata: doc.tipo_documento === "documento_giurisprudenza_generico" ? doc.sottotipo_documento : doc.massima,
          type: "pdf",
          dataSentenza: doc.dataSentenza || undefined,
          fascicoloIds: doc.fascicoloIds || undefined,
          user: doc.user
        })));
      })
      .catch((error) => console.error("[Archive] Errore caricamento documenti:", error));

    const fascicoliTask = listFascicoliByUser(user.uid)
      .then((fascicoliRes) => {
        if (!cancelled) setPastFascicoli(fascicoliRes);
      })
      .catch((error) => console.error("[Archive] Errore caricamento fascicoli:", error))
      .finally(() => {
        if (!cancelled) setHasLoadedFascicoli(true);
      });

    const chatsTask = listChatsByUser(user.uid)
      .then((chatsRes) => {
        if (!cancelled) setPastChats(chatsRes);
      })
      .catch((error) => console.error("[Archive] Errore caricamento chat:", error));

    void Promise.allSettled([docsTask, fascicoliTask, chatsTask]).then(() => {
      if (!cancelled) setIsLoadingData(false);
    });

    return () => {
      cancelled = true;
    };
  }, [user?.uid]);
  
  // --- Sincronizzazione Rotte / Dati ---
  const loadedEntityRef = useRef<string | null>(null);
  const loadedThreadRef = useRef<string | null>(null);
  const threadMessagesCacheRef = useRef<Map<string, Message[]>>(new Map());
  const locallyCreatedChatIdsRef = useRef<Set<string>>(new Set());

  const loadChatById = useCallback(async (targetChatId: string, title = "") => {
    const entityKey = `chat:${targetChatId}`;
    setIsLoadingSession(true);
    setSessionTitle(title);
    setAttachedDocs([]);

    const getTime = (ts: unknown): number => {
      if (!ts) return 0;
      if (typeof ts === 'object' && ts !== null && 'seconds' in ts) {
        return (ts as { seconds: number }).seconds * 1000;
      }
      const date = new Date(ts as string | number | Date);
      return Number.isNaN(date.getTime()) ? 0 : date.getTime();
    };

    try {
      const dbMessages = await fetchChatMessages(targetChatId);
      if (loadedEntityRef.current !== entityKey) return;

      const sortedMessages = [...dbMessages].sort((a, b) => {
        const diff = getTime(a.timestamp) - getTime(b.timestamp);
        if (diff !== 0) return diff;
        if (a.role === 'user' && b.role === 'model') return -1;
        if (a.role === 'model' && b.role === 'user') return 1;
        return 0;
      });

      setSessionTitle(title);
      setMessages(sortedMessages.map((message: Message) => ({ ...message, isHistorical: true })));
      setAttachedDocs([]);
    } catch (error) {
      console.error(`[ChatLoad] Errore caricamento chat ${targetChatId}:`, error);
      if (loadedEntityRef.current === entityKey) setMessages([]);
    } finally {
      if (loadedEntityRef.current === entityKey) setIsLoadingSession(false);
    }
  }, []);

  const loadPastChat = useCallback(async (chat: PastChat) => {
    const entityKey = `chat:${chat.id}`;
    loadedEntityRef.current = entityKey;
    loadedThreadRef.current = null;
    await loadChatById(chat.id, chat.title);
    if (loadedEntityRef.current === entityKey) void navigate(`/chat/${chat.id}`);
  }, [loadChatById, navigate]);

  const loadPastFascicolo = useCallback(async (fascicolo: PastFascicolo) => {
    setIsLoadingSession(true);
    try {
      const prefetched = fascicoloPrefetchRef.current.get(fascicolo.id);
      fascicoloPrefetchRef.current.delete(fascicolo.id);
      const threadsData = await (prefetched ?? fetchFascicoloData(fascicolo.id, threadId ?? null));
      if (loadedEntityRef.current !== `fascicolo:${fascicolo.id}`) return;
      for (const thread of threadsData) {
        if (thread.messagesLoaded === false) continue;
        threadMessagesCacheRef.current.set(
          `${fascicolo.id}:${thread.threadId}`,
          thread.messages.map((message: Message) => ({ ...message, isHistorical: true }))
        );
      }
      setSessionTitle(fascicolo.title);
      if (threadsData.length > 0) {
        setThreads(threadsData.map((t: DBThreadPayload) => {
          let date = new Date();
          const dbDate: Timestamp = t.threadData?.updatedAt || t.threadData?.createdAt;
          if (dbDate) date = typeof dbDate.toDate === 'function' ? dbDate.toDate() : new Date();
          return { id: t.threadId, title: t.threadData?.title || "Conversazione", createdAt: date };
        }));
        const targetThreadId = threadId || threadsData[0].threadId;
        const activeThread = threadsData.find((t: DBThreadPayload) => t.threadId === targetThreadId) || threadsData[0];
        if (activeThread.messagesLoaded === false) {
          const loaded = await fetchSingleThreadMessages(fascicolo.id, activeThread.threadId);
          if (loadedEntityRef.current !== `fascicolo:${fascicolo.id}`) return;
          activeThread.messages = loaded;
          threadMessagesCacheRef.current.set(
            `${fascicolo.id}:${activeThread.threadId}`,
            loaded.map((message: Message) => ({ ...message, isHistorical: true }))
          );
        }
        loadedThreadRef.current = `${fascicolo.id}:${activeThread.threadId}`;
        setActiveThreadId(activeThread.threadId); setThreadTitle(activeThread.threadData?.title || "Conversazione");
        setMessages(activeThread.messages.map((m: Message) => ({ ...m, isHistorical: true })));
        if (!threadId) void navigate(`/fascicolo/${fascicolo.id}/${targetThreadId}`);
      } else {
        const newThreadUid = uuidv4();
        loadedThreadRef.current = `${fascicolo.id}:${newThreadUid}`;
        setThreads([{ id: newThreadUid, title: "Nuova conversazione", createdAt: new Date() }]);
        setMessages([]); setThreadTitle("Nuova conversazione"); void navigate(`/fascicolo/${fascicolo.id}/${newThreadUid}`);
      }
    } catch (error) {
      toast.error("Errore nel caricamento.");
      console.error(error);
      if (loadedEntityRef.current === `fascicolo:${fascicolo.id}`) {
        setMessages([]);
        setThreads([]);
      }
    } finally {
      if (loadedEntityRef.current === `fascicolo:${fascicolo.id}`) setIsLoadingSession(false);
    }
  }, [threadId, navigate]);

  useEffect(() => {
    const currentThreadKey = loadedThreadRef.current;
    if (
      fascicoloId &&
      activeThreadId &&
      currentThreadKey === `${fascicoloId}:${activeThreadId}`
    ) {
      threadMessagesCacheRef.current.set(currentThreadKey, messages);
    }

    if (!chatId && !fascicoloId) {
      setSessionType('seleziona');
      setIsSetupComplete(false);
      setIsLoadingSession(false);
      loadedEntityRef.current = null;
      loadedThreadRef.current = null;
      setIsReadOnly(false);
      return;
    }
    if (isNewFascicolo && fascicoloId && threadId) {
      const threadKey = `${fascicoloId}:${threadId}`;
      setSessionType("fascicolo");
      setIsSetupComplete(true);
      setIsLoadingSession(false);
      setIsReadOnly(false);
      setActiveThreadId(threadId);
      setThreads((currentThreads) => {
        if (currentThreads.some((thread) => thread.id === threadId)) return currentThreads;
        return [{ id: threadId, title: "Nuova conversazione", createdAt: new Date() }, ...currentThreads];
      });
      setThreadTitle((currentTitle) => currentTitle || "Nuova conversazione");
      if (!threadMessagesCacheRef.current.has(threadKey)) {
        threadMessagesCacheRef.current.set(threadKey, []);
      }
      loadedEntityRef.current = routeEntityKey;
      if (loadedThreadRef.current !== threadKey) {
        loadedThreadRef.current = threadKey;
        setMessages(threadMessagesCacheRef.current.get(threadKey) ?? []);
        setThreadTitle(
          threads.find((thread) => thread.id === threadId)?.title || "Nuova conversazione"
        );
      }
      return;
    }
    if (loadedEntityRef.current && loadedEntityRef.current !== routeEntityKey) {
      setIsLoadingSession(true);
      loadedEntityRef.current = null;
      loadedThreadRef.current = null;
      // Non svuotiamo messages durante il cambio rotta: il loader copre la UI
      // e i nuovi messaggi sostituiscono quelli vecchi tutti insieme.
    }

    if (!user?.uid) return;

    if (chatId) {
      setSessionType('temporanea');
      setIsSetupComplete(true);
      setIsReadOnly(false);
      const entityKey = `chat:${chatId}`;
      const chatToLoad = pastChats.find((chat) => chat.id === chatId);

      if (loadedEntityRef.current !== entityKey) {
        loadedEntityRef.current = entityKey;
        loadedThreadRef.current = null;

        // Una chat appena creata non esiste ancora nel DB: non facciamo una
        // lettura inutile e mostriamo subito la conversazione vuota.
        if (locallyCreatedChatIdsRef.current.delete(chatId)) {
          setSessionTitle("");
          setThreadTitle("");
          setThreads([]);
          setActiveThreadId(null);
          setMessages([]);
          setAttachedDocs([]);
          setIsLoadingSession(false);
        } else {
          void loadChatById(chatId, chatToLoad?.title ?? "");
        }
      } else if (chatToLoad) {
        // Il titolo può arrivare dopo i messaggi: aggiorniamolo senza ricaricare la chat.
        setSessionTitle((currentTitle) => currentTitle === chatToLoad.title ? currentTitle : chatToLoad.title);
      }
    } else if (fascicoloId) {
      setSessionType('fascicolo');
      setIsSetupComplete(true);
      if (threadId) setActiveThreadId(threadId);
      const entityKey = `fascicolo:${fascicoloId}`;

      // Per il fascicolo serve la metadata list (titolo e permessi), ma non
      // aspettiamo anche documenti e chat: il prefetch dei thread è già partito.
      if (!hasLoadedFascicoli) return;

      if (loadedEntityRef.current !== entityKey) {
        const fascicoloToLoad = pastFascicoli.find((fascicolo) => fascicolo.id === fascicoloId);
        if (fascicoloToLoad) {
          loadedEntityRef.current = entityKey;
          loadedThreadRef.current = null;
          setIsReadOnly(fascicoloToLoad.user !== user.uid);
          void loadPastFascicolo(fascicoloToLoad);
        } else {
          loadedEntityRef.current = entityKey;
          setMessages([]);
          setThreadTitle("");
          setIsReadOnly(false);
          setIsLoadingSession(false);
        }
      } else if (loadedEntityRef.current === entityKey && threadId) {
        const fascicoloMeta = pastFascicoli.find((fascicolo) => fascicolo.id === fascicoloId);
        if (fascicoloMeta) {
          setSessionTitle((currentTitle) => currentTitle === fascicoloMeta.title ? currentTitle : fascicoloMeta.title);
          setIsReadOnly(fascicoloMeta.user !== user.uid);
        }
        const threadKey = `${fascicoloId}:${threadId}`;
        if (loadedThreadRef.current !== threadKey) {
          loadedThreadRef.current = threadKey;
          const cachedMessages = threadMessagesCacheRef.current.get(threadKey);
          if (cachedMessages) {
            setActiveThreadId(threadId);
            setThreadTitle(threads.find((thread) => thread.id === threadId)?.title || "Conversazione");
            setMessages(cachedMessages);
          } else {
            setIsLoadingSession(true);
            void fetchSingleThreadMessages(fascicoloId, threadId).then((loaded: Message[]) => {
              if (loadedEntityRef.current !== entityKey || loadedThreadRef.current !== threadKey) return;
              const historical = loaded.map((message: Message) => ({ ...message, isHistorical: true }));
              threadMessagesCacheRef.current.set(threadKey, historical);
              setActiveThreadId(threadId);
              setThreadTitle(threads.find((thread) => thread.id === threadId)?.title || "Conversazione");
              setMessages(historical);
            }).catch((error: unknown) => {
              console.error("[ChatLoad] Errore caricamento thread:", error);
              if (loadedEntityRef.current === entityKey && loadedThreadRef.current === threadKey) {
                setMessages([]);
              }
              toast.error("Errore nel caricamento della conversazione.");
            }).finally(() => {
              if (loadedEntityRef.current === entityKey && loadedThreadRef.current === threadKey) {
                setIsLoadingSession(false);
              }
            });
          }
        }
      }
    }
  }, [
    chatId, 
    fascicoloId, 
    routeEntityKey,
    threadId, 
    pastChats,
    pastFascicoli,
    hasLoadedFascicoli,
    user?.uid,
    loadChatById,
    loadPastFascicolo,
    activeThreadId,
    messages,
    threads,
    isNewFascicolo
  ]);
  
  // Navigazione & Helpers
  const startTempChat = () => {
    const newChatId = uuidv4();
    locallyCreatedChatIdsRef.current.add(newChatId);
    // La chat nuova è vuota per definizione: la sua entità è pronta già prima
    // del cambio URL, evitando un frame con la sessione precedente.
    loadedEntityRef.current = `chat:${newChatId}`;
    loadedThreadRef.current = null;
    setSessionType('temporanea');
    setIsSetupComplete(true);
    setIsLoadingSession(false);
    void navigate(`/chat/${newChatId}`);
  };
  const startFascicoloSetup = (): void => { setSessionTitle(""); setThreadTitle(""); setSessionType('fascicolo'); setIsSetupComplete(false); void navigate('/crea-nuovo-fascicolo'); };
  const finalizeFascicoloCreation = () => { setIsSetupComplete(true); void navigate(`/fascicolo/${uuidv4()}/${uuidv4()}`); };
  const closeSession = () => void navigate(-1);
  const clearFilters = () => { setFilterGrado(""); setFilterSezione(""); setFilterTipo(""); setFilterTipologia(""); setStartDate(""); setEndDate(""); };
  const toggleDocSelection = (doc: AttachedDocument) => setAttachedDocs(prev => prev.find(d => d.id === doc.id) ? prev.filter(d => d.id !== doc.id) : [...prev, doc]);
  const removeAttachment = (id: string) => setAttachedDocs(prev => prev.filter(d => d.id !== id));

  const startThread = (selectedThreadId: string) => { if (!fascicoloId) return; setActiveThreadId(selectedThreadId); void navigate(`/fascicolo/${fascicoloId}/${selectedThreadId}`); };
  const createNewThread = () => {
    if (!fascicoloId) { toast.error("Nessun fascicolo attivo."); return; }
    const newThreadId = uuidv4();
    setMessages([]); setThreadTitle("Nuova conversazione"); setAttachedDocs([]); clearFilters();
    setThreads(prev => [{ id: newThreadId, title: "Nuova conversazione", createdAt: new Date() }, ...prev]);
    threadMessagesCacheRef.current.set(`${fascicoloId}:${newThreadId}`, []);
    loadedThreadRef.current = `${fascicoloId}:${newThreadId}`;
    setActiveThreadId(newThreadId); void navigate(`/fascicolo/${fascicoloId}/${newThreadId}`);
  };

  const convertChatToFascicolo = async (title: string) => {
    const finalTitle = title.trim() || sessionTitle.trim();
    if (!finalTitle || !chatId || !LEGAL_AGENT_ENDPOINT) { toast.error("Impossibile convertire la chat in fascicolo."); return; }
    setIsConverting(true);
    const newFascicoloId = uuidv4(); const newThreadId = chatId;
    try {
      const { getSecurityTokens } = await import('@/infrastructure/security');
      const { authToken, appCheckToken } = await getSecurityTokens();
      const headers: HeadersInit = { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` };
      if (appCheckToken) headers['X-Firebase-AppCheck'] = appCheckToken;
      const response = await fetch(LEGAL_AGENT_ENDPOINT, { method: 'POST', headers, body: JSON.stringify({ action: 'migrate', old_chat_uuid: chatId, new_fascicolo_uuid: newFascicoloId, title: finalTitle, metadatiFascicolo: {} }) });
      if (!response.ok) throw new Error(`Errore migrazione. Status: ${response.status}`);
      // Ricarica completa: il nuovo fascicolo non è nell'archivio già caricato, serve rileggere thread e metadati.
      window.location.assign(`/fascicolo/${newFascicoloId}/${newThreadId}`);
    } catch (error) { console.error('🚨 Errore:', error); toast.error("Errore durante la conversione in fascicolo."); setIsConverting(false); }
  };

  const handleSourceClick = async (e: React.MouseEvent, source: Source) => {
      e.stopPropagation();
      if (source._type === 'web_search' && source.url_riferimento) { window.open(source.url_riferimento, '_blank', 'noopener,noreferrer'); return; }
      try {
        const docId = source.documento_id; if(!docId) throw new Error("Documento non identificato");
        const basePath = (source._type === 'document_chunk' || !!source.id_fascicolo) ? "documento" : "giurisprudenza";
        window.open(`/${basePath}/${docId}`, window.innerWidth < 768 ? "_self" : "_blank", "noopener,noreferrer");
      } catch (error) { console.error(error); } 
  };

  // La readiness è calcolata anche dagli ID della rotta, non soltanto dagli
  // state aggiornati negli effect. In questo modo un cambio chat/thread blocca
  // il rendering già al primo render della nuova URL.
  const expectedThreadKey = fascicoloId && threadId
    ? `${fascicoloId}:${threadId}`
    : null;

  const isSessionReady = !routeEntityKey || (
    loadedEntityRef.current === routeEntityKey &&
    (!expectedThreadKey || loadedThreadRef.current === expectedThreadKey) &&
    !isLoadingSession &&
    !isLoadingData
  );

  const getSeoData = () => {
    switch(sessionType) {
      case 'storico': return { title: "Archivio | Jurio", desc: "Consultazioni passate." };
      case 'fascicolo': case 'temporanea': return { title: "Consulente Legale | Jurio", desc: "Analisi in corso." };
      default: return { title: "Consultazione | Jurio", desc: "Ricerca AI." };
    }
  };

  // Contesto per il feedback sulle risposte (task 9): chat oppure fascicolo + thread attivo.
  const feedbackThreadId = activeThreadId || threadId;
  const answerFeedbackContext: AnswerFeedbackContext | null =
    sessionType === "fascicolo"
      ? (fascicoloId && feedbackThreadId ? { fascicoloId, threadId: feedbackThreadId } : null)
      : (chatId ? { chatId } : null);

  return {
    answerFeedbackContext,
    sessionType, setSessionType, isSetupComplete, setIsSetupComplete,
    isConverting, setIsConverting, messages, setMessages,
    inputValue, setInputValue, activeSourceId, setActiveSourceId,
    agentState, isStreaming, agentStatusText, showFilters, setShowFilters,
    showDocsModal, setShowDocsModal, attachedDocs, setAttachedDocs,
    filterState, setFilterState, activeFiltersCount, clearFilters,
    messagesEndRef, handleSendMessage, handleContinue, handleRegenerate, handleStop, regenerableId, toggleDocSelection, removeAttachment, loadPastFascicolo, loadPastChat,
    seo: getSeoData(), startTempChat, startFascicoloSetup, finalizeFascicoloCreation, convertChatToFascicolo, closeSession,
    createNewThread, sessionTitle, setSessionTitle, threadTitle, setThreadTitle, 
    threads, activeThreadId, archiveDocs, pastFascicoli, pastChats, isLoadingData, isLoadingSession, isSessionReady, processFilesParallel, isProcessingFiles,
    handleSourceClick, showTitleModal, setShowTitleModal, startThread, denyOpen, denyReason, closeDeny,
    renameFascicolo, renameChat, deleteChat, deleteFascicolo, deleteThread, renameThread,
    handleToggleFascicoloLink, handleDeleteDocumento, handleRenameDocumento,
    setActiveQuote, activeQuote, isReadOnly,
  };
};