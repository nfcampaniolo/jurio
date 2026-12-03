import React from "react";
import { FaShareAlt } from "react-icons/fa";
import toast from "react-hot-toast";
import { SaveSentenzaButton } from "./SaveSentenzaButton";
import { FeedbackComponent } from "@/shared/components/FeedbackComponent";

interface DocumentActionsProps {
  share?: boolean;
  uid: string;
  id: string;
}

/** Azioni sul provvedimento (condivisione, salvataggio, valutazione) comuni alle anteprime laterali. */
export const DocumentActions: React.FC<DocumentActionsProps> = ({ share, uid, id }) => (
  <>
    {share && (
      <div className="flex flex-row gap-3 w-full">
        <button
          onClick={async () => {
            try {
              const currentUrl = window.location.href;
              if (navigator.share) {
                await navigator.share({ title: "Condivisione Documento", url: currentUrl });
              } else {
                await navigator.clipboard.writeText(currentUrl);
                toast("Link copiato negli appunti");
              }
            } catch (e) {
              toast.error("Errore nella copia del link");
              console.error(e);
            }
          }}
          className="group w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-md border border-(--color-border) bg-(--color-surface) text-(--color-text) text-xs font-bold uppercase tracking-widest shadow-sm transition-all duration-200 hover:border-(--color-text) outline-none"
        >
          <FaShareAlt className="text-(--color-text) opacity-70 group-hover:opacity-100 transition-opacity" />
          <span>Condividi</span>
        </button>
        <SaveSentenzaButton userId={uid} sentenzaId={id} />
      </div>
    )}

    <div className="w-full flex items-center justify-between px-4 py-2 rounded-md border border-(--color-border) bg-(--color-surface) shadow-sm">
      <span className="text-xs font-bold uppercase tracking-widest text-(--color-text) opacity-80">
        Valuta Documento
      </span>
      <FeedbackComponent sourceIds={id} />
    </div>
  </>
);
