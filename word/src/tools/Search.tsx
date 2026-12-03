// Search.tsx
/// <reference types="office-js" />
import React, { useEffect, useRef, useState } from "react";
import { fetchWithSecurity } from "../firebase/functions";
import { Fonte } from "./types";
import { isWordEnvironment } from "./utils";
import { useMemoryState } from "./memoryState";
import { AiQuotaNote } from "../components/AiQuota";
import { usePlan } from "../plan/PlanContext";
import FonteCard from "./FonteCard";
import { readSseStream } from "./sse";
import { WORD_AGENT_URL } from "../config/env";
import { Comment16Regular, TextQuote16Regular } from "@fluentui/react-icons";
import { AutoTextarea, RESULT_MAX_ROWS, RESULT_MIN_ROWS } from "../components/AutoTextarea";
import {
  SavedInstructions,
  erroreSalvataggio,
  risolviIstruzioni,
  useSavedInstructionsForm,
  useSavedPrompts,
} from "../components/SavedInstructions";
import { InformationRequest, Risposte, risposteDelGiro } from "../components/InformationRequest";
import { DocumentoUsato, InformazioneFornita, RichiestaInformazioni } from "../api/wordApi";
import { DocumentPicker } from "../components/DocumentPicker";
import { DocumentiUsati } from "../components/DocumentiUsati";

const Search: React.FC = () => {
  // ─────────────────────────────────────────────
  // 1. STATI CON CACHE (Inizializzazione Lazy)
  // ─────────────────────────────────────────────

  const { aiEsaurita, refresh } = usePlan();
  const [contesto, setContesto] = useMemoryState("search_contesto", "");
  // Istruzioni di scrittura: un modello salvato oppure testo libero (salvabile).
  const istruzioniForm = useSavedInstructionsForm("search");
  const writingPrompts = useSavedPrompts("scrittura");
  const [testoQuote, setTestoQuote] = useMemoryState("search_testoQuote", "");
  const [fonti, setFonti] = useMemoryState<Fonte[]>("search_fonti", []);
  const [senzaFonti, setSenzaFonti] = useMemoryState("search_senzaFonti", false);
  // Documenti di Jurio selezionati (solo id) ed esito della loro lettura.
  const [docs, setDocs] = useMemoryState<string[]>("search_docs", []);
  const [documentiUsati, setDocumentiUsati] = useMemoryState<DocumentoUsato[]>(
    "search_documentiUsati",
    []
  );
  const [avvisiDocumenti, setAvvisiDocumenti] = useMemoryState<string[]>("search_avvisiDocumenti", []);
  // Domande sulle informazioni mancanti (primo giro) e risposte dell'utente: solo in memoria.
  const [richiesta, setRichiesta] = useMemoryState<RichiestaInformazioni | null>("search_richiesta", null);
  const [risposte, setRisposte] = useMemoryState<Risposte>("search_risposte", {});
  // Domande e risposte dei giri già conclusi: il server non le ripropone e le usa per redigere.
  const [storico, setStorico] = useMemoryState<InformazioneFornita[]>("search_storico", []);

  // Stati volatili
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState("");
  const resultsRef = useRef<HTMLDivElement>(null);
  const pendingScroll = useRef(false);

  // All'arrivo della risposta porta in vista l'esito (non quando lo si ritrova riaprendo lo strumento).
  useEffect(() => {
    if (!testoQuote || isLoading || !pendingScroll.current) return;
    pendingScroll.current = false;
    resultsRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [testoQuote, isLoading]);

  // ─────────────────────────────────────────────
  // 2. SINCRONIZZAZIONE CACHE (useEffect)
  // ─────────────────────────────────────────────

  const handleClear = () => {
    setContesto("");
    istruzioniForm.setIstruzioni("");
    istruzioniForm.setPromptId("");
    istruzioniForm.resetSalvataggio();
    setTestoQuote("");
    setFonti([]);
    setSenzaFonti(false);
    setRichiesta(null);
    setRisposte({});
    setStorico([]);
    setDocs([]);
    setDocumentiUsati([]);
    setAvvisiDocumenti([]);
  };

  // ─────────────────────────────────────────────
  // 3. OFFICE.JS: Interazioni
  // ─────────────────────────────────────────────

  const handleGetSelection = async () => {
    if (!isWordEnvironment(setError)) return;
    try {
      await Word.run(async (context) => {
        const selection = context.document.getSelection();
        selection.load("text");
        await context.sync();
        if (selection.text.trim()) setContesto(selection.text);
      });
    } catch (err) {
      console.error("Errore lettura Word:", err);
      setError("Impossibile leggere il documento.");
    }
  };

  const handleInsertText = async () => {
    if (!isWordEnvironment(setError)) return;
    try {
      await Word.run(async (context) => {
        const selection = context.document.getSelection();
        selection.insertText(testoQuote, Word.InsertLocation.replace);
        await context.sync();
      });
    } catch (err) {
      console.error(err);
      setError("Impossibile inserire il testo nel documento.");
    }
  };

  const handleInsertComment = async () => {
    if (!isWordEnvironment(setError)) return;
    try {
      await Word.run(async (context) => {
        const selection = context.document.getSelection();
        selection.insertComment(testoQuote);
        await context.sync();
      });
    } catch (err) {
      console.error(err);
      setError("Impossibile inserire il commento.");
    }
  };

  // ─────────────────────────────────────────────
  // 4. CHIAMATA API
  // ─────────────────────────────────────────────

  /**
   * Primo giro: il server può rispondere con domande sulle informazioni mancanti.
   * Secondo giro (`seguito`): risposte fornite o "Redigi comunque" → si redige sempre, con [●] dove mancano dati.
   */
  const handleSearch = async (seguito?: {
    informazioni: InformazioneFornita[];
    giro: number;
    redigiComunque?: boolean;
  }) => {
    if (!contesto.trim()) {
      setError("Inserisci un concetto o cattura un testo.");
      return;
    }

    // O un modello o istruzioni proprie: il testo libero conta solo senza modello.
    const erroreIstruzione = erroreSalvataggio(istruzioniForm, "scrittura");
    if (erroreIstruzione) {
      setError(erroreIstruzione);
      return;
    }
    const daSalvare = istruzioniForm.salva && !istruzioniForm.promptId && !!istruzioniForm.istruzioni.trim();

    setIsLoading(true);
    setError("");
    setTestoQuote("");
    setFonti([]);
    setSenzaFonti(false);
    setDocumentiUsati([]);
    setAvvisiDocumenti([]);
    if (!seguito) {
      setRichiesta(null);
      setRisposte({});
      setStorico([]);
    }
    setStatusMessage(
      docs.length > 0
        ? "Lettura dei documenti selezionati..."
        : seguito
          ? "Avvio redazione..."
          : "Analisi della richiesta..."
    );

    try {
      // Salvataggio prima della richiesta AI: se fallisce non si consuma quota.
      // L'istruzione salvata diventa il modello scelto e la richiesta la usa per id.
      if (daSalvare) setStatusMessage("Salvataggio dell'istruzione...");
      const { promptId: modello, testoLibero } = await risolviIstruzioni(istruzioniForm, writingPrompts.save);
      if (daSalvare) setStatusMessage("Analisi della richiesta...");

      const response = await fetchWithSecurity(WORD_AGENT_URL, {
        action: "research",
        contesto: contesto,
        promptIndirizzamento: modello ? "" : testoLibero,
        ...(modello ? { promptId: modello } : {}),
        ...(docs.length > 0 ? { docs } : {}),
        ...(seguito ? { informazioni: seguito.informazioni, giro: seguito.giro } : {}),
        ...(seguito?.redigiComunque ? { redigiComunque: true } : {}),
        filters: [],
      });

      await readSseStream<{
        esito?: "domande";
        motivo?: string;
        domande?: RichiestaInformazioni["domande"];
        giro?: number;
        maxGiri?: number;
        testoQuote?: string;
        fonti?: Fonte[];
        senzaFonti?: boolean;
        documentiUsati?: DocumentoUsato[];
        avvisiDocumenti?: string[];
      }>(response, {
        onStatus: setStatusMessage,
        onResult: (result) => {
          if (result?.esito === "domande" && result.domande?.length) {
            setRichiesta({
              motivo: result.motivo || "",
              domande: result.domande,
              giro: result.giro ?? 1,
              maxGiri: result.maxGiri ?? 1,
            });
            setRisposte({});
            // Lo storico avanza solo quando arriva il nuovo giro: un errore di rete non duplica le risposte.
            setStorico(seguito?.informazioni ?? []);
            return;
          }
          setRichiesta(null);
          setRisposte({});
          setStorico([]);
          const testo = result?.testoQuote?.trim() || "";
          if (!testo) {
            setError("Non è stato possibile redigere il testo: riformula il concetto o le istruzioni.");
            return;
          }
          pendingScroll.current = true;
          setTestoQuote(testo);
          setFonti(result?.senzaFonti ? [] : result?.fonti || []);
          setSenzaFonti(!!result?.senzaFonti);
          setDocumentiUsati(result?.documentiUsati ?? []);
          setAvvisiDocumenti(result?.avvisiDocumenti ?? []);
        },
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Si è verificato un errore durante la richiesta."
      );
      console.error(err);
    } finally {
      setIsLoading(false);
      setStatusMessage("");
      void refresh();
    }
  };

  /** Chiude il giro di domande: accumula le risposte e prosegue (altre domande o redazione). */
  const rispondi = (redigiComunque: boolean) => {
    if (!richiesta) return;
    const informazioni = [...storico, ...risposteDelGiro(richiesta.domande, risposte)];
    void handleSearch({ informazioni, giro: richiesta.giro, ...(redigiComunque ? { redigiComunque } : {}) });
  };

  return (
    <div className="tool-body">
      <div className="search-form">
        <div className="form-group">
          <div className="form-group-header">
            <label htmlFor="search-contesto">Concetto o tema chiave</label>
            <button type="button" onClick={handleGetSelection} className="btn-link">
              Cattura da Word
            </button>
          </div>
          <AutoTextarea
            id="search-contesto"
            minRows={4}
            maxRows={10}
            value={contesto}
            onValueChange={setContesto}
            onDictationError={setError}
            placeholder="Es. L'impatto dell'intelligenza artificiale generativa sulla produttività dei reparti legali nel settore bancario..."
          />
          <p className="field-hint">
            <strong>Consiglio:</strong> esprimi un <strong>singolo concetto dettagliato</strong> per
            volta. Evita elenchi o domande multiple: più il contesto è circoscritto, più accurati
            saranno i risultati.
          </p>
        </div>

        <SavedInstructions
          kind="scrittura"
          prompts={writingPrompts.prompts}
          loadError={writingPrompts.error}
          form={istruzioniForm}
          disabled={isLoading}
          onDictationError={setError}
        />

        <DocumentPicker selected={docs} onChange={setDocs} disabled={isLoading} />
      </div>

      {error && <div className="error-box">{error}</div>}

      {!isLoading && (
        <>
          <button
            onClick={() => void handleSearch()}
            disabled={!contesto.trim() || aiEsaurita}
            className="btn-primary"
          >
            Cerca Fonti e Redigi
          </button>
          <AiQuotaNote />
        </>
      )}

      {isLoading && (
        <div className="loader-container animate-slide-up" role="status">
          <div className="loader-header">
            <div className="loader-spinner-inline"></div>
            <span className="loader-status-text">{statusMessage || "Ricerca in corso..."}</span>
          </div>
        </div>
      )}

      {!isLoading && richiesta && (
        <InformationRequest
          richiesta={richiesta}
          risposte={risposte}
          onRisposteChange={setRisposte}
          onCompleta={() => rispondi(false)}
          onRedigiComunque={() => rispondi(true)}
          disabled={aiEsaurita}
          onDictationError={setError}
        />
      )}

      {testoQuote && (
        <div className="result-section" ref={resultsRef}>
          <div className="result-box">
            <div className="result-header">
              <h3>Esito della ricerca</h3>
              <button onClick={handleClear} className="btn-link">
                Ripulisci
              </button>
            </div>
            <AutoTextarea
              className="result-textarea"
              aria-label="Esito della ricerca"
              minRows={RESULT_MIN_ROWS}
              maxRows={RESULT_MAX_ROWS}
              dictation={false}
              value={testoQuote}
              onValueChange={setTestoQuote}
            />
          </div>

          {senzaFonti && (
            <p className="field-hint" role="note">
              <strong>Nessuna fonte pertinente in banca dati.</strong> Il testo è redatto solo sulla base
              del concetto, delle istruzioni{documentiUsati.length > 0 ? " e dei tuoi documenti" : ""}, senza
              citazioni giurisprudenziali: verificalo prima di usarlo.
            </p>
          )}

          <DocumentiUsati usati={documentiUsati} avvisi={avvisiDocumenti} />

          <div className="actions-row">
            <button onClick={handleInsertText} className="btn-primary">
              <TextQuote16Regular aria-hidden />
              Inserisci
            </button>
            <button onClick={handleInsertComment} className="btn-secondary">
              <Comment16Regular aria-hidden />
              Commento
            </button>
          </div>

          {fonti.length > 0 && (
            <div className="fonti-section">
              <h4>Fonti utilizzate</h4>
              {fonti.map((fonte, idx) => (
                <FonteCard key={fonte.id || idx} fonte={fonte} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default Search;
