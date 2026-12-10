import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { FiMaximize2, FiX } from "react-icons/fi";
import { DocumentActions } from "./DocumentActions";
import { useTestoIntegrale } from "@/features/document/hooks/useTestoIntegrale";
import type { SentenceTextBlock } from "@/shared/services/sentenceText";

interface TestoIntegraleSidebarProps {
  id: string;
  uid: string;
  share?: boolean;
}

const TestoBlocks: React.FC<{ blocks: SentenceTextBlock[] }> = ({ blocks }) => (
  <div className="mx-auto max-w-[72ch] space-y-3.5 text-[0.95rem] leading-7 text-(--color-text) text-left sm:text-justify">
    {blocks.map((block, i) =>
      block.type === "heading" ? (
        <h3
          key={i}
          className="pt-3 text-center text-xs font-bold uppercase tracking-widest text-(--color-text)"
        >
          {block.text}
        </h3>
      ) : (
        <p key={i} className="font-light">
          {block.text}
        </p>
      )
    )}
  </div>
);

const AVVISO =
  "Testo estratto dal provvedimento e anonimizzato automaticamente: i nomi delle persone fisiche sono sostituiti con [omissis]. Il filtro è euristico e il testo non sostituisce la copia ufficiale.";

/**
 * Testo integrale del provvedimento, ripulito e anonimizzato, mostrato al posto
 * dell'anteprima PDF quando il file originale non può essere visualizzato.
 */
export const TestoIntegraleSidebar: React.FC<TestoIntegraleSidebarProps> = ({ id, uid, share }) => {
  const { status, blocks } = useTestoIntegrale(id, true);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    // blocca lo scroll della pagina sotto il pop-up
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [expanded]);

  return (
    <div className="w-full lg:w-[48%] 2xl:w-[52%] shrink-0 lg:sticky lg:top-4 flex flex-col gap-4">
      <div className="flex flex-col items-center gap-3">
        <DocumentActions share={share} uid={uid} id={id} />
      </div>

      <div className="w-full">
        <div className="relative overflow-hidden rounded-lg border border-(--color-border) bg-(--color-surface) shadow-(--shadow-soft)">
          <div className="absolute top-0 left-0 right-0 h-0.75 bg-(--color-primary) opacity-90 z-20" />

          <div className="flex items-center gap-2 px-4 py-3 border-b border-(--color-border) bg-(--color-bg) mt-1">
            <span className="h-2.5 w-2.5 rounded-full border border-(--color-border) bg-(--color-surface)" />
            <span className="h-2.5 w-2.5 rounded-full border border-(--color-border) bg-(--color-surface)" />
            <span className="h-2.5 w-2.5 rounded-full border border-(--color-border) bg-(--color-surface)" />
            <div className="ml-2 text-xs font-medium text-(--color-muted) truncate">Estratto anonimizzato</div>
            {status === "ready" && (
              <button
                type="button"
                onClick={() => setExpanded(true)}
                className="ml-auto inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-(--color-muted) hover:text-(--color-text) transition-colors outline-none cursor-pointer"
              >
                <FiMaximize2 className="w-3 h-3" />
                Espandi
              </button>
            )}
          </div>

          <div className="relative h-[75vh] lg:h-[calc(100vh-12rem)] min-h-112 overflow-y-auto px-5 py-5 sm:px-8 bg-(--color-surface)">
            {status === "loading" || status === "idle" ? (
              <div className="animate-pulse space-y-3" aria-label="Caricamento dell'estratto anonimizzato">
                {Array.from({ length: 10 }, (_, i) => (
                  <div key={i} className={`h-3 rounded bg-(--color-border) opacity-40 ${i % 3 === 2 ? "w-4/6" : "w-full"}`} />
                ))}
              </div>
            ) : status === "ready" ? (
              <TestoBlocks blocks={blocks} />
            ) : (
              <p className="pt-10 text-center text-xs text-(--color-muted) font-light leading-relaxed">
                {status === "unavailable"
                  ? "L'estratto anonimizzato di questo provvedimento non è disponibile."
                  : "Impossibile caricare l'estratto anonimizzato. Riprova più tardi."}
              </p>
            )}
          </div>
        </div>

        {status === "ready" && (
          <p className="mt-2 text-xs text-(--color-muted) font-light text-center leading-relaxed">{AVVISO}</p>
        )}
      </div>

      {/* Portal su document.body: il contenitore sticky creerebbe un contesto di
          sovrapposizione e il pop-up resterebbe sotto header, barre e footer. */}
      {expanded && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Estratto anonimizzato"
          className="fixed inset-0 z-1000 flex items-center justify-center bg-black/50 p-2 sm:p-6"
          onClick={() => setExpanded(false)}
        >
          <div
            className="relative flex h-full w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-(--color-border) bg-(--color-surface) shadow-(--shadow-soft)"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center px-5 py-3 border-b border-(--color-border) bg-(--color-bg)">
              <span className="text-xs font-bold uppercase tracking-widest text-(--color-text)">Estratto anonimizzato</span>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                aria-label="Chiudi"
                className="ml-auto p-1 text-(--color-muted) hover:text-(--color-text) transition-colors outline-none cursor-pointer"
              >
                <FiX className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-6 py-5 sm:px-10">
              <TestoBlocks blocks={blocks} />
              <p className="mt-8 text-xs text-(--color-muted) font-light leading-relaxed">{AVVISO}</p>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};
