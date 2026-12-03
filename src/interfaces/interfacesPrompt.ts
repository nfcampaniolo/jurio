export interface SchemaField {
  name: string;
  type: "string" | "number" | "boolean" | "array" | "enum";
  description: string;
  enumValues?: string;
  isRequired: boolean;
}

export interface PromptBuilderForm {
  title: string;
  objective: string;
  notes?: string;
  fields: SchemaField[];
}

export interface SavedPrompt {
  id: string;
  title: string;
  objective: string;
  notes?: string;
  content: string;
  createdAt: Date;
  fields: SchemaField[];
  /** "scrittura" / "playbook" = prompt dell'add-in Word (titolo, obiettivo, testo). Assente nei prompt di analisi. */
  type?: string;
}

/** Istruzioni di scrittura: usate solo dalla Redazione con fonti dell'add-in Word. */
export const WRITING_PROMPT_TYPE = "scrittura";
/** Playbook: criteri usati solo dalla Revisione con semaforo dell'add-in Word. */
export const PLAYBOOK_PROMPT_TYPE = "playbook";
export type WordPromptType = typeof WRITING_PROMPT_TYPE | typeof PLAYBOOK_PROMPT_TYPE;
/** Limiti comuni a istruzioni di scrittura e playbook (coincidono con wordAgent e regole Firestore). */
export const WORD_PROMPT_LIMITS = { titleChars: 120, objectiveChars: 1000, contentChars: 10_000 } as const;
export const isWritingPrompt = (p: { type?: unknown }): boolean => p.type === WRITING_PROMPT_TYPE;
export const isPlaybookPrompt = (p: { type?: unknown }): boolean => p.type === PLAYBOOK_PROMPT_TYPE;
/** Prompt riservati all'add-in Word: esclusi da prompt builder, selettori e analisi documenti. */
export const isWordOnlyPrompt = (p: { type?: unknown }): boolean => isWritingPrompt(p) || isPlaybookPrompt(p);