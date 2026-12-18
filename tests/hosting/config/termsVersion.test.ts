import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * La versione dei Termini citata al checkout, nell'email di conferma d'ordine e nel registro dei consensi
 * dell'account deve essere quella pubblicata in public/termini.html, e le ancore citate devono esistere.
 * Lo stesso per la versione dell'informativa privacy.
 */

const ROOT = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
const constant = (file: string, name = "TERMS_VERSION") =>
  read(file).match(new RegExp(`export const ${name} = "([^"]+)"`))?.[1];
const publishedVersion = (html: string) => html.match(/document:\s*\{[\s\S]*?version:\s*"([^"]+)"/)?.[1];

describe("versione dei Termini", () => {
  const termini = read("public/termini.html");
  const published = publishedVersion(termini);

  it("checkout, email e registro dei consensi citano la versione pubblicata", () => {
    expect(published).toBeDefined();
    expect(constant("src/features/plans/hooks/stripeCheckout.ts")).toBe(published);
    // L'email di conferma d'ordine la importa da qui.
    expect(constant("functions/src/privacy/policyVersions.ts")).toBe(published);
    expect(read("functions/src/email/plans/html.ts")).toContain('from "../../privacy/policyVersions"');
  });

  it("il registro dei consensi annota la versione pubblicata dell'informativa", () => {
    const privacy = publishedVersion(read("public/privacy.html"));
    expect(privacy).toBeDefined();
    expect(constant("functions/src/privacy/policyVersions.ts", "PRIVACY_VERSION")).toBe(privacy);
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
