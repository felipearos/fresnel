/**
 * A project with two repositories on disk (#914): `api`, its home, and `web`,
 * each a real git clone with a `.ralph/config.json`, plus the project file and
 * the two markers that make them one. Everything is under `parent`, the config
 * home included, so a suite never meets the host's own project files.
 *
 * It SPAWNS `git`: the calling test file must call `subprocessSuite(...)`.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { MARKER_NAME, type ProjectFile } from "../projects/project-file";
import { FIXTURE_GIT_IDENTITY, fixtureGitEnv } from "./test-git-env";

const HARNESS = join(__dirname, "..");

export interface TwoRepos {
  /** The home repository's main checkout. */
  api: string;
  /** The other repository's. */
  web: string;
  file: ProjectFile;
  /** Where the project file is. */
  filePath: string;
  /** `process.env` over fixtures: no outer git location, and `XDG_CONFIG_HOME` under `parent`. */
  env: NodeJS.ProcessEnv;
  git: (cwd: string, ...args: string[]) => string;
}

export function twoRepos(parent: string, project: Partial<ProjectFile> = {}): TwoRepos {
  const env = fixtureGitEnv({ ...FIXTURE_GIT_IDENTITY, XDG_CONFIG_HOME: join(parent, "config") });
  const git = (cwd: string, ...args: string[]): string => {
    const out = spawnSync("git", args, { cwd, encoding: "utf8", env });
    if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr}`);
    return out.stdout.trim();
  };
  const clone = (name: string): string => {
    const root = join(parent, name);
    mkdirSync(root, { recursive: true });
    git(root, "init", "-q", "-b", "main");
    cpSync(join(HARNESS, "fixtures", "loggd", ".ralph"), join(root, ".ralph"), { recursive: true });
    // As a real checkout: its config and its `origin` name the repository the project file does (#919).
    const config = join(root, ".ralph", "config.json");
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), repo: `example-org/${name}` }, null, 2));
    git(root, "remote", "add", "origin", `https://github.com/example-org/${name}.git`);
    git(root, "commit", "-q", "--allow-empty", "-m", "first");
    return root;
  };
  const [api, web] = [clone("acme-api"), clone("acme-web")];
  const file: ProjectFile = {
    version: 1,
    id: "acme-api",
    name: "Acme",
    home: "api",
    repos: [
      { key: "api", path: api, slug: "example-org/acme-api", label: "repo:api" },
      { key: "web", path: web, slug: "example-org/acme-web", label: "repo:web" },
    ],
    tracker: { kind: "github", repo: "example-org/acme-api" },
    loops: ["ralph", "rafa"],
    ...project,
  };
  const dir = join(parent, "config", "ralph", "projects");
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, `${file.id}.json`);
  writeFileSync(filePath, JSON.stringify(file, null, 2));
  for (const repo of file.repos) {
    writeFileSync(join(repo.path, ".git", MARKER_NAME), JSON.stringify({ version: 1, project: file.id, repo: repo.key, homeGitDir: join(api, ".git") }));
  }
  return { api, web, file, filePath, env, git };
}
