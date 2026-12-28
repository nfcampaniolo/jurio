import React from "react";
import { Globe, ExternalLink } from "lucide-react";
import type { PrecedenteReperito } from "../hooks/types";
import { mapReferences, numeriFonti, parseReferences, type VoceFonte } from "../utils/citazioni";
import { PrecedenteChip } from "./PrecedenteChip";

interface ArgomentazioneItemProps {
  rawText: string;
  fontiValide: PrecedenteReperito[];
  colorClass: string;
  /** Elenco numerato in fondo al report: nel PDF i riferimenti diventano numeri. */
  elenco?: VoceFonte[];
}

export const ArgomentazioneItem: React.FC<ArgomentazioneItemProps> = ({ rawText, fontiValide, colorClass, elenco = [] }) => {
  const { cleanText, rawRefs } = parseReferences(rawText, fontiValide);
  const mappedRefs = mapReferences(rawRefs, fontiValide);
  const numeri = numeriFonti(rawRefs, elenco);

  return (
    <li className="space-y-2 border-b border-(--color-border)/50 pb-4 last:border-b-0 print:border-gray-200">
      <div className="flex items-start gap-3">
        <span className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full print:bg-black ${colorClass}`} />
        <span className="text-sm font-medium leading-relaxed text-(--color-text) print:text-black">
          {cleanText}
        </span>
        {numeri && <span className="hidden shrink-0 text-xs print:inline">{numeri}</span>}
      </div>
      
      {mappedRefs.length > 0 && (
        <div className="ml-4.5 pt-1 print:hidden">
          <div className="mb-1.5 text-[9px] font-bold uppercase tracking-wider text-(--color-muted)">
            Fonti correlate
          </div>
          <div className="flex flex-wrap gap-1.5">
            {mappedRefs.map((src, i) => {
              if (src.type === "interna") {
                return <PrecedenteChip key={`${src.id}-${i}`} id={src.id} />;
              }

              return (
                <a 
                  key={`${src.id}-${i}`} 
                  href={src.url} 
                  target="_blank" 
                  rel="noopener noreferrer" 
                  className="inline-flex items-center gap-1.5 rounded-md border border-(--color-border) bg-(--color-bg) px-2 py-0.5 text-[9px] font-medium text-(--color-muted) transition-colors hover:border-(--color-text) hover:text-(--color-text)"
                >
                  <Globe size={9} />
                  <span>{src.label}</span>
                  <ExternalLink size={8} className="opacity-40 ml-0.5" />
                </a>
              );
            })}
          </div>
        </div>
      )}
    </li>
  );
};