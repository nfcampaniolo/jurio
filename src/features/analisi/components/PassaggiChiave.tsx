import React from "react";
import type { PassaggioChiave, PrecedenteReperito } from "../hooks/types";

interface Props {
  passaggi?: PassaggioChiave[] | null;
  fonti: PrecedenteReperito[];
}

/** Passaggi della motivazione citati alla lettera, già verificati dal server sul testo integrale. */
export const PassaggiChiave: React.FC<Props> = ({ passaggi, fonti }) => {
  const visibili = (passaggi ?? []).flatMap((passaggio) => {
    const fonte = fonti.find((item) => item.id === passaggio.fonteId && !item.escluso);
    return fonte ? [{ ...passaggio, fonte }] : [];
  });
  if (visibili.length === 0) return null;

  return (
    <div className="space-y-2">
      <span className="block text-[9px] font-bold uppercase tracking-widest text-(--color-muted) print:text-gray-500">
        Dalla motivazione
      </span>
      {visibili.map(({ testo, fonteId, fonte }) => (
        <blockquote
          key={`${fonteId}-${testo.slice(0, 40)}`}
          className="border-l border-(--color-border) pl-3 text-xs leading-relaxed text-(--color-text) print:border-gray-300 print:text-black"
        >
          «{testo}»
          <footer className="mt-1 text-[10px] text-(--color-muted) print:text-gray-600">
            {[fonte.organo, fonte.sezione, fonte.numeroProvvedimento && `n. ${fonte.numeroProvvedimento}`]
              .filter(Boolean).join(", ") || fonte.titolo || "Provvedimento"}
          </footer>
        </blockquote>
      ))}
    </div>
  );
};
