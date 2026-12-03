import React, { useCallback, useEffect, useState } from "react";
import { PromptOption, SavedPromptsResponse, postWordAgent } from "../api/wordApi";
import { useMemoryState } from "../tools/memoryState";
import { AutoTextarea } from "./AutoTextarea";
import { PLAYBOOK_URL } from "./AiQuota";

/** Limiti comuni a istruzioni di scrittura e playbook (coincidono con wordAgent e regole Firestore). */
export const SAVED_TITLE_MAX = 120;
export const SAVED_OBJECTIVE_MAX = 1000;
export const SAVED_TEXT_MAX = 10_000;

/**
 * Prompt salvabili dall'add-in, ciascuno riservato a un solo strumento:
 * "scrittura" per la Redazione con fonti, "playbook" per la Revisione con semaforo.
 */
export type SavedPromptKind = "scrittura" | "playbook";

interface KindConfig {
  listAction: string;
  saveAction: string;
  memoryKey: string;
  /** Sezione della web app dove si modificano e si eliminano. */
  manageUrl: string;
  idPrefix: string;
  selectLabel: string;
  noneOption: string;
  loadingOption: string;
  jurioGroup: string;
  personalGroup: string;
  loadError: string;
  textLabel: string;
  textPlaceholder: string;
  saveLabel: string;
  titleLabel: string;
  titlePlaceholder: string;
  objectiveLabel: string;
  objectivePlaceholder: string;
}

export const SAVED_PROMPT_CONFIG: Record<SavedPromptKind, KindConfig> = {
  scrittura: {
    listAction: "writing_prompts",
    saveAction: "save_writing_prompt",
    memoryKey: "search_writing_prompts",
    manageUrl: `${PLAYBOOK_URL}#istruzioni-scrittura`,
    idPrefix: "search",
    selectLabel: "Modello di istruzioni",
    noneOption: "Nessun modello: scrivo le mie istruzioni",
    loadingOption: "Caricamento delle istruzioni…",
    jurioGroup: "Istruzioni Jurio",
    personalGroup: "Le tue istruzioni",
    loadError: "Impossibile caricare le istruzioni salvate.",
    textLabel: "Istruzioni (facoltative)",
    textPlaceholder:
      "es. Redigi come motivazione di sentenza, privilegiando le pronunce di legittimità recenti",
    saveLabel: "Salva istruzione per riutilizzarla",
    titleLabel: "Titolo dell'istruzione",
    titlePlaceholder: "Titolo, es. Motivazione in diritto",
    objectiveLabel: "Obiettivo dell'istruzione",
    objectivePlaceholder:
      "Obiettivo: a cosa serve e quando usarla, es. paragrafo in diritto per comparse di risposta in materia di appalti, tono asciutto",
  },
  playbook: {
    listAction: "playbooks",
    saveAction: "save_playbook",
    memoryKey: "review_playbooks",
    manageUrl: `${PLAYBOOK_URL}#playbook-revisione`,
    idPrefix: "review",
    selectLabel: "Playbook",
    noneOption: "Nessun playbook: scrivo i miei criteri",
    loadingOption: "Caricamento dei playbook…",
    jurioGroup: "Playbook Jurio",
    personalGroup: "I tuoi playbook",
    loadError: "Impossibile caricare i playbook.",
    textLabel: "Criteri di revisione (facoltativi)",
    textPlaceholder:
      "es. Lato conduttore: segnala in rosso recesso del locatore, penali superiori a tre mensilità e rinunce all'indennità di avviamento",
    saveLabel: "Salva come playbook per riutilizzarlo",
    titleLabel: "Titolo del playbook",
    titlePlaceholder: "Titolo, es. Locazioni commerciali lato conduttore",
    objectiveLabel: "Obiettivo del playbook",
    objectivePlaceholder:
      "Obiettivo: per quali documenti e da quale parte, es. contratti di locazione ad uso diverso, revisione per il conduttore",
  },
};

/** Elenco (Jurio e personali) caricato una volta per sessione del pannello, più il salvataggio. */
export function useSavedPrompts(kind: SavedPromptKind) {
  const config = SAVED_PROMPT_CONFIG[kind];
  const [prompts, setPrompts] = useMemoryState<SavedPromptsResponse | null>(config.memoryKey, null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (prompts) return undefined;
    let cancelled = false;
    postWordAgent<SavedPromptsResponse>({ action: config.listAction })
      .then((data) => !cancelled && setPrompts(data))
      .catch(() => !cancelled && setError(config.loadError));
    return () => {
      cancelled = true;
    };
  }, [prompts, setPrompts, config]);

  /** Salva il testo come prompt personale e lo aggiunge all'elenco. */
  const save = useCallback(
    async (titolo: string, obiettivo: string, testo: string): Promise<PromptOption> => {
      const saved = await postWordAgent<PromptOption>({ action: config.saveAction, titolo, obiettivo, testo });
      setPrompts((prev) =>
        prev
          ? {
              ...prev,
              personali: [...prev.personali, saved].sort((a, b) => a.titolo.localeCompare(b.titolo, "it")),
            }
          : prev
      );
      return saved;
    },
    [setPrompts, config]
  );

  return { prompts, error, save };
}

/** Stato del modulo: scelta del modello oppure testo libero, con l'eventuale salvataggio. */
export function useSavedInstructionsForm(memoryPrefix: string) {
  const [promptId, setPromptId] = useMemoryState(`${memoryPrefix}_promptId`, "");
  const [istruzioni, setIstruzioni] = useMemoryState(`${memoryPrefix}_istruzioni`, "");
  const [salva, setSalva] = useState(false);
  const [titolo, setTitolo] = useState("");
  const [obiettivo, setObiettivo] = useState("");

  const resetSalvataggio = useCallback(() => {
    setSalva(false);
    setTitolo("");
    setObiettivo("");
  }, []);

  return {
    promptId,
    setPromptId,
    istruzioni,
    setIstruzioni,
    salva,
    setSalva,
    titolo,
    setTitolo,
    obiettivo,
    setObiettivo,
    resetSalvataggio,
  };
}

type FormState = ReturnType<typeof useSavedInstructionsForm>;

/**
 * Se c'è da salvare, salva il testo libero e restituisce l'id da usare nella richiesta (il salvato
 * diventa il modello scelto). Va chiamata prima della richiesta AI: se fallisce non si consuma quota.
 * Restituisce `{ promptId, testoLibero }` per la richiesta.
 */
export async function risolviIstruzioni(
  form: FormState,
  save: ReturnType<typeof useSavedPrompts>["save"]
): Promise<{ promptId: string; testoLibero: string }> {
  const testoLibero = form.promptId ? "" : form.istruzioni.trim();
  if (!(form.salva && testoLibero)) return { promptId: form.promptId, testoLibero };
  const saved = await save(form.titolo.trim(), form.obiettivo.trim(), testoLibero);
  form.setPromptId(saved.id);
  form.setIstruzioni("");
  form.resetSalvataggio();
  return { promptId: saved.id, testoLibero: "" };
}

/** Messaggio di errore se l'utente vuole salvare ma mancano titolo o obiettivo, altrimenti "". */
export function erroreSalvataggio(form: FormState, kind: SavedPromptKind): string {
  const testoLibero = form.promptId ? "" : form.istruzioni.trim();
  if (!form.salva || !testoLibero) return "";
  if (form.titolo.trim() && form.obiettivo.trim()) return "";
  return kind === "playbook"
    ? "Per salvare il playbook indica titolo e obiettivo."
    : "Per salvare l'istruzione indica titolo e obiettivo.";
}

interface Props {
  kind: SavedPromptKind;
  prompts: SavedPromptsResponse | null;
  loadError: string;
  form: FormState;
  disabled?: boolean;
  onDictationError?: (message: string) => void;
}

/**
 * Un modello salvato (Jurio o personale) OPPURE un testo scritto dall'utente, mai entrambi.
 * Il testo scritto si può salvare con titolo e obiettivo.
 */
export const SavedInstructions: React.FC<Props> = ({ kind, prompts, loadError, form, disabled, onDictationError }) => {
  const c = SAVED_PROMPT_CONFIG[kind];
  const all: PromptOption[] = [...(prompts?.jurio ?? []), ...(prompts?.personali ?? [])];
  const selected = all.find((p) => p.id === form.promptId);
  const haTesto = form.istruzioni.trim().length > 0;
  const caricamento = !prompts && !loadError;
  const id = (suffix: string) => `${c.idPrefix}-${suffix}`;

  return (
    <>
      <div className="form-group">
        <div className="form-group-header">
          <span className="label-with-status">
            <label htmlFor={id("modello")}>{c.selectLabel}</label>
            {caricamento && (
              <span className="inline-status" role="status">
                <span className="loader-spinner-inline" aria-hidden="true" />
                Caricamento…
              </span>
            )}
          </span>
          <a href={c.manageUrl} target="_blank" rel="noopener noreferrer" className="btn-link">
            Gestisci
          </a>
        </div>
        <select
          id={id("modello")}
          value={form.promptId}
          onChange={(e) => form.setPromptId(e.target.value)}
          disabled={disabled || caricamento}
          aria-busy={caricamento}
        >
          <option value="">{caricamento ? c.loadingOption : c.noneOption}</option>
          {prompts && prompts.jurio.length > 0 && (
            <optgroup label={c.jurioGroup}>
              {prompts.jurio.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.titolo}
                </option>
              ))}
            </optgroup>
          )}
          {prompts && prompts.personali.length > 0 && (
            <optgroup label={c.personalGroup}>
              {prompts.personali.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.titolo}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        {selected?.obiettivo && <p className="field-help">{selected.obiettivo}</p>}
        {loadError && <span className="validation-msg">{loadError}</span>}
      </div>

      {!form.promptId && (
        <div className="form-group">
          <label htmlFor={id("istruzioni")}>{c.textLabel}</label>
          <AutoTextarea
            id={id("istruzioni")}
            minRows={4}
            maxRows={14}
            maxLength={SAVED_TEXT_MAX}
            placeholder={c.textPlaceholder}
            value={form.istruzioni}
            onValueChange={form.setIstruzioni}
            onDictationError={onDictationError}
            disabled={disabled}
          />
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.salva && haTesto}
              onChange={(e) => form.setSalva(e.target.checked)}
              disabled={disabled || !haTesto}
            />
            {c.saveLabel}
          </label>
          {form.salva && haTesto && (
            <>
              <label htmlFor={id("titolo-istruzione")} className="sr-only">
                {c.titleLabel}
              </label>
              <input
                id={id("titolo-istruzione")}
                type="text"
                value={form.titolo}
                maxLength={SAVED_TITLE_MAX}
                placeholder={c.titlePlaceholder}
                onChange={(e) => form.setTitolo(e.target.value)}
                disabled={disabled}
              />
              <label htmlFor={id("obiettivo-istruzione")} className="sr-only">
                {c.objectiveLabel}
              </label>
              <AutoTextarea
                id={id("obiettivo-istruzione")}
                className="obiettivo-istruzione"
                minRows={3}
                maxRows={8}
                maxLength={SAVED_OBJECTIVE_MAX}
                value={form.obiettivo}
                placeholder={c.objectivePlaceholder}
                onValueChange={form.setObiettivo}
                onDictationError={onDictationError}
                disabled={disabled}
              />
            </>
          )}
        </div>
      )}
    </>
  );
};
