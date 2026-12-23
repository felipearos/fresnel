// @vitest-environment node
/**
 * A project of several repositories through the whole adapter (#925): each
 * repository's own frontier and pull requests are read in its own clone, and
 * one that cannot be read does not take the others with it. The frontier and
 * `gh` are answered from a script; every other read runs for real on the
 * scratch clones, as in `adapter-cli-reads.test.ts`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { createRalphAdapter } from "./adapter";
import type { ExecResult, Invocation } from "./control-adapter";
import { createProcessExecutor } from "./executor";
import { cleanupFixtures, createFixture } from "./fixtures";
import { createRecordingExecutor, fallThrough } from "./recording-executor";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("bun");
afterAll(cleanupFixtures);

const isFrontier = (i: Invocation): boolean => (i.args[0] ?? "").endsWith(join("frontier", "next-tasks.ts"));
const isPulls = (i: Invocation): boolean => i.command === "gh" && i.args[0] === "pr" && i.args[1] === "list";
const ok = (value: unknown): ExecResult => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });

const backlog = (over: Record<string, unknown> = {}) => ({
  ready: [], occupied: [], specs: [], inFlight: [], blocked: [], gates: [], stuck: [], tree: [], stuckReasons: [], untriaged: [],
  triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
  ...over,
});
const claimed = (number: number, repo: string, loop: string) => ({ inFlight: [{ number, title: `ticket ${number}`, repo, loop, claim: `${loop}-wip`, queued: true }] });
const openPull = { number: 12, title: "A change", isDraft: false, headRefName: "x", author: null, reviewDecision: "", additions: 1, deletions: 0, updatedAt: "2027-01-01T08:00:00Z", closingIssuesReferences: [], statusCheckRollup: [] };

/** Two clones, `api` and `web`, in one project unless `joined` is false; `web` answers as asked. */
function machine(label: string, answers: { web?: ExecResult; joined?: boolean } = {}) {
  const f = createFixture(label);
  const [api, web] = [f.project("api"), f.project("web")];
  const config = join(f.root, "config");
  for (const [key, clone] of [["api", api], ["web", web]] as const) {
    writeFileSync(join(clone.root, ".git", "config"), `[remote "origin"]\n\turl = https://github.com/example-org/${key}.git\n`);
    if (answers.joined === false) continue;
    writeFileSync(join(clone.root, ".git", "ralph-project.json"), JSON.stringify({ version: 1, project: "acme", repo: key, homeGitDir: join(api.root, ".git") }));
  }
  mkdirSync(join(config, "ralph", "projects"), { recursive: true });
  const repos = [["api", api], ["web", web]] as const;
  writeFileSync(
    join(config, "ralph", "projects", "acme.json"),
    JSON.stringify({ version: 1, id: "acme", name: "Acme", home: "api", tracker: { kind: "local", key: "ACM", file: join(f.root, "tickets.json") }, loops: ["ralph"], repos: repos.map(([key, clone]) => ({ key, path: clone.root, slug: `example-org/${key}`, label: `repo:${key}` })) }),
  );
  const inWeb = (match: (i: Invocation) => boolean) => (i: Invocation): boolean => match(i) && i.cwd === web.root;
  const rec = createRecordingExecutor()
    .on(inWeb(isFrontier), answers.web ?? ok(backlog(claimed(2, "web", "wes"))))
    .on(isFrontier, ok(backlog(claimed(1, "api", "ada"))))
    .on(inWeb(isPulls), (i: Invocation) => (i.args.includes("open") ? ok([{ ...openPull, title: "Web's" }]) : ok([])))
    .on(isPulls, (i: Invocation) => (i.args.includes("open") ? ok([openPull]) : ok([])));
  const adapter = createRalphAdapter({
    cliDir: join(import.meta.dirname, ".."),
    roots: [api.root],
    env: { PATH: `${f.bin}:${process.env.PATH ?? ""}`, HOME: f.root, XDG_CONFIG_HOME: config },
    exec: fallThrough(rec, createProcessExecutor()).exec,
  });
  return { adapter, rec, web };
}

describe("a project of several repositories", () => {
  it("draws every repository's tickets and pull requests, each read in its own clone", async () => {
    const { frontier, ciHealthOf } = await machine("repos-both").adapter.read();
    expect(frontier!.view!.inFlight.map(({ number, repo, loop }) => [number, repo, loop])).toEqual([[1, "api", "ada"], [2, "web", "wes"]]);
    // Pull request 12 of each is its own row.
    expect(frontier!.pulls!.map(({ number, repo, title }) => [number, repo, title])).toEqual([[12, undefined, "A change"], [12, "web", "Web's"]]);
    expect(frontier!.repos).toEqual([
      { key: "api", slug: "example-org/api", home: true, url: "https://github.com/example-org/api", problem: null, staleSince: null },
      { key: "web", slug: "example-org/web", home: false, url: "https://github.com/example-org/web", problem: null, staleSince: null },
    ]);
    expect(ciHealthOf!.map((entry) => entry.repo)).toEqual(["web"]);
  });

  it("still shows the readable one, its agents included, when the other's backlog cannot be read", async () => {
    const snapshot = await machine("repos-one-down", { web: { status: 1, stdout: "", stderr: "gh: not logged in\n" } }).adapter.read();
    expect(snapshot.frontier!.view!.inFlight.map((ticket) => ticket.number)).toEqual([1]);
    expect(snapshot.frontier!.pulls).toHaveLength(2);
    expect(snapshot.frontier!.repos!.map((repo) => [repo.key, repo.problem])).toEqual([["api", null], ["web", "gh: not logged in"]]);
    expect(snapshot.loops.length).toBeGreaterThan(0);
  });

  it("reads one clone, and says nothing of repositories, for a project with no marker", async () => {
    const { adapter, rec, web } = machine("repos-none", { joined: false });
    const snapshot = await adapter.read();
    expect(snapshot.frontier!.view!.inFlight.map((ticket) => ticket.number)).toEqual([1]);
    expect(snapshot.frontier).not.toHaveProperty("repos");
    expect(snapshot).not.toHaveProperty("ciHealthOf");
    expect(snapshot.frontier!.pulls!.map((pull) => pull.repo)).toEqual([undefined]);
    expect(rec.calls.filter((call) => call.invocation.cwd === web.root)).toEqual([]);
  });
});
