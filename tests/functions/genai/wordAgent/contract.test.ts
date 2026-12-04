import { describe, expect, it } from "vitest";
import {
  JURIO_USAGE_LIMITS,
  WORD_AI_MONTHLY_LIMITS,
  wordPlanTier,
} from "@functions/_constants";

/**
 * Contratto tra executeWordAgent e validateUserPlanAndLimits: ogni azione AI dell'add-in usa una feature
 * dedicata. Se la chiave mancasse, validateUserPlanAndLimits userebbe { 0, 0 } e ogni chiamata
 * finirebbe in 429 (logic.test.ts non lo vedrebbe perché mocka validateUserPlanAndLimits).
 */
const WORD_AI_FEATURES = ["research_agent", "review_agent", "redraft_agent", "ask_agent", "case_law_agent"] as const;

describe("wordAgent – piani e limiti d'uso", () => {
  it.each(WORD_AI_FEATURES)("'%s' è disponibile a Essential, Word, Business, prova e admin", (key) => {
    expect(Object.keys(JURIO_USAGE_LIMITS[key]).sort()).toEqual(
      ["admin", "business", "business_m", "personale", "personale_m", "prova", "word", "word_m"]
    );
  });

  it("la dettatura è disponibile a tutti i piani dell'add-in, Essential compreso", () => {
    expect(Object.keys(JURIO_USAGE_LIMITS.word_dictation).sort()).toEqual(
      ["admin", "business", "business_m", "personale", "personale_m", "prova", "word", "word_m"]
    );
  });

  it("la ricerca senza AI (feature research) è inclusa in Essential", () => {
    expect(JURIO_USAGE_LIMITS.research).toHaveProperty("personale");
    expect(JURIO_USAGE_LIMITS.research).toHaveProperty("personale_m");
  });

  it("Essential e prova hanno 10 richieste AI al mese; Business e admin nessun tetto mensile", () => {
    expect(WORD_AI_MONTHLY_LIMITS).toMatchObject({ personale: 10, personale_m: 10, prova: 10 });
    expect(WORD_AI_MONTHLY_LIMITS.business).toBeNull();
    expect(WORD_AI_MONTHLY_LIMITS.business_m).toBeNull();
    expect(WORD_AI_MONTHLY_LIMITS.word).toBeNull();
    expect(WORD_AI_MONTHLY_LIMITS.word_m).toBeNull();
    expect(WORD_AI_MONTHLY_LIMITS.admin).toBeNull();
  });

  it.each([
    ["personale", "essential"], ["personale_m", "essential"], ["business", "business"],
    ["business_m", "business"], ["word", "word"], ["word_m", "word"], ["prova", "prova"], ["admin", "admin"], ["nessuno", "nessuno"], ["", "nessuno"],
  ])("wordPlanTier(%s) = %s", (planId, tier) => {
    expect(wordPlanTier(planId)).toBe(tier);
  });
});

/**
 * Piani Word (word / word_m): tutte le funzioni di Essential con gli stessi limiti, gli strumenti AI
 * dell'add-in senza tetto mensile (limiti giornalieri di Business) e, delle funzioni Business, solo
 * l'analisi dei documenti ("reasoning") con i limiti del piano di prova.
 */
describe("piani Word", () => {
  type Limits = Record<string, { perMinute: number; perDay: number } | undefined>;
  const features = Object.entries(JURIO_USAGE_LIMITS) as [string, Limits][];
  const WORD_PLAN_FEATURES = new Set<string>([...WORD_AI_FEATURES, "word_dictation"]);

  it.each(["word", "word_m"])("%s ha ogni funzione di Essential con gli stessi limiti", (plan) => {
    const essential = plan === "word" ? "personale" : "personale_m";
    for (const [feature, limits] of features) {
      if (!limits[essential] || WORD_PLAN_FEATURES.has(feature)) continue;
      expect(limits[plan], feature).toEqual(limits[essential]);
    }
  });

  it.each(["word", "word_m"])("%s usa l'add-in con i limiti giornalieri di Business", (plan) => {
    const business = plan === "word" ? "business" : "business_m";
    for (const feature of WORD_PLAN_FEATURES) {
      const limits = JURIO_USAGE_LIMITS[feature as keyof typeof JURIO_USAGE_LIMITS] as Limits;
      expect(limits[plan], feature).toEqual(limits[business]);
    }
  });

  it.each(["word", "word_m"])("%s analizza i documenti con i limiti del piano di prova, la chat no", (plan) => {
    expect(JURIO_USAGE_LIMITS.reasoning[plan as "word"]).toEqual(JURIO_USAGE_LIMITS.reasoning.prova);
    expect(JURIO_USAGE_LIMITS.legal_agent).not.toHaveProperty(plan);
  });

  it.each(["word", "word_m"])("%s non ha altre funzioni riservate a Business", (plan) => {
    const extra = features
      .filter(([feature, limits]) => limits[plan] && !limits.personale && !WORD_PLAN_FEATURES.has(feature))
      .map(([feature]) => feature);
    expect(extra).toEqual(["reasoning"]);
  });
});
