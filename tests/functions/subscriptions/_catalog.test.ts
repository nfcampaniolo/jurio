import { describe, expect, it } from "vitest";
import { isMonthlyPlan, isPaidPlan, isPlanOnHold, PAID_PROVIDERS, planLabel } from "@functions/subscriptions/_catalog";

describe("plan catalog", () => {
  it("recognises the purchasable plans only", () => {
    expect(isPaidPlan("personale")).toBe(true);
    expect(isPaidPlan("word_m")).toBe(true);
    expect(isPaidPlan("prova")).toBe(false);
    expect(isPaidPlan("team3")).toBe(false);
    expect(isPaidPlan(42)).toBe(false);
  });

  it("uses the commercial names of the pricing page", () => {
    expect(planLabel("personale")).toBe("Essential annuale");
    expect(planLabel("word_m")).toBe("Legal Integration mensile");
    expect(planLabel("business")).toBe("Business annuale");
    expect(planLabel("sconosciuto")).toBe("sconosciuto");
  });

  it("tells monthly plans apart and lists the paying providers", () => {
    expect(isMonthlyPlan("business_m")).toBe(true);
    expect(isMonthlyPlan("business")).toBe(false);
    expect(PAID_PROVIDERS.has("stripe")).toBe(true);
    expect(PAID_PROVIDERS.has("team_invite")).toBe(false);
  });

  it("puts the Legal Integration and Business plans on hold, not Essential", () => {
    for (const id of ["word", "word_m", "business", "business_m"]) expect(isPlanOnHold(id)).toBe(true);
    expect(isPlanOnHold("personale")).toBe(false);
    expect(isPlanOnHold("personale_m")).toBe(false);
  });
});
