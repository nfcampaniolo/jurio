import { describe, expect, it } from "vitest";
import { PlanDeniedError, planDenialReason, readPlanDenialReason } from "@/shared/services/planDenial";

const denied = { error: "Forbidden", code: "PLAN_FEATURE_NOT_INCLUDED", details: "Il piano Essential non include «X»." };

describe("planDenial", () => {
  it("riconosce solo i dinieghi di piano con una spiegazione", () => {
    expect(planDenialReason(denied)).toBe(denied.details);
    expect(planDenialReason({ error: "Forbidden", details: "FORBIDDEN" })).toBeNull();
    expect(planDenialReason({ code: "PLAN_FEATURE_NOT_INCLUDED", details: "  " })).toBeNull();
    expect(planDenialReason(null)).toBeNull();
  });

  it("legge la spiegazione da una risposta 403 lasciandone leggibile il corpo", async () => {
    const response = new Response(JSON.stringify(denied), { status: 403 });

    await expect(readPlanDenialReason(response)).resolves.toBe(denied.details);
    await expect(response.json()).resolves.toEqual(denied);
  });

  it("ignora risposte non 403, corpi non JSON e oggetti senza clone", async () => {
    await expect(readPlanDenialReason(new Response(JSON.stringify(denied), { status: 429 }))).resolves.toBeNull();
    await expect(readPlanDenialReason(new Response("x", { status: 403 }))).resolves.toBeNull();
    await expect(readPlanDenialReason({ status: 403 } as Response)).resolves.toBeNull();
  });

  it("PlanDeniedError resta riconoscibile come 403 e porta la spiegazione", () => {
    const err = new PlanDeniedError("motivo");
    expect(err.message).toContain("403");
    expect(err.reason).toBe("motivo");
  });
});
