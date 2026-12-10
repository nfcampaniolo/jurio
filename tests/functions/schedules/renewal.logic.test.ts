import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const sourceRequire = createRequire(resolve(process.cwd(), "functions/src/schedules/renewal.logic.ts"));
const { Timestamp } = sourceRequire("firebase-admin/firestore") as typeof import("firebase-admin/firestore");

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  registerGet: vi.fn(),
  registerWhere: vi.fn(),
  userGet: vi.fn(),
  mcpGet: vi.fn(),
  mcpWhere: vi.fn(),
  txGet: vi.fn(),
  txSet: vi.fn(),
  runTransaction: vi.fn(),
  collection: vi.fn(),
}));

vi.mock("@functions/_deps", () => ({
  getDb: () => ({ collection: mocks.collection, runTransaction: mocks.runTransaction }),
}));
vi.mock("@functions/email/plans/logic", () => ({ enqueueRenewalReminderEmail: mocks.enqueue }));

const {
  countMcpCalls30d,
  pickRenewalStep,
  reminderPlanId,
  renewalEmailKey,
  sendRenewalReminders,
} = await import("@functions/schedules/renewal.logic");

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 10, 8, 30);
const sec = (ms: number) => Math.floor(ms / 1000);

describe("pickRenewalStep", () => {
  const active = (daysLeft: number, extra: Record<string, unknown> = {}) => ({
    planId: "personale",
    provider: "stripe",
    expireSec: sec(NOW + daysLeft * DAY),
    ...extra,
  });

  it.each([
    ["20 days before", active(20), null],
    ["14 days before", active(14), "before_14"],
    ["10 days before (missed run)", active(10), "before_14"],
    ["3 days before", active(3), "before_3"],
    ["a few hours before", active(0.2), "before_3"],
    ["already expired but not downgraded", active(-0.1), null],
    ["monthly plan 10 days before", active(10, { planId: "business_m" }), null],
    ["monthly plan 2 days before", active(2, { planId: "business_m" }), "before_3"],
    ["team member", active(3, { provider: "team_invite" }), null],
    ["plan assigned by hand", active(3, { provider: undefined }), null],
    ["trial", active(3, { planId: "prova", provider: undefined }), null],
    ["admin", active(3, { planId: "admin" }), null],
  ])("%s", (_case, candidate, expected) => {
    expect(pickRenewalStep(candidate, NOW)).toBe(expected);
  });

  it.each([
    [5, null],
    [7, "after_7"],
    [15, "after_7"],
    [22, null],
  ])("after the downgrade, %s days later", (daysSince, expected) => {
    const candidate = { planId: "nessuno", downgradedFromPlan: "word", provider: "paypal", expireSec: sec(NOW - daysSince * DAY) };
    expect(pickRenewalStep(candidate, NOW)).toBe(expected);
  });

  it("skips expired accounts without a known paid plan", () => {
    expect(pickRenewalStep({ planId: "nessuno", provider: "stripe", expireSec: sec(NOW - 8 * DAY) }, NOW)).toBeNull();
    expect(pickRenewalStep({ planId: "nessuno", downgradedFromPlan: "prova", provider: "stripe", expireSec: sec(NOW - 8 * DAY) }, NOW)).toBeNull();
  });

  it("does not repeat a reminder already sent for the same expiry, but does for a new one", () => {
    const candidate = active(3);
    const sentForThisExpiry = { ...candidate, renewalEmails: { [renewalEmailKey("before_3", candidate.expireSec)]: true } };
    const sentForOlderExpiry = { ...candidate, renewalEmails: { [renewalEmailKey("before_3", candidate.expireSec - 1000)]: true } };

    expect(pickRenewalStep(sentForThisExpiry, NOW)).toBeNull();
    expect(pickRenewalStep(sentForOlderExpiry, NOW)).toBe("before_3");
  });

  it("names the plan the reminder is about", () => {
    expect(reminderPlanId({ planId: "business", provider: "stripe", expireSec: 1 })).toBe("business");
    expect(reminderPlanId({ planId: "nessuno", downgradedFromPlan: "word_m", provider: "stripe", expireSec: 1 })).toBe("word_m");
    expect(reminderPlanId({ planId: "prova", provider: "stripe", expireSec: 1 })).toBeNull();
  });
});

type FakeDoc = { id: string; data: Record<string, unknown>; update: ReturnType<typeof vi.fn> };

function registerDoc(id: string, data: Record<string, unknown>): FakeDoc {
  return { id, data, update: vi.fn().mockResolvedValue(undefined) };
}

function setup(docs: FakeDoc[], users: Record<string, Record<string, unknown> | undefined> = {}) {
  mocks.registerWhere.mockReturnValue({ where: mocks.registerWhere, get: mocks.registerGet });
  mocks.registerGet.mockResolvedValue({
    docs: docs.map((d) => ({ id: d.id, data: () => d.data, ref: { id: d.id, update: d.update } })),
  });
  mocks.mcpWhere.mockReturnValue({ get: mocks.mcpGet });
  mocks.mcpGet.mockResolvedValue({ forEach: (cb: (doc: unknown) => void) => [
    { data: () => ({ calls: 4 }) },
    { data: () => ({ calls: "x" }) },
    { data: () => ({ calls: 3 }) },
  ].forEach(cb) });
  mocks.collection.mockImplementation((name: string) => {
    if (name === "register") return { where: mocks.registerWhere };
    if (name === "users") return { doc: (uid: string) => ({ get: async () => ({ data: () => users[uid] }) }) };
    if (name === "mcp_usage") return { doc: () => ({ collection: () => ({ where: mocks.mcpWhere }) }) };
    throw new Error(`unexpected collection ${name}`);
  });
  mocks.runTransaction.mockImplementation(async (cb: (tx: unknown) => unknown) => cb({ get: mocks.txGet, set: mocks.txSet }));
  mocks.txGet.mockImplementation(async (ref: { id: string }) => {
    const doc = docs.find((d) => d.id === ref.id);
    return { data: () => doc?.data };
  });
}

describe("sendRenewalReminders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.enqueue.mockResolvedValue(true);
  });

  it("queries the expiry window and sends one reminder per eligible register", async () => {
    // Arrange
    const soon = registerDoc("soon", { planId: "personale", provider: "stripe", expireSec: sec(NOW + 2 * DAY) });
    const twoWeeks = registerDoc("two-weeks", { planId: "business", provider: "stripe", expire: Timestamp.fromMillis(NOW + 13 * DAY) });
    const expired = registerDoc("expired", { planId: "nessuno", downgradedFromPlan: "word", provider: "stripe", expireSec: sec(NOW - 8 * DAY) });
    const member = registerDoc("member", { planId: "business", provider: "team_invite", expireSec: sec(NOW + 2 * DAY) });
    const noExpiry = registerDoc("no-expiry", { planId: "business", provider: "stripe" });
    setup([soon, twoWeeks, expired, member, noExpiry]);

    // Act
    const summary = await sendRenewalReminders(new Date(NOW));

    // Assert
    const [field1, op1, from] = mocks.registerWhere.mock.calls[0];
    const [field2, op2, to] = mocks.registerWhere.mock.calls[1];
    expect([field1, op1, field2, op2]).toEqual(["expire", ">=", "expire", "<="]);
    expect(from.toMillis()).toBe(NOW - 21 * DAY);
    expect(to.toMillis()).toBe(NOW + 14 * DAY);

    expect(summary).toEqual({ candidates: 3, sent: { before_14: 1, before_3: 1, after_7: 1 }, skippedOptOut: 0, failed: 0 });
    expect(mocks.enqueue).toHaveBeenCalledWith(
      { uid: "soon", step: "before_3", planId: "personale", expireMs: soon.data.expireSec as number * 1000, mcpCalls30d: 7 },
      NOW,
    );
    expect(mocks.enqueue).toHaveBeenCalledWith(expect.objectContaining({ uid: "expired", step: "after_7", planId: "word" }), NOW);
    expect(mocks.txSet).toHaveBeenCalledWith(
      expect.objectContaining({ id: "soon" }),
      { renewalEmails: { [renewalEmailKey("before_3", soon.data.expireSec as number)]: expect.anything() } },
      { merge: true },
    );
  });

  it("respects the opt-out from communications", async () => {
    // Arrange
    const soon = registerDoc("soon", { planId: "personale", provider: "stripe", expireSec: sec(NOW + 2 * DAY) });
    setup([soon], { soon: { consents: { comms: false } } });

    // Act
    const summary = await sendRenewalReminders(new Date(NOW));

    // Assert
    expect(summary.skippedOptOut).toBe(1);
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("does not send when the claim finds the reminder already sent or the expiry changed", async () => {
    // Arrange: il documento letto in transazione è diverso da quello della query
    const soon = registerDoc("soon", { planId: "personale", provider: "stripe", expireSec: sec(NOW + 2 * DAY) });
    setup([soon]);
    mocks.txGet.mockResolvedValueOnce({ data: () => ({ ...soon.data, expireSec: sec(NOW + 40 * DAY) }) });

    // Act
    const summary = await sendRenewalReminders(new Date(NOW));

    // Assert
    expect(mocks.txSet).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(summary.sent).toEqual({ before_14: 0, before_3: 0, after_7: 0 });
  });

  it("does not count users without an email address as sent", async () => {
    // Arrange
    setup([registerDoc("soon", { planId: "personale", provider: "stripe", expireSec: sec(NOW + 2 * DAY) })]);
    mocks.enqueue.mockResolvedValueOnce(false);

    // Act
    const summary = await sendRenewalReminders(new Date(NOW));

    // Assert
    expect(summary.sent.before_3).toBe(0);
    expect(summary.failed).toBe(0);
  });

  it("releases the claim and keeps going when one email fails", async () => {
    // Arrange
    const first = registerDoc("first", { planId: "personale", provider: "stripe", expireSec: sec(NOW + 2 * DAY) });
    const second = registerDoc("second", { planId: "word", provider: "stripe", expireSec: sec(NOW + 2 * DAY) });
    setup([first, second]);
    mocks.enqueue.mockRejectedValueOnce(new Error("queue down"));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    // Act
    const summary = await sendRenewalReminders(new Date(NOW));

    // Assert
    expect(first.update).toHaveBeenCalledWith({
      [`renewalEmails.${renewalEmailKey("before_3", first.data.expireSec as number)}`]: expect.anything(),
    });
    expect(summary.failed).toBe(1);
    expect(summary.sent.before_3).toBe(1);
    expect(error).toHaveBeenCalledWith("RENEWAL_REMINDER_FAILED", { errorType: "Error" });
    error.mockRestore();
  });
});

describe("countMcpCalls30d", () => {
  beforeEach(() => vi.clearAllMocks());

  it("sums numeric calls from the last 30 days", async () => {
    // Arrange
    setup([]);

    // Act
    const total = await countMcpCalls30d("uid", NOW);

    // Assert
    expect(total).toBe(7);
    expect(mocks.mcpWhere).toHaveBeenCalledWith(expect.anything(), ">=", "2026-11-10");
  });

  it("returns 0 when usage cannot be read", async () => {
    // Arrange
    setup([]);
    mocks.mcpGet.mockRejectedValueOnce(new Error("denied"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    // Act / Assert
    await expect(countMcpCalls30d("uid", NOW)).resolves.toBe(0);
    expect(warn).toHaveBeenCalledWith("LIFECYCLE_MCP_USAGE_READ_FAILED", { errorType: "Error" });
    warn.mockRestore();
  });
});
