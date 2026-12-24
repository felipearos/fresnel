// @vitest-environment node
/** A ticket's repository over real clones: what each checkout reads of its project, and what its claims see (#918). */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { claimByNumber, readLiveIssue, useFrontierTracker, type OpenPullRequestHead } from "../frontier/next-tasks";
import { repoScopeOf } from "../frontier/repo-route";
import { stripGitLocationEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import { twoRepos, type TwoRepos } from "../test-support/two-repos";
import { createFakeTracker } from "../tracker/fake";
import { MARKER_NAME, ProjectUnreadableError } from "./project-file";

subprocessSuite("runs git in two clones");
stripGitLocationEnv();

const parent = realpathSync(mkdtempSync(join(tmpdir(), "ralph-ticket-repo-")));
let repos: TwoRepos;
beforeAll(() => {
  repos = twoRepos(join(parent, "two"));
  repos.git(repos.web, "worktree", "add", "-q", "--detach", join(parent, "web-rafa"));
});
afterAll(() => rmSync(parent, { recursive: true, force: true }));
afterEach(() => {
  vi.unstubAllEnvs();
  useFrontierTracker(null);
});

describe("the repositories a checkout sees", () => {
  it("are the project's, with its own first asked of the marker in its clone, a loop's worktree included", () => {
    const listed = [
      { key: "api", slug: "example-org/acme-api", label: "repo:api", ready: true },
      { key: "web", slug: "example-org/acme-web", label: "repo:web", ready: true },
    ];
    expect(repoScopeOf(repos.api, repos.env)).toEqual({ own: "api", home: "api", repos: listed });
    expect(repoScopeOf(join(parent, "web-rafa"), repos.env)).toEqual({ own: "web", home: "api", repos: listed });
  });

  it("are none in a project of one repository, with a project file or without", () => {
    const single = twoRepos(join(parent, "single"));
    writeFileSync(single.filePath, JSON.stringify({ ...single.file, repos: single.file.repos.slice(0, 1) }));
    expect(repoScopeOf(single.api, single.env)).toBeNull();
    rmSync(join(single.api, ".git", MARKER_NAME));
    expect(repoScopeOf(single.api, single.env)).toBeNull();
  });

  it("say when a clone is missing or belongs elsewhere, and are never guessed when the project cannot be read", () => {
    const broken = twoRepos(join(parent, "broken"));
    const ready = () => repoScopeOf(broken.api, broken.env)?.repos.map((repo) => repo.ready);
    rmSync(join(broken.web, ".git", MARKER_NAME));
    expect(ready()).toEqual([true, false]);
    rmSync(broken.web, { recursive: true });
    expect(ready()).toEqual([true, false]);
    writeFileSync(broken.filePath, "{");
    expect(() => repoScopeOf(broken.api, broken.env)).toThrow(ProjectUnreadableError);
  });
});

describe("a claim's last look at the ticket", () => {
  /** This process as a loop in `root`, over one Linear backlog; `heads` are the open pull requests by repository, "" being its own. */
  const at = (root: string, labels: string[], heads: Record<string, OpenPullRequestHead[]> = {}) => {
    vi.stubEnv("RALPH_PROJECT", root);
    vi.stubEnv("XDG_CONFIG_HOME", repos.env.XDG_CONFIG_HOME!);
    const tracker = createFakeTracker({ kind: "linear", key: "ACM", issues: [{ number: 5, labels }] });
    const asked: string[] = [];
    useFrontierTracker(tracker, async (repo = "") => {
      asked.push(repo);
      return heads[repo] ?? [];
    });
    const claim = () =>
      claimByNumber(5, "ralph-wip", {
        readLive: readLiveIssue,
        claim: async (n: number, label: string) => void (await tracker.claim(n, label)),
        isOpenPr: async () => true,
      });
    return { tracker, asked, claim };
  };

  it("lets only the repository its label names take it", async () => {
    const api = at(repos.api, ["ready-for-agent", "repo:web"]);
    expect(await api.claim()).toMatchObject({ claimed: false, refusal: "built in repository web" });
    expect(api.tracker.writes).toEqual([]);
    expect((await at(repos.web, ["ready-for-agent", "repo:web"]).claim()).claimed).toBe(true);
  });

  it("sees a pull request for it in the other repository, though the label moved here", async () => {
    const { tracker, claim, asked } = at(repos.api, ["ready-for-agent", "repo:api"], {
      "example-org/acme-web": [{ number: 12, headRefName: "ralph/5-search", body: "" }],
    });
    expect(await claim()).toMatchObject({ claimed: false, refusal: "open PR example-org/acme-web#12" });
    expect(tracker.writes).toEqual([]);
    expect(asked.sort()).toEqual(["", "example-org/acme-web"]);
  });
});
