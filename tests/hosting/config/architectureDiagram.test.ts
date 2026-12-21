import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * docs/architettura/jurio-architettura.drawio è su una sola riga: due branch che lo modificano vanno
 * sempre in conflitto, e "Accetta entrambi" incolla un secondo documento intero dopo il primo
 * (draw.io apre solo il primo). È successo due volte: questo test lo ferma in CI.
 * Se fallisce, ricomporre le copie cella per cella (id delle celle) partendo dalla versione base.
 */

const FILE = path.join(process.cwd(), "docs/architettura/jurio-architettura.drawio");

describe("mappa dell'architettura (draw.io)", () => {
  const xml = fs.readFileSync(FILE, "utf8");

  it("contiene un solo documento draw.io", () => {
    expect(xml.match(/<mxfile\b/g)).toHaveLength(1);
    expect(xml.trim().endsWith("</mxfile>")).toBe(true);
  });

  it("ogni pagina compare una volta sola", () => {
    const ids = [...xml.matchAll(/<diagram\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("le celle hanno id unici in ogni pagina", () => {
    for (const [, id, body] of xml.matchAll(/<diagram\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/diagram>/g)) {
      const cellIds = [...body.matchAll(/<mxCell\b[^>]*?\bid="([^"]+)"/g)].map((m) => m[1]);
      const duplicates = cellIds.filter((cell, i) => cellIds.indexOf(cell) !== i);
      expect(duplicates, `pagina ${id}`).toEqual([]);
    }
  });
});
