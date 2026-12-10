import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blockedResource,
  buildClientErrorLog,
  buildCspViolationLog,
  clientReportSink,
  executeClientReports,
  MAX_REPORT_BYTES,
  pathOnly,
  scrubText,
} from "@functions/monitoring/clientReports.logic";

const UA = "Mozilla/5.0 Test";

function request(overrides: Record<string, unknown> = {}) {
  const body = overrides.body ?? {};
  return {
    method: "POST",
    path: "/client-error",
    headers: { origin: "https://jurio.it", "user-agent": UA },
    rawBody: Buffer.from(JSON.stringify(body)),
    body,
    ...overrides,
  };
}

function response() {
  const res = { status: vi.fn(), end: vi.fn(), send: vi.fn() };
  res.status.mockReturnValue(res);
  return res;
}

describe("client reports (errori JS e violazioni CSP)", () => {
  let sink: ReturnType<typeof vi.spyOn>;
  const logged = () => sink.mock.calls.map((call: unknown[]) => call[0] as Record<string, unknown>);

  beforeEach(() => {
    sink = vi.spyOn(clientReportSink, "write").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("scrubText", () => {
    it("removes emails, tokens, tax codes, long numbers and URL query strings", () => {
      const scrubbed = scrubText(
        "Errore per mario.rossi@studio.it RSSMRA80A01H501U tel 3331234567 " +
          "Bearer abc.def-ghi eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlX3ZhbHVl " +
          "https://jurio.it/ricerca?q=segreto#frag",
        1000
      );

      expect(scrubbed).not.toContain("mario.rossi");
      expect(scrubbed).not.toContain("RSSMRA80A01H501U");
      expect(scrubbed).not.toContain("3331234567");
      expect(scrubbed).not.toContain("abc.def-ghi");
      expect(scrubbed).not.toContain("eyJhbGci");
      expect(scrubbed).not.toContain("segreto");
      expect(scrubbed).toContain("[email]");
      expect(scrubbed).toContain("[cf]");
      expect(scrubbed).toContain("https://jurio.it/ricerca");
    });

    it("truncates and ignores non-strings", () => {
      expect(scrubText("x".repeat(50), 10)).toHaveLength(10);
      expect(scrubText({ a: 1 }, 10)).toBe("");
    });
  });

  it("keeps only the path of a URL and the origin of a blocked resource", () => {
    expect(pathOnly("https://jurio.it/documento/abc?token=1#x")).toBe("/documento/abc");
    expect(pathOnly("/ricerca?q=privato")).toBe("/ricerca");
    expect(pathOnly(42)).toBe("");
    expect(blockedResource("https://evil.example.com/x.js?y=1")).toBe("https://evil.example.com");
    expect(blockedResource("inline")).toBe("inline");
    expect(blockedResource("blob:https://jurio.it/123")).toBe("blob");
  });

  describe("buildClientErrorLog", () => {
    it("produces a ReportedErrorEvent grouped by Error Reporting", () => {
      const entry = buildClientErrorLog(
        {
          kind: "render",
          name: "TypeError",
          message: "x is undefined",
          stack: "TypeError: x is undefined\n    at Foo (https://jurio.it/assets/app-abc.js:1:2)",
          componentStack: "\n    at Foo\n    at App",
          path: "/ricerca?q=dati",
          release: "abc1234",
        },
        UA
      );

      expect(entry).toMatchObject({
        severity: "ERROR",
        "@type": "type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent",
        serviceContext: { service: "web-app", version: "abc1234" },
        context: { httpRequest: { url: "/ricerca", userAgent: UA } },
        event: "CLIENT_ERROR",
        kind: "render",
      });
      expect(String(entry?.message)).toMatch(/^TypeError: x is undefined\n {4}at Foo/);
      expect(String(entry?.message)).toContain("Component stack:");
    });

    it("adds the error header to Firefox/Safari stacks and a report location when there is no stack", () => {
      const withFirefoxStack = buildClientErrorLog(
        { name: "Error", message: "boom", stack: "Foo@https://jurio.it/assets/a.js:1:2" },
        UA
      );
      const withoutStack = buildClientErrorLog({ kind: "unhandledrejection", message: "rejected", path: "/" }, UA);

      expect(String(withFirefoxStack?.message)).toMatch(/^Error: boom\nFoo@/);
      expect(withoutStack?.context).toMatchObject({ reportLocation: { filePath: "/", functionName: "unhandledrejection" } });
    });

    it("logs chunk load errors as warnings and drops empty reports", () => {
      expect(buildClientErrorLog({ kind: "chunk_load", message: "Failed to fetch dynamically imported module" }, UA)?.severity).toBe("WARNING");
      expect(buildClientErrorLog({ kind: "error" }, UA)).toBeNull();
    });

    it("never lets personal data reach the log", () => {
      const entry = buildClientErrorLog({ message: "Utente avv.bianchi@pec.it non trovato", path: "/profilo" }, UA);
      expect(JSON.stringify(entry)).not.toContain("avv.bianchi@pec.it");
    });
  });

  describe("buildCspViolationLog", () => {
    it("summarizes the violation without query strings or script samples", () => {
      const entry = buildCspViolationLog(
        {
          "csp-report": {
            "document-uri": "https://jurio.it/ricerca?q=riservato",
            "effective-directive": "script-src-elem",
            "blocked-uri": "https://tracker.example.com/t.js?id=1",
            "source-file": "https://jurio.it/assets/app.js",
            "line-number": 12,
            "script-sample": "alert('dati')",
            disposition: "report",
          },
        },
        UA
      );

      expect(entry).toEqual({
        severity: "WARNING",
        message: "CSP_VIOLATION script-src-elem https://tracker.example.com",
        event: "CSP_VIOLATION",
        directive: "script-src-elem",
        blocked: "https://tracker.example.com",
        documentPath: "/ricerca",
        sourceFile: "https://jurio.it",
        line: 12,
        disposition: "report",
        userAgent: UA,
      });
      expect(JSON.stringify(entry)).not.toContain("riservato");
      expect(JSON.stringify(entry)).not.toContain("dati");
    });

    it("ignores violations caused by browser extensions and malformed reports", () => {
      expect(buildCspViolationLog({ "csp-report": { "blocked-uri": "chrome-extension://abc/x.js" } }, UA)).toBeNull();
      expect(buildCspViolationLog({ "csp-report": { "source-file": "moz-extension://abc/x.js" } }, UA)).toBeNull();
      expect(buildCspViolationLog({ other: true }, UA)).toBeNull();
    });
  });

  describe("executeClientReports", () => {
    it("writes a client error to Cloud Logging and answers 204", async () => {
      const res = response();

      await executeClientReports(request({ body: { message: "boom", name: "Error", path: "/x" } }) as never, res as never);

      expect(res.status).toHaveBeenCalledWith(204);
      const [entry] = logged();
      expect(entry).toMatchObject({ severity: "ERROR", event: "CLIENT_ERROR", message: "Error: boom" });
    });

    it("rejects client errors from unknown origins", async () => {
      const res = response();

      await executeClientReports(
        request({ headers: { origin: "https://evil.example.com" }, body: { message: "boom" } }) as never,
        res as never
      );

      expect(res.status).toHaveBeenCalledWith(403);
      expect(sink).not.toHaveBeenCalled();
    });

    it("accepts CSP reports (application/csp-report) without Origin", async () => {
      const res = response();
      const body = { "csp-report": { "effective-directive": "img-src", "blocked-uri": "https://x.example/p.png" } };

      await executeClientReports(
        request({ path: "/csp-report", headers: { "user-agent": UA }, body: undefined, rawBody: Buffer.from(JSON.stringify(body)) }) as never,
        res as never
      );

      expect(res.status).toHaveBeenCalledWith(204);
      expect(logged()[0]).toMatchObject({ event: "CSP_VIOLATION", directive: "img-src" });
    });

    it("refuses oversized bodies, invalid JSON and non-POST methods", async () => {
      const big = response();
      const invalid = response();
      const get = response();

      await executeClientReports(request({ rawBody: Buffer.alloc(MAX_REPORT_BYTES + 1) }) as never, big as never);
      await executeClientReports(request({ rawBody: Buffer.from("{not json") }) as never, invalid as never);
      await executeClientReports(request({ method: "GET" }) as never, get as never);

      expect(big.status).toHaveBeenCalledWith(413);
      expect(invalid.status).toHaveBeenCalledWith(400);
      expect(get.status).toHaveBeenCalledWith(405);
      expect(sink).not.toHaveBeenCalled();
    });
  });
});
