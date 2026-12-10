import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

type Header = { key: string; value: string };
type HostingTarget = {
  target?: string;
  headers?: { source?: string; regex?: string; headers: Header[] }[];
  rewrites?: { source: string; function?: { functionId: string }; destination?: string }[];
};

const hosting = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../firebase.json"), "utf8")).hosting as HostingTarget[];
const app = hosting.find((h) => h.target === "app")!;

function headersFor(selector: { source?: string; regex?: string }): Record<string, string> {
  const rule = app.headers?.find((h) => h.source === selector.source && h.regex === selector.regex);
  return Object.fromEntries((rule?.headers ?? []).map((h) => [h.key, h.value]));
}

describe("firebase.json: header della web app", () => {
  test("ogni risposta ha gli header di sicurezza", () => {
    const all = headersFor({ source: "**" });

    expect(all["X-Content-Type-Options"]).toBe("nosniff");
    expect(all["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(all["X-Frame-Options"]).toBe("SAMEORIGIN");
    expect(all["Permissions-Policy"]).toContain("camera=()");
    expect(all["Permissions-Policy"]).toContain("microphone=(self)"); // dettatura vocale
    expect(all["Content-Security-Policy"]).toContain("frame-ancestors 'self'");
  });

  test("la CSP completa è in Report-Only e invia le violazioni a /csp-report", () => {
    const reportOnly = headersFor({ source: "**" })["Content-Security-Policy-Report-Only"];

    expect(reportOnly).toContain("default-src 'self'");
    expect(reportOnly).toContain("object-src 'none'");
    expect(reportOnly).toContain("report-uri /csp-report");
    // Servizi usati dalla web app che la policy deve consentire
    for (const origin of [
      "https://www.googletagmanager.com", // GTM dal banner cookie
      "https://www.google.com", // reCAPTCHA Enterprise (App Check)
      "https://*.googleapis.com", // Firestore, Storage, Auth
      "https://*.a.run.app", // Cloud Functions
      "https://login.microsoftonline.com", // OneDrive
      "https://apis.google.com", // Google Picker
      "https://unpkg.com", // ffmpeg core
    ]) {
      expect(reportOnly).toContain(origin);
    }
  });

  test("cache: file con hash immutabili, HTML e rotte dell'app sempre riconvalidati", () => {
    expect(headersFor({ source: "/assets/**" })["Cache-Control"]).toBe("public, max-age=31536000, immutable");
    expect(headersFor({ source: "**/*.html" })["Cache-Control"]).toBe("no-cache");

    const routes = app.headers!.find((h) => h.regex)!;
    expect(routes.headers).toEqual([{ key: "Cache-Control", value: "no-cache" }]);
    const re = new RegExp(routes.regex!);
    expect(re.test("/ricerca")).toBe(true);
    expect(re.test("/profilo/team")).toBe(true);
    expect(re.test("/assets/app-abc123.js")).toBe(false);
    expect(re.test("/logo.webp")).toBe(false);
  });

  test("le segnalazioni dal browser arrivano alla funzione clientReports prima del fallback SPA", () => {
    const rewrites = app.rewrites!;
    const fallback = rewrites.findIndex((r) => r.source === "**");

    for (const source of ["/client-error", "/csp-report"]) {
      const index = rewrites.findIndex((r) => r.source === source);
      expect(index, source).toBeGreaterThanOrEqual(0);
      expect(index, source).toBeLessThan(fallback);
      expect(rewrites[index].function?.functionId).toBe("clientReports");
    }
  });
});
