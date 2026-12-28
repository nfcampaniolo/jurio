import { describe, expect, it } from "vitest";
import { mascheraTitolo } from "@functions/mpc/titoloMascherato";

describe("mascheraTitolo", () => {
  it.each([
    ["ricorso_cutrupi_def.pdf", "ricorso […] def"],
    ["Contratto di locazione Rossi-Bianchi 2024.pdf", "Contratto di locazione […] 2024"],
    ["ATTO DI CITAZIONE ROSSI C. VERDI.pdf", "ATTO DI CITAZIONE […] C […]"],
    ["RSSMRA80A01H501U.pdf", "[…]"],
    ["3331234567.pdf", "[…]"],
    ["Responsabilità medica.pdf", "Responsabilità […]"],
    ["", "[…]"],
  ])("%s", (titolo, atteso) => expect(mascheraTitolo(titolo)).toBe(atteso));
});
