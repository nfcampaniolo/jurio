import { beforeEach, describe, expect, it, vi } from "vitest";

const enrich = vi.hoisted(() => vi.fn());
vi.mock("@functions/privacy/dlp", () => ({ enrichVaultWithDlp: enrich, isDlpEnabled: () => true }));

import { maskUserDocumentText } from "@functions/support/maskedUserDocument";

describe("maskUserDocumentText", () => {
  beforeEach(() => {
    enrich.mockReset().mockResolvedValue(true);
  });

  it("usa lo stesso segnaposto per la stessa persona e segnaposto diversi per persone diverse", async () => {
    const out = await maskUserDocumentText("Mario Rossi cita Luigi Verdi. Il debito di Luigi Verdi verso Mario Rossi.");
    expect(out).toBe("{NOME_1} cita {NOME_2}. Il debito di {NOME_2} verso {NOME_1}.");
  });

  it("aggiunge i dati trovati da DLP senza cambiare la numerazione delle regole", async () => {
    enrich.mockImplementation(async (vault) => {
      vault.registerExternalFindings([{ value: "podere Cascinetta", category: "INDIRIZZO" }]);
      return true;
    });
    expect(await maskUserDocumentText("Dal podere Cascinetta a via Roma 12, Milano.")).toMatch(/^Dal \{INDIRIZZO_2\} a \{INDIRIZZO_1\}/);
  });

  it("non restituisce testo se DLP non risponde", async () => {
    enrich.mockResolvedValue(false);
    await expect(maskUserDocumentText("Mario Rossi")).rejects.toThrow("MASKING_UNAVAILABLE");
  });

  it("lascia vuoto un documento senza testo", async () => {
    expect(await maskUserDocumentText(" \n")).toBe("");
    expect(enrich).not.toHaveBeenCalled();
  });
});
