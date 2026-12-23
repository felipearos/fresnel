import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { APPLIED_LABEL as LABEL_THE_OPERATOR_STEP_WRITES } from "../loop/migration-applied";
import { subprocessSuite } from "../test-support/test-timeouts";
import { APPLIED_LABEL, laneAhead, type LanePr, migrationNumber, WAIT_EXIT } from "./migration-lane";

subprocessSuite("runs the CLI under bun with a fake gh");

const DIR = "drizzle";
const NOW = "2026-12-22T18:49:31Z";
const base = (...numbers: number[]): string[] => numbers.map((n) => `${DIR}/${String(n).padStart(4, "0")}_base.sql`);
const pr = (number: number, migration: string | null, over: Partial<LanePr> = {}): LanePr => ({
  number, isDraft: false, updatedAt: "2026-12-22T18:00:00Z", labels: [],
  files: ["src/a.ts", ...(migration === null ? [] : [`${DIR}/${migration}.sql`, `${DIR}/meta/_journal.json`])], ...over,
});
const ahead = (number: number | null, prs: LanePr[], files = base(120, 121), joining?: boolean): number | null => laneAhead(number, prs, DIR, files, NOW, joining).at(-1) ?? null;

it("reads the label the operator step writes", () => {
  expect(APPLIED_LABEL).toBe(LABEL_THE_OPERATOR_STEP_WRITES);
});

describe("migrationNumber", () => {
  it("reads only a numbered .sql file directly in the directory", () => {
    expect(migrationNumber("drizzle/0121_a.sql", "drizzle")).toBe(121);
    expect(migrationNumber("db/migrations/7_a.sql", "db/migrations")).toBe(7);
    for (const path of ["drizzle/meta/0121_snapshot.json", "drizzle/meta/0121_a.sql", "other/0121_a.sql", "drizzle/notes.sql"]) {
      expect(migrationNumber(path, "drizzle")).toBeNull();
    }
  });
});

describe("laneAhead", () => {
  it("lets one of two PRs through when main has just taken the number both had (loggd #5637)", () => {
    // 18:49 on 22 Dec: #5230's 0121 has merged, and both others still say 0121.
    const prs = [pr(5637, "0121_watchlisted_at", { isDraft: true }), pr(5223, "0121_backdrop", { isDraft: true })];
    expect(ahead(5637, prs)).toBe(5223);
    expect(ahead(5223, prs)).toBeNull();
  });

  it("puts a migration production has first, whatever its number or state", () => {
    const applied = pr(9, "0123_x", { isDraft: true, updatedAt: "2026-01-01T00:00:00Z", labels: [APPLIED_LABEL, "hold"] });
    expect(ahead(5, [pr(5, "0122_a"), applied])).toBe(9);
    expect(ahead(9, [pr(5, "0122_a"), applied])).toBeNull();
  });

  it("orders by the number needed, then by PR", () => {
    const prs = [pr(3, "0123_c"), pr(4, "0122_b"), pr(5, "0119_stale")];
    expect(ahead(4, prs)).toBeNull();
    expect(ahead(5, prs)).toBe(4);
    expect(ahead(3, prs)).toBe(5);
  });

  it("never has two PRs waiting on each other", () => {
    const prs = [pr(1, "0122_a", { labels: ["hold"] }), pr(2, "0122_b", { isDraft: true, updatedAt: "2026-12-01T00:00:00Z" }), pr(3, "0122_c"), pr(4, "0121_d", { labels: [APPLIED_LABEL] })];
    for (const a of prs) for (const b of prs) {
      expect(ahead(a.number, prs) === b.number && ahead(b.number, prs) === a.number).toBe(false);
    }
  });

  it("is held back by neither a held PR nor a draft nobody has touched for two days", () => {
    expect(ahead(5, [pr(1, "0122_a", { labels: ["Hold"] }), pr(5, "0122_b")])).toBeNull();
    expect(ahead(5, [pr(1, "0122_a", { isDraft: true, updatedAt: "2026-12-20T18:00:00Z" }), pr(5, "0122_b")])).toBeNull();
    expect(ahead(5, [pr(1, "0122_a", { isDraft: true, updatedAt: "2026-12-20T19:00:00Z" }), pr(5, "0122_b")])).toBe(1);
    // A ready PR gets a week.
    expect(ahead(5, [pr(1, "0122_a", { updatedAt: "2026-12-16T00:00:00Z" }), pr(5, "0122_b")])).toBe(1);
    expect(ahead(5, [pr(1, "0122_a", { updatedAt: "2026-12-15T00:00:00Z" }), pr(5, "0122_b")])).toBeNull();
  });

  it("ignores a PR with no migration, and one that only edits a migration main has", () => {
    expect(ahead(5, [pr(1, null), pr(2, "0121_base"), pr(5, "0122_b")])).toBeNull();
    expect(ahead(1, [pr(1, null), pr(5, "0122_b")])).toBeNull();
  });

  it("lists every PR ahead, and changes its answer when the number is taken", () => {
    const prs = [pr(12, "0122_a"), pr(10, "0123_b"), pr(14, "0124_c")];
    expect(laneAhead(14, prs, DIR, base(121), NOW)).toEqual([12, 10]);
    expect(laneAhead(10, prs, DIR, base(121), NOW)).toEqual([12]);
    expect(laneAhead(12, prs, DIR, base(122), NOW)).toEqual([10]);
  });

  it("puts a PR about to add its first migration behind every other, when asked as one", () => {
    const prs = [pr(10, null), pr(12, "0122_a")];
    expect(ahead(10, prs)).toBeNull();
    expect(ahead(10, prs, base(121), true)).toBe(12);
  });

  it("puts a migration with no PR yet behind every other", () => {
    expect(ahead(null, [])).toBeNull();
    expect(ahead(null, [pr(1, null), pr(7, "0122_a"), pr(5, "0122_b")])).toBe(7);
  });
});

describe("the CLI", () => {
  const made: string[] = [];
  afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  const run = (config: Record<string, unknown>, gh: string, ...args: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "migration-lane-"));
    made.push(dir);
    mkdirSync(join(dir, ".ralph"));
    mkdirSync(join(dir, "bin"));
    const fixture = JSON.parse(readFileSync(join(__dirname, "../fixtures/loggd/.ralph/config.json"), "utf8")) as Record<string, unknown>;
    writeFileSync(join(dir, ".ralph/config.json"), JSON.stringify({ ...fixture, ...config }));
    writeFileSync(join(dir, "bin/gh"), `#!/usr/bin/env bash\n${gh}\n`);
    chmodSync(join(dir, "bin/gh"), 0o755);
    const env = { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, RALPH_PROJECT: dir };
    return spawnSync("bun", [join(__dirname, "migration-lane.ts"), ...args], { cwd: dir, env, encoding: "utf8" });
  };
  const github = `case "$1" in
    pr) echo '${JSON.stringify([5223, 5637].map((number) => ({ number, isDraft: true, updatedAt: new Date().toISOString(), labels: [], baseRefName: "main", changedFiles: 1, files: [{ path: "drizzle/0121_x.sql" }] })))}' ;;
    api) echo '[{"path":"drizzle/0121_base.sql"},{"path":"drizzle/meta"}]' ;;
  esac`;

  it("prints the PR ahead and exits 3, and exits 0 for the one that goes first", () => {
    const wait = run({ migrationsDir: DIR }, github, "--pr", "5637");
    expect([wait.status, wait.stdout.trim()]).toEqual([WAIT_EXIT, "#5223"]);
    const go = run({ migrationsDir: DIR }, github, "--pr", "5223");
    expect([go.status, go.stdout]).toEqual([0, ""]);
  });

  it("reads the whole file list of a PR gh cut short, and leaves out one into another branch", () => {
    const rows = [
      { number: 1, isDraft: false, updatedAt: new Date().toISOString(), labels: [], baseRefName: "release", changedFiles: 1, files: [{ path: "drizzle/0122_r.sql" }] },
      { number: 2, isDraft: false, updatedAt: new Date().toISOString(), labels: [], baseRefName: "main", changedFiles: 101, files: [{ path: "a.ts" }] },
    ];
    const cut = `case "$*" in
      pr*) echo '${JSON.stringify(rows)}' ;;
      *pulls/2/files*) printf 'a.ts\\ndrizzle/0122_x.sql\\n' ;;
      *contents*) echo '[{"path":"drizzle/0121_base.sql"}]' ;;
    esac`;
    const out = run({ migrationsDir: DIR }, cut);
    expect([out.status, out.stdout.trim(), out.stderr]).toEqual([WAIT_EXIT, "#2", ""]);
    expect(run({ migrationsDir: DIR }, cut, "--pr", "2").status).toBe(0);
    // #3 has no migration yet and is asking before it writes one.
    expect(run({ migrationsDir: DIR }, cut, "--pr", "3").stdout.trim()).toBe("#2");
  });

  it("holds nobody when GitHub cannot be read, and says so", () => {
    const out = run({ migrationsDir: DIR }, "echo 'HTTP 502' >&2; exit 1", "--pr", "5637");
    expect(out.status).toBe(0);
    expect(out.stderr).toContain("cannot be told");
  });

  it("asks GitHub nothing on a project with no migrationsDir", () => {
    const out = run({ migrationsDir: undefined }, "echo asked >&2; exit 1", "--pr", "5637");
    expect([out.status, out.stderr]).toEqual([0, ""]);
  });

  it("refuses arguments it does not know", () => {
    expect(run({}, "exit 1", "--pr", "x").status).toBe(64);
  });
});
