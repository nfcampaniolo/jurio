import React, { useEffect, useState } from "react";
import { PromptList } from "@/features/prompt/components/PromptList";
import { PromptCreator } from "@/features/prompt/components/PromptCreator";
import { WordPromptList } from "@/features/prompt/components/WordPromptList";
import { WORD_PROMPT_SECTIONS } from "@/features/prompt/wordPromptSections";
import { ConfirmModal } from "@/shared/components/ConfirmModal";
import { usePromptDashboard } from "@/features/prompt/hooks/usePromptGenerator";
import { SEO } from "@/shared/components/SEO";
import { motion, AnimatePresence, useReducedMotion, type TargetAndTransition, type Transition } from "framer-motion";
import { FaShieldAlt, FaArrowLeft, FaInfoCircle, FaFolderOpen, FaChevronRight } from "react-icons/fa";

/** Testi del modale di eliminazione per tipo di prompt. */
const DELETE_COPY = {
  prompt: {
    title: "Elimina Prompt Personalizzato",
    message:
      "Confermi l'eliminazione definitiva del prompt dal tuo archivio? La rimozione interromperà le automazioni collegate a questo schema di analisi.",
  },
  scrittura: {
    title: "Elimina Istruzione di Scrittura",
    message:
      "Confermi l'eliminazione definitiva dell'istruzione? Non sarà più disponibile nella Redazione con fonti dell'add-in Word.",
  },
  playbook: {
    title: "Elimina Playbook",
    message:
      "Confermi l'eliminazione definitiva del playbook? Non sarà più disponibile nella Revisione con semaforo dell'add-in Word.",
  },
} as const;

export const PromptDashboard: React.FC = () => {
  const shouldReduceMotion = useReducedMotion();
  const [showGuideTooltip, setShowGuideTooltip] = useState(false);
  
  // Traccia se l'utente è arrivato saltando la lista
  const [directEntry, setDirectEntry] = useState(false);

  const {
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
  } = usePromptDashboard();

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.hash.includes("#crea")) {
      setDirectEntry(true); // Memorizza che siamo entrati direttamente nel form
      handleOpenCreator();
      // Pulisce l'URL per evitare refresh accidentali
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); 

  // Dai link "Gestisci" dell'add-in Word: porta in vista istruzioni o playbook a caricamento concluso.
  useEffect(() => {
    if (isLoading || view !== "list" || typeof window === "undefined") return;
    const anchor = Object.values(WORD_PROMPT_SECTIONS).find((s) => window.location.hash === `#${s.anchor}`)?.anchor;
    if (anchor) document.getElementById(anchor)?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [isLoading, view]);

  // Gestore super-intelligente della navigazione
  const handleGoBack = () => {
    if (view === "create") {
      if (directEntry) {
        // Se è entrato saltando la lista, chiudere il form lo riporta al profilo
        window.location.href = "/profilo";
      } else {
        // Se ha aperto il form dalla lista interna, lo riporta alla lista
        handleBackToList();
      }
    } else {
      // Se è nella lista e clicca indietro, torna al profilo
      window.location.href = "/profilo";
    }
  };

  const animationProps = {
    initial: shouldReduceMotion ? false : ({ opacity: 0, y: 10 } as TargetAndTransition),
    animate: shouldReduceMotion ? {} : ({ opacity: 1, y: 0 } as TargetAndTransition),
    exit: shouldReduceMotion ? {} : ({ opacity: 0, y: -10 } as TargetAndTransition),
    transition: shouldReduceMotion ? {} : ({ duration: 0.22, ease: "easeOut" } as Transition),
  };

  const pageTitle = view === "create"
    ? selectedTemplate
      ? "Modifica Prompt Personalizzato"
      : "Nuova Regola di Estrazione"
    : "Prompting Personalizzato - Archivio";

  return (
    <div className="w-full min-h-screen bg-(--color-bg) text-(--color-text) relative overflow-hidden">
      <SEO
        title={pageTitle}
        description="Crea, personalizza e gestisci le regole di estrazione e i prompt per l'analisi documentale su Jurio."
        path="/profilo/prompt-builder"
        noIndex
      />

      {/* BARRA SUPERIORE ISTITUZIONALE & BREADCRUMB */}
      <div className="border-b border-(--color-border) bg-(--color-surface)/70 backdrop-blur-md sticky top-0 z-30 transition-colors">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          
          <div className="flex items-center gap-2 text-xs text-(--color-muted)">
            <button 
              type="button"
              onClick={handleGoBack}
              className={`group flex items-center gap-2 font-medium transition-all duration-200 cursor-pointer ${
                view === "create" 
                  ? "text-(--color-text) hover:opacity-80" 
                  : "text-(--color-muted) hover:text-(--color-text)"
              }`}
              title={view === "create" && !directEntry ? "Torna all'archivio prompt" : "Torna al profilo principale"}
            >
              <span className="p-1 rounded-sm bg-(--color-bg) border border-(--color-border) group-hover:border-(--color-text) transition-colors">
                <FaArrowLeft className="w-2.5 h-2.5 transition-transform duration-200 group-hover:-translate-x-0.5" />
              </span>
              <span className="tracking-wide">
                {/* Etichetta dinamica a seconda del percorso fatto */}
                {view === "create" && !directEntry ? "Archivio Prompt" : "Torna al Profilo"}
              </span>
            </button>

            <FaChevronRight className="w-2 h-2 opacity-40" />
            
            {view === "create" ? (
              <span className="font-semibold text-(--color-text) tracking-wide">
                {selectedTemplate ? "Duplica / Modifica Modello" : "Nuova Regola di Estrazione"}
              </span>
            ) : (
              <span className="font-semibold text-(--color-text) tracking-wide flex items-center gap-1.5">
                <FaFolderOpen className="w-3 h-3 opacity-75" />
                Archivio Prompt
              </span>
            )}
          </div>

          <div className="flex items-center gap-3">
            <div 
              className="relative flex items-center gap-1.5 px-2.5 py-1 rounded-sm bg-(--color-bg) border border-(--color-border) text-[11px] font-medium text-(--color-muted) cursor-help transition-all duration-200 hover:border-(--color-text) hover:text-(--color-text)"
              onMouseEnter={() => setShowGuideTooltip(true)}
              onMouseLeave={() => setShowGuideTooltip(false)}
            >
              <FaShieldAlt className="w-3 h-3 text-(--color-primary) opacity-90" />
              <span className="hidden sm:inline tracking-wider uppercase text-[10px]">GDPR & E2E Encrypted</span>

              <AnimatePresence>
                {showGuideTooltip && (
                  <motion.div
                    initial={{ opacity: 0, y: 4, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 4, scale: 0.96 }}
                    transition={{ duration: 0.15 }}
                    className="absolute right-0 top-full mt-2 w-72 p-3 bg-(--color-surface) border border-(--color-border) rounded-md shadow-(--shadow-soft) text-[11px] text-(--color-text) z-50 pointer-events-none"
                  >
                    <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[9px] text-(--color-muted) mb-1">
                      <FaInfoCircle className="text-(--color-primary)" /> Riservatezza Istituzionale
                    </div>
                    Le direttive personalizzate non vengono condivise con i modelli pubblici e rimangono circoscritte al perimetro protetto del tuo profilo.
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

        </div>
      </div>

      {view === "list" && prompts.length > 0 && (
        <div className="max-w-7xl mx-auto px-4 sm:px-6 pt-6">
          <div className="group relative flex items-start sm:items-center justify-between gap-3 px-4 py-3 bg-(--color-surface) border border-(--color-border) hover:border-(--color-text)/40 rounded-lg shadow-xs transition-all duration-200">
            <div className="flex items-center gap-2.5">
              <span className="w-2 h-2 rounded-full bg-(--color-primary) shrink-0 group-hover:scale-125 transition-transform duration-200" />
              <p className="text-xs text-(--color-muted) group-hover:text-(--color-text) transition-colors">
                <span className="font-semibold text-(--color-text)">Regole attive per l'analisi:</span> Seleziona un modello per riutilizzare la struttura logica o creane uno nuovo per standardizzare l'estrazione dai tuoi atti.
              </p>
            </div>
            <span className="hidden md:inline text-[10px] uppercase font-bold tracking-widest text-(--color-muted) opacity-60 group-hover:opacity-100 transition-opacity shrink-0">
              Ambiente di Produzione
            </span>
          </div>
        </div>
      )}

      <main className="py-6 sm:py-8 px-4 sm:px-6">
        {/* Rimosso initial={false} da AnimatePresence per far triggerare l'animazione al primo ingresso */}
        <AnimatePresence mode="wait">
          {view === "list" ? (
            <motion.div key="list" {...animationProps}>
              <PromptList 
                prompts={prompts} 
                isLoading={isLoading}
                onCreateNew={handleOpenCreator} 
                onDelete={requestDelete}
              />
              {!isLoading && (
                <>
                  <WordPromptList
                    type="playbook"
                    prompts={playbookPrompts}
                    onUpdate={updateWordPrompt}
                    onDelete={requestDelete}
                  />
                  <WordPromptList
                    type="scrittura"
                    prompts={writingPrompts}
                    onUpdate={updateWordPrompt}
                    onDelete={requestDelete}
                  />
                </>
              )}
            </motion.div>
          ) : (
            <motion.div key="create" {...animationProps}>
              <PromptCreator 
                onBack={handleGoBack} 
                template={selectedTemplate}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      <ConfirmModal
        isOpen={isDeleteModalOpen}
        title={DELETE_COPY[deletingWordPromptType ?? "prompt"].title}
        message={DELETE_COPY[deletingWordPromptType ?? "prompt"].message}
        confirmText="Elimina definitivamente"
        cancelText="Annulla"
        onConfirm={confirmDelete}
        onCancel={cancelDelete}
      />
      
    </div>
  );
};

export default PromptDashboard;