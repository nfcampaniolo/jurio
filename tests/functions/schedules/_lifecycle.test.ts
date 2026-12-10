import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ where: vi.fn(), limit: vi.fn(), get: vi.fn() }));

vi.mock("@functions/_deps", () => ({
  getDb: () => ({ collection: () => ({ where: mocks.where }) }),
}));

const { countMcpTokens, isCommsOptOut, toMillisOrNull, LIFECYCLE_COOLDOWN_MS } = await import("@functions/schedules/_lifecycle");

describe("lifecycle utilities", () => {
  it("legge i millisecondi solo dagli oggetti tipo Timestamp", () => {
    expect(toMillisOrNull({ toMillis: () => 42 })).toBe(42);
    expect(toMillisOrNull(null)).toBeNull();
    expect(toMillisOrNull(new Date(5))).toBeNull();
    expect(toMillisOrNull("2026-12-10")).toBeNull();
  });

  it("considera disattivate le comunicazioni solo con consenso esplicitamente false", () => {
    expect(isCommsOptOut({ consents: { comms: false } })).toBe(true);
    expect(isCommsOptOut({ consents: { comms: true } })).toBe(false);
    expect(isCommsOptOut({ consents: {} })).toBe(false);
    expect(isCommsOptOut(undefined)).toBe(false);
  });

  it("conta i token OAuth dell'utente fino al limite richiesto", async () => {
    mocks.where.mockReturnValue({ limit: mocks.limit });
    mocks.limit.mockReturnValue({ get: mocks.get });
    mocks.get.mockResolvedValue({ size: 2 });

    await expect(countMcpTokens("u1")).resolves.toBe(2);
    expect(mocks.where).toHaveBeenCalledWith("user", "==", "u1");
    expect(mocks.limit).toHaveBeenCalledWith(2);
  });

  it("separa le email programmate di almeno 20 ore", () => {
    expect(LIFECYCLE_COOLDOWN_MS).toBe(20 * 60 * 60 * 1000);
  });
});
