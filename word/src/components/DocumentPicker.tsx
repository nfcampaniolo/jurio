import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowClockwise16Regular, Document16Regular, Folder16Regular } from "@fluentui/react-icons";
import { DocumentoJurio, DocumentsResponse, postWordAgent } from "../api/wordApi";
import { WEB_APP_URL } from "../config/env";
import { useMemoryState } from "../tools/memoryState";

/** Dove si caricano i documenti in Jurio (profilo: carica e analizza; vale anche chat e fascicoli). */
export const UPLOAD_DOCUMENTS_URL = `${WEB_APP_URL}/profilo`;

const STATO_LABEL: Record<DocumentoJurio["stato"], string> = {
  pronto: "",
  in_elaborazione: "In elaborazione",
  errore: "Non leggibile",
};

const formattaData = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("it-IT") : "");

/** Documenti dell'utente su Jurio (propri e condivisi): caricati una volta per sessione, ricaricabili. */
export function useJurioDocuments() {
  const [elenco, setElenco] = useMemoryState<DocumentsResponse | null>("search_documenti_jurio", null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const carica = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setElenco(await postWordAgent<DocumentsResponse>({ action: "documents" }));
    } catch {
      setError("Impossibile caricare i tuoi documenti.");
    } finally {
      setLoading(false);
    }
  }, [setElenco]);

  useEffect(() => {
    if (!elenco) void carica();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { elenco, loading, error, ricarica: carica };
}

interface Props {
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  /** Come vengono usati i documenti in questo strumento (prima frase della nota). */
  descrizione?: string;
}

const DESCRIZIONE_DEFAULT =
  "Usa contratti, corrispondenza o atti del caso: Jurio ne legge i passaggi pertinenti e li usa per i fatti e i dati del testo (parti, importi, date, clausole).";

/**
 * Documenti di Jurio da usare nella redazione: il testo pertinente viene letto sul server con la
 * stessa logica degli allegati della chat. Segnala il fascicolo di appartenenza e lo stato.
 */
export const DocumentPicker: React.FC<Props> = ({ selected, onChange, disabled, descrizione = DESCRIZIONE_DEFAULT }) => {
  const { elenco, loading, error, ricarica } = useJurioDocuments();
  const [cerca, setCerca] = useState("");
  const [fascicolo, setFascicolo] = useState("");

  const documenti = elenco?.documenti ?? [];
  const max = elenco?.max ?? 5;

  const fascicoli = useMemo(() => {
    const m = new Map<string, string>();
    documenti.forEach((d) => d.fascicoli.forEach((f) => m.set(f.id, f.titolo)));
    return Array.from(m.entries()).sort((a, b) => a[1].localeCompare(b[1], "it"));
  }, [documenti]);

  const visibili = useMemo(() => {
    const q = cerca.trim().toLowerCase();
    return documenti.filter(
      (d) =>
        (!q || d.nome.toLowerCase().includes(q)) &&
        (!fascicolo || d.fascicoli.some((f) => f.id === fascicolo))
    );
  }, [documenti, cerca, fascicolo]);

  const scelti = documenti.filter((d) => selected.includes(d.id));
  const pieno = selected.length >= max;

  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);

  return (
    <div className="form-group doc-picker">
      <div className="form-group-header">
        <span className="label-with-status">
          <span className="field-label" id="doc-picker-label">
            Documenti di Jurio (facoltativi)
          </span>
          {loading && (
            <span className="inline-status" role="status">
              <span className="loader-spinner-inline" aria-hidden="true" />
              Caricamento…
            </span>
          )}
        </span>
        <span className="actions-inline">
          <a href={UPLOAD_DOCUMENTS_URL} target="_blank" rel="noopener noreferrer" className="btn-link">
            Carica su Jurio
          </a>
          <span className="sep" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            className="btn-link"
            onClick={() => void ricarica()}
            disabled={loading || disabled}
            aria-label="Aggiorna l'elenco dei documenti"
          >
            <ArrowClockwise16Regular aria-hidden />
          </button>
        </span>
      </div>

      <p className="field-hint">
        {descrizione} <strong>Carica i file su Jurio</strong>{" "}
        (profilo, chat o dentro un fascicolo), attendi qualche istante l&apos;elaborazione e premi
        Aggiorna: li ritrovi qui. Massimo {max} documenti.
      </p>

      {scelti.length > 0 && (
        <ul className="doc-selected" aria-label="Documenti selezionati">
          {scelti.map((d) => (
            <li key={d.id} className="selected-tag">
              <span className="selected-name">
                <Document16Regular aria-hidden />
                <strong>{d.nome}</strong>
              </span>
              {!disabled && (
                <button type="button" className="btn-link" onClick={() => toggle(d.id)} aria-label={`Rimuovi ${d.nome}`}>
                  Rimuovi
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {error && <span className="validation-msg">{error}</span>}

      {elenco && documenti.length === 0 && (
        <p className="fascicoli-empty">
          Non hai ancora documenti su Jurio.{" "}
          <a href={UPLOAD_DOCUMENTS_URL} target="_blank" rel="noopener noreferrer">
            Caricane uno
          </a>{" "}
          e poi premi Aggiorna.
        </p>
      )}

      {documenti.length > 0 && (
        <>
          <div className="doc-filters">
            <input
              type="search"
              aria-label="Cerca tra i documenti"
              placeholder="Cerca per nome..."
              value={cerca}
              onChange={(e) => setCerca(e.target.value)}
              disabled={disabled}
            />
            {fascicoli.length > 0 && (
              <select
                aria-label="Filtra per fascicolo"
                value={fascicolo}
                onChange={(e) => setFascicolo(e.target.value)}
                disabled={disabled}
              >
                <option value="">Tutti i fascicoli</option>
                {fascicoli.map(([id, titolo]) => (
                  <option key={id} value={id}>
                    {titolo}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="fascicoli-list doc-list" role="group" aria-labelledby="doc-picker-label">
            {visibili.length === 0 ? (
              <p className="fascicoli-empty">Nessun documento corrisponde alla ricerca.</p>
            ) : (
              visibili.map((d) => {
                const checked = selected.includes(d.id);
                const nonPronto = d.stato !== "pronto";
                return (
                  <label key={d.id} className={`doc-item${nonPronto ? " is-disabled" : ""}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(d.id)}
                      disabled={disabled || nonPronto || (!checked && pieno)}
                    />
                    <span className="doc-item-body">
                      <span className="doc-item-name">{d.nome}</span>
                      <span className="doc-item-meta">
                        {formattaData(d.data)}
                        {STATO_LABEL[d.stato] && <span className="doc-badge">{STATO_LABEL[d.stato]}</span>}
                      </span>
                      {d.fascicoli.length > 0 && (
                        <span className="doc-item-fascicoli">
                          <Folder16Regular aria-hidden />
                          Fascicolo: {d.fascicoli.map((f) => f.titolo).join(", ")}
                        </span>
                      )}
                    </span>
                  </label>
                );
              })
            )}
          </div>
          {pieno && <p className="field-help">Hai raggiunto il massimo di {max} documenti.</p>}
        </>
      )}
    </div>
  );
};
