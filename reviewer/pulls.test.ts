// @vitest-environment node
/**
 * The reviewer's pull store as the dashboard's JSON view (#293): posted,
 * observed, skipped and failed rows, the draft's runs without their findings,
 * today's review count, a malformed record skipped or normalised rather than
 * fatal, and the CLI over a scratch git repo.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { REVIEWER_PULLS_VIEW_VERSION, reviewerPullsView } from "./pulls";
import { type Draft, emptyStore, type PullRecord, type PullState, type ReviewerStore, STORE_RELATIVE_PATH } from "./store";

subprocessSuite("bun and git");

const HOME = join(__dirname, "..");
const CLI = join(HOME, "reviewer", "pulls.ts");
const BUN = spawnSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).stdout.trim() || process.execPath;

const NOW = new Date("2026-11-04T12:00:00.000Z");
const HEAD = "0123456789abcdef0123456789abcdef01234567";

const record = (number: number, state: PullState, overrides: Partial<PullRecord> = {}): PullRecord => ({
  number,
  title: `Pull request ${number}`,
  author: "acme-dev",
  base: "main",
  head: HEAD,
  headSeenAt: "2026-11-04T00:00:00.000Z",
  state,
  skipped: null,
  attempts: 0,
  postFailures: 0,
  draft: null,
  mode: null,
  posted: null,
  postedKeys: [],
  updatedAt: "2026-11-04T01:00:00.000Z",
  ...overrides,
});

const draft = (overrides: Partial<Draft> = {}): Draft => ({
  head: HEAD,
  at: "2026-11-04T02:00:00.000Z",
  source: "session",
  findings: [
    { severity: "P1", path: "src/a.ts", line: 3, title: "SECRET finding", body: "SECRET body", reviewers: ["claude"] },
  ],
  runs: [
    { name: "claude", runner: "claude", model: "opus", axes: ["correctness"], ok: true, why: null, findings: 1 },
  ],
  ...overrides,
});

const storeOf = (...records: PullRecord[]): ReviewerStore => {
  const store = emptyStore();
  for (const r of records) store.pulls[String(r.number)] = r;
  return store;
};

describe("reviewerPullsView", () => {
  it("is an empty list with today's zero count over an empty store", () => {
    expect(reviewerPullsView(emptyStore(), NOW)).toEqual({
      version: REVIEWER_PULLS_VIEW_VERSION,
      pulls: [],
      today: { day: "2026-11-04", reviews: 0 },
    });
  });

  it("prints a posted row with its review and the draft's runs, never the findings", () => {
    const view = reviewerPullsView(
      storeOf(
        record(7, "posted", {
          attempts: 1,
          mode: "comment",
          draft: draft(),
          posted: { at: "2026-11-04T03:00:00.000Z", head: HEAD, reviewId: 991, inline: 2, outside: 1 },
          updatedAt: "2026-11-04T03:00:00.000Z",
        }),
      ),
      NOW,
    );
    expect(view.pulls).toEqual([
      {
        number: 7,
        title: "Pull request 7",
        author: "acme-dev",
        head: HEAD,
        state: "posted",
        skipped: null,
        attempts: 1,
        updatedAt: "2026-11-04T03:00:00.000Z",
        mode: "comment",
        posted: { at: "2026-11-04T03:00:00.000Z", head: HEAD, reviewId: 991, inline: 2, outside: 1 },
        runs: [{ name: "claude", runner: "claude", model: "opus", ok: true, why: null, findings: 1 }],
      },
    ]);
    expect(JSON.stringify(view)).not.toContain("SECRET");
  });

  it("prints an observed row with a null review id", () => {
    const view = reviewerPullsView(
      storeOf(
        record(8, "observed", {
          mode: "observe",
          draft: draft(),
          posted: { at: "2026-11-04T03:00:00.000Z", head: HEAD, reviewId: null, inline: 0, outside: 0 },
        }),
      ),
      NOW,
    );
    expect(view.pulls[0]).toMatchObject({ state: "observed", mode: "observe", posted: { reviewId: null } });
  });

  it("carries a skipped row's reason, with no draft read as null runs", () => {
    const view = reviewerPullsView(storeOf(record(9, "skipped", { skipped: "draft pull request" })), NOW);
    expect(view.pulls[0]).toMatchObject({ state: "skipped", skipped: "draft pull request", runs: null, posted: null });
  });

  it("carries a failed row's run that produced nothing and why", () => {
    const view = reviewerPullsView(
      storeOf(
        record(10, "failed", {
          attempts: 2,
          draft: draft({
            runs: [{ name: "codex", runner: "codex", model: "gpt", axes: [], ok: false, why: "usage limit", findings: 0 }],
          }),
        }),
      ),
      NOW,
    );
    expect(view.pulls[0]).toMatchObject({
      state: "failed",
      attempts: 2,
      runs: [{ name: "codex", runner: "codex", model: "gpt", ok: false, why: "usage limit", findings: 0 }],
    });
  });

  it("reads today's review count from the day ledger, ignoring other days", () => {
    const store = emptyStore();
    store.days["2026-11-03"] = { reviews: 5 };
    store.days["2026-11-04"] = { reviews: 2 };
    expect(reviewerPullsView(store, NOW).today).toEqual({ day: "2026-11-04", reviews: 2 });
    (store.days as Record<string, unknown>)["2026-11-04"] = "broken";
    expect(reviewerPullsView(store, NOW).today).toEqual({ day: "2026-11-04", reviews: 0 });
  });

  it("sorts by pull request number, newest first", () => {
    const view = reviewerPullsView(storeOf(record(3, "seen"), record(12, "seen"), record(7, "seen")), NOW);
    expect(view.pulls.map((row) => row.number)).toEqual([12, 7, 3]);
  });

  it("skips a record that is not a pull request and keeps one in an unknown state", () => {
    const store = storeOf(record(1, "seen"));
    const pulls = store.pulls as Record<string, unknown>;
    pulls["a"] = "not a record";
    pulls["b"] = null;
    pulls["c"] = { ...record(3, "seen"), number: "3" };
    pulls["4"] = { ...record(4, "seen"), state: "exploded", mode: "loud", posted: "junk", draft: { runs: "junk" } };
    const view = reviewerPullsView(store, NOW);
    expect(view.pulls.map((row) => row.number)).toEqual([4, 1]);
    expect(view.pulls[0]).toMatchObject({ state: null, mode: null, posted: null, runs: [] });
  });
});

describe("bun reviewer/pulls.ts --json", () => {
  const project = (): string => {
    const root = scratchDir("ralph-reviewer-pulls-");
    spawnSync("git", ["init", "-q", root], { encoding: "utf8" });
    return root;
  };
  const storeFile = (root: string): string => {
    const path = join(root, ".git", STORE_RELATIVE_PATH);
    mkdirSync(dirname(path), { recursive: true });
    return path;
  };
  const run = (root: string, args = ["--json"]) =>
    spawnSync(BUN, [CLI, ...args], { cwd: root, encoding: "utf8", env: { ...process.env, RALPH_PROJECT: root } });

  it("prints an empty list and exits 0 when there is no store", () => {
    const result = run(project());
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const view = JSON.parse(result.stdout);
    expect(view).toMatchObject({ version: 1, pulls: [], today: { reviews: 0 } });
    expect(view.today.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("prints the store's rows", () => {
    const root = project();
    writeFileSync(storeFile(root), JSON.stringify(storeOf(record(5, "drafted", { draft: draft() }), record(6, "seen"))));
    const result = run(root);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("SECRET");
    const view = JSON.parse(result.stdout);
    expect(view.version).toBe(1);
    expect(view.pulls.map((row: { number: number }) => row.number)).toEqual([6, 5]);
    expect(view.pulls[1]).toMatchObject({ state: "drafted", head: HEAD, runs: [{ name: "claude", ok: true }] });
  });

  it("exits 1 with the reason on stderr and nothing on stdout for an unreadable store", () => {
    const root = project();
    const path = storeFile(root);
    writeFileSync(path, "{ not json");
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(path);
    expect(result.stderr).toContain("not JSON");
  });

  it("exits 64 with a usage line on a bad argv", () => {
    for (const args of [[], ["--json", "extra"], ["--yaml"]]) {
      const result = run(project(), args);
      expect(result.status).toBe(64);
      expect(result.stderr).toContain("usage:");
    }
  });
});
