import { useState, useEffect } from "react";
import { readPlanDenialReason } from "@/shared/services/planDenial";
import { fetchWithSecurity } from "@/config/apiClient";
import { type PromptBuilderForm } from "@/interfaces/interfaces";
import { toast } from "react-hot-toast";
import {
  type SavedPrompt,
  type WordPromptType,
  WORD_PROMPT_LIMITS,
  isPlaybookPrompt,
  isWordOnlyPrompt,
  isWritingPrompt,
} from "@/interfaces/interfaces";
import {
  getFirestore,
  collection,
  onSnapshot,
  doc,
  deleteDoc,
  orderBy,
  query,
  updateDoc,
} from "firebase/firestore";
import { getAuth } from "firebase/auth";
import { getPrompt } from "@/config/env";
import { useNavigate, useLocation } from 'react-router-dom'; 

const PROMPT_ENDPOINT = getPrompt();

export const usePromptGenerator = () => {
  const [generatedPrompt, setGeneratedPrompt] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isAccessDenied, setIsAccessDenied] = useState(false);
  // Spiegazione del server quando la creazione prompt non è inclusa nel piano.
  const [accessDeniedReason, setAccessDeniedReason] = useState<string | null>(null);
  const closeAccessDenied = () => { setIsAccessDenied(false); setAccessDeniedReason(null); };
  const [error, setError] = useState<string | null>(null);

  const generatePrompt = async (data: PromptBuilderForm) => {
    setIsGenerating(true);
    setGeneratedPrompt(null);
    setIsAccessDenied(false);
    setError(null);
    
    try {
      if (!PROMPT_ENDPOINT) {
        throw new Error("L'endpoint di generazione non è configurato.");
      }
      const response = await fetchWithSecurity(PROMPT_ENDPOINT, {
        title: data.title,
        objective: data.objective,
        notes: data.notes,
        fields: data.fields
      });

      if (response.status === 403) {
        setAccessDeniedReason(await readPlanDenialReason(response));
        setIsAccessDenied(true);
        return;
      }

      if (!response.ok) throw new Error("Errore di comunicazione con i server.");
      if (!response.body) throw new Error("Risposta vuota dal server.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let done = false;

      while (!done) {
        const { value, done: readerDone } = await reader.read();
        done = readerDone;

        if (value) {
          const chunkString = decoder.decode(value, { stream: true });
          const lines = chunkString.split("\n");
          
          for (const line of lines) {
            if (line.startsWith("data: ")) {
              const dataStr = line.substring(6).trim();
              if (dataStr === "[DONE]") break;

              try {
                const parsed = JSON.parse(dataStr);
                if (parsed.result) {
                  setGeneratedPrompt(parsed.result);
                  toast.success("Modello creato con successo!");
                }
                if (parsed.error) throw new Error(parsed.error.message);
              } catch (parseError) {
                console.warn("Errore parsing chunk SSE:", parseError);
              }
            }
          }
        }
      }
    } catch (err: unknown) {
      console.error(err);
      const errorMessage = err instanceof Error ? err.message : "Si è verificato un errore imprevisto.";
      setError(errorMessage);
      toast.error("Elaborazione interrotta.");
    } finally {
      setIsGenerating(false);
    }
  };

  const clearPrompt = () => setGeneratedPrompt(null);
  const clearError = () => setError(null);

  return { generatedPrompt, isGenerating, isAccessDenied, accessDeniedReason, closeAccessDenied, error, generatePrompt, clearPrompt, clearError };
};

export const usePromptDashboard = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const view = location.hash.includes("crea") ? "create" : "list";
  const [selectedTemplate, setSelectedTemplate] = useState<SavedPrompt | undefined>(undefined);

  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  // Prompt dell'add-in Word (istruzioni di scrittura e playbook): elencati e gestiti a parte.
  const [writingPrompts, setWritingPrompts] = useState<SavedPrompt[]>([]);
  const [playbookPrompts, setPlaybookPrompts] = useState<SavedPrompt[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [promptToDeleteId, setPromptIdToDelete] = useState<string | null>(null);

  const auth = getAuth();
  const db = getFirestore();

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;

    const promptsRef = collection(db, "register", user.uid, "prompts");
    const q = query(promptsRef, orderBy("createdAt", "desc"));

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const fetchedPrompts = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as SavedPrompt[];
      
      setPrompts(fetchedPrompts.filter((p) => !isWordOnlyPrompt(p)));
      setWritingPrompts(fetchedPrompts.filter(isWritingPrompt));
      setPlaybookPrompts(fetchedPrompts.filter(isPlaybookPrompt));
      setIsLoading(false);
    }, (error) => {
      console.error("Errore fetch prompts:", error);
      toast.error("Impossibile caricare l'archivio prompt.");
      setIsLoading(false);
    });

    return () => unsubscribe();
  }, [auth.currentUser, db]);

  const requestDelete = (id: string) => {
    setPromptIdToDelete(id);
    setIsDeleteModalOpen(true);
  };

  const cancelDelete = () => {
    setPromptIdToDelete(null);
    setIsDeleteModalOpen(false);
  };

  const confirmDelete = async () => {
    const user = auth.currentUser;
    if (!user || !promptToDeleteId) return;

    try {
      await deleteDoc(doc(db, "register", user.uid, "prompts", promptToDeleteId));
      toast.success("Prompt eliminato con successo.");
    } catch (error) {
      console.error("Errore cancellazione:", error);
      toast.error("Errore durante l'eliminazione.");
    } finally {
      setIsDeleteModalOpen(false);
      setPromptIdToDelete(null);
    }
  };

  /**
   * Modifica titolo, obiettivo e testo di un prompt dell'add-in Word (istruzione di scrittura o
   * playbook): le regole Firestore ammettono solo questo e solo per questi tipi.
   */
  const updateWordPrompt = async (
    id: string,
    title: string,
    objective: string,
    content: string
  ): Promise<boolean> => {
    const user = auth.currentUser;
    const t = title.trim();
    const o = objective.trim();
    const c = content.trim();
    const playbook = playbookPrompts.some((p) => p.id === id);
    if (!user) return false;
    if (!t || !o || !c) {
      toast.error(
        playbook
          ? "Titolo, obiettivo e criteri del playbook sono obbligatori."
          : "Titolo, obiettivo e testo dell'istruzione sono obbligatori."
      );
      return false;
    }
    if (
      t.length > WORD_PROMPT_LIMITS.titleChars ||
      o.length > WORD_PROMPT_LIMITS.objectiveChars ||
      c.length > WORD_PROMPT_LIMITS.contentChars
    ) {
      toast.error(
        `Massimo ${WORD_PROMPT_LIMITS.titleChars} caratteri per il titolo, ${WORD_PROMPT_LIMITS.objectiveChars} per l'obiettivo e ${WORD_PROMPT_LIMITS.contentChars} per il testo.`
      );
      return false;
    }
    try {
      await updateDoc(doc(db, "register", user.uid, "prompts", id), { title: t, objective: o, content: c });
      toast.success(playbook ? "Playbook aggiornato." : "Istruzione aggiornata.");
      return true;
    } catch (error) {
      console.error("Errore aggiornamento prompt Word:", error);
      toast.error(
        playbook ? "Errore durante il salvataggio del playbook." : "Errore durante il salvataggio dell'istruzione."
      );
      return false;
    }
  };

  const promptToDelete = [...prompts, ...writingPrompts, ...playbookPrompts].find((p) => p.id === promptToDeleteId);
  /** Tipo del prompt da eliminare, per i testi del modale (null = prompt di analisi). */
  const deletingWordPromptType: WordPromptType | null = promptToDelete
    ? isWritingPrompt(promptToDelete)
      ? "scrittura"
      : isPlaybookPrompt(promptToDelete)
        ? "playbook"
        : null
    : null;

  const handleOpenCreator = (template?: SavedPrompt) => {
      if (template) {
        setSelectedTemplate({
          ...template,
          title: `${template.title} (Copia)`
        });
      } else {
        setSelectedTemplate(undefined);
      }
      void navigate("#crea");
    };

  const handleBackToList = () => {
    setSelectedTemplate(undefined);
    if (location.hash.includes("crea")) {
      void navigate(location.pathname);
    }
  };

  return {
    view,
    prompts,
    writingPrompts,
    playbookPrompts,
    isLoading,
    selectedTemplate,
    isDeleteModalOpen,
    deletingWordPromptType,
    updateWordPrompt,
    handleOpenCreator,
    handleBackToList,
    requestDelete,
    confirmDelete,
    cancelDelete
  };
};