import React from "react";
import { DocumentoUsato } from "../api/wordApi";

interface Props {
  usati: DocumentoUsato[];
  avvisi: string[];
}

/** Documenti di Jurio effettivamente letti per la risposta, più gli avvisi (in elaborazione, non leggibili). */
export const DocumentiUsati: React.FC<Props> = ({ usati, avvisi }) => (
  <>
    {usati.length > 0 && (
      <div className="fonti-section">
        <h4>Documenti utilizzati</h4>
        <ul className="doc-usati">
          {usati.map((d) => (
            <li key={d.id}>{d.nome}</li>
          ))}
        </ul>
      </div>
    )}
    {avvisi.length > 0 && (
      <div className="field-hint" role="status">
        {avvisi.map((a) => (
          <p key={a} className="doc-avviso">
            {a}
          </p>
        ))}
      </div>
    )}
  </>
);
