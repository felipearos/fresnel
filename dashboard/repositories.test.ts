// @vitest-environment node
/** A project of several repositories, read from its file and joined into one backlog (#925). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { FrontierRead, FrontierTreeNode, FrontierView, PullRowView } from "./contracts";
import { joinFrontiers, projectFileOf, type RepositoryRead } from "./repositories";

const scratch = mkdtempSync(join(tmpdir(), "dashboard-repositories-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A host with one project file and a clone whose marker names it. */
function host(name: string, file: unknown, marker: unknown = { version: 1, project: "acme", repo: "web", homeGitDir: "/w/api/.git" }) {
  const root = join(scratch, name);
  const gitDir = join(root, "web", ".git");
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(join(root, "config", "ralph", "projects"), { recursive: true });
  const text = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));
  if (marker !== null) writeFileSync(join(gitDir, "ralph-project.json"), text(marker));
  if (file !== null) writeFileSync(join(root, "config", "ralph", "projects", "acme.json"), text(file));
  return projectFileOf(gitDir, { XDG_CONFIG_HOME: join(root, "config") });
}

const FILE = {
  version: 1,
  id: "acme",
  name: "Acme",
  home: "api",
  // A triager needs a block of its own in a config, so it is nobody's default there.
  loops: ["ralph", { name: "tia", role: "triager" }, { name: "wes", role: "coder" }],
  repos: [
    { key: "web", path: "/w/web", slug: "example-org/web", label: "repo:web" },
    { key: "api", path: "/w/api", slug: "example-org/api", label: "repo:api" },
  ],
};

describe("the project a clone belongs to", () => {
  it("reads its name and its repositories, home first", () => {
    expect(host("reads", FILE)).toEqual({
      id: "acme",
      name: "Acme",
      repos: [
        { key: "api", path: "/w/api", slug: "example-org/api", label: "repo:api", home: true },
        { key: "web", path: "/w/web", slug: "example-org/web", label: "repo:web", home: false },
      ],
      coders: ["ralph", "wes"],
      ownRoster: true,
      ownTracker: false,
      issueRepo: null,
      cap: null,
    });
    expect(host("cap", { ...FILE, maxOpenPullRequests: 4, tracker: { kind: "linear", team: "ACM" } })).toMatchObject({ ownTracker: true, issueRepo: null, cap: 4 });
    expect(host("issues", { ...FILE, tracker: { kind: "github", repo: "example-org/api" } })).toMatchObject({ ownTracker: true, issueRepo: "example-org/api" });
  });

  it("has a roster of its own only when its file says one", () => {
    const { loops: _loops, ...rosterless } = FILE;
    expect(host("rosterless", { ...rosterless, repos: [FILE.repos[1]] }, { version: 1, project: "acme", repo: "api" })).toMatchObject({ coders: [], ownRoster: false });
  });

  it("is none for a clone with no marker, whatever project files the host has", () => {
    expect(host("no-marker", FILE, null)).toBeNull();
    expect(projectFileOf(null)).toBeNull();
  });

  it.each([
    ["no file", null, undefined],
    ["a torn file", "{", undefined],
    ["a torn marker", FILE, "{"],
    ["another version", { ...FILE, version: 2 }, undefined],
    ["another project's file", { ...FILE, id: "other" }, undefined],
    ["a file that does not list this repository", { ...FILE, repos: [FILE.repos[1]] }, undefined],
    ["a file with no home", { ...FILE, home: "docs" }, undefined],
    ["a repository with no path", { ...FILE, repos: [FILE.repos[0], { key: "api", slug: "example-org/api" }] }, undefined],
    ["a project id that is a path", FILE, { version: 1, project: "../acme", repo: "web" }],
  ])("is none for %s", (what, file, marker) => {
    expect(host(what.replaceAll(" ", "-"), file, marker)).toBeNull();
  });
});

/* ------------------------------------------------------------------ join */

const node = (number: number, repo: string | undefined, over: Partial<FrontierTreeNode> = {}): FrontierTreeNode => ({
  number, title: `t${number}`, state: "open", stuck: null, detail: null, otherBlockers: [], heldBy: null, frees: 0, human: null, children: [], ...(repo === undefined ? {} : { repo }), ...over,
});
const view = (over: Partial<FrontierView> = {}): FrontierView => ({
  ready: [], occupied: [], specs: [], inFlight: [], blocked: [], gates: [], stuck: [], tree: [], stuckReasons: [], untriaged: [],
  triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 }, human: [], dropped: [], ...over,
});
const lone = (root: FrontierTreeNode): FrontierView["tree"][number] => ({ spec: null, under: null, subSpecs: [], total: 1, complete: false, specStillOpen: false, roots: [root] });
const pull = (number: number, updatedAt: string): PullRowView => ({ number, title: `pr ${number}`, state: "green", draft: false, head: "h", author: null, review: null, additions: 0, deletions: 0, closes: [], updatedAt });
const read = (over: Partial<FrontierRead> = {}): FrontierRead => ({ readAt: "2027-01-01T10:00:00.000Z", view: view(), problem: null, prs: [], pulls: [], pullsProblem: null, failedAt: null, ...over });
const reads = (api: FrontierRead, web: FrontierRead): RepositoryRead[] => [
  { repo: { key: "api", path: "/w/api", slug: "example-org/api", label: "repo:api", home: true, url: "https://github.com/example-org/api" }, read: api },
  { repo: { key: "web", path: "/w/web", slug: "example-org/web", label: "repo:web", home: false, url: "https://github.com/example-org/web" }, read: web },
];

describe("the repositories' backlogs as one", () => {
  it("lists every repository's tickets once, each with the standing its own repository gives it", () => {
    const joined = joinFrontiers(
      reads(
        read({
          view: view({
            ready: [{ spec: null, staffingGroup: null, waiting: 0, tickets: [{ number: 1, title: "t1", repo: "api", frees: 1, stuck: null }] }],
            gates: [{ number: 9, title: "t9" }],
            human: [{ number: 5, title: "t5", reason: "no-repository", detail: "no repository label: add repo:api or repo:web" }],
            // Home counts the whole backlog, so it draws web's ticket too, without knowing its claim.
            tree: [lone(node(1, "api", { state: "ready", children: [node(2, "web")] })), lone(node(5, undefined, { human: "no-repository" }))],
          }),
        }),
        read({
          view: view({
            inFlight: [{ number: 2, title: "t2", repo: "web", loop: "wes", claim: "wes-wip", queued: true }],
            gates: [{ number: 9, title: "t9" }],
            human: [{ number: 5, title: "t5", reason: "no-repository", detail: "no repository label: add repo:api or repo:web" }],
            tree: [lone(node(1, "api", { children: [node(2, "web", { state: "in-flight", detail: "wes-wip" })] })), lone(node(5, undefined, { human: "no-repository" }))],
          }),
        }),
      ),
    );
    expect(joined.view!.ready.flatMap((group) => group.tickets.map((ticket) => ticket.number))).toEqual([1]);
    expect(joined.view!.inFlight.map((ticket) => ticket.number)).toEqual([2]);
    expect(joined.view!.gates).toHaveLength(1);
    expect(joined.view!.human).toHaveLength(1);
    const root = joined.view!.tree[0]!.roots[0]!;
    expect([root.state, root.children[0]!.state, root.children[0]!.detail]).toEqual(["ready", "in-flight", "wes-wip"]);
    expect(joined.repos!.map((repo) => [repo.key, repo.home, repo.problem])).toEqual([["api", true, null], ["web", false, null]]);
  });

  it("names the repository of each pull request but home's, newest first", () => {
    const joined = joinFrontiers(reads(read({ pulls: [pull(12, "2027-01-01T08:00:00Z")] }), read({ pulls: [pull(12, "2027-01-01T09:00:00Z")] })));
    expect(joined.pulls!.map(({ number, repo }) => [number, repo])).toEqual([[12, "web"], [12, undefined]]);
  });

  it("ties a ticket to the pull request in its own repository, not to another's of the same reference", () => {
    const status = { issue: 2, pr: 12, state: "green", draft: false, mergedAt: null } as const;
    const tree = [lone(node(2, "web"))];
    const joined = joinFrontiers(reads(read({ view: view({ tree }), prs: [status] }), read({ view: view({ tree }), prs: [{ ...status, pr: 34 }] })));
    expect(joined.prs).toEqual([{ ...status, pr: 34, repo: "web" }]);
  });

  it("keeps the readable one's rows when the other cannot be read, and names that one", () => {
    const tickets = { inFlight: [{ number: 1, title: "t1", repo: "api", loop: "ada", claim: "ada-wip", queued: true }] };
    const joined = joinFrontiers(reads(read({ view: view(tickets), pulls: [pull(1, "2027-01-01T08:00:00Z")] }), read({ view: null, problem: "gh: not logged in", prs: null, pulls: null, pullsProblem: "gh: not logged in" })));
    expect(joined.view!.inFlight.map((ticket) => ticket.number)).toEqual([1]);
    expect(joined.pulls).toHaveLength(1);
    expect(joined.problem).toBeNull();
    expect(joined.pullsProblem).toBe("web: gh: not logged in");
    expect(joined.repos![1]).toMatchObject({ key: "web", problem: "gh: not logged in", staleSince: null });
  });

  it("shows web's tickets when it is home that cannot be read", () => {
    const joined = joinFrontiers(reads(read({ view: null, problem: "gone" }), read({ view: view({ tree: [lone(node(2, "web", { state: "ready" }))] }) })));
    expect(joined.view!.tree[0]!.roots[0]!.number).toBe(2);
    expect(joined.repos![0]).toMatchObject({ key: "api", problem: "gone" });
  });

  it("is as old as its oldest part, and says which part is stale", () => {
    const joined = joinFrontiers(reads(read(), read({ readAt: "2027-01-01T09:30:00.000Z", failedAt: "2027-01-01T10:00:00.000Z", problem: "timed out" })));
    expect(joined.readAt).toBe("2027-01-01T09:30:00.000Z");
    expect(joined.failedAt).toBeNull();
    expect(joined.repos![1]).toMatchObject({ problem: "timed out", staleSince: "2027-01-01T09:30:00.000Z" });
  });

  it("is unread, with every reason, only when no repository could be read", () => {
    const joined = joinFrontiers(reads(read({ view: null, problem: "a", pulls: null, prs: null }), read({ view: null, problem: "b", pulls: null, prs: null })));
    expect(joined).toMatchObject({ view: null, problem: "api: a; web: b", pulls: null, prs: null });
  });
});
