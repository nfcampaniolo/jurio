import { describe, expect, it } from "vitest";
import { genkit, z } from "genkit";
import type { ModelMiddleware } from "genkit/model";
import { pseudonymizeGenkit, withPseudonymization } from "@functions/privacy/pseudonymization";

/**
 * Prova con il vero ciclo dei tool di Genkit (maxTurns): il proxy su `generate` vede solo la
 * prima chiamata, quindi sono i giri successivi a dimostrare che anche i risultati dei tool
 * arrivano al modello pseudonimizzati.
 */
function setup() {
  const base = genkit({});
  const modelRequests: Array<{ messages: Array<{ role: string; content: Array<Record<string, unknown>> }> }> = [];
  const toolInputs: string[] = [];

  base.defineModel({ name: "test/fake", apiVersion: "v2", supports: { tools: true, multiturn: true } }, async (request, options) => {
    modelRequests.push(JSON.parse(JSON.stringify(request)));
    const lastMessage = request.messages[request.messages.length - 1];
    if (lastMessage.role !== "tool") {
      // Primo giro: il modello chiede di leggere il fascicolo del cliente citato nel prompt.
      const cliente = JSON.stringify(request.messages).match(/\{NOME_\d+\}/)?.[0] ?? "nessuno";
      return {
        message: {
          role: "model",
          content: [{ toolRequest: { name: "leggiFascicolo", ref: "1", input: { cliente } } }],
        },
        finishReason: "stop",
      };
    }
    // Secondo giro: risponde citando i segnaposto ricevuti, in streaming a pezzi.
    const toolText = JSON.stringify(lastMessage.content);
    const tokens = Array.from(new Set(toolText.match(/\{[A-Z_]+_\d+\}/g) ?? []));
    const text = `Ho letto il fascicolo di ${tokens.join(" e ")}.`;
    options?.sendChunk?.({ content: [{ text: text.slice(0, 30) }] });
    options?.sendChunk?.({ content: [{ text: text.slice(30) }] });
    return { message: { role: "model", content: [{ text }] }, finishReason: "stop" };
  });

  const leggiFascicolo = base.defineTool(
    {
      name: "leggiFascicolo",
      description: "Legge il fascicolo di un cliente",
      inputSchema: z.object({ cliente: z.string() }),
      outputSchema: z.string(),
    },
    async ({ cliente }) => {
      toolInputs.push(cliente);
      return `Fascicolo di ${cliente}. Controparte: Giulia Bianchi, email giulia.bianchi@studio.it, CF BNCGLI80A41H501X.`;
    }
  );

  return { ai: pseudonymizeGenkit(base), leggiFascicolo, modelRequests, toolInputs };
}

describe("pseudonimizzazione nel ciclo dei tool di Genkit", () => {
  it("il modello non vede mai in chiaro né il prompt né i risultati dei tool", async () => {
    const { ai, leggiFascicolo, modelRequests, toolInputs } = setup();
    const chunks: string[] = [];

    const response = await withPseudonymization({}, () =>
      ai.generate({
        model: "test/fake",
        prompt: "Riassumi la posizione del cliente Mario Rossi.",
        tools: [leggiFascicolo],
        maxTurns: 3,
        onChunk: (chunk) => {
          if (chunk.role === "model") chunks.push(chunk.text);
        },
      })
    );

    expect(modelRequests).toHaveLength(2);
    const sentToModel = JSON.stringify(modelRequests);
    for (const personal of ["Mario Rossi", "Giulia Bianchi", "giulia.bianchi@studio.it", "BNCGLI80A41H501X"]) {
      expect(sentToModel).not.toContain(personal);
    }
    expect(sentToModel).toContain("{NOME_1}");

    // Il tool riceve il dato originale, non il segnaposto.
    expect(toolInputs).toEqual(["Mario Rossi"]);

    // Risposta e streaming tornano in chiaro.
    expect(response.text).toContain("Mario Rossi");
    expect(response.text).toContain("Giulia Bianchi");
    expect(response.text).not.toMatch(/\{[A-Z_]+_\d+\}/);
    expect(chunks.join("")).toBe(response.text);
  });

  it("aggiunge il middleware a quelli già presenti nella richiesta", async () => {
    const { ai, leggiFascicolo, modelRequests } = setup();
    const seenByOwnMiddleware: string[] = [];
    // Tipo esplicito: `use` accetta un'unione di forme e TypeScript non deduce i parametri.
    const ownMiddleware: ModelMiddleware = async (request, next) => {
      seenByOwnMiddleware.push(JSON.stringify(request.messages));
      return next(request);
    };

    await withPseudonymization({}, () =>
      ai.generate({
        model: "test/fake",
        prompt: "Riassumi la posizione del cliente Mario Rossi.",
        tools: [leggiFascicolo],
        maxTurns: 3,
        use: [ownMiddleware],
      })
    );

    expect(modelRequests).toHaveLength(2);
    expect(seenByOwnMiddleware).toHaveLength(2);
  });

  it("senza una richiesta attiva non cambia nulla", async () => {
    const { ai, leggiFascicolo, modelRequests } = setup();

    await ai.generate({
      model: "test/fake",
      prompt: "Riassumi la posizione del cliente Mario Rossi.",
      tools: [leggiFascicolo],
      maxTurns: 3,
    });

    expect(JSON.stringify(modelRequests[0])).toContain("Mario Rossi");
  });
});
