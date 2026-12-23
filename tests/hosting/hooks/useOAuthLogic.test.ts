import {
  describe,
  test,
  expect,
  vi,
  beforeEach,
  afterEach,
} from "vitest";

import { act, renderHook, waitFor } from "@testing-library/react";
import { OAUTH_APPROVE_URL, useOAuthLogic } from "@/features/auth/hooks/useOAuthLogic";

const { mockFetchWithSecurity, mockUseAuth, mockGetRegisterPlanId } = vi.hoisted(() => ({
  mockFetchWithSecurity: vi.fn(),
  mockUseAuth: vi.fn(),
  mockGetRegisterPlanId: vi.fn(),
}));

vi.mock("@/shared/services/user", () => ({
  getRegisterPlanId: (...args: unknown[]) => mockGetRegisterPlanId(...args),
}));

vi.mock("@/context/useAuth", () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock("@/config/apiClient", () => ({
  fetchWithSecurity: (...args: unknown[]) => mockFetchWithSecurity(...args),
}));

const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});

describe("useOAuthLogic Hook Suite", () => {
  let originalLocation: Location;
  let mockReplace: ReturnType<typeof vi.fn>;

  const validCodeChallenge = "A".repeat(43);

  const validQueryString =
    "?client_id=jurio_client_app" +
    "&redirect_uri=https%3A%2F%2Fclient.external.it%2Fcallback" +
    "&state=xyz_state_123" +
    `&code_challenge=${validCodeChallenge}` +
    "&code_challenge_method=S256";

  const authenticated = () =>
    mockUseAuth.mockReturnValue({
      user: { uid: "usr_flv_2026" },
      status: "authenticated",
    });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockGetRegisterPlanId.mockResolvedValue("business");

    originalLocation = window.location;
    mockReplace = vi.fn();

    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: {
        ...originalLocation,
        search: validQueryString,
        href: "http://localhost/",
        replace: mockReplace,
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: originalLocation,
    });

    vi.restoreAllMocks();
  });

  test("restituisce un errore immediato se manca redirect_uri", () => {
    window.location.search = "?client_id=jurio_client_app";
    mockUseAuth.mockReturnValue({ user: null, status: "unauthenticated" });

    const { result } = renderHook(() => useOAuthLogic());

    expect(result.current.error).toBe(
      "Richiesta non valida: manca il parametro 'redirect_uri'."
    );
    expect(result.current.authStatus).toBe("unauthenticated");
    expect(result.current.isLoading).toBe(false);
    expect(result.current.destinationHost).toBeNull();
  });

  test("rifiuta redirect_uri con schema diverso da http/https", () => {
    window.location.search =
      "?client_id=x&redirect_uri=javascript%3Aalert(1)" +
      `&code_challenge=${validCodeChallenge}&code_challenge_method=S256`;
    mockUseAuth.mockReturnValue({ user: null, status: "unauthenticated" });

    const { result } = renderHook(() => useOAuthLogic());

    expect(result.current.error).toBe("Schema del redirect_uri non consentito.");
  });

  test("imposta isLoading a true durante il caricamento dell'autenticazione", () => {
    mockUseAuth.mockReturnValue({ user: null, status: "loading" });

    const { result } = renderHook(() => useOAuthLogic());

    expect(result.current.isLoading).toBe(true);
    expect(result.current.authStatus).toBe("loading");
    expect(result.current.error).toBeNull();
  });

  test("da autenticato non autorizza da solo: aspetta il consenso e mostra il dominio di destinazione", async () => {
    authenticated();

    const { result } = renderHook(() => useOAuthLogic());

    await waitFor(() => {
      expect(result.current.authStatus).toBe("authenticated");
    });

    expect(result.current.destinationHost).toBe("client.external.it");
    expect(mockFetchWithSecurity).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  test("approve chiede il codice al server e segue il redirect restituito", async () => {
    authenticated();
    const redirectUrl = "https://client.external.it/callback?code=abc&state=xyz_state_123";
    mockFetchWithSecurity.mockResolvedValue(jsonResponse(200, { redirect_url: redirectUrl }));

    const { result } = renderHook(() => useOAuthLogic());

    await act(async () => {
      await result.current.approve();
    });

    expect(mockFetchWithSecurity).toHaveBeenCalledWith(OAUTH_APPROVE_URL, {
      client_id: "jurio_client_app",
      redirect_uri: "https://client.external.it/callback",
      code_challenge: validCodeChallenge,
      code_challenge_method: "S256",
      resource: "https://jurio.it/mcp",
      state: "xyz_state_123",
    });
    expect(mockReplace).toHaveBeenCalledWith(redirectUrl);
    expect(result.current.error).toBeNull();
  });

  test("non segue un redirect verso un'origine diversa da quella mostrata", async () => {
    authenticated();
    mockFetchWithSecurity.mockResolvedValue(
      jsonResponse(200, { redirect_url: "https://evil.example/callback?code=abc" })
    );

    const { result } = renderHook(() => useOAuthLogic());

    await act(async () => {
      await result.current.approve();
    });

    expect(mockReplace).not.toHaveBeenCalled();
    expect(result.current.error).toBe(
      "Si è verificato un errore durante la connessione. Riprova più tardi."
    );
    expect(result.current.isAuthorizing).toBe(false);
  });

  test("mostra l'errore del server quando l'autorizzazione è rifiutata", async () => {
    authenticated();
    mockFetchWithSecurity.mockResolvedValue(
      jsonResponse(400, {
        error: "invalid_request",
        error_description: "redirect_uri non autorizzato per questo client.",
      })
    );

    const { result } = renderHook(() => useOAuthLogic());

    await act(async () => {
      await result.current.approve();
    });

    expect(result.current.error).toBe("redirect_uri non autorizzato per questo client.");
    expect(mockReplace).not.toHaveBeenCalled();
  });

  test("gestisce gli errori di rete", async () => {
    authenticated();
    mockFetchWithSecurity.mockRejectedValue(new TypeError(""));

    const { result } = renderHook(() => useOAuthLogic());

    await act(async () => {
      await result.current.approve();
    });

    expect(result.current.error).toBe(
      "Si è verificato un errore durante la connessione. Riprova più tardi."
    );
    expect(result.current.isAuthorizing).toBe(false);
    expect(result.current.isLoading).toBe(false);
  });

  test("approve non fa nulla se l'utente non è autenticato", async () => {
    mockUseAuth.mockReturnValue({ user: null, status: "unauthenticated" });

    const { result } = renderHook(() => useOAuthLogic());

    await act(async () => {
      await result.current.approve();
    });

    expect(mockFetchWithSecurity).not.toHaveBeenCalled();
  });

  test("legge il piano dell'utente e resta in caricamento finché non sa se mostrare l'avviso", async () => {
    let resolvePlan: (planId: string) => void = () => {};
    mockGetRegisterPlanId.mockReturnValue(new Promise<string>((resolve) => { resolvePlan = resolve; }));
    authenticated();

    const { result } = renderHook(() => useOAuthLogic());

    expect(mockGetRegisterPlanId).toHaveBeenCalledWith("usr_flv_2026");
    expect(result.current.planStatus).toBe("caricamento");
    expect(result.current.isLoading).toBe(true);

    await act(async () => resolvePlan("nessuno"));

    expect(result.current.planStatus).toBe("nessun_piano");
    expect(result.current.isLoading).toBe(false);
  });

  test.each([
    ["personale_m", "attivo"],
    ["prova", "attivo"],
    ["", "nessun_piano"],
    ["scaduto", "nessun_piano"],
  ])("il piano %s vale %s per il collegamento MCP", async (planId, atteso) => {
    mockGetRegisterPlanId.mockResolvedValue(planId);
    authenticated();

    const { result } = renderHook(() => useOAuthLogic());

    await waitFor(() => expect(result.current.planStatus).toBe(atteso));
  });

  test("se il piano non si legge non mostra l'avviso e non blocca il consenso", async () => {
    mockGetRegisterPlanId.mockRejectedValue(new Error("permission-denied"));
    authenticated();

    const { result } = renderHook(() => useOAuthLogic());

    await waitFor(() => expect(result.current.planStatus).toBe("sconosciuto"));
    expect(result.current.isLoading).toBe(false);
  });

  test("senza login non legge il piano", () => {
    mockUseAuth.mockReturnValue({ user: null, status: "unauthenticated" });

    const { result } = renderHook(() => useOAuthLogic());

    expect(result.current.planStatus).toBe("sconosciuto");
    expect(mockGetRegisterPlanId).not.toHaveBeenCalled();
  });

  test("deny torna al client con access_denied e lo state, senza chiedere codici", () => {
    authenticated();

    const { result } = renderHook(() => useOAuthLogic());

    act(() => {
      result.current.deny();
    });

    expect(mockReplace).toHaveBeenCalledWith(
      "https://client.external.it/callback?error=access_denied&state=xyz_state_123"
    );
    expect(mockFetchWithSecurity).not.toHaveBeenCalled();
  });
});
