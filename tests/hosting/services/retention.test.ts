import { beforeEach, describe, expect, test, vi } from "vitest";

const { mockUpdateDoc } = vi.hoisted(() => ({ mockUpdateDoc: vi.fn() }));
vi.mock("@/infrastructure/db", () => ({ getDb: async () => "db" }));
vi.mock("firebase/firestore", () => ({
  doc: (_db: unknown, ...path: string[]) => path.join("/"),
  updateDoc: (ref: unknown, data: unknown) => mockUpdateDoc(ref, data),
  serverTimestamp: () => "server-time",
}));

import { markOpened, resetMarkedOpened } from "@/shared/services/retention";

describe("markOpened", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMarkedOpened();
    mockUpdateDoc.mockResolvedValue(undefined);
  });

  test("scrive lastOpenedAt una sola volta per sessione del browser", async () => {
    await markOpened("chats", "c1");
    await markOpened("chats", "c1");
    await markOpened("deep_analysis_sessions", "c1");

    expect(mockUpdateDoc).toHaveBeenCalledTimes(2);
    expect(mockUpdateDoc).toHaveBeenCalledWith("chats/c1", { lastOpenedAt: "server-time" });
    expect(mockUpdateDoc).toHaveBeenCalledWith("deep_analysis_sessions/c1", { lastOpenedAt: "server-time" });
  });

  test("se la scrittura fallisce non segnala nulla e riprova alla prossima apertura", async () => {
    mockUpdateDoc.mockRejectedValueOnce(new Error("permission-denied"));

    await expect(markOpened("chats", "c1")).resolves.toBeUndefined();
    await markOpened("chats", "c1");

    expect(mockUpdateDoc).toHaveBeenCalledTimes(2);
  });
});
