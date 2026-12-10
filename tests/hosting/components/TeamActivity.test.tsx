import { beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { mockUseTeamActivity } = vi.hoisted(() => ({ mockUseTeamActivity: vi.fn() }));

vi.mock("@/features/teams/hooks/useTeamActivity", () => ({
  TEAM_ACTIVITY_PAGE_SIZE: 50,
  useTeamActivity: (teamId: string) => mockUseTeamActivity(teamId),
}));

import TeamActivity from "@/features/teams/components/TeamActivity";

describe("TeamActivity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("mostra le voci del registro con data, descrizione e autore", () => {
    mockUseTeamActivity.mockReturnValue({
      loading: false,
      error: false,
      members: new Map([["member-1", "collega@studio.it"]]),
      entries: [
        {
          id: "a1",
          action: "role_changed",
          actorUid: "owner-1",
          targetUid: "member-1",
          targetEmail: "co•••@studio.it",
          details: { from: "editor", to: "owner" },
          createdAt: new Date("2026-12-10T09:30:00Z"),
        },
      ],
    });

    render(<TeamActivity teamId="team-1" currentUserUid="owner-1" />);

    expect(mockUseTeamActivity).toHaveBeenCalledWith("team-1");
    expect(screen.getByRole("heading", { name: /Registro attività/ })).toBeInTheDocument();
    expect(screen.getByText("Ruolo di collega@studio.it: Editor → Owner")).toBeInTheDocument();
    expect(screen.getByText("da te")).toBeInTheDocument();
    expect(screen.getByText("10/12/26, 10:30")).toBeInTheDocument();
  });

  test("mostra lo stato vuoto e quello di errore", () => {
    mockUseTeamActivity.mockReturnValue({ loading: false, error: false, members: new Map(), entries: [] });
    const { rerender } = render(<TeamActivity teamId="team-1" currentUserUid="owner-1" />);
    expect(screen.getByText("Nessuna attività registrata finora.")).toBeInTheDocument();

    mockUseTeamActivity.mockReturnValue({ loading: false, error: true, members: new Map(), entries: [] });
    rerender(<TeamActivity teamId="team-1" currentUserUid="owner-1" />);
    expect(screen.getByText(/Non è stato possibile caricare il registro/)).toBeInTheDocument();
  });

  test("mostra il caricamento", () => {
    mockUseTeamActivity.mockReturnValue({ loading: true, error: false, members: new Map(), entries: [] });

    render(<TeamActivity teamId="team-1" currentUserUid="owner-1" />);

    expect(screen.getByRole("status")).toHaveTextContent("Caricamento");
  });
});
