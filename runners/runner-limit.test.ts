import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { checkLimit, limitKey, main, MARK_MINUTES, markLimit, writeLimit } from "./runner-limit";

const root = mkdtempSync(join(tmpdir(), "runner-limit-"));
let counter = 0;

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function fresh(): { file: string; signals: string } {
  counter += 1;
  return { file: join(root, `limits-${counter}.json`), signals: join(root, `signals-${counter}.jsonl`) };
}

function signal(fields: Record<string, unknown>): string {
  return JSON.stringify({ at: "2026-12-01T00:00:00Z", evidence: "limit reached", ...fields });
}

const now = new Date("2026-12-01T12:00:00Z");
const account = "/home/acme/.codex-a";

describe("runner-limit mark", () => {
  it("marks a runner usage-limit signal for an hour", () => {
    const { file, signals } = fresh();
    writeFileSync(signals, ["", "not json", signal({ kind: "usage-limit", source: "runner" })].join("\n"));
    const until = markLimit(file, "codex", account, signals, now);
    expect(until).not.toBeNull();
    // `now` is injected, so the hour is exact rather than a wall-clock window.
    expect(Date.parse(until as string) - now.getTime()).toBe(MARK_MINUTES * 60_000);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    expect(stored[limitKey("codex", account)]).toMatchObject({ runner: "codex", account, until });
  });

  it("counts a signal with no source as the runner's", () => {
    const { file, signals } = fresh();
    writeFileSync(signals, signal({ kind: "usage-limit" }));
    expect(markLimit(file, "codex", "", signals, now)).not.toBeNull();
    expect(checkLimit(file, "codex", "", now)).not.toBeNull();
  });

  it("truncates long evidence", () => {
    const { file, signals } = fresh();
    writeFileSync(signals, signal({ kind: "usage-limit", evidence: "x".repeat(1000) }));
    markLimit(file, "codex", "", signals, now);
    expect(JSON.parse(readFileSync(file, "utf8")).codex.evidence).toHaveLength(300);
  });

  it("ignores a tool's usage-limit signal", () => {
    const { file, signals } = fresh();
    writeFileSync(signals, signal({ kind: "usage-limit", source: "tool" }));
    expect(markLimit(file, "codex", account, signals, now)).toBeNull();
    expect(existsSync(file)).toBe(false);
  });

  it("writes nothing without a usage-limit signal", () => {
    const { file, signals } = fresh();
    writeFileSync(signals, signal({ kind: "auth", source: "runner" }));
    expect(markLimit(file, "codex", account, signals, now)).toBeNull();
    expect(existsSync(file)).toBe(false);
  });

  it("writes nothing on a missing signals file and the CLI still exits 0", () => {
    const { file, signals } = fresh();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(main(["mark", "--runner", "codex", "--signals", signals], now, file)).toBe(0);
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
    expect(existsSync(file)).toBe(false);
  });

  it("keeps another key's live mark and drops dead ones", () => {
    const { file, signals } = fresh();
    const later = new Date(now.getTime() + 30 * 60_000).toISOString();
    const past = new Date(now.getTime() - 60_000).toISOString();
    writeFileSync(
      file,
      JSON.stringify({
        opencode: { runner: "opencode", account: "", until: later, evidence: "e" },
        stale: { runner: "stale", account: "", until: past, evidence: "e" },
        broken: "nope",
      }),
    );
    writeFileSync(signals, signal({ kind: "usage-limit" }));
    markLimit(file, "codex", account, signals, now);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    expect(Object.keys(stored).sort()).toEqual([limitKey("codex", account), "opencode"].sort());
    expect(checkLimit(file, "opencode", "", now)).toBe(later);
  });
});

describe("runner-limit check", () => {
  it("returns the until of a future mark", () => {
    const { file } = fresh();
    const until = new Date(now.getTime() + 10 * 60_000).toISOString();
    writeLimit(file, { runner: "codex", account, until, evidence: "" }, now);
    expect(checkLimit(file, "codex", account, now)).toBe(until);
  });

  it("returns nothing for a past mark", () => {
    const { file } = fresh();
    const until = new Date(now.getTime() - 60_000).toISOString();
    writeFileSync(file, JSON.stringify({ [limitKey("codex", account)]: { runner: "codex", account, until } }));
    expect(checkLimit(file, "codex", account, now)).toBeNull();
  });

  it("returns nothing for a different account", () => {
    const { file } = fresh();
    const until = new Date(now.getTime() + 10 * 60_000).toISOString();
    writeLimit(file, { runner: "codex", account, until, evidence: "" }, now);
    expect(checkLimit(file, "codex", "/home/acme/.codex-b", now)).toBeNull();
    expect(checkLimit(file, "codex", "", now)).toBeNull();
  });

  it("returns nothing for an unparseable until", () => {
    const { file } = fresh();
    writeFileSync(file, JSON.stringify({ codex: { runner: "codex", account: "", until: "soon" } }));
    expect(checkLimit(file, "codex", "", now)).toBeNull();
  });

  it("returns nothing for an invalid JSON file", () => {
    const { file } = fresh();
    writeFileSync(file, "{not json");
    expect(checkLimit(file, "codex", "", now)).toBeNull();
  });

  it("returns nothing for a missing file", () => {
    const { file } = fresh();
    expect(checkLimit(file, "codex", "", now)).toBeNull();
  });
});
