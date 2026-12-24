// @vitest-environment node
/** The projects CLI and git's own idea of the common directory, on real clones. */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

import { fixtureGitEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import { gitCommonDir } from "./project-file";

subprocessSuite("runs projects/projects.ts through bun, on git clones");

const HOME = join(__dirname, "..");
const parent = realpathSync(mkdtempSync(join(tmpdir(), "ralph-projects-cli-")));
afterAll(() => rmSync(parent, { recursive: true, force: true }));
const env = fixtureGitEnv({ XDG_CONFIG_HOME: join(parent, "config") });

const git = (cwd: string, ...args: string[]): string => {
  const out = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env });
  if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr}`);
  return out.stdout.trim();
};
const show = (cwd: string, ...args: string[]) => spawnSync("bun", [join(HOME, "projects/projects.ts"), ...args], { cwd, encoding: "utf8", env });

function clone(name: string): string {
  const root = join(parent, name);
  git(parent, "init", "-q", "-b", "main", root);
  cpSync(join(HOME, "fixtures", "loggd", ".ralph"), join(root, ".ralph"), { recursive: true });
  git(root, "commit", "-q", "--allow-empty", "-m", "first");
  return root;
}

it("shows the project of a checkout, from a linked worktree too, and why it cannot", () => {
  const [api, web] = [clone("acme-api"), clone("acme-web")];
  const loop = join(parent, "rafa-loop");
  git(web, "worktree", "add", "-q", "--detach", loop);
  expect(gitCommonDir(loop)).toBe(git(loop, "rev-parse", "--path-format=absolute", "--git-common-dir"));

  const alone = show(loop, "show");
  expect(alone.status, alone.stderr).toBe(0);
  expect(JSON.parse(alone.stdout)).toEqual({ id: "acme-web", name: null, repo: null, home: null, repos: [], maxOpenPullRequests: null });

  const file = join(parent, "config", "ralph", "projects", "acme-api.json");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({
    version: 1, id: "acme-api", name: "Acme", home: "api", tracker: { kind: "github", repo: "example-org/acme-api" }, loops: ["ralph"],
    repos: [{ key: "api", path: api, slug: "example-org/acme-api" }, { key: "web", path: web, slug: "example-org/acme-web" }],
  }));
  writeFileSync(join(web, ".git", "ralph-project.json"), JSON.stringify({ version: 1, project: "acme-api", repo: "web", homeGitDir: join(api, ".git") }));
  const member = show(loop, "show");
  expect(member.status, member.stderr).toBe(0);
  expect(JSON.parse(member.stdout)).toMatchObject({ id: "acme-api", name: "Acme", repo: "web", home: "api", repos: [{ key: "api" }, { label: "repo:web" }] });

  // What `start.sh` puts in the name of a supervisor's unit (#920): nothing at home.
  const key = (cwd: string) => { const { status, stdout } = show(cwd, "sibling-key"); return [status, stdout]; };
  expect(key(loop)).toEqual([0, "web\n"]);
  expect(key(api)).toEqual([0, ""]);
  expect(key(clone("acme-solo"))).toEqual([0, ""]);

  rmSync(file);
  expect(key(loop)).toEqual([1, ""]);
  const broken = show(loop, "show");
  expect(broken.status).toBe(1);
  expect(broken.stderr).toContain("belongs to project 'acme-api'");
  expect(show(loop, "list").status).toBe(2);
});
