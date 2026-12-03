import { useEffect, useState } from "react";
import { fetchSentenceText, SentenceTextError, type SentenceTextBlock } from "@/shared/services/sentenceText";

export type TestoIntegraleStatus = "idle" | "loading" | "ready" | "unavailable" | "error";

interface TestoIntegraleState {
  status: TestoIntegraleStatus;
  blocks: SentenceTextBlock[];
}

/** Esito del caricamento, legato all'id richiesto per ignorare risposte di documenti precedenti. */
interface LoadedResult extends TestoIntegraleState {
  id: string;
}

const NO_BLOCKS: SentenceTextBlock[] = [];

const statusFor = (err: unknown): TestoIntegraleStatus =>
  err instanceof SentenceTextError && (err.status === 404 || err.status === 413) ? "unavailable" : "error";

/** Carica il testo integrale anonimizzato quando il PDF originale non può essere mostrato. */
export const useTestoIntegrale = (id: string, enabled: boolean): TestoIntegraleState => {
  const [result, setResult] = useState<LoadedResult | null>(null);

  useEffect(() => {
    if (!enabled || !id) return;

    let cancelled = false;
    fetchSentenceText(id)
      .then(({ blocks }) => {
        if (cancelled) return;
        setResult(
          blocks.length > 0 ? { id, status: "ready", blocks } : { id, status: "unavailable", blocks: NO_BLOCKS }
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error("[useTestoIntegrale] Errore nel recupero del testo integrale:", err);
        setResult({ id, status: statusFor(err), blocks: NO_BLOCKS });
      });

    return () => {
      cancelled = true;
    };
  }, [id, enabled]);

  if (!enabled || !id) return { status: "idle", blocks: NO_BLOCKS };
  if (!result || result.id !== id) return { status: "loading", blocks: NO_BLOCKS };
  return { status: result.status, blocks: result.blocks };
};
