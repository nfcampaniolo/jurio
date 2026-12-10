import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const set = vi.fn();
  const activityDoc = vi.fn(() => ({ set }));
  const activityCollection = vi.fn(() => ({ doc: activityDoc }));
  const teamDoc = vi.fn(() => ({ collection: activityCollection }));
  const collection = vi.fn(() => ({ doc: teamDoc }));
  const logSafeError = vi.fn();
  return { set, activityDoc, activityCollection, teamDoc, collection, logSafeError };
});

vi.mock("@functions/_deps", () => ({ getDb: () => ({ collection: mocks.collection }) }));
vi.mock("@functions/_logging", () => ({ logSafeError: mocks.logSafeError }));

import {
  buildTeamActivity,
  maskEmail,
  recordTeamActivity,
  TEAM_ACTIVITY_RETENTION_DAYS,
} from "@functions/team/_activity";

describe("team activity log", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.set.mockResolvedValue(undefined);
  });

  it("masks emails keeping only the first two characters and the domain", () => {
    expect(maskEmail("Mario.Rossi@Studio.it")).toBe("ma•••@studio.it");
    expect(maskEmail("a@b.it")).toBe("a•••@b.it");
    expect(maskEmail("non-una-email")).toBe("");
    expect(maskEmail("@studio.it")).toBe("");
    expect(maskEmail(undefined)).toBe("");
  });

  it("builds an entry with masked email, server timestamp and TTL expiry", () => {
    const entry = buildTeamActivity(
      {
        teamId: "team-1",
        action: "member_removed",
        actorUid: "owner-1",
        targetUid: "member-1",
        targetEmail: "member@example.test",
        details: { documentsTransferred: true },
      },
      1_000
    );

    expect(entry).toMatchObject({
      action: "member_removed",
      actorUid: "owner-1",
      targetUid: "member-1",
      targetEmail: "me•••@example.test",
      details: { documentsTransferred: true },
    });
    expect((entry.createdAt as object).constructor.name).toBe("ServerTimestampTransform");
    expect((entry.expireAt as { toMillis: () => number }).toMillis()).toBe(
      1_000 + TEAM_ACTIVITY_RETENTION_DAYS * 24 * 60 * 60 * 1000
    );
    expect(JSON.stringify(entry)).not.toContain("member@example.test");
  });

  it("uses nulls and empty details when optional fields are missing", () => {
    const entry = buildTeamActivity({ teamId: "team-1", action: "team_deleted", actorUid: "owner-1" }, 0);

    expect(entry).toMatchObject({ targetUid: null, targetEmail: null, details: {} });
  });

  it("writes standalone entries under teams/{teamId}/activity", async () => {
    await recordTeamActivity({ teamId: "team-1", action: "documents_shared", actorUid: "owner-1", details: { updatedCount: 3 } });

    expect(mocks.collection).toHaveBeenCalledWith("teams");
    expect(mocks.teamDoc).toHaveBeenCalledWith("team-1");
    expect(mocks.activityCollection).toHaveBeenCalledWith("activity");
    expect(mocks.set).toHaveBeenCalledWith(expect.objectContaining({ action: "documents_shared", details: { updatedCount: 3 } }));
  });

  it("never fails the main operation when the standalone write fails", async () => {
    mocks.set.mockRejectedValue(new Error("unavailable"));

    await expect(
      recordTeamActivity({ teamId: "team-1", action: "invite_sent", actorUid: "owner-1" })
    ).resolves.toBeUndefined();
    expect(mocks.logSafeError).toHaveBeenCalledWith("TEAM_ACTIVITY_WRITE_FAILED", expect.any(Error));
  });
});
