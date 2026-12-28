import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as client from "@/features/profile/hooks/mcpUsage";
import * as server from "@functions/mpc/usageReport";

// pianiJurio registra il nome da una costante: qui si leggono solo i nomi scritti per esteso
const MCP_REGISTERED_MIN = 7;

const DAYS: Array<Record<string, unknown>> = [
  // Registrato prima di toolsOk: ricerche meno errori e rifiuti del giorno
  { calls: 12, errors: 1, rejected: 2, tools: { ricercasemantica: 8, pianijurio: 2, estrattoanonimizzato: 2 } },
  // Con toolsOk: contano solo le ricerche riuscite; catalogoPrompt consuma "research" ma non vale tempo
  { calls: 5, errors: 1, tools: { ricercanormativa: 3, testonorma: 1, catalogoprompt: 1 }, toolsOk: { ricercanormativa: 2, testonorma: 1, catalogoprompt: 1 } },
  // Solo errori, prima o dopo toolsOk
  { calls: 3, errors: 3, tools: { ricercaidentificativo: 3 } },
  // Valori non validi
  { calls: "x", tools: "broken", toolsOk: null },
  {},
];

describe("uso MCP nel resoconto e nella pagina Utilizzi", () => {
  it("la copia del frontend coincide con quella del server", () => {
    expect(client.MCP_SEARCH_TOOLS).toEqual(server.MCP_SEARCH_TOOLS);
    expect(client.MCP_RESEARCH_COUNTER_TOOLS).toEqual(server.MCP_RESEARCH_COUNTER_TOOLS);
    for (const day of DAYS) {
      expect(client.mcpUsageOfDay(day)).toEqual(server.mcpUsageOfDay(day));
    }
  });

  it("conta come ricerche solo le chiamate di ricerca andate a buon fine", () => {
    expect(server.mcpUsageOfDay(DAYS[0])).toEqual({ searches: 5, researchCalls: 8, calls: 12 });
    expect(server.mcpUsageOfDay(DAYS[1])).toEqual({ searches: 3, researchCalls: 5, calls: 5 });
    expect(server.mcpUsageOfDay(DAYS[2])).toEqual({ searches: 0, researchCalls: 3, calls: 3 });
    expect(server.mcpUsageOfDay(DAYS[3])).toEqual(server.EMPTY_MCP_USAGE);
    expect(server.mcpUsageOfDay(DAYS[4])).toEqual(server.EMPTY_MCP_USAGE);
  });

  it("somma i giorni del mese", () => {
    const month = DAYS.map(server.mcpUsageOfDay).reduce(server.addMcpUsage, server.EMPTY_MCP_USAGE);
    expect(month).toEqual({ searches: 8, researchCalls: 16, calls: 20 });
  });

  it("i nomi dei tool sono quelli registrati dal server MCP", () => {
    // Le chiavi di mcp_usage sono i nomi dei tool passati per normalizeUsageKey (minuscole)
    const dir = resolve(process.cwd(), "functions/src/mpc/tools");
    const registered = readdirSync(dir)
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) => [...readFileSync(resolve(dir, file), "utf8").matchAll(/registerTool\(\s*"([^"]+)"/g)].map((m) => m[1].toLowerCase()));
    expect(registered.length).toBeGreaterThanOrEqual(MCP_REGISTERED_MIN);
    for (const tool of server.MCP_RESEARCH_COUNTER_TOOLS) expect(registered).toContain(tool);
  });
});
