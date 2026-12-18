import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state = { userExists: true };
  const writes: Array<{ path: string; data: Record<string, unknown> }> = [];
  const userRef = (uid: string) => ({
    path: `users/${uid}`,
    collection: (name: string) => ({
      doc: (id: string) => ({ path: `users/${uid}/${name}/${id}` }),
    }),
  });
  const runTransaction = vi.fn(async (fn: (tx: unknown) => Promise<void>) => {
    await fn({
      get: async () => ({ exists: state.userExists }),
      set: (ref: { path: string }, data: Record<string, unknown>) => { writes.push({ path: ref.path, data }); },
    });
  });
  const db = {
    collection: (name: string) => ({ doc: (id: string) => (name === "users" ? userRef(id) : null) }),
    runTransaction,
  };
  return { state, writes, db, runTransaction };
});

vi.mock("@functions/_deps", () => ({ getDb: () => mocks.db }));

import {
  CONSENT_EVENTS_COLLECTION,
  accountConsentChanges,
  accountConsentSource,
  accountConsentState,
  handleAccountConsentsWritten,
} from "@functions/privacy/accountConsents.logic";
import { PRIVACY_VERSION, TERMS_VERSION } from "@functions/privacy/policyVersions";

const WRITE_TIME = "2026-12-18T10:15:30.000Z";
const snap = (data: Record<string, unknown> | null) => (data
  ? { exists: true, data: () => data }
  : { exists: false, data: () => undefined });
const event = (before: Record<string, unknown> | null, after: Record<string, unknown> | null) => ({
  id: "evt-1",
  time: WRITE_TIME,
  data: { before: snap(before), after: snap(after) },
  params: { userId: "alice" },
}) as never;
const all = (privacy: boolean, terms: boolean, comms: boolean, marketing: boolean) => ({ privacy, terms, comms, marketing });
const stamp = (ms: number) => ({ ms, isEqual: (other: unknown) => (other as { ms?: number })?.ms === ms });

beforeEach(() => {
  mocks.writes.length = 0;
  mocks.state.userExists = true;
  mocks.runTransaction.mockClear();
});

describe("accountConsentState", () => {
  it("legge i quattro consensi e ignora valori non booleani e chiavi in più", () => {
    expect(accountConsentState({ consents: { privacy: true, terms: "sì", marketing: false, altro: true } }))
      .toEqual({ privacy: true, terms: null, comms: null, marketing: false });
  });

  it("senza consensi restituisce tutti null", () => {
    expect(accountConsentState(undefined)).toEqual({ privacy: null, terms: null, comms: null, marketing: null });
    expect(accountConsentState({ consents: [true] })).toEqual({ privacy: null, terms: null, comms: null, marketing: null });
  });
});

describe("accountConsentChanges", () => {
  it("riporta solo i consensi che cambiano, con valore prima e dopo", () => {
    expect(accountConsentChanges(
      { privacy: true, terms: true, comms: true, marketing: true },
      { privacy: true, terms: true, comms: false, marketing: true },
    )).toEqual({ comms: { from: true, to: false } });
  });
});

describe("accountConsentSource", () => {
  it("distingue registrazione, profilo e disiscrizione dalle email", () => {
    const consents = all(true, true, true, true);
    expect(accountConsentSource(undefined, { consents })).toBe("registrazione");
    expect(accountConsentSource({ name: "Alice" }, { consents })).toBe("registrazione");
    expect(accountConsentSource({ consents }, { consents })).toBe("profilo");
    expect(accountConsentSource({ consents }, { consents, marketingUnsubscribedAt: stamp(1) })).toBe("disiscrizione_email");
    // Una disiscrizione vecchia non rende "email" le modifiche successive dal profilo.
    expect(accountConsentSource(
      { consents, marketingUnsubscribedAt: stamp(1) },
      { consents, marketingUnsubscribedAt: stamp(1) },
    )).toBe("profilo");
  });
});

describe("handleAccountConsentsWritten", () => {
  it("alla registrazione annota data della scrittura, stato e versioni dei documenti", async () => {
    // Act
    await handleAccountConsentsWritten(event(null, { name: "Alice", consents: all(true, true, false, true) }));

    // Assert
    expect(mocks.writes).toHaveLength(1);
    const [{ path, data }] = mocks.writes;
    expect(path).toBe(`users/alice/${CONSENT_EVENTS_COLLECTION}/evt-1`);
    expect(data).toMatchObject({
      source: "registrazione",
      consents: all(true, true, false, true),
      changes: {
        privacy: { from: null, to: true },
        terms: { from: null, to: true },
        comms: { from: null, to: false },
        marketing: { from: null, to: true },
      },
      versions: { privacy: PRIVACY_VERSION, terms: TERMS_VERSION },
    });
    expect((data.at as { toMillis: () => number }).toMillis()).toBe(Date.parse(WRITE_TIME));
  });

  it("registra la revoca del consenso marketing dal link nelle email", async () => {
    // Act
    await handleAccountConsentsWritten(event(
      { consents: all(true, true, true, true) },
      { consents: all(true, true, true, false), marketingUnsubscribedAt: stamp(5) },
    ));

    // Assert
    expect(mocks.writes[0].data).toMatchObject({
      source: "disiscrizione_email",
      changes: { marketing: { from: true, to: false } },
      consents: all(true, true, true, false),
    });
  });

  it("non scrive nulla se i consensi non cambiano", async () => {
    // Act
    await handleAccountConsentsWritten(event(
      { name: "Alice", consents: all(true, true, true, false) },
      { name: "Alicia", consents: all(true, true, true, false), readBroadcasts: ["b1"] },
    ));

    // Assert
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(mocks.writes).toHaveLength(0);
  });

  it("non scrive nulla quando l'account viene cancellato", async () => {
    // Act
    await handleAccountConsentsWritten(event({ consents: all(true, true, true, true) }, null));
    await handleAccountConsentsWritten({ id: "e", time: WRITE_TIME, data: undefined, params: { userId: "alice" } } as never);

    // Assert
    expect(mocks.runTransaction).not.toHaveBeenCalled();
  });

  it("non ricrea lo storico se l'account è stato cancellato nel frattempo", async () => {
    // Arrange
    mocks.state.userExists = false;

    // Act
    await handleAccountConsentsWritten(event({ consents: all(true, true, true, true) }, { consents: all(true, true, false, true) }));

    // Assert
    expect(mocks.runTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.writes).toHaveLength(0);
  });

  it("usa l'id dell'evento come id del documento: una ripetizione del trigger non duplica la voce", async () => {
    // Act
    const e = event({ consents: all(true, true, true, true) }, { consents: all(true, true, false, true) });
    await handleAccountConsentsWritten(e);
    await handleAccountConsentsWritten(e);

    // Assert
    expect(new Set(mocks.writes.map((w) => w.path)).size).toBe(1);
  });
});
