import { describe, expect, it } from "vitest";
import { compactHistory, FREE_HISTORY_MESSAGES, getFreeProfile, RECENT_MESSAGES } from "@functions/genai/legalAgent/_freeContext";

const chat = (count: number, text: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => ({ role: i % 2 === 0 ? "user" : "model", content: text(i) }));

describe("compactHistory", () => {
  it("leaves a short chat unchanged", () => {
    const history = chat(4, (i) => `messaggio ${i}`);
    expect(compactHistory(history)).toEqual(history);
  });

  it("shortens only old answers, keeping their beginning and end", () => {
    const history = chat(10, (i) => `INIZIO${i} ${"x".repeat(5_000)} FINE${i}`);
    const result = compactHistory(history).map((m) => String(m.content));
    expect(result[1].length).toBeLessThan(2_100);
    expect(result[1]).toMatch(/^INIZIO1 [\s\S]*testo abbreviato[\s\S]*FINE1$/);
    expect(result[0]).toBe(history[0].content);
    expect(result.slice(-RECENT_MESSAGES)).toEqual(history.slice(-RECENT_MESSAGES).map((m) => m.content));
  });

  it("over the limit drops middle exchanges, never the first request or the recent ones, with alternating roles", () => {
    const history = chat(20, (i) => `${i} ${"x".repeat(1_000)}`);
    const result = compactHistory(history, 12_000);
    expect(result[0]).toEqual(history[0]);
    expect(result.slice(-RECENT_MESSAGES)).toEqual(history.slice(-RECENT_MESSAGES));
    expect(result.length).toBeLessThan(history.length);
    result.forEach((m, i) => expect(m.role).toBe(i % 2 === 0 ? "user" : "model"));
  });

  it("keeps at most the configured number of messages", () => {
    expect(compactHistory(chat(50, (i) => `${i}`))).toHaveLength(FREE_HISTORY_MESSAGES);
  });
});

describe("getFreeProfile", () => {
  it("always uses the full model and never the lowest reasoning", () => {
    const base = { model: "lite", synthesisModel: "lite", maxOutputTokens: 2800, synthesisMaxOutputTokens: 2800, dbLimit: 5, webLimit: 2, thinkingLevel: "LOW" as const };
    expect(getFreeProfile(base)).toMatchObject({ model: "vertexai/gemini-3.5-flash", thinkingLevel: "MEDIUM", dbLimit: 5 });
    expect(getFreeProfile({ ...base, thinkingLevel: "HIGH" }).thinkingLevel).toBe("HIGH");
  });
});
