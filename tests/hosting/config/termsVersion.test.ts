import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * La versione dei Termini citata al checkout e nell'email di conferma d'ordine deve essere
 * quella pubblicata in public/termini.html, e le ancore citate devono esistere.
 */

const ROOT = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
const constant = (file: string) => read(file).match(/export const TERMS_VERSION = "([^"]+)"/)?.[1];

describe("versione dei Termini", () => {
  const termini = read("public/termini.html");
  const published = termini.match(/document:\s*\{[\s\S]*?version:\s*"([^"]+)"/)?.[1];

  it("checkout ed email citano la versione pubblicata", () => {
    expect(published).toBeDefined();
    expect(constant("src/features/plans/hooks/stripeCheckout.ts")).toBe(published);
    expect(constant("functions/src/email/plans/html.ts")).toBe(published);
  });

  it("esistono le ancore del recesso e del modulo usate nei link", () => {
    expect(termini).toContain('id="recesso"');
    expect(termini).toContain('id="modulo-recesso"');
  });

  it("gli articoli sono numerati nel testo, da 1 a 11", () => {
    const numbers = [...termini.matchAll(/<h2>Art\. (\d+) –/g)].map((m) => Number(m[1]));
    expect(numbers).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
  });
});
