// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeProjectConfig } from "../dashboard/fixtures";
import { snapshot, worktreeReport, type Clock } from "./loop-state";
import { harnessJournalReader, observeRun } from "./observe";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("builds fixture git repos and observes real runs");

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) };
});
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync), readdirSync: vi.fn(actual.readdirSync) };
});
const roots: string[] = [];
afterEach(() => { vi.clearAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const scratch = () => { const root = mkdtempSync(join(tmpdir(), "observe-performance-")); roots.push(root); return root; };
const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
const repo = () => { const root = scratch(); git(root, "init", "-q"); git(root, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "initial", "--allow-empty"); return root; };
// A mocked rev-parse answer: the common dir inside the test's scratch root, and a commit.
const revParse = (root: string, commit: string) => `${join(root, ".git")}\n${commit.padEnd(40, "0")}\n`;
const clock: Clock = { nowMs: Date.now(), loopStaleAfterMs: 3600000, worktreeStaleAfterMs: 604800000 };
const state = (root: string) => ({ version: 1, run: "run", owner: { loop: "ralph", pid: 99999999, host: "test" }, worktree: root, branch: "ralph/123-test", stage: "iteration", iteration: { index: 1, max: 5 }, heartbeat: new Date(clock.nowMs).toISOString(), lastEvent: null, stopReason: null });
const writeState = (root: string, value: unknown = state(root)) => { mkdirSync(join(root, ".ralph/logs"), { recursive: true }); writeFileSync(join(root, ".ralph/logs/state.json"), JSON.stringify(value)); };

describe("bounded observer reads", () => {
  it("reads the newest 200 published entries in order with two Git processes, preserving UTF-8 bodies", () => {
    const root = repo(); mkdirSync(join(root, "journal"));
    const entries = Array.from({ length: 205 }, (_, index) => ({ name: `20260920T120000Z-${String(index).padStart(3, "0")}-entry.md`, body: `# café 日本語 ${index}\n\nLoop: **remo**\n` }));
    for (const entry of entries) writeFileSync(join(root, "journal", entry.name), entry.body);
    writeFileSync(join(root, "journal", "README.md"), "ignore");
    git(root, "add", "."); git(root, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "journal"); git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    vi.mocked(execFileSync).mockClear();
    expect(harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal/" })()).toEqual(entries.slice(-200));
    // Every entry is signed, so no third process looks up who published it.
    // (Unsigned entries pay that lookup once per process: see the next test.)
    // Plus the rev-parse that resolves the commit and finds the cache.
    expect(execFileSync).toHaveBeenCalledTimes(3);
    expect(vi.mocked(execFileSync).mock.calls[2]?.[1]).toEqual(["-C", root, "cat-file", "--batch"]);
  });

  it("attributes unsigned entries to the loop that published them, with one bounded log", () => {
    const root = repo(); mkdirSync(join(root, "journal"));
    const commit = (name: string, subject: string) => {
      writeFileSync(join(root, "journal", name), `# #${name.split("-")[1]} title\n\n**Outcome:** merged\n`);
      git(root, "add", "."); git(root, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", subject);
    };
    commit("20261201T100000Z-11-a.md", "chore(rulo): journal acme #11");
    commit("20261201T110000Z-12-b.md", "chore(remo): journal acme #12");
    commit("20261201T120000Z-13-c.md", "a hand-written commit");
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    vi.mocked(execFileSync).mockClear();
    const entries = harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })();
    expect(entries.map((entry) => [entry.name, entry.loop])).toEqual([
      ["20261201T100000Z-11-a.md", "rulo"],
      ["20261201T110000Z-12-b.md", "remo"],
      ["20261201T120000Z-13-c.md", undefined],
    ]);
    expect(execFileSync).toHaveBeenCalledTimes(4);
    expect(vi.mocked(execFileSync).mock.calls[3]?.[1]).toEqual(expect.arrayContaining(["log", "-n6", "--diff-filter=A"]));
    // A redraw remembers who published each entry, the unattributable one too:
    // at the same commit it reads the cache, after one rev-parse.
    vi.mocked(execFileSync).mockClear();
    expect(harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })().map((entry) => entry.loop)).toEqual(["rulo", "remo", undefined]);
    expect(execFileSync).toHaveBeenCalledTimes(1);
  });

  it("still returns unsigned entries when the publisher lookup fails", () => {
    const root = scratch(); const names = ["journal/20260920T120000Z-1-a.md"];
    vi.mocked(execFileSync)
      .mockReturnValueOnce(revParse(root, "a1"))
      .mockReturnValueOnce(names.join("\n"))
      .mockReturnValueOnce("abc blob 3\none\n")
      .mockImplementationOnce(() => { throw new Error("log unavailable"); });
    expect(harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })()).toEqual([{ name: names[0]!.split("/").at(-1), body: "one" }]);
    // The lookup is retried on the next read, so the incomplete read is not cached.
    expect(readdirSync(join(root, ".git", "ralph-journal-cache"))).toEqual([]);
  });

  it("skips the batch for an empty journal and tolerates Git failure", () => {
    const root = scratch();
    vi.mocked(execFileSync).mockReturnValueOnce(revParse(root, "b1")).mockReturnValueOnce("journal/README.md\n");
    expect(harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })()).toEqual([]);
    expect(execFileSync).toHaveBeenCalledTimes(2);
    vi.mocked(execFileSync).mockImplementationOnce(() => { throw new Error("unavailable"); });
    expect(harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })()).toEqual([]);
  });

  it("keeps the readable prefix when a batch object is missing or truncated", () => {
    const root = scratch(); const names = ["journal/20260920T120000Z-1-a.md", "journal/20260920T120000Z-2-b.md"];
    for (const [index, tail] of ["origin/main:missing missing\n", "abc blob 10\nshort"].entries()) {
      vi.mocked(execFileSync).mockReturnValueOnce(revParse(root, `c${index}`)).mockReturnValueOnce(names.join("\n")).mockReturnValueOnce(`abc blob 3\none\n${tail}`);
      expect(harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })()).toEqual([{ name: names[0]!.split("/").at(-1), body: "one" }]);
    }
  });

  it("does not cache a batch that stopped short, so the next read tries git again", () => {
    const root = repo(); const names = ["journal/20260920T120000Z-1-a.md", "journal/20260920T120000Z-2-b.md"];
    // Signed, so no publisher lookup: only the short batch can keep it uncached.
    const body = "Loop: **remo**";
    vi.mocked(execFileSync).mockReturnValueOnce(revParse(root, "e1")).mockReturnValueOnce(names.join("\n")).mockReturnValueOnce(`abc blob ${body.length}\n${body}\nmissing missing\n`);
    expect(harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })()).toEqual([{ name: "20260920T120000Z-1-a.md", body }]);
    expect(existsSync(join(root, ".git", "ralph-journal-cache")) ? readdirSync(join(root, ".git", "ralph-journal-cache")).filter((name) => name.endsWith(".json")) : []).toEqual([]);
  });

  it("retains complete entries when the batch reaches its output cap", () => {
    const root = scratch();
    const names = ["journal/20260920T120000Z-1-a.md", "journal/20260920T120000Z-2-b.md"];
    const stdout = "abc blob 5\ncafé\ndef blob 10\npartial";
    vi.mocked(execFileSync).mockReturnValueOnce(revParse(root, "d1")).mockReturnValueOnce(names.join("\n")).mockImplementationOnce(() => {
      throw Object.assign(new Error("spawnSync git ENOBUFS"), { code: "ENOBUFS", stdout });
    });
    expect(harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })()).toEqual([
      { name: "20260920T120000Z-1-a.md", body: "café" },
    ]);
    // The rev-parse, the list, the batch, and the publisher lookup for the unsigned entry.
    expect(execFileSync).toHaveBeenCalledTimes(4);
    // Captured output on a different failure must not become journal evidence.
    vi.mocked(execFileSync).mockReturnValueOnce(revParse(root, "d2")).mockReturnValueOnce(names.join("\n")).mockImplementationOnce(() => {
      throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT", stdout });
    });
    expect(harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })()).toEqual([]);
  });

  it("reads the journal once per commit across nine readers, and again after a new commit", () => {
    const root = repo(); mkdirSync(join(root, "journal"));
    const publish = (name: string, body: string, subject: string) => {
      writeFileSync(join(root, "journal", name), body);
      git(root, "add", "."); git(root, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", subject);
      git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    };
    publish("20261201T100000Z-11-a.md", "# #11 a\n\nLoop: **remo**\n", "chore(remo): journal acme #11");
    publish("20261201T110000Z-12-b.md", "# #12 b — café\n\n**Outcome:** merged\n", "chore(rulo): journal acme #12");
    publish("20261201T120000Z-13-c.md", "# #13 c\n", "a hand-written commit");
    const journalCalls = () => vi.mocked(execFileSync).mock.calls
      .map(([, args]) => (args as string[])[2])
      .filter((sub) => sub === "ls-tree" || sub === "cat-file" || sub === "log");
    vi.mocked(execFileSync).mockClear();
    // Nine observers, as the dashboard's nine `observe.ts --json` processes make.
    const reads = Array.from({ length: 9 }, () => harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })());
    expect(reads[0]!.map((entry) => [entry.name, entry.loop])).toEqual([
      ["20261201T100000Z-11-a.md", undefined],
      ["20261201T110000Z-12-b.md", "rulo"],
      ["20261201T120000Z-13-c.md", undefined],
    ]);
    for (const read of reads) expect(read).toEqual(reads[0]);
    expect(journalCalls()).toEqual(["ls-tree", "cat-file", "log"]);

    publish("20261201T130000Z-14-d.md", "# #14 d\n", "chore(remo): journal acme #14");
    vi.mocked(execFileSync).mockClear();
    const next = Array.from({ length: 9 }, () => harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })());
    expect(next[0]!.at(-1)).toEqual({ name: "20261201T130000Z-14-d.md", body: "# #14 d\n", loop: "remo" });
    expect(next[0]!.slice(0, 3)).toEqual(reads[0]);
    for (const read of next) expect(read).toEqual(next[0]);
    expect(journalCalls()).toEqual(["ls-tree", "cat-file", "log"]);
  });

  it("shares one cache between the worktrees of one repository", () => {
    // A project-side journal (`journal.branch`) is read from each worktree's
    // own checkout: the cache is keyed on the common dir, not the worktree.
    const root = repo(); mkdirSync(join(root, "journal"));
    writeFileSync(join(root, "journal", "20261201T100000Z-11-a.md"), "# #11 a\n\nLoop: **remo**\n");
    git(root, "add", "."); git(root, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "journal");
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    const peer = join(scratch(), "peer"); git(root, "worktree", "add", "-q", "--detach", peer);
    vi.mocked(execFileSync).mockClear();
    const first = harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })();
    expect(harnessJournalReader(peer, peer, { RALPH_JOURNAL_DIR: "journal" })()).toEqual(first);
    const reads = vi.mocked(execFileSync).mock.calls.map(([, args]) => (args as string[])[2]).filter((sub) => sub === "ls-tree" || sub === "cat-file");
    expect(reads).toEqual(["ls-tree", "cat-file"]);
  });

  it("reads a corrupt cache file as a miss", () => {
    const root = repo(); mkdirSync(join(root, "journal"));
    writeFileSync(join(root, "journal", "20261201T100000Z-11-a.md"), "# #11 a\n\nLoop: **remo**\n");
    git(root, "add", "."); git(root, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "journal");
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    const read = () => harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })();
    const first = read();
    expect(first).toEqual([{ name: "20261201T100000Z-11-a.md", body: "# #11 a\n\nLoop: **remo**\n" }]);
    const dir = join(root, ".git", "ralph-journal-cache");
    const [file] = readdirSync(dir).filter((name) => name.endsWith(".json"));
    const commit = git(root, "rev-parse", "HEAD").trim();
    for (const corrupt of ["{", "[]", JSON.stringify({ version: 1, commit, entries: [{ name: 1, body: "x" }] }), JSON.stringify({ version: 1, commit, entries: {} })]) {
      writeFileSync(join(dir, file!), corrupt);
      vi.mocked(execFileSync).mockClear();
      expect(read()).toEqual(first);
      expect(vi.mocked(execFileSync).mock.calls.some(([, args]) => (args as string[])[2] === "ls-tree")).toBe(true);
    }
  });

  it("reads an unresolvable journal ref as no journal, and throws it under strict", () => {
    const root = repo(); // no refs/remotes/origin/main
    expect(harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" })()).toEqual([]);
    expect(() => harnessJournalReader(root, root, { RALPH_JOURNAL_DIR: "journal" }, { strict: true })()).toThrow();
    expect(existsSync(join(root, ".git", "ralph-journal-cache"))).toBe(false);
  });

  it("observes only its registered worktree and reads its timeline once", () => {
    const root = repo(); const peer = join(scratch(), "peer"); git(root, "worktree", "add", "-qb", "peer", peer);
    // The observer reads the branch against the project's roster.
    writeProjectConfig(root);
    for (const path of [root, peer]) {
      writeState(path);
      writeFileSync(join(path, ".ralph/logs/iter-1.events.jsonl"), JSON.stringify({ type: "text", part: { text: "hello" }, ralph_run: "run", ralph_iteration: 1, ralph_stage: "executor", ralph_received_at: new Date(clock.nowMs).toISOString() }) + "\n");
    }
    vi.mocked(readFileSync).mockClear(); vi.mocked(readdirSync).mockClear();
    expect(observeRun(root, clock)).toMatchObject({ loop: "ralph", run: "run", recent: [expect.objectContaining({ label: "text — hello" })] });
    const reads = vi.mocked(readFileSync).mock.calls.map(([path]) => String(path));
    expect(reads.filter((path) => path.endsWith("iter-1.events.jsonl"))).toEqual([join(root, ".ralph/logs/iter-1.events.jsonl")]);
    expect(reads.some((path) => path.startsWith(peer))).toBe(false);
    expect(vi.mocked(readdirSync).mock.calls.some(([path]) => String(path).startsWith(peer))).toBe(false);
    expect(worktreeReport(root, clock)?.report).toEqual(snapshot(root, clock).loops.find((report) => report.worktree === root));
    const alias = join(scratch(), "alias"); symlinkSync(root, alias);
    expect(worktreeReport(alias, clock)?.report.worktree).toBe(root);
  });

  it("reports a long log's last activity without reading the whole of it", () => {
    const root = repo(); writeState(root);
    const line = (text: string) => JSON.stringify({ type: "text", part: { text }, ralph_run: "run", ralph_iteration: 1, ralph_stage: "executor", ralph_received_at: new Date(clock.nowMs).toISOString() }) + "\n";
    const log = join(root, ".ralph/logs/iter-1.events.jsonl");
    writeFileSync(log, line("early ".repeat(100)).repeat(400) + line("newest"));
    vi.mocked(readFileSync).mockClear();
    const [report] = snapshot(root, clock).loops;
    expect(report).toMatchObject({ timelineExists: true, lastActivity: { label: "text — newest" } });
    expect(vi.mocked(readFileSync).mock.calls.map(([path]) => String(path))).not.toContain(log);
    expect(worktreeReport(root, clock)?.report).toEqual(report);
  });

  it.each(["missing", "foreign", "unreadable"])("preserves %s state and liveness reconciliation", (problem) => {
    const root = repo();
    if (problem === "foreign") writeState(root, state("/different/worktree"));
    if (problem === "unreadable") { writeState(root); writeFileSync(join(root, ".ralph/logs/state.json"), "{"); }
    expect(worktreeReport(root, clock)?.report).toEqual(snapshot(root, clock).loops[0]);
    expect(worktreeReport(root, clock)?.report).toMatchObject({ stateProblem: problem, state: null, supervisor: "dead" });
  });

  it("does not invent a self report when Git lists only another worktree", () => {
    const root = scratch();
    vi.mocked(execFileSync).mockReturnValueOnce(`worktree ${join(root, "peer")}\nHEAD abc\nbranch refs/heads/main\n\n`);
    expect(worktreeReport(root, clock)).toBeNull();
  });

  it("preserves a missing registered worktree as an orphan", () => {
    const root = join(scratch(), "gone");
    vi.mocked(execFileSync).mockReturnValueOnce(`worktree ${root}\nHEAD abc\nbranch refs/heads/main\n\n`);
    expect(worktreeReport(root, clock)?.report).toMatchObject({ worktreeStatus: "orphaned", stateProblem: null, state: null, supervisor: "dead" });
  });

  it("falls back to self when Git has no registry", () => {
    const root = scratch();
    expect(worktreeReport(root, clock)?.report).toMatchObject({ worktree: root, stateProblem: "missing", supervisor: "dead" });
  });
});
