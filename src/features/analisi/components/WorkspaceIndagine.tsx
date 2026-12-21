import React, { useState, useRef, useEffect } from "react";
import toast from "react-hot-toast";
import { motion, type Variants, useReducedMotion } from "framer-motion";
import { useDeepAnalysisSession } from "../hooks/useDeepAnalysis";
import { ReportSintesi } from "./ReportSintesi";
import { WorkspaceHeader } from "./WorkspaceHeader";
import { DraftPhase } from "./DraftPhase";
import { ReviewPhase } from "./ReviewPhase";
import { AccessDenied } from "@/shared/components/AccessDenied";
import { ConfirmModal } from "@/shared/components/ConfirmModal";
import { ATTACHMENT_REQUIRED_ERROR } from "../utils/attachmentMention";
import type { AttachedDocument } from "@/interfaces/interfaces";
import type { DeepAnalysisConfig, PrecedenteReperito } from "../hooks/types";
import { AI_CONTENT_ATTRIBUTES, AI_INTERACTION_NOTICE } from "@/shared/services/aiDisclosure";

interface Props {
  sessioneId: string | null;
  onSessionCreated: (id: string) => void;
  configurazione: DeepAnalysisConfig;
  attachedDocs: AttachedDocument[];
  onDropFiles?: (files: File[]) => void;
  onOpenDocsModal: () => void;
  onRemoveAttachment: (id: string) => void;
  onSyncDocs: (docs: AttachedDocument[]) => void;
}

const containerVariants: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.12,
      delayChildren: 0.08,
    },
  },
};

const blockVariants: Variants = {
  hidden: { opacity: 0, y: 20 },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.45,
      ease: [0.22, 1, 0.36, 1],
    },
  },
};

export const WorkspaceIndagine: React.FC<Props> = ({
  sessioneId,
  onSessionCreated,
  configurazione,
  attachedDocs,
  onDropFiles,
  onOpenDocsModal,
  onSyncDocs,
}) => {
  const {
    activeSession,
    isProcessing,
    updateTitle,
    toggleEsclusionePrecedente,
    avviaRicercaPrecedenti,
    avviaIntegrazioneRicerca,
    avviaGenerazioneSintesi,
    isCompleted,
    isAccessDenied,
    accessDeniedReason,
    closeAccessDenied
  } = useDeepAnalysisSession(sessioneId);

  const reduceMotion = useReducedMotion();
  const [titoloLocale, setTitoloLocale] = useState<string | null>(null);
  const [quesitoLocale, setQuesitoLocale] = useState<string | null>(null);
  const [isEditingTitle, setIsEditingTitle] = useState(false);

  const [mostraHitlBox, setMostraHitlBox] = useState(false);
  const [direttivaPersonalizzata, setDirettivaPersonalizzata] = useState("");
  const [messaggioEsito, setMessaggioEsito] = useState<{ tipo: 'info' | 'success'; testo: string } | null>(null);
  const previousJobRef = useRef<{ id: string; status: string } | null>(null);

  const titoloEditabile = titoloLocale !== null ? titoloLocale : (activeSession?.title || "Approfondimento Giurisprudenziale");
  const quesito = quesitoLocale !== null ? quesitoLocale : (activeSession?.promptOriginale || "");

  const [prevSessionId, setPrevSessionId] = useState(sessioneId);

  if (prevSessionId !== sessioneId) {
    setPrevSessionId(sessioneId);
    setTitoloLocale(null);
    setQuesitoLocale(null);
    setIsEditingTitle(false);
    setMostraHitlBox(false);
    setDirettivaPersonalizzata("");
    setMessaggioEsito(null);
  }

  useEffect(() => {
    if (activeSession?.documentiAllegati && activeSession.documentiAllegati.length > 0) {
      onSyncDocs(activeSession.documentiAllegati as unknown as AttachedDocument[]);
    } else {
      onSyncDocs([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSession?.id]);

  useEffect(() => {
    const job = activeSession?.job;
    if (!job) return;

    const previous = previousJobRef.current;
    if (previous?.id === job.id && previous.status !== job.status) {
      if (job.status === "completed") {
        toast.success("Il risultato dell'approfondimento è pronto.");
      } else if (job.status === "failed") {
        toast.error("L'elaborazione non è riuscita. Puoi riprovare dall'indagine.");
      }
    }
    previousJobRef.current = { id: job.id, status: job.status };
  }, [activeSession?.job]);

  const handleSalvaTitolo = async () => {
    setIsEditingTitle(false);
    if (activeSession && titoloEditabile.trim() !== activeSession.title) {
      void updateTitle(titoloEditabile.trim());
    }
  };

  const handleApriHitlConPreset = (preset: string) => {
    setDirettivaPersonalizzata(preset);
    setMostraHitlBox(true);
    setMessaggioEsito(null);
  };

  const handleEseguiRicercaConLog = async (confirmNoAttachment = false) => {
    if (!quesito.trim()) return;
    try {
      await avviaRicercaPrecedenti(quesito, configurazione, attachedDocs, onSessionCreated, confirmNoAttachment);
    } catch (err: unknown) {
      if (err instanceof Error && err.message === ATTACHMENT_REQUIRED_ERROR) {
        setAllegatoMancante(true);
        return;
      }
      const errorMsg = err instanceof Error ? err.message : "Errore imprevisto durante l'indagine.";
      console.error("Dettaglio errore:", err);
      toast.error(errorMsg);
    }
  };

  const handleEseguiHitlAction = async () => {
    if (!direttivaPersonalizzata.trim()) return;
    const direttivaInvio = direttivaPersonalizzata;
    setMostraHitlBox(false);
    setDirettivaPersonalizzata("");
    setMessaggioEsito(null);

    try {
      await avviaIntegrazioneRicerca(direttivaInvio);
      setMessaggioEsito({ tipo: "info", testo: "Approfondimento avviato. Puoi continuare a usare Jurio; riceverai una notifica al completamento." });
    } catch (err: unknown) {
      console.error(err);
      const errorMsg = err instanceof Error ? err.message : "Errore imprevisto durante l'approfondimento.";
      toast.error(errorMsg);
    }
  };

  const handleGeneraSintesi = async () => {
    await avviaGenerazioneSintesi();
  };

  const [allegatoMancante, setAllegatoMancante] = useState(false);

  const fontiFav = activeSession?.mappaDialettica?.orientamentoFavorevole?.fonti || [];
  const fontiCont = activeSession?.mappaDialettica?.orientamentoContrario?.fonti || [];
  const tutteLeFonti: PrecedenteReperito[] = [...fontiFav, ...fontiCont];
  const fontiApprovateCount = tutteLeFonti.filter((p: PrecedenteReperito) => !p.escluso).length;

  return (
    <section className="relative flex-1 flex flex-col h-full overflow-hidden bg-(--color-bg) print:h-auto print:overflow-visible print:block">
      {/* Sfondo sfocato circolare al centro */}
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
        initial={reduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: reduceMotion ? 0 : 0.6, ease: "easeOut" }}
      >
        <div className="absolute -top-20 left-1/2 h-64 w-64 -translate-x-1/2 rounded-full bg-(--color-primary)/10 blur-3xl" />
      </motion.div>

      <ConfirmModal
        isOpen={allegatoMancante}
        title="Allegato mancante"
        message="Il quesito fa riferimento a un allegato, ma non hai allegato alcun documento. Allega il file con il pulsante «Allegati» oppure conferma che non esiste e avvia l'indagine sul solo testo del quesito."
        confirmText="Avvia senza allegato"
        cancelText="Allego il file"
        onConfirm={() => {
          setAllegatoMancante(false);
          void handleEseguiRicercaConLog(true);
        }}
        onCancel={() => setAllegatoMancante(false)}
      />

      {/* 🛡️ Access Gate attivabile in caso di 401/403 o permessi negati */}
      {isAccessDenied && <AccessDenied reason={accessDeniedReason} onClose={accessDeniedReason ? closeAccessDenied : undefined} />}

      <div className="relative z-10 print:hidden">
        <WorkspaceHeader
          activeSession={activeSession}
          titoloEditabile={titoloEditabile}
          isEditingTitle={isEditingTitle}
          setIsEditingTitle={setIsEditingTitle}
          setTitoloLocale={setTitoloLocale}
          handleSalvaTitolo={handleSalvaTitolo}
          isProcessing={isProcessing}
        />
      </div>

      <motion.div
        variants={containerVariants}
        initial={reduceMotion ? "visible" : "hidden"}
        animate="visible"
        className="relative z-10 flex-1 overflow-y-auto scrollbar-thin print:overflow-visible print:h-auto print:block"
      >
        <motion.div
          variants={blockVariants}
          className="max-w-6xl mx-auto py-8 px-4 sm:px-6 pb-32 space-y-8 print:py-0 print:pb-0"
        >
          {(!activeSession || activeSession.status === "draft") && !isCompleted && (
            <DraftPhase
              quesito={quesito}
              setQuesito={setQuesitoLocale}
              isProcessing={isProcessing}
              onEseguiRicerca={() => void handleEseguiRicercaConLog()}
              onDropFiles={onDropFiles}
              onOpenDocsModal={onOpenDocsModal}
              configurazione={configurazione}
              documentiAllegatiCount={attachedDocs.length}
            />
          )}

          {(activeSession?.job?.status === "queued" || activeSession?.job?.status === "processing") && (
            <section className="flex items-start gap-3 rounded-lg border border-blue-500/30 bg-blue-500/5 p-4 shadow-sm" role="status" aria-live="polite">
              <div className="mt-0.5 h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-blue-500" />
              <div>
                <p className="text-sm font-medium text-(--color-text)">
                  {activeSession.job.status === "queued" ? "Analisi in coda" : "Analisi in corso"}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-(--color-muted) font-light">
                  {activeSession.progress?.message || "Stiamo elaborando la tua indagine."}
                  {" "}Puoi chiudere questa pagina: il lavoro prosegue sui nostri server.
                </p>
              </div>
            </section>
          )}

          {activeSession?.job?.status === "failed" && (
            <section className="rounded-lg border border-red-500/30 bg-red-500/5 p-4 shadow-sm" role="alert">
              <p className="text-sm font-medium text-(--color-text)">Elaborazione non completata</p>
              <p className="mt-1 text-xs text-(--color-muted) font-light">
                {activeSession.progress?.message || "Puoi riprovare l'analisi o la sintesi."}
              </p>
            </section>
          )}

          {activeSession?.status === "review" && activeSession?.mappaDialettica && !isCompleted && (
            // AI Act, art. 50: inquadramento e mappa dialettica sono generati dall'AI.
            <div {...AI_CONTENT_ATTRIBUTES} className="space-y-3">
            <p className="text-[11px] text-(--color-muted)" role="note">{AI_INTERACTION_NOTICE}</p>
            <ReviewPhase
              activeSession={activeSession}
              messaggioEsito={messaggioEsito}
              setMessaggioEsito={setMessaggioEsito}
              onApriHitlPreset={handleApriHitlConPreset}
              toggleEsclusionePrecedente={toggleEsclusionePrecedente}
              mostraHitlBox={mostraHitlBox}
              setMostraHitlBox={setMostraHitlBox}
              direttivaPersonalizzata={direttivaPersonalizzata}
              setDirettivaPersonalizzata={setDirettivaPersonalizzata}
              handleEseguiHitlAction={handleEseguiHitlAction}
              isProcessing={isProcessing}
              avviaGenerazioneSintesi={handleGeneraSintesi}
              fontiApprovateCount={fontiApprovateCount}
            />
            </div>
          )}

          {((activeSession?.status === "completed" || isCompleted) && activeSession?.sintesiStrategica) && (
            <ReportSintesi session={activeSession} />
          )}
        </motion.div>
      </motion.div>
    </section>
  );
};