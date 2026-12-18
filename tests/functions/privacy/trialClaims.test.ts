import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const create = vi.fn();
  const doc = vi.fn((id: string) => ({ id, create }));
  const collection = vi.fn(() => ({ doc }));
  return { create, doc, collection, logSafeError: vi.fn() };
});

vi.mock("@functions/_deps", () => ({ getDb: () => ({ collection: mocks.collection }) }));
vi.mock("@functions/_logging", () => ({ logSafeError: mocks.logSafeError }));

import {
  TRIAL_CLAIMS_COLLECTION,
  isActiveClaim,
  normalizeEmailForTrial,
  recordTrialClaimOnDeletion,
  trialClaimData,
  trialClaimId,
  trialClaimRefFor,
} from "@functions/privacy/trialClaims";
import { RETENTION, daysToMs } from "@functions/privacy/retention";

const SECRET = "chiave-di-test";
const ts = (ms: number) => ({ toMillis: () => ms });

describe("normalizeEmailForTrial", () => {
  it("riconduce le varianti dello stesso indirizzo a una sola forma", () => {
    expect(normalizeEmailForTrial("  Mario.Rossi+prova@GoogleMail.com ")).toBe("mariorossi@gmail.com");
    expect(normalizeEmailForTrial("m.a.r.i.o@gmail.com")).toBe("mario@gmail.com");
    expect(normalizeEmailForTrial("Avv.Rossi+jurio@Studio.it")).toBe("avv.rossi@studio.it");
  });

  it("toglie i punti solo per Gmail", () => {
    expect(normalizeEmailForTrial("mario.rossi@studio.it")).not.toBe(normalizeEmailForTrial("mariorossi@studio.it"));
  });

  it("lascia com'è un valore senza @", () => {
    expect(normalizeEmailForTrial("NonEmail")).toBe("nonemail");
  });
});

describe("trialClaimId", () => {
  it("è un'impronta HMAC stabile, uguale per le varianti e senza l'email in chiaro", () => {
    const id = trialClaimId("mario.rossi+x@gmail.com", SECRET);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(id).toBe(trialClaimId("MarioRossi@googlemail.com", SECRET));
    expect(id).not.toContain("mario");
  });

  it("cambia con la chiave e con l'indirizzo", () => {
    expect(trialClaimId("a@b.it", SECRET)).not.toBe(trialClaimId("a@b.it", "altra-chiave"));
    expect(trialClaimId("a@b.it", SECRET)).not.toBe(trialClaimId("c@b.it", SECRET));
  });

  it("senza chiave non produce impronte", () => {
    expect(trialClaimId("a@b.it", "")).toBeNull();
  });
});

describe("trialClaimData e isActiveClaim", () => {
  it("scade dopo RETENTION.trialClaimDays (24 mesi)", () => {
    expect(RETENTION.trialClaimDays).toBe(730);
    const data = trialClaimData(1_000);
    expect(data.usedAt.toMillis()).toBe(1_000);
    expect(data.expireAt.toMillis()).toBe(1_000 + daysToMs(730));
  });

  it("conta come attiva solo prima della scadenza, anche se la TTL non l'ha ancora cancellata", () => {
    expect(isActiveClaim({ expireAt: ts(2_000) }, 1_000)).toBe(true);
    expect(isActiveClaim({ expireAt: ts(1_000) }, 2_000)).toBe(false);
    expect(isActiveClaim({}, 1_000)).toBe(false);
    expect(isActiveClaim(undefined, 1_000)).toBe(false);
  });
});

describe("trialClaimRefFor e recordTrialClaimOnDeletion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("TRIAL_CLAIM_SECRET", SECRET);
    mocks.create.mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("punta al documento con l'impronta dell'email", () => {
    const ref = trialClaimRefFor("a@b.it");
    expect(mocks.collection).toHaveBeenCalledWith(TRIAL_CLAIMS_COLLECTION);
    expect(ref?.id).toBe(trialClaimId("a@b.it", SECRET));
  });

  it("senza email o senza chiave non blocca nulla (e segnala la chiave mancante)", () => {
    expect(trialClaimRefFor(null)).toBeNull();
    expect(mocks.logSafeError).not.toHaveBeenCalled();

    vi.stubEnv("TRIAL_CLAIM_SECRET", "");
    expect(trialClaimRefFor("a@b.it")).toBeNull();
    expect(mocks.logSafeError).toHaveBeenCalledWith("TRIAL_CLAIM_SECRET_MISSING", expect.any(Error));
  });

  it("registra la prova senza sovrascrivere quella già presente", async () => {
    const usedAt = Date.now() - daysToMs(10);
    await expect(recordTrialClaimOnDeletion("a@b.it", usedAt)).resolves.toBe(true);
    expect(mocks.create).toHaveBeenCalledWith({
      usedAt: expect.objectContaining({}),
      expireAt: expect.objectContaining({}),
    });
    const [data] = mocks.create.mock.calls[0] as [{ usedAt: { toMillis(): number }; expireAt: { toMillis(): number } }];
    expect(data.usedAt.toMillis()).toBe(usedAt);
    expect(data.expireAt.toMillis()).toBe(usedAt + daysToMs(730));

    mocks.create.mockRejectedValueOnce(Object.assign(new Error("exists"), { code: 6 }));
    await expect(recordTrialClaimOnDeletion("a@b.it", usedAt)).resolves.toBe(true);
    expect(mocks.logSafeError).not.toHaveBeenCalled();
  });

  it("non registra una prova di oltre 24 mesi fa", async () => {
    await expect(recordTrialClaimOnDeletion("a@b.it", Date.now() - daysToMs(731))).resolves.toBe(false);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("non lancia mai: la cancellazione dell'account deve proseguire", async () => {
    mocks.create.mockRejectedValueOnce(new Error("unavailable"));
    await expect(recordTrialClaimOnDeletion("a@b.it", Date.now())).resolves.toBe(false);
    expect(mocks.logSafeError).toHaveBeenCalledWith("TRIAL_CLAIM_RECORD_FAILED", expect.any(Error));

    await expect(recordTrialClaimOnDeletion(null, Date.now())).resolves.toBe(false);
  });
});
