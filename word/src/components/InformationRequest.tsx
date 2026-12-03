import React, { useEffect, useRef } from "react";
import { Domanda, InformazioneFornita, RichiestaInformazioni } from "../api/wordApi";
import { AutoTextarea } from "./AutoTextarea";

export type Risposte = Record<string, string>;

const formattaData = (iso: string): string => {
  const [y, m, d] = iso.split("-");
  return y && m && d ? `${d}/${m}/${y}` : iso;
};

const formattaImporto = (valore: string): string => {
  const n = Number(valore.replace(",", "."));
  if (!Number.isFinite(n)) return valore;
  // Formato degli atti: punto per le migliaia anche sotto 10.000 (Intl it-IT scriverebbe 1500,50).
  const [interi, decimali] = n.toFixed(2).split(".");
  return `€ ${interi.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${decimali}`;
};

/**
 * Domande del giro con le risposte nel formato leggibile che riceve il modello.
 * Anche quelle lasciate vuote (risposta ""): servono al server per non riproporle.
 */
export function risposteDelGiro(domande: Domanda[], risposte: Risposte): InformazioneFornita[] {
  return domande.map((d) => {
    const r = (risposte[d.id] ?? "").trim();
    const risposta = !r ? "" : d.tipo === "data" ? formattaData(r) : d.tipo === "importo" ? formattaImporto(r) : r;
    return { domanda: d.domanda, risposta };
  });
}

export const mancanoObbligatorie = (domande: Domanda[], risposte: Risposte): boolean =>
  domande.some((d) => d.obbligatoria && !(risposte[d.id] ?? "").trim());

interface Props {
  richiesta: RichiestaInformazioni;
  risposte: Risposte;
  onRisposteChange: (risposte: Risposte) => void;
  onCompleta: () => void;
  onRedigiComunque: () => void;
  disabled?: boolean;
  onDictationError?: (message: string) => void;
}

/** Modulo delle informazioni mancanti: un campo per domanda, scelto in base al tipo di risposta. */
export const InformationRequest: React.FC<Props> = ({
  richiesta,
  risposte,
  onRisposteChange,
  onCompleta,
  onRedigiComunque,
  disabled,
  onDictationError,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [richiesta]);

  const set = (id: string, value: string) => onRisposteChange({ ...risposte, [id]: value });
  const bloccato = mancanoObbligatorie(richiesta.domande, risposte);
  const ultimoGiro = richiesta.giro >= richiesta.maxGiri;

  const campo = (d: Domanda, fieldId: string) => {
    const value = risposte[d.id] ?? "";
    switch (d.tipo) {
      case "testo_lungo":
        return (
          <AutoTextarea
            id={fieldId}
            minRows={2}
            maxRows={6}
            maxLength={1000}
            value={value}
            onValueChange={(v) => set(d.id, v)}
            onDictationError={onDictationError}
            disabled={disabled}
          />
        );
      case "data":
        return (
          <input
            id={fieldId}
            type="date"
            value={value}
            onChange={(e) => set(d.id, e.target.value)}
            disabled={disabled}
          />
        );
      case "importo":
        return (
          <div className="input-prefix">
            <span aria-hidden="true">€</span>
            <input
              id={fieldId}
              type="number"
              inputMode="decimal"
              min={0}
              step={0.01}
              value={value}
              onChange={(e) => set(d.id, e.target.value)}
              disabled={disabled}
            />
          </div>
        );
      default:
        return (
          <input
            id={fieldId}
            type="text"
            maxLength={1000}
            value={value}
            onChange={(e) => set(d.id, e.target.value)}
            disabled={disabled}
          />
        );
    }
  };

  return (
    <div className="info-request animate-slide-up" ref={ref}>
      <div className="result-header">
        <h3>Servono alcune informazioni</h3>
        {richiesta.maxGiri > 1 && (
          <span className="fonte-score">
            Domande {richiesta.giro} di {richiesta.maxGiri}
          </span>
        )}
      </div>
      <p className="field-help info-request-motivo">{richiesta.motivo}</p>

      <div className="info-request-fields">
        {richiesta.domande.map((d, i) => {
          const fieldId = `info-${d.id}`;
          const etichetta = (
            <>
              {i + 1}. {d.domanda}
              {d.obbligatoria && (
                <span className="required-mark" aria-label="obbligatoria">
                  {" "}
                  *
                </span>
              )}
            </>
          );
          if (d.tipo === "scelta" && d.opzioni) {
            return (
              <fieldset key={d.id} className="form-group info-choice" disabled={disabled}>
                <legend>{etichetta}</legend>
                {d.opzioni.map((o) => (
                  <label key={o} className="checkbox-row">
                    <input
                      type="radio"
                      name={fieldId}
                      value={o}
                      checked={risposte[d.id] === o}
                      onChange={() => set(d.id, o)}
                    />
                    {o}
                  </label>
                ))}
              </fieldset>
            );
          }
          return (
            <div key={d.id} className="form-group">
              <label htmlFor={fieldId}>{etichetta}</label>
              {campo(d, fieldId)}
            </div>
          );
        })}
      </div>

      <div className="actions-stack">
        <button type="button" className="btn-primary" onClick={onCompleta} disabled={disabled || bloccato}>
          {ultimoGiro ? "Completa e redigi" : "Invia le risposte"}
        </button>
        {bloccato && <p className="field-help">Compila i campi con * oppure redigi comunque.</p>}
        <button type="button" className="btn-link" onClick={onRedigiComunque} disabled={disabled}>
          Redigi comunque, con segnaposto [●] per i dati mancanti
        </button>
        <p className="field-help">
          {ultimoGiro
            ? "Ultimo giro di domande: poi il testo viene redatto."
            : "Se serve, seguiranno altre domande; poi il testo viene redatto."}{" "}
          Le domande non consumano richieste AI del mese.
        </p>
      </div>
    </div>
  );
};
