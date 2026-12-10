import { afterEach, describe, expect, it, vi } from "vitest";
import {
  emailLinkBaseUrl,
  emailLinkSecret,
  listUnsubscribeHeaders,
  signUid,
  unsubscribeUrl,
  verifyUidSignature,
} from "@functions/email/_unsubscribe";

const SECRET = "segreto-di-prova";

describe("email/_unsubscribe", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("firma l'uid in modo deterministico e diverso per segreto e utente", () => {
    // Act
    const token = signUid("uid-1", SECRET);

    // Assert
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(signUid("uid-1", SECRET)).toBe(token);
    expect(signUid("uid-2", SECRET)).not.toBe(token);
    expect(signUid("uid-1", "altro-segreto")).not.toBe(token);
    expect(() => signUid("uid-1", "")).toThrow("Missing EMAIL_LINK_SECRET");
  });

  it("accetta solo la firma corretta dell'uid", () => {
    // Arrange
    const token = signUid("uid-1", SECRET);

    // Act / Assert
    expect(verifyUidSignature("uid-1", token, SECRET)).toBe(true);
    expect(verifyUidSignature("uid-2", token, SECRET)).toBe(false);
    expect(verifyUidSignature("uid-1", token.slice(0, -1), SECRET)).toBe(false);
    expect(verifyUidSignature("uid-1", `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`, SECRET)).toBe(false);
    expect(verifyUidSignature("uid-1", token, "")).toBe(false);
    expect(verifyUidSignature(undefined, token, SECRET)).toBe(false);
    expect(verifyUidSignature("uid-1", ["x"], SECRET)).toBe(false);
    expect(verifyUidSignature("", token, SECRET)).toBe(false);
    expect(verifyUidSignature("u".repeat(129), token, SECRET)).toBe(false);
  });

  it("costruisce il link sul sito di produzione o di sviluppo", () => {
    // Act
    const prod = unsubscribeUrl("uid/1", SECRET, emailLinkBaseUrl("jurio-it"));
    const dev = unsubscribeUrl("uid-1", SECRET, emailLinkBaseUrl("jurio-it-dev"));

    // Assert
    expect(prod).toBe(`https://jurio.it/email/disiscrizione?u=uid%2F1&t=${signUid("uid/1", SECRET)}`);
    expect(dev.startsWith("https://jurio-it-dev.web.app/email/disiscrizione?u=uid-1&t=")).toBe(true);
    expect(emailLinkBaseUrl(undefined)).toBe("https://jurio.it");
  });

  it("legge il segreto dall'ambiente e fallisce se manca", () => {
    vi.stubEnv("EMAIL_LINK_SECRET", "");
    expect(() => emailLinkSecret()).toThrow("Missing EMAIL_LINK_SECRET");

    vi.stubEnv("EMAIL_LINK_SECRET", SECRET);
    expect(emailLinkSecret()).toBe(SECRET);
  });

  it("produce gli header List-Unsubscribe con link, mailto e one-click", () => {
    // Act
    const headers = listUnsubscribeHeaders("https://jurio.it/email/disiscrizione?u=a&t=b");

    // Assert
    expect(headers).toEqual({
      "List-Unsubscribe": "<https://jurio.it/email/disiscrizione?u=a&t=b>, <mailto:contatti@jurio.it?subject=disiscrizione>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });
});
