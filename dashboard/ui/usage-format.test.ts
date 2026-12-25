import { describe, expect, it } from "vitest";

import { compactTokens, usagebarReadText, usagebarSentence, usd } from "./usage-format";

describe("usd", () => {
  it("uses cents below ten dollars and mills below one dollar", () => {
    expect(usd(4.428)).toBe("$4.43");
    expect(usd(0.3214)).toBe("$0.321");
    expect(usd(0)).toBe("$0.000");
    expect(usd(0.0004)).toBe("<$0.001");
  });

  it("keeps larger totals compact", () => {
    expect(usd(14.428)).toBe("$14.43");
    expect(usd(10_428)).toBe("$10,428");
  });
});

describe("compactTokens", () => {
  it("keeps a decimal below ten of a unit and drops it above", () => {
    expect(compactTokens(950)).toBe("950");
    expect(compactTokens(1_234)).toBe("1.2k");
    expect(compactTokens(48_400_000)).toBe("48M");
    expect(compactTokens(1_400_000_000)).toBe("1.4B");
  });

  it("moves up a unit rather than print a thousand of one", () => {
    expect(compactTokens(999.6)).toBe("1k");
    expect(compactTokens(999_999)).toBe("1M");
  });

  it("keeps the decimal a chart tick needs", () => {
    expect(compactTokens(12_500_000, { exact: true })).toBe("12.5M");
    expect(compactTokens(25_000, { exact: true })).toBe("25k");
  });
});

describe("what UsageBar's reading is, in words (#1034)", () => {
  const NOW = Date.parse("2026-12-03T03:00:00Z");
  const readAt = "2026-12-03T02:58:00Z";

  it("says when it was read, or that it is being read", () => {
    expect(usagebarReadText({ state: "read", readAt, providers: [] }, NOW)).toBe("Read 2m ago");
    expect(usagebarReadText({ state: "reading" }, NOW)).toBe("Reading UsageBar…");
    expect(usagebarReadText({ state: "unavailable", readAt, why: "gone" }, NOW)).toBeNull();
    expect(usagebarReadText(undefined, NOW)).toBeNull();
  });

  it("explains a reading that adds no provider, and nothing else", () => {
    expect(usagebarSentence({ state: "unavailable", readAt, why: "codexbar is not installed" })).toContain("UsageBar is not available: codexbar is not installed.");
    expect(usagebarSentence({ state: "read", readAt, providers: [] })).toContain("UsageBar has no provider enabled");
    expect(usagebarSentence({ state: "reading" })).toBeNull();
    expect(usagebarSentence(undefined)).toBeNull();
  });
});
