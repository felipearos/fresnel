// @vitest-environment node
/**
 * A project of several repositories whose tickets are `api`'s GitHub issues
 * (#924), read and written from `web`. Both repositories number from 1, and the
 * rule under test is that issue 12 of one and pull request 12, or issue 12, of
 * the other are never taken for each other.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { issueArgs, ticketHome } from "../ci-doctor/gh";
import { linkIssuePullRequests, parseBodyReferences } from "../frontier/next-tasks";
import { exportLines, loadProjectConfig } from "../loop/project-config";
import { fakeIssue, type FakeIssue, type FakeIssues } from "../test-support/fake-issues";
import { stripGitLocationEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import { twoRepos, type TwoRepos } from "../test-support/two-repos";
import { MARKER_NAME, type ProjectFile } from "./project-file";

subprocessSuite("runs git, and the frontier and tracker CLIs over a stand-in for gh");
stripGitLocationEnv();

const HOME = join(__dirname, "..");
const BUN = process.env.RALPH_TEST_BUN ?? "bun";
const API = "example-org/acme-api";
const WEB = "example-org/acme-web";
const READY = "ready-for-agent";
const parent = realpathSync(mkdtempSync(join(tmpdir(), "ralph-github-issues-")));
afterAll(() => rmSync(parent, { recursive: true, force: true }));
afterEach(() => void vi.unstubAllEnvs());

interface Pull {
  number: number;
  body?: string;
  headRefName?: string;
  /** The issues GitHub links it to, `owner/name#n`. */
  closes?: string[];
}
const linked = (refs: readonly string[] = []) =>
  refs.map((ref) => {
    const [, login, name, number] = /^(.+)\/(.+)#(\d+)$/.exec(ref)!;
    return { number: Number(number), repository: { name: name!, owner: { login: login! } } };
  });

function host(name: string, issues: FakeIssues, pulls: Record<string, Pull[]> = {}, over: Partial<ProjectFile> = {}) {
  const dir = join(parent, name);
  const repos: TwoRepos = twoRepos(dir, over);
  const [bin, file] = [join(dir, "bin"), join(dir, "issues.json")];
  mkdirSync(bin);
  writeFileSync(file, JSON.stringify(issues));
  writeFileSync(`${file}.log`, "");
  const set = (now: Record<string, Pull[]>): void => {
    for (const slug of [API, WEB]) {
      const rows = (now[slug] ?? []).map(({ number, body = "", headRefName = "someone/work", closes }) => ({ number, body, headRefName, isDraft: false, state: "OPEN", closingIssuesReferences: linked(closes) }));
      writeFileSync(join(dir, `pulls-${slug.split("/")[1]}.json`), JSON.stringify(rows));
    }
  };
  set(pulls);
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash
here="$(git remote get-url origin | grep -oE 'example-org/acme-(api|web)')"
if [ "$1 $2" = "pr list" ]; then
  slug="$here"; for arg in "$@"; do case "$arg" in example-org/*) slug="$arg";; esac; done
  exec cat "${dir}/pulls-\${slug#example-org/}.json"
fi
FAKE_ISSUES="${file}" exec ${BUN} "${join(HOME, "test-support/fake-issues.ts")}" "$here" "$@"
`, { mode: 0o755 });
  const run = (root: string, script: string, args: string[]) => {
    const ran = spawnSync(BUN, [join(HOME, script), ...args], {
      cwd: root,
      encoding: "utf8",
      env: { ...repos.env, PATH: `${bin}:${process.env.PATH ?? ""}`, RALPH_PROJECT: root, RALPH_LOOP_NAME: "ralph", RALPH_RUN_ID: "ralph-run-1", RALPH_SUPERVISOR_PID: String(process.pid), RALPH_JAV: join(dir, "jav.json"), RALPH_SPEED_DIR: join(dir, "speed") },
    });
    return { code: ran.status, out: ran.stdout, err: ran.stderr };
  };
  return {
    repos,
    set,
    take: (root: string, ...more: string[]) => {
      const { out, err } = run(root, "frontier/next-tasks.ts", ["--take-one", ...more]);
      return JSON.parse(out || err) as { ticket: number | null; claimed: boolean; refusal?: string };
    },
    tracker: (root: string, ...args: string[]) => run(root, "tracker/tracker.ts", args),
    issues: () => JSON.parse(readFileSync(file, "utf8")) as FakeIssues,
    issue: (slug: string, number: number): FakeIssue => (JSON.parse(readFileSync(file, "utf8")) as FakeIssues)[slug]!.find((each) => each.number === number)!,
    /** The repositories `gh` was asked about an issue of, and what it was asked. */
    reached: () => [...new Set(readFileSync(`${file}.log`, "utf8").trim().split("\n").map((line) => line.split(" ")[0]))],
  };
}
const twelve = (over: Partial<FakeIssue> = {}): FakeIssue => fakeIssue(12, { labels: [READY, "repo:web"], ...over });
/** `web`'s own issues, with the numbers of the project's tickets. */
const strangers = [fakeIssue(12, { labels: [READY, "repo:web"] }), fakeIssue(13, { state: "CLOSED" })];

describe("a loop in the second repository", () => {
  it("claims, comments on and closes the ticket in the home repository's issues, and never touches its own", () => {
    const h = host("claims", { [API]: [twelve()], [WEB]: strangers });
    expect(h.take(h.repos.web)).toMatchObject({ ticket: 12, claimed: true });
    expect(h.issue(API, 12).labels).toContain("ralph-wip");
    expect(h.tracker(h.repos.web, "claimed").out.trim()).toBe("12");
    expect(h.tracker(h.repos.web, "ref", "12").out.trim()).toBe(`${API}#12`);
    expect(h.tracker(h.repos.web, "pr-ref", "12").out.trim()).toBe(`Closes ${API}#12`);
    expect(h.tracker(h.repos.api, "pr-ref", "12").out.trim()).toBe("Closes #12");
    expect(h.tracker(h.repos.web, "comment", "12", "--body", "On it.")).toMatchObject({ code: 0 });
    // GitHub did not close it with the merge, as when the merger may not write here: the loop's own last step does.
    const done = h.tracker(h.repos.web, "done", "12");
    expect(done.code, done.err).toBe(0);
    expect(h.issue(API, 12)).toMatchObject({ state: "CLOSED", comments: ["On it."], labels: expect.arrayContaining(["ralph-done"]) });
    expect(h.issue(API, 12).labels).not.toContain("ralph-wip");
    expect(h.issues()[WEB]).toEqual(strangers);
    expect(h.reached()).toEqual([API]);
  });

  it("takes a pull request for the ticket's only when it names the ticket's repository", () => {
    const h = host("closing", { [API]: [twelve()], [WEB]: strangers });
    const offered = (pull: Pull, where = WEB): number | null => {
      h.set({ [where]: [pull] });
      return h.take(h.repos.web, "--dry-run").ticket;
    };
    // Pull request 12, one that closes `web`'s own issue 12, and one that only speaks of it.
    expect(offered({ number: 12, body: "Closes #12\nPart of #12", closes: [`${WEB}#12`] })).toBe(12);
    expect(offered({ number: 12, body: "Unrelated" })).toBe(12);
    expect(offered({ number: 30, body: `Closes ${API}#12`, closes: [`${API}#12`] })).toBeNull();
    expect(offered({ number: 30, body: `Part of ${API}#12` })).toBeNull();
    expect(h.take(h.repos.web, "--dry-run").claimed).toBe(false);
  });

  it("does not claim a ticket that a pull request of another repository carries", () => {
    const h = host("sibling", { [API]: [twelve()], [WEB]: [] }, { [API]: [{ number: 7, headRefName: "ralph/12-search" }] });
    expect(h.take(h.repos.web)).toMatchObject({ claimed: false });
    expect(h.issue(API, 12).labels).not.toContain("ralph-wip");
    // Closed by GitHub's own link, from `api`, where a bare number is the ticket's.
    h.set({ [API]: [{ number: 7, body: "Closes #12", closes: [`${API}#12`] }] });
    expect(h.take(h.repos.web)).toMatchObject({ claimed: false });
    h.set({ [API]: [{ number: 12, body: `Closes ${WEB}#12`, closes: [`${WEB}#12`] }] });
    expect(h.take(h.repos.web)).toMatchObject({ ticket: 12, claimed: true });
  });

  it("reads `#13` in a ticket as the ticket 13, whatever its own issue or pull request 13 is", () => {
    const h = host("blocked", { [API]: [twelve({ body: "## Blocked by\n\n- #13\n" }), fakeIssue(13, { labels: [READY, "repo:api"] })], [WEB]: strangers }, { [WEB]: [{ number: 13 }] });
    expect(h.take(h.repos.web, "--dry-run").ticket).toBeNull();
    expect(h.take(h.repos.api)).toMatchObject({ ticket: 13, claimed: true });
    expect(h.tracker(h.repos.api, "done", "13").code).toBe(0);
    expect(h.take(h.repos.web)).toMatchObject({ ticket: 12, claimed: true });
  });

  it("never claims one with no clear repository", () => {
    const h = host("unclear", { [API]: [twelve({ labels: [READY] }), fakeIssue(13, { labels: [READY, "repo:web", "repo:api"] })], [WEB]: strangers });
    for (const root of [h.repos.api, h.repos.web]) expect(h.take(root)).toMatchObject({ ticket: null, claimed: false });
    expect(h.issues()[API]!.flatMap((issue) => issue.labels).filter((label) => label.endsWith("-wip"))).toEqual([]);
  });

  it("counts for the project's cap a claim and the pull request that closes it as one, by repository", () => {
    const h = host("cap", { [API]: [twelve(), fakeIssue(13, { labels: [READY, "repo:web", "ralph-wip"] })], [WEB]: strangers }, {}, { maxOpenPullRequests: 2 });
    const cap = (): unknown => (h.take(h.repos.web, "--dry-run") as unknown as { cap?: unknown }).cap;
    const loops = "\n\n🤖 ralph loop";
    h.set({ [WEB]: [{ number: 12, body: `Closes #13${loops}`, closes: [`${WEB}#13`] }] });
    expect(cap()).toEqual({ max: 2, open: 2, pulls: 1, claims: 1 });
    h.set({ [WEB]: [{ number: 12, body: `Closes ${API}#13${loops}`, closes: [`${API}#13`] }] });
    expect(h.take(h.repos.web, "--dry-run").ticket).toBe(12);
  });
});

describe("what tells a ticket's number from the checkout's own", () => {
  const home = { issues: API, pulls: WEB };

  it("is the repository written before it, and nothing in the issues' own repository", () => {
    const body = `Part of #3, refs ${API}#4, related to ${WEB}#5.`;
    expect(parseBodyReferences(body)).toEqual([3]);
    expect(parseBodyReferences(body, home)).toEqual([4]);
    expect(parseBodyReferences(body, { issues: API, pulls: API })).toEqual([3, 4]);
  });

  it("is GitHub's link where there is one, or the loop's branch", () => {
    const pulls = [
      { number: 12, headRefName: "ralph/7-x", body: "", closingIssuesReferences: linked([`${WEB}#12`]) },
      { number: 13, headRefName: "someone/7-x", body: "", closingIssuesReferences: linked([`${API}#12`]) },
      // An older gh names no repository: a ticket held for nothing costs a wait.
      { number: 14, headRefName: "x", body: "", closingIssuesReferences: [{ number: 9 }] },
    ];
    expect(linkIssuePullRequests(pulls, home, ["ralph"]).map((pull) => pull.closingIssuesReferences.map((ref) => ref.number))).toEqual([[7], [12], [9]]);
  });

  it("is on every `gh issue` of the ci-doctor in the second repository, and on none at home or in a project of one", () => {
    const { repos } = host("doctor", {});
    const args = ["issue", "view", "12", "--json", "labels"];
    vi.stubEnv("XDG_CONFIG_HOME", repos.env.XDG_CONFIG_HOME!);
    expect(issueArgs(args, repos.web)).toEqual([...args, "--repo", API]);
    expect(issueArgs(["pr", "view", "12"], repos.web)).toEqual(["pr", "view", "12"]);
    expect(ticketHome(repos.web)).toEqual(home);
    expect(issueArgs(args, repos.api)).toEqual(args);
    const exported = (root: string): string | undefined => exportLines(loadProjectConfig(root), root, "acme-api").find((line) => line.startsWith("export RALPH_ISSUE_REPO="));
    expect([exported(repos.web), exported(repos.api)]).toEqual([`export RALPH_ISSUE_REPO='${API}'`, "export RALPH_ISSUE_REPO=''"]);
    // Unread, it is no project of its own: nothing is filed in the wrong place meanwhile.
    writeFileSync(repos.filePath, "{");
    expect(() => issueArgs(args, repos.web)).toThrow(/not valid JSON/);
    rmSync(join(repos.web, ".git", MARKER_NAME));
    expect(issueArgs(args, repos.web)).toEqual(args);
  });
});
