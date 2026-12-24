/**
 * The push fence: a loop in a project with several repositories pushes only to
 * the one its checkout is of (#919).
 *
 * Such a project's repositories sit side by side on the host, their addresses
 * a word apart, and one crew works them all. Three things keep a push where it
 * belongs. None of them exists for a checkout that is a project of its own.
 *
 *  1. `originProblem`: before any claim, `origin`, the repository's own config
 *     and the project file must name the same repository.
 *  2. `fenceEntries`: a session's git, configured through its environment so no
 *     file of the clone changes, rewrites a push to any other address of the
 *     same hosts to one that cannot be reached. `--no-verify` does not skip it.
 *  3. The same environment adds a pre-push hook beside whatever hooks the clone
 *     has. It compares the address git is about to push to, which catches what
 *     a rewrite cannot: a remote with its own `pushurl`. It needs a git that
 *     reads hooks from its config; an older one ignores it, and 1 and 2 stand.
 *
 * It stops mistakes. It is not a boundary: the host's GitHub login can write to
 * every repository, and a session that sets out to get round this can. A token
 * limited to one repository is the only real one.
 *
 *   bun push-fence.ts env                      # NAME=value for a session, NUL after each; nothing when there is no fence
 *   bun push-fence.ts --pre-push <remote> <address>   # what the hook runs
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { membershipOf } from "../projects/project-file";
import { CONFIG_RELATIVE_PATH, harnessPath, projectRoot } from "./paths";

type Env = Record<string, string | undefined>;

/** Where a refused push is sent: no such protocol, so git gives up before any network. Its text is what the session reads. */
const REFUSED = "ralph-push-refused://not-this-loops-repository/";
const HOOK = "hook.ralph-push-fence";
/** The repository a fenced session may push to; the hook's only input. */
export const FENCE_REPO = "RALPH_PUSH_FENCE_REPO";
/** How many `GIT_CONFIG_*` entries were there before the fence's. */
const FENCE_FROM = "RALPH_PUSH_FENCE_FROM";

const GITHUB = [
  "https://github.com/",
  "http://github.com/",
  "https://www.github.com/",
  "git://github.com/",
  "git@github.com:",
  "github.com:",
  "ssh://git@github.com/",
  "ssh://github.com/",
  "ssh://git@ssh.github.com:443/",
  "git+ssh://git@github.com/",
];

const ADDRESS = /^(.*[:/])([^/:]+\/[^/]+?)(\.git)?\/*$/;

/** The `owner/name` an address ends in, or null when it does not end in one. */
export const slugOf = (address: string): string | null => ADDRESS.exec(address.trim())?.[2] ?? null;
const same = (a: string | null, b: string): boolean => a !== null && a.toLowerCase() === b.toLowerCase();

function git(root: string, args: string[], env: Env): string | null {
  const ran = spawnSync("git", args, { cwd: root, encoding: "utf8", env: env as NodeJS.ProcessEnv, timeout: 10_000 });
  return ran.status === 0 ? ran.stdout.trim() : null;
}
const addresses = (root: string, env: Env, ...flags: string[]): string[] =>
  (git(root, ["remote", "get-url", "--all", ...flags, "origin"], env) ?? "").split("\n").filter((line) => line !== "");

/**
 * Why the checkout at `root` could push, or be building, somewhere else than
 * the project file says, or null. Asked before any claim. A project that cannot
 * be read is `projectProblem`'s to report. Never throws.
 */
export function originProblem(root: string, env: Env = process.env): string | null {
  const membership = membershipOf(root, env);
  if (membership.kind !== "member") return null;
  return addressProblem(root, membership.repo, env);
}

/** The `owner/name` the checkout at `root` fetches from, or null when its `origin` does not say. */
export const originSlug = (root: string, env: Env = process.env): string | null => {
  const [address] = addresses(root, withoutPushFence(env));
  return address === undefined ? null : slugOf(address);
};

/** `originProblem` for a checkout that is, or is about to be (#923), the repository `repo` of a project. */
export function addressProblem(root: string, { slug, key }: { slug: string; key: string }, env: Env = process.env): string | null {
  const file = `the project file says repository '${key}' is ${slug}`;
  const own = configuredRepo(root);
  if (own !== null && !same(own, slug)) return `${file}, but its .ralph/config.json says ${own}: correct the one that is wrong`;
  const plain = withoutPushFence(env);
  const fetched = addresses(root, plain);
  if (fetched.length === 0) return `${file}, but this checkout has no readable remote 'origin': add it`;
  const wrongFetch = fetched.find((address) => !same(slugOf(address), slug));
  if (wrongFetch !== undefined) return `${file}, but origin is ${shown(wrongFetch)}: correct it with git remote set-url origin`;
  const wrongPush = addresses(root, plain, "--push").find((address) => !same(slugOf(address), slug));
  if (wrongPush !== undefined) return `${file}, but origin pushes to ${shown(wrongPush)}: correct it with git remote set-url --push origin`;
  return null;
}

/** An address for a log line: what it names, never a token written into it. */
const shown = (address: string): string => slugOf(address) ?? address.replace(/\/\/[^/@]*@/, "//");

/**
 * The git config that lets pushes reach `origin` and no other repository of its
 * host or of GitHub.
 *
 * Git rewrites by the longest prefix that matches, so every spelling of the
 * loop's repository is rewritten to `origin`'s own push address, `.git`
 * included. That suffix is what keeps `web` from letting `web-admin` through:
 * it becomes `web.git-admin`, which is nothing. The siblings are named in full
 * as well, so a host-wide rewrite in the user's own git config, which would tie
 * with the refusal of a whole host, still loses to a longer prefix.
 */
export function fenceEntries(slug: string, push: string, siblings: readonly string[] = []): [key: string, value: string][] {
  const home = ADDRESS.exec(push)?.[1];
  const hosts = [...new Set([...GITHUB, ...(home === undefined ? [] : [home])])];
  const target = `${push.replace(/\/+$/, "").replace(/\.git$/, "")}.git`;
  const spelled = [...new Set([slug, slugOf(push) ?? slug])];
  const others = siblings.filter((sibling) => !same(sibling, slug));
  return [
    ...hosts.flatMap((host): [string, string][] => [
      [`url.${REFUSED}.pushInsteadOf`, host],
      ...others.map((sibling): [string, string] => [`url.${REFUSED}${sibling}.pushInsteadOf`, `${host}${sibling}`]),
      ...spelled.flatMap((name): [string, string][] => [
        [`url.${target}.pushInsteadOf`, `${host}${name}`],
        [`url.${target}.pushInsteadOf`, `${host}${name}.git`],
      ]),
    ]),
    [`${HOOK}.event`, "pre-push"],
    [`${HOOK}.command`, `${shellQuote(process.execPath)} ${shellQuote(harnessPath("loop", "push-fence.ts"))} --pre-push`],
  ];
}

const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

/** What a session in the checkout at `root` gets in its environment, or null when it is a project of its own. */
export function fenceEnv(root: string, env: Env = process.env): Record<string, string> | null {
  const membership = membershipOf(root, env);
  if (membership.kind === "none") return null;
  const plain = withoutPushFence(env);
  // The project file can break while a ticket is being built. The repository's
  // own config still says which one it is, so the fence stands without it.
  const slug = membership.kind === "member" ? membership.repo.slug : (configuredRepo(root) ?? "nothing/known");
  const siblings = membership.kind === "member" ? membership.project.repos.map((repo) => repo.slug) : [];
  const push = addresses(root, plain, "--push").find((address) => same(slugOf(address), slug)) ?? `https://github.com/${slug}.git`;
  const from = Number(plain.GIT_CONFIG_COUNT) || 0;
  const entries = fenceEntries(slug, push, siblings);
  return {
    [FENCE_REPO]: slug,
    [FENCE_FROM]: String(from),
    // gh would otherwise take a remote named `upstream` before `origin`.
    GH_REPO: slug,
    GIT_CONFIG_COUNT: String(from + entries.length),
    ...Object.fromEntries(entries.flatMap(([key, value], at) => [[`GIT_CONFIG_KEY_${from + at}`, key], [`GIT_CONFIG_VALUE_${from + at}`, value]])),
  };
}

/**
 * The `repo` of the checkout's own config, or null when it names none or cannot
 * be read, which everything that needs the config reports. Read plainly, since
 * the config's own reader refuses while the project file is broken.
 */
function configuredRepo(root: string): string | null {
  try {
    const { repo } = JSON.parse(readFileSync(join(root, CONFIG_RELATIVE_PATH), "utf8")) as { repo?: unknown };
    return typeof repo === "string" ? repo : null;
  } catch {
    return null;
  }
}

/**
 * `env` as it was before the fence, for the harness's own pushes to its own
 * repository (the journal, the learnings), which a session starts and which are
 * not a push of the project's.
 */
export function withoutPushFence(env: Env): Env {
  const from = env[FENCE_FROM];
  if (from === undefined) return env;
  const plain: Env = { ...env };
  for (let at = Number(from) || 0; at < (Number(env.GIT_CONFIG_COUNT) || 0); at += 1) {
    delete plain[`GIT_CONFIG_KEY_${at}`];
    delete plain[`GIT_CONFIG_VALUE_${at}`];
  }
  if (Number(from) > 0) plain.GIT_CONFIG_COUNT = from;
  else delete plain.GIT_CONFIG_COUNT;
  delete plain[FENCE_REPO];
  delete plain[FENCE_FROM];
  delete plain.GH_REPO;
  return plain;
}

/** Why a push to `address` is refused, or null. */
export function pushRefusal(address: string, repo: string | undefined): string | null {
  if (repo === undefined || repo === "") return null;
  if (same(slugOf(address), repo)) return null;
  return `this loop may push only to ${repo}, and this push goes to ${shown(address)}`;
}

function main(argv: string[]): number {
  if (argv[0] === "--pre-push") {
    const why = pushRefusal(argv[2] ?? "", process.env[FENCE_REPO]);
    if (why === null) return 0;
    console.error(`push-fence: ${why}`);
    return 1;
  }
  if (argv[0] === "env") {
    const env = fenceEnv(projectRoot());
    if (env !== null) process.stdout.write(Object.entries(env).map(([name, value]) => `${name}=${value}\0`).join(""));
    return 0;
  }
  console.error("usage: push-fence.ts env | --pre-push <remote> <address>");
  return 2;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
