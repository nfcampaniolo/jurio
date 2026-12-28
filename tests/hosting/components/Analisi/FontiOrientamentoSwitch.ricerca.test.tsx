import { describe, test, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { FontiOrientamentoSwitch } from "@/features/analisi/components/FontiOrientamentoSwitch";
import type { OrientamentoDialettico, PrecedenteReperito } from "@/features/analisi/hooks/types";

vi.mock("@/features/analisi/components/PrecedenteCard", () => ({
  PrecedenteCard: ({ precedente }: { precedente: PrecedenteReperito }) => <div data-testid="card">{precedente.id}</div>,
}));

const orientamento = {
  titoloTesi: "T", argomentazioneLogica: "A",
  fonti: [
    { id: "sent-a", fonte: "interna", gradoPertinenza: 90, organo: "CORTE DI CASSAZIONE", anno: 2019, massimaUfficiale: "fideiussione" },
    // Sessione salvata prima degli estremi nella fonte: si leggono dal nodo della mappa.
    { id: "sent-b", fonte: "interna", gradoPertinenza: 70 },
  ],
} as OrientamentoDialettico;
const nodi = [{ id: "prov_b", sourceId: "sent-b", metadata: { organo_giudicante: "CONSIGLIO DI STATO", numero_sentenza: "5/2024", massima: "appalti" } }];
const ids = () => screen.getAllByTestId("card").map((card) => card.textContent);

describe("FontiOrientamentoSwitch: ricerca e ordinamento", () => {
  test("cerca per organo e massima, anche nelle sessioni salvate in passato", () => {
    render(<FontiOrientamentoSwitch orientamentoFavorevole={orientamento} onToggleEsclusione={vi.fn()} nodiMappa={nodi} />);
    const search = screen.getByLabelText("Cerca tra i precedenti");
    fireEvent.change(search, { target: { value: "consiglio di stato" } });
    expect(ids()).toEqual(["sent-b"]);
    fireEvent.change(search, { target: { value: "FIDEIUSS" } });
    expect(ids()).toEqual(["sent-a"]);
  });

  test("ordina per anno", () => {
    render(<FontiOrientamentoSwitch orientamentoFavorevole={orientamento} onToggleEsclusione={vi.fn()} nodiMappa={nodi} />);
    expect(ids()).toEqual(["sent-a", "sent-b"]);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "anno" } });
    expect(ids()).toEqual(["sent-b", "sent-a"]);
  });
});
