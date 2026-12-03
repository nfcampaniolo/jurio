import React, { useState } from "react";
import { FaPen, FaTrash, FaCheck, FaTimes, FaFileWord } from "react-icons/fa";
import { WORD_PROMPT_LIMITS, type SavedPrompt, type WordPromptType } from "@/interfaces/interfaces";

/** Testi e ancore di ciascuna sezione (le ancore sono usate dai link "Gestisci" dell'add-in Word). */
export const WORD_PROMPT_SECTIONS: Record<
  WordPromptType,
  { anchor: string; heading: string; description: string; empty: string; contentLabel: string; idPrefix: string }
> = {
  scrittura: {
    anchor: "istruzioni-scrittura",
    heading: "Istruzioni di scrittura",
    description:
      "Le istruzioni salvate dalla Redazione con fonti dell'add-in Word. Si usano solo per redigere testi con fonti, non per l'analisi dei documenti.",
    empty:
      'Nessuna istruzione salvata. In Word, nella Redazione con fonti, scrivi le istruzioni e spunta "Salva istruzione per riutilizzarla".',
    contentLabel: "Testo dell'istruzione",
    idPrefix: "wp",
  },
  playbook: {
    anchor: "playbook-revisione",
    heading: "Playbook di revisione",
    description:
      "I playbook salvati dalla Revisione con semaforo dell'add-in Word: i criteri con cui Jurio sceglie e valuta clausole e tesi. Si usano solo per la revisione, non per l'analisi dei documenti.",
    empty:
      'Nessun playbook salvato. In Word, nella Revisione con semaforo, scrivi i criteri e spunta "Salva come playbook per riutilizzarlo".',
    contentLabel: "Criteri del playbook",
    idPrefix: "pb",
  },
};

interface WordPromptListProps {
  type: WordPromptType;
  prompts: SavedPrompt[];
  onUpdate: (id: string, title: string, objective: string, content: string) => Promise<boolean>;
  onDelete: (id: string) => void;
}

/**
 * Prompt salvati dall'add-in Word (istruzioni di scrittura o playbook): titolo, obiettivo e testo.
 * Separati dai prompt di analisi: niente copia come modello.
 */
export const WordPromptList: React.FC<WordPromptListProps> = ({ type, prompts, onUpdate, onDelete }) => {
  const section = WORD_PROMPT_SECTIONS[type];
  const headingId = `${section.anchor}-heading`;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [objective, setObjective] = useState("");
  const [content, setContent] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  const startEdit = (p: SavedPrompt) => {
    setEditingId(p.id);
    setTitle(p.title || "");
    setObjective(p.objective || "");
    setContent(p.content || "");
  };

  const cancelEdit = () => {
    setEditingId(null);
    setTitle("");
    setObjective("");
    setContent("");
  };

  const save = async (id: string) => {
    setIsSaving(true);
    const ok = await onUpdate(id, title, objective, content);
    setIsSaving(false);
    if (ok) cancelEdit();
  };

  const canSave =
    title.trim().length > 0 && objective.trim().length > 0 && content.trim().length > 0 && !isSaving;

  return (
    <section
      id={section.anchor}
      aria-labelledby={headingId}
      className="w-full max-w-7xl mx-auto p-4 md:p-6 space-y-4 scroll-mt-20"
    >
      <div>
        <h2
          id={headingId}
          className="text-lg sm:text-xl font-medium text-(--color-text) tracking-tight flex items-center gap-2"
          style={{ fontFamily: "var(--font-serif)" }}
        >
          <FaFileWord size={16} className="opacity-70" aria-hidden /> {section.heading}
        </h2>
        <p className="text-xs sm:text-sm text-(--color-muted) font-light mt-1.5 leading-relaxed">
          {section.description}
        </p>
      </div>

      {prompts.length === 0 ? (
        <p className="text-xs sm:text-sm text-(--color-muted) font-light px-4 py-3 bg-(--color-surface) border border-(--color-border) rounded-md">
          {section.empty}
        </p>
      ) : (
        <ul className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {prompts.map((p) => {
            const editing = editingId === p.id;
            return (
              <li
                key={p.id}
                className="flex flex-col bg-(--color-surface) border border-(--color-border) rounded-lg shadow-(--shadow-soft) overflow-hidden"
              >
                {editing ? (
                  <div className="p-5 flex flex-col gap-3">
                    <label htmlFor={`${section.idPrefix}-title-${p.id}`} className="text-xs font-medium text-(--color-text)">
                      Titolo
                    </label>
                    <input
                      id={`${section.idPrefix}-title-${p.id}`}
                      type="text"
                      value={title}
                      maxLength={WORD_PROMPT_LIMITS.titleChars}
                      onChange={(e) => setTitle(e.target.value)}
                      className="-mt-2 px-3 py-2 text-sm bg-(--color-bg) border border-(--color-border) rounded-md outline-none focus:border-(--color-text)"
                    />
                    <label htmlFor={`${section.idPrefix}-objective-${p.id}`} className="text-xs font-medium text-(--color-text)">
                      Obiettivo
                    </label>
                    <textarea
                      id={`${section.idPrefix}-objective-${p.id}`}
                      value={objective}
                      rows={3}
                      maxLength={WORD_PROMPT_LIMITS.objectiveChars}
                      onChange={(e) => setObjective(e.target.value)}
                      className="-mt-2 px-3 py-2 text-sm bg-(--color-bg) border border-(--color-border) rounded-md outline-none focus:border-(--color-text) resize-y"
                    />
                    <span className="-mt-2 self-end text-[10px] text-(--color-muted)" aria-live="polite">
                      {objective.length}/{WORD_PROMPT_LIMITS.objectiveChars}
                    </span>
                    <label htmlFor={`${section.idPrefix}-content-${p.id}`} className="text-xs font-medium text-(--color-text)">
                      {section.contentLabel}
                    </label>
                    <textarea
                      id={`${section.idPrefix}-content-${p.id}`}
                      value={content}
                      rows={6}
                      maxLength={WORD_PROMPT_LIMITS.contentChars}
                      onChange={(e) => setContent(e.target.value)}
                      className="-mt-2 px-3 py-2 text-sm bg-(--color-bg) border border-(--color-border) rounded-md outline-none focus:border-(--color-text) resize-y"
                    />
                    <span className="-mt-2 self-end text-[10px] text-(--color-muted)" aria-live="polite">
                      {content.length}/{WORD_PROMPT_LIMITS.contentChars}
                    </span>
                  </div>
                ) : (
                  <div className="p-5 flex-1">
                    <h3
                      className="text-base font-medium mb-2 text-(--color-text) tracking-tight"
                      style={{ fontFamily: "var(--font-serif)" }}
                    >
                      {p.title}
                    </h3>
                    {p.objective && (
                      <p className="text-xs sm:text-sm text-(--color-text) font-light mb-2 leading-relaxed">
                        {p.objective}
                      </p>
                    )}
                    <p className="text-xs sm:text-sm text-(--color-muted) font-light whitespace-pre-line line-clamp-4 leading-relaxed">
                      {p.content}
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-2 border-t border-(--color-border) bg-(--color-bg) divide-x divide-(--color-border) mt-auto">
                  {editing ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void save(p.id)}
                        disabled={!canSave}
                        className="flex items-center justify-center gap-1.5 p-3 text-(--color-text) hover:bg-(--color-surface) transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <FaCheck size={12} aria-hidden />
                        <span className="text-[10px] font-bold uppercase tracking-widest">Salva</span>
                      </button>
                      <button
                        type="button"
                        onClick={cancelEdit}
                        className="flex items-center justify-center gap-1.5 p-3 text-(--color-muted) hover:text-(--color-text) hover:bg-(--color-surface) transition-colors cursor-pointer"
                      >
                        <FaTimes size={12} aria-hidden />
                        <span className="text-[10px] font-bold uppercase tracking-widest">Annulla</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => startEdit(p)}
                        aria-label={`Modifica ${p.title}`}
                        className="flex items-center justify-center gap-1.5 p-3 text-(--color-muted) hover:text-(--color-text) hover:bg-(--color-surface) transition-colors cursor-pointer"
                      >
                        <FaPen size={12} aria-hidden />
                        <span className="text-[10px] font-bold uppercase tracking-widest">Modifica</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDelete(p.id)}
                        aria-label={`Elimina ${p.title}`}
                        className="flex items-center justify-center gap-1.5 p-3 text-(--color-muted) hover:text-red-600 dark:hover:text-red-400 hover:bg-(--color-surface) transition-colors cursor-pointer"
                      >
                        <FaTrash size={12} aria-hidden />
                        <span className="text-[10px] font-bold uppercase tracking-widest">Elimina</span>
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
