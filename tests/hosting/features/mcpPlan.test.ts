import { describe, expect, it } from "vitest";
import { MCP_PLAN_IDS, hasMcpPlan } from "@/features/auth/mcpPlan";
import { MCP_PLAN_IDS as SERVER_MCP_PLAN_IDS } from "@functions/mpc/pianoRichiesto";

describe("piani con collegamento MCP", () => {
  it("la copia del consenso OAuth coincide con l'elenco del server MCP", () => {
    expect([...MCP_PLAN_IDS].sort()).toEqual([...SERVER_MCP_PLAN_IDS].sort());
  });

  it("riconosce i piani inclusi e scarta gli altri", () => {
    expect(hasMcpPlan("business_m")).toBe(true);
    expect(hasMcpPlan("nessuno")).toBe(false);
    expect(hasMcpPlan("")).toBe(false);
  });
});
