import { describe, expect, it } from "vitest";
import { isPlanOnHold } from "@/features/plans/hooks/planAvailability";

describe("isPlanOnHold", () => {
  it("sospende Legal Integration, Business e i piani Team", () => {
    for (const id of ["word", "word_m", "business", "business_m", "business_y", "team3", "team7"]) {
      expect(isPlanOnHold({ id, name: "qualsiasi" })).toBe(true);
    }
  });

  it("lascia acquistabile Essential", () => {
    expect(isPlanOnHold({ id: "personale", name: "Essential annuale" })).toBe(false);
    expect(isPlanOnHold({ id: "personale_m", name: "Essential mensile" })).toBe(false);
  });

  it("senza id decide dal nome del piano", () => {
    expect(isPlanOnHold({ name: "Legal Integration mensile" })).toBe(true);
    expect(isPlanOnHold({ name: "Business annuale" })).toBe(true);
    expect(isPlanOnHold({ name: "Team 5" })).toBe(true);
    expect(isPlanOnHold({ name: "Essential mensile" })).toBe(false);
    expect(isPlanOnHold({})).toBe(false);
  });
});
