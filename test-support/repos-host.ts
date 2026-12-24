/**
 * A machine whose operator is about to put two repositories in one project
 * (#926): `acme-api`, set up, and `acme-web`, which has no Ralph config yet.
 * Each is a clone of a bare repository that answers to its GitHub address, so
 * a push, a fetch and a merge are real. `gh` is the one stand-in: it knows
 * those two repositories and keeps the pull requests it was asked to open.
 *
 * Tickets are in a local tracker file. All of it is under `parent`, the home
 * and the config home included.
 *
 * It SPAWNS `git`: the calling test file must call `subprocessSuite(...)`.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { FIXTURE_GIT_IDENTITY, fixtureGitEnv } from "./test-git-env";

const HARNESS = join(__dirname, "..");

export interface ReposHost {
  home: string;
  api: string;
  web: string;
  /** The project file's place, whether or not there is one. */
  projectFile: string;
  registryFile: string;
  /** What every process of this machine runs with; `gh` is the stand-in. */
  env: NodeJS.ProcessEnv;
  git: (cwd: string, ...args: string[]) => string;
  labels: () => Record<number, string[]>;
  /** Every label made in a repository, as `gh` was asked for it. */
  labelsMade: () => string[];
  /** The config on the setup branch of `web`, or null before it is pushed. */
  setupConfig: () => Record<string, unknown> | null;
  /** Merge `web`'s setup pull request, as GitHub would: its checkout stays behind. */
  mergeSetup: () => void;
  /** A supervisor in `web`, or in the checkout given, as far as the process table tells. */
  runLoopInWeb: (at?: string) => ChildProcess;
}

export function reposHost(parent: string): ReposHost {
  const [home, bin, remotes, config] = ["home", "bin", "github", "config"].map((name) => join(parent, name)) as [string, string, string, string];
  for (const dir of [home, bin, join(remotes, "example-org"), join(config, "ralph")]) mkdirSync(dir, { recursive: true });
  const gitConfig = join(parent, "gitconfig");
  // GitHub's addresses reach the bare repositories here, and nothing reaches GitHub.
  writeFileSync(gitConfig, `[url "${remotes}/"]\n\tinsteadOf = https://github.com/\n[init]\n\tdefaultBranch = main\n`);
  const env = fixtureGitEnv({
    ...FIXTURE_GIT_IDENTITY,
    HOME: home,
    XDG_CONFIG_HOME: config,
    XDG_CACHE_HOME: join(parent, "cache"),
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    PATH: `${bin}:${process.env.PATH ?? ""}`,
  });
  const git = (cwd: string, ...args: string[]): string => {
    const ran = spawnSync("git", args, { cwd, encoding: "utf8", env });
    if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
    return ran.stdout.trim();
  };

  const tickets = join(parent, "tickets.json");
  const ticket = (number: number, title: string) => ({
    number, title, body: "", state: "open", status: "Todo", labels: ["ready-for-agent"], assignees: [], author: null, parent: null, blockers: [], subIssues: [], comments: [], linkedPullRequests: [], pullRequests: [],
  });
  writeFileSync(tickets, JSON.stringify({ version: 1, key: "ACM", labels: [], issues: [ticket(1, "Answer the health check"), ticket(2, "Show the answer on the page")] }));

  const clone = (name: string, configured: boolean): string => {
    const bare = join(remotes, "example-org", `${name}.git`);
    git(parent, "init", "-q", "--bare", bare);
    const root = join(home, name);
    git(home, "clone", "-q", `https://github.com/example-org/${name}.git`, name);
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
    // What the operations manual has every project ignore: an agent's worktree is clean with them in it.
    writeFileSync(join(root, ".gitignore"), ".ralph/logs/\n.ralph/loop-name\n");
    if (configured) {
      cpSync(join(HARNESS, "fixtures", "loggd", ".ralph"), join(root, ".ralph"), { recursive: true });
      const path = join(root, ".ralph", "config.json");
      const { ciDoctor: _ci, prMedic: _medic, sentinel: _sentinel, verifier: _verifier, reviewer: _reviewer, clerk: _clerk, ...rest } = JSON.parse(readFileSync(path, "utf8"));
      writeFileSync(path, JSON.stringify({ ...rest, repo: `example-org/${name}`, loops: ["ralph", "rafa"], tracker: { kind: "local", key: "ACM", file: tickets } }, null, 2));
    }
    git(root, "add", "-A", "-f");
    git(root, "commit", "-q", "-m", "first");
    git(root, "push", "-q", "origin", "HEAD:main");
    git(root, "remote", "set-head", "origin", "main");
    return root;
  };
  const [api, web] = [clone("acme-api", true), clone("acme-web", false)];
  writeFileSync(join(config, "ralph", "projects.json"), "[]");

  const pulls = join(parent, "pulls");
  mkdirSync(pulls);
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env bash
# The repository a call is about is its checkout's, as it is for the real one.
name=$(basename "$(git remote get-url origin 2>/dev/null)" .git)
pulls=${JSON.stringify(pulls)}/$name.json
case "$1 $2" in
  "repo view") echo "{\\"nameWithOwner\\":\\"example-org/$name\\"}" ;;
  "repo clone") exec git clone -q "https://github.com/$3.git" "$4" ;;
  "repo list") echo '[{"nameWithOwner":"example-org/acme-api"},{"nameWithOwner":"example-org/acme-web"}]' ;;
  "api user") echo octo ;;
  "pr list") if [ -e "$pulls" ]; then cat "$pulls"; else echo '[]'; fi ;;
  "label list") echo '[]' ;;
  "label create") echo "$*" >>${JSON.stringify(join(parent, "labels-made"))} ;;
  "pr view") echo '{"statusCheckRollup":[]}' ;;
  "pr create")
    echo "[{\\"number\\":7,\\"url\\":\\"https://github.com/example-org/$name/pull/7\\",\\"headRefName\\":\\"ralph-setup\\",\\"baseRefName\\":\\"main\\",\\"state\\":\\"OPEN\\"}]" >"$pulls"
    echo "https://github.com/example-org/$name/pull/7" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  // Waits on a pipe nobody writes to, so it ends when it is killed or this process does.
  const supervisor = join(parent, "ralph.sh");
  writeFileSync(supervisor, "read -r _\n");

  const bareWeb = join(remotes, "example-org", "acme-web.git");
  return {
    home,
    api,
    web,
    projectFile: join(config, "ralph", "projects", "acme-api.json"),
    registryFile: join(config, "ralph", "projects.json"),
    env,
    git,
    labels: () =>
      Object.fromEntries((JSON.parse(readFileSync(tickets, "utf8")) as { issues: { number: number; labels: string[] }[] }).issues.map(({ number, labels }) => [number, labels])),
    labelsMade: () => (existsSync(join(parent, "labels-made")) ? readFileSync(join(parent, "labels-made"), "utf8").trim().split("\n") : []),
    setupConfig: () => {
      const shown = spawnSync("git", ["show", "ralph-setup:.ralph/config.json"], { cwd: bareWeb, encoding: "utf8", env });
      return shown.status === 0 ? (JSON.parse(shown.stdout) as Record<string, unknown>) : null;
    },
    mergeSetup: () => {
      git(bareWeb, "update-ref", "refs/heads/main", "refs/heads/ralph-setup");
      if (existsSync(join(pulls, "acme-web.json"))) writeFileSync(join(pulls, "acme-web.json"), "[]");
    },
    runLoopInWeb: (at = web) => spawn("bash", [supervisor, "10"], { cwd: at, env, stdio: ["pipe", "ignore", "ignore"] }),
  };
}
