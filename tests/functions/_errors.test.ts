import { describe, expect, it } from "vitest";
import { PlanFeatureError, toolErrorText } from "@functions/_errors";

describe("_errors", () => {
  it("PlanFeatureError resta FORBIDDEN per i chiamanti e porta la spiegazione", () => {
    const err = new PlanFeatureError("web", "personale", "Il piano Essential non include «Ricerca web certificata».");
    expect(err.message).toBe("FORBIDDEN");
    expect(err).toMatchObject({ feature: "web", planId: "personale", name: "PlanFeatureError" });
  });

  it("toolErrorText dà al modello la spiegazione del piano, altrimenti il messaggio di ripiego", () => {
    const err = new PlanFeatureError("web", "personale", "spiegazione");
    expect(toolErrorText(err, "ripiego")).toBe("spiegazione");
    expect(toolErrorText(new Error("FORBIDDEN"), "ripiego")).toBe("ripiego");
  });
});
