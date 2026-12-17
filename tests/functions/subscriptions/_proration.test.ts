import { describe, expect, it } from "vitest";
import { computePlanChangeCredit, MAX_CREDIT_DAYS, type PlanChangeInput } from "@functions/subscriptions/_proration";
import {
  computePlanChangeCredit as computePlanChangeCreditFrontend,
  planChangeNote,
  registerExpireMs,
} from "@/features/plans/hooks/proration";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 10, 12);

const ESSENTIAL_Y = { price: 61, durationDays: 365 };
const WORD_Y = { price: 120, durationDays: 365 };
const BUSINESS_Y = { price: 244, durationDays: 365 };
const ESSENTIAL_M = { price: 6.1, durationDays: 30 };

const input = (over: Omit<Partial<PlanChangeInput>, "current"> & { current?: Partial<PlanChangeInput["current"]> } = {}): PlanChangeInput => ({
  nowMs: NOW,
  currentPlanPrice: ESSENTIAL_Y,
  purchasedPlanId: "word",
  purchasedPlanPrice: WORD_Y,
  ...over,
  current: {
    planId: "personale",
    provider: "stripe",
    expireMs: NOW + 200 * DAY,
    paidValue: 61,
    paidPlanId: "personale",
    periodDays: 365,
    ...over.current,
  },
});

const CASES: Array<[string, PlanChangeInput]> = [
  ["Essential → Legal Integration", input()],
  ["importo pagato con coupon", input({ current: { paidValue: 30.5 } })],
  ["importo non salvato: listino", input({ current: { paidValue: undefined, paidPlanId: undefined, periodDays: undefined } })],
  ["importo riferito a un altro piano (acquisto team)", input({ current: { paidValue: 650, paidPlanId: "team3" } })],
  ["verso un piano più economico", input({ current: { planId: "business", paidPlanId: "business", paidValue: 244 }, currentPlanPrice: BUSINESS_Y, purchasedPlanId: "personale_m", purchasedPlanPrice: ESSENTIAL_M })],
  ["da mensile ad annuale", input({ current: { planId: "personale_m", paidPlanId: "personale_m", paidValue: 6.1, periodDays: 30, expireMs: NOW + 20 * DAY }, currentPlanPrice: ESSENTIAL_M, purchasedPlanId: "personale", purchasedPlanPrice: ESSENTIAL_Y })],
  ["stesso piano", input({ purchasedPlanId: "personale", purchasedPlanPrice: ESSENTIAL_Y })],
  ["piano scaduto", input({ current: { expireMs: NOW - DAY } })],
  ["senza scadenza", input({ current: { expireMs: null } })],
  ["acquisto team", input({ purchasedPlanId: "team3" })],
  ["dalla prova", input({ current: { planId: "prova", provider: undefined } })],
  ["membro di team", input({ current: { planId: "business", provider: "team_invite" } })],
  ["senza listino del nuovo piano", input({ purchasedPlanPrice: null })],
  ["residuo inferiore a un giorno del nuovo piano", input({ current: { expireMs: NOW + 60 * 60 * 1000 } })],
  ["residuo oltre la durata del periodo", input({ current: { expireMs: NOW + 500 * DAY } })],
];

describe("subscriptions/_proration", () => {
  it("converte il valore residuo di Essential in giorni di Legal Integration", () => {
    // 61 € × 200/365 = 33,42 € → 33,42 / (120/365) = 101,67 → 101 giorni
    expect(computePlanChangeCredit(input())).toEqual({
      mode: "converted",
      baseMs: NOW + 101 * DAY,
      residualDays: 200,
      creditedDays: 101,
      fromPlanId: "personale",
    });
  });

  it("usa l'importo pagato davvero (coupon) e, se manca o è di un altro piano, il listino", () => {
    expect(computePlanChangeCredit(input({ current: { paidValue: 30.5 } }))).toMatchObject({ creditedDays: 50 });
    expect(computePlanChangeCredit(input({ current: { paidValue: undefined } }))).toMatchObject({ creditedDays: 101 });
    expect(computePlanChangeCredit(input({ current: { paidValue: 650, paidPlanId: "team3" } }))).toMatchObject({ creditedDays: 101 });
  });

  it("verso un piano più economico dà più giorni, con un tetto di un anno", () => {
    const result = computePlanChangeCredit(input({
      current: { planId: "business", paidPlanId: "business", paidValue: 244, expireMs: NOW + 300 * DAY },
      currentPlanPrice: BUSINESS_Y,
      purchasedPlanId: "personale_m",
      purchasedPlanPrice: ESSENTIAL_M,
    }));
    expect(result).toMatchObject({ mode: "converted", creditedDays: MAX_CREDIT_DAYS });
  });

  it("sullo stesso piano la nuova scadenza parte da quella attuale", () => {
    expect(computePlanChangeCredit(input({ purchasedPlanId: "personale", purchasedPlanPrice: ESSENTIAL_Y }))).toEqual({
      mode: "same_plan",
      baseMs: NOW + 200 * DAY,
      residualDays: 200,
    });
    // Anche per i piani assegnati (comportamento storico del rinnovo)
    expect(computePlanChangeCredit(input({ current: { planId: "business", provider: "team_invite" }, purchasedPlanId: "business" })).mode)
      .toBe("same_plan");
  });

  it.each([
    ["piano scaduto", input({ current: { expireMs: NOW - DAY } })],
    ["acquisto team", input({ purchasedPlanId: "team3" })],
    ["dalla prova", input({ current: { planId: "prova", provider: undefined } })],
    ["membro di team", input({ current: { planId: "business", provider: "team_invite" } })],
    ["admin", input({ current: { planId: "admin" } })],
    ["listino mancante", input({ purchasedPlanPrice: null, current: {} })],
    ["listino attuale mancante senza importo", input({ currentPlanPrice: null, current: { paidValue: undefined } })],
    ["meno di un giorno di credito", input({ current: { expireMs: NOW + 60 * 60 * 1000 } })],
  ])("nessuna conversione: %s", (_label, args) => {
    expect(computePlanChangeCredit(args)).toEqual({ mode: "none", baseMs: NOW });
  });

  it("non conta più giorni della durata del periodo pagato", () => {
    expect(computePlanChangeCredit(input({ current: { expireMs: NOW + 500 * DAY } }))).toMatchObject({ creditedDays: 185 }); // 61 € interi → 61 / (120/365)
  });

  it.each(CASES)("anteprima del frontend identica al calcolo del server: %s", (_label, args) => {
    expect(computePlanChangeCreditFrontend(args)).toEqual(computePlanChangeCredit(args));
  });

  it("descrive la conversione sotto il piano scelto", () => {
    const base = { mode: "converted" as const, baseMs: 0, creditedDays: 101, fromPlanId: "personale" };

    expect(planChangeNote({ ...base, residualDays: 200 }, "Legal Integration"))
      .toBe("I 200 giorni residui del piano attuale diventano 101 giorni in più di Legal Integration.");
    expect(planChangeNote({ ...base, residualDays: 1, creditedDays: 1 }, "Business"))
      .toBe("Il giorno residuo del piano attuale diventa 1 giorno in più di Business.");
    expect(planChangeNote({ ...base, residualDays: 0, creditedDays: 1 }, "Business"))
      .toBe("Il tempo residuo del piano attuale diventa 1 giorno in più di Business.");
    expect(planChangeNote({ mode: "none", baseMs: 0 }, "Business")).toBeNull();
  });

  it("legge la scadenza dal Timestamp o da expireSec", () => {
    expect(registerExpireMs({ expire: { toMillis: () => 5 } })).toBe(5);
    expect(registerExpireMs({ expireSec: 7 })).toBe(7000);
    expect(registerExpireMs({})).toBeNull();
    expect(registerExpireMs(null)).toBeNull();
  });
});
