import React, { useEffect } from "react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { Hourglass } from "lucide-react";

interface PlanUnavailableModalProps {
  /** Nome del piano scelto; null tiene il pop-up chiuso. */
  planName: string | null;
  onClose: () => void;
}

/** Spiega perché la sottoscrizione di un piano è momentaneamente sospesa (vedi planAvailability.ts). */
export const PlanUnavailableModal: React.FC<PlanUnavailableModalProps> = ({ planName, onClose }) => {
  const shouldReduceMotion = useReducedMotion();
  const isOpen = planName !== null;

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = originalOverflow;
    };
  }, [isOpen, onClose]);

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="plan-unavailable-backdrop"
          className="fixed inset-0 z-100 flex items-center justify-center p-4 sm:p-6 bg-black/50 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { duration: 0.2, ease: "easeOut" } }}
          exit={{ opacity: 0, transition: { duration: 0.15, ease: "easeIn" } }}
          onClick={onClose}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="plan-unavailable-title"
            onClick={(e) => e.stopPropagation()}
            initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.95, y: 10 }}
            animate={shouldReduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.95, y: 10 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="relative w-full max-w-lg overflow-hidden rounded-2xl bg-(--color-surface) border border-(--color-border) p-6 sm:p-8 text-left shadow-2xl flex flex-col sm:flex-row gap-5 cursor-default"
          >
            <div className="absolute top-0 left-0 right-0 h-1 bg-(--color-primary)" />

            <div className="mx-auto flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[rgba(224,163,46,0.1)] border border-[rgba(224,163,46,0.3)] sm:mx-0">
              <Hourglass className="h-5 w-5 text-(--color-primary)" aria-hidden="true" />
            </div>

            <div className="flex-1 text-center sm:text-left mt-1">
              <h2
                id="plan-unavailable-title"
                className="text-lg font-medium text-(--color-text) tracking-tight"
                style={{ fontFamily: "var(--font-serif)" }}
              >
                Piano non ancora disponibile
              </h2>
              <p className="mt-3 text-sm text-(--color-muted) leading-relaxed">
                Stiamo completando l’affinamento di alcune funzionalità incluse nel piano{" "}
                <span className="font-semibold text-(--color-text)">{planName}</span>. Per garantire uno standard
                di qualità adeguato all’attività professionale, la sottoscrizione è temporaneamente sospesa e
                sarà riattivata al termine di questa fase.
              </p>
              <p className="mt-3 text-sm text-(--color-muted) leading-relaxed">
                Il piano Essential resta regolarmente sottoscrivibile. Per esigenze specifiche del tuo studio
                puoi contattarci: saremo lieti di aggiornarti sui tempi di attivazione.
              </p>

              <div className="mt-7 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <a
                  href="/contatti"
                  className="inline-flex w-full justify-center rounded-xl border border-(--color-border) bg-transparent hover:bg-(--color-bg) px-4 py-2.5 text-sm font-medium text-(--color-text) transition-all sm:w-auto outline-none"
                >
                  Contattaci
                </a>
                <button
                  type="button"
                  onClick={onClose}
                  autoFocus
                  className="inline-flex w-full justify-center rounded-xl bg-(--color-text) hover:opacity-90 px-4 py-2.5 text-sm font-medium text-(--color-surface) transition-all sm:w-auto outline-none shadow-xs cursor-pointer"
                >
                  Ho capito
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
