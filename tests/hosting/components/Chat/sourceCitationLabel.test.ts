import { describe, expect, it } from "vitest";
import { getSourceCitationLabel, isDisplayableSource } from "@/features/chat/utils/sourceCitationLabel";

describe("source citation label", () => {
  it("hides a decision identified only by the court, as saved in the November chats", () => {
    // Forma reale delle 8 fonti senza numero del report (5 Cassazione, 3 Consiglio di Stato).
    expect(isDisplayableSource({
      _type: "giurisprudenza_semantica", identificativo: "CORTE DI CASSAZIONE", organo_giudicante: "CORTE DI CASSAZIONE",
      documento_id: "id-sintetico", data_pubblicazione: null,
    })).toBe(false);
    expect(isDisplayableSource({
      _type: "giurisprudenza_semantica", identificativo: "CONSIGLIO DI STATO", organo_giudicante: "CONSIGLIO DI STATO",
    })).toBe(false);
  });

  it("keeps numbered decisions, dated decisions, documents and web sources", () => {
    expect(isDisplayableSource({ _type: "giurisprudenza_semantica", identificativo: "3574/2026", numero_sentenza: "3574/2026", organo_giudicante: "CORTE DI CASSAZIONE" })).toBe(true);
    expect(isDisplayableSource({ _type: "giurisprudenza_semantica", identificativo: "CORTE DI CASSAZIONE del 12/03/2024", organo_giudicante: "CORTE DI CASSAZIONE", data_pubblicazione: "12/03/2024" })).toBe(true);
    expect(isDisplayableSource({ _type: "document_chunk", identificativo: "atto.pdf" })).toBe(true);
    expect(isDisplayableSource({ _type: "web_search", identificativo: "www.brocardi.it" })).toBe(true);
  });

  it("shows court, section and date when the number is missing", () => {
    // Data sintetica.
    expect(getSourceCitationLabel({
      organo_giudicante: "CORTE DI CASSAZIONE", sezione: "Sez. IV", data_pubblicazione: "12/03/2024",
    })).toBe("CORTE DI CASSAZIONE · Sez. IV · 12/03/2024");
  });
});
