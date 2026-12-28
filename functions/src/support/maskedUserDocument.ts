import { enrichVaultWithDlp } from "../privacy/dlp";
import { PseudonymizationVault } from "../privacy/pseudonymization";

/** Più dei 2s usati per i messaggi della chat: qui si analizza un documento intero. */
const DLP_TIMEOUT_MS = 15_000;

/**
 * Sostituisce i dati personali di un documento dell'utente con segnaposto ({NOME_1}, {IBAN_1}…), per il server MCP.
 *
 * - Va chiamata sul documento intero, prima di dividerlo in parti: così ogni segnaposto indica la stessa persona in tutte.
 * - I dati trovati dalle regole si registrano prima di quelli di DLP: la loro numerazione non dipende da DLP.
 * - Se DLP è attivo ma non risponde lancia "MASKING_UNAVAILABLE": con le sole regole una parte potrebbe mostrare
 *   un nome che un'altra maschera.
 * - La mappa segnaposto→valore non lascia questa funzione e non viene salvata.
 */
export async function maskUserDocumentText(text: string): Promise<string> {
  if (!text.trim()) return "";
  const vault = new PseudonymizationVault();
  try {
    vault.registerPayload(text);
    if (!(await enrichVaultWithDlp(vault, { prompt: text }, { timeoutMs: DLP_TIMEOUT_MS }))) {
      throw new Error("MASKING_UNAVAILABLE");
    }
    return vault.pseudonymize(text);
  } finally {
    vault.clear();
  }
}
