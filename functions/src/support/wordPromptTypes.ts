/**
 * Tipi di prompt riservati all'add-in Word, ciascuno a un solo strumento:
 * - "scrittura": istruzioni della redazione con fonti;
 * - "playbook": criteri della revisione con semaforo (scanner documentale).
 * Ogni altro consumatore di `prompt_list` e `register/{uid}/prompts` (analisi documenti, MCP,
 * prompt builder) deve escluderli con `isWordOnlyPrompt`.
 */
export const WRITING_PROMPT_TYPE = "scrittura";
export const PLAYBOOK_PROMPT_TYPE = "playbook";
export const WORD_ONLY_PROMPT_TYPES: readonly string[] = [WRITING_PROMPT_TYPE, PLAYBOOK_PROMPT_TYPE];

export const isWordOnlyPrompt = (data: { type?: unknown } | undefined): boolean =>
  typeof data?.type === "string" && WORD_ONLY_PROMPT_TYPES.includes(data.type);
