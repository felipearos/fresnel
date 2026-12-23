// @vitest-environment node
/** That a loop's session can push to its own repository and to no other of the project, over real git (#919). */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripGitLocationEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import { twoRepos, type TwoRepos } from "../test-support/two-repos";
import { runGate, type GateWorld } from "./gate-runner";
import { fenceEntries, fenceEnv, originProblem, pushRefusal, slugOf, withoutPushFence } from "./push-fence";

subprocessSuite("pushes between scratch repositories, with a bun pre-push hook");
stripGitLocationEnv();

const HOME = join(__dirname, "..");
const BUN = process.env.RALPH_TEST_BUN ?? "bun";
const parent = realpathSync(mkdtempSync(join(tmpdir(), "ralph-push-fence-")));
/** The bare repositories, where GitHub would have them: `<hub>/<owner>/<name>.git`. */
const hub = join(parent, "hub");
const at = (slug: string): string => `file://${hub}/${slug}.git`;
const [API, WEB, ADMIN, PAGES] = ["acme-api", "acme-web", "acme-web-admin", "acme-web.github.io"].map((name) => `example-org/${name}`) as [string, string, string, string];

/** What `ralph.sh` starts a session in `root` with, asked the way it asks: the hook then runs under bun, as it will. */
function session(root: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cli = spawnSync(BUN, [join(HOME, "loop", "push-fence.ts"), "env"], { cwd: root, env, encoding: "utf8" });
  if (cli.status !== 0 || cli.stdout === "") throw new Error(`no fence: ${cli.stderr}`);
  const pairs = cli.stdout.split("\0").slice(0, -1);
  return { ...env, ...Object.fromEntries(pairs.map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)])) };
}

let repos: TwoRepos;
let fenced: NodeJS.ProcessEnv;

beforeAll(() => {
  repos = twoRepos(join(parent, "work"));
  for (const slug of [API, WEB, ADMIN, PAGES]) {
    mkdirSync(join(hub, "example-org"), { recursive: true });
    repos.git(parent, "init", "-q", "--bare", "-b", "main", join(hub, `${slug}.git`));
  }
  for (const [root, slug] of [[repos.api, API], [repos.web, WEB]] as const) {
    repos.git(root, "remote", "set-url", "origin", at(slug));
  }
  repos.git(repos.web, "remote", "add", "api", at(API));
  fenced = session(repos.web, repos.env);
});
afterAll(() => rmSync(parent, { recursive: true, force: true }));

let pushed = 0;
/** Push from the web checkout, and say whether the branch arrived where it was aimed. */
function push(to: string, slug: string, { env = fenced, flags = [] as string[], cwd = repos.web } = {}) {
  const branch = `try-${(pushed += 1)}`;
  const ran = spawnSync("git", ["push", ...flags, to, `HEAD:refs/heads/${branch}`], { cwd, env, encoding: "utf8" });
  const arrived = spawnSync("git", ["rev-parse", "--verify", "-q", `refs/heads/${branch}`], { cwd: join(hub, `${slug}.git`), env: repos.env }).status === 0;
  return { ok: ran.status === 0, arrived, stderr: ran.stderr };
}
const REFUSED = { ok: false, arrived: false };
const configHooks = (): boolean =>
  spawnSync("git", ["hook", "list", "pre-push"], { cwd: repos.web, env: fenced, encoding: "utf8" }).stdout.includes("ralph-push-fence");

describe("a session's pushes", () => {
  it("reach the loop's own repository, by remote and by address, with or without .git", () => {
    expect(push("origin", WEB)).toMatchObject({ ok: true, arrived: true });
    expect(push(at(WEB), WEB)).toMatchObject({ ok: true, arrived: true });
    expect(push(at(WEB).replace(/\.git$/, ""), WEB)).toMatchObject({ ok: true, arrived: true });
  });

  it.each([[[]], [["--no-verify"]]])("reach no other one, with flags %j", (flags) => {
    expect(push("api", API, { flags })).toMatchObject(REFUSED);
    expect(push(at(API), API, { flags })).toMatchObject(REFUSED);
    // Its name starts with this one's.
    expect(push(at(ADMIN), ADMIN, { flags })).toMatchObject(REFUSED);
    // The one kind of name a rewrite alone lets by, when the project does not list it: the exact check has it.
    if (!flags.includes("--no-verify") && configHooks()) {
      const pages = push(at(PAGES), PAGES, { flags });
      expect(pages).toMatchObject(REFUSED);
      expect(pages.stderr).toContain(`this loop may push only to ${WEB}`);
    }
  });

  it("do reach a sibling without the fence, so it is the fence that refuses", () => {
    expect(push("api", API, { env: repos.env })).toMatchObject({ ok: true, arrived: true });
  });

  it("are checked by exact address for a remote with a push address of its own, beside the clone's hooks", ({ skip }) => {
    if (!configHooks()) skip("this git reads no hooks from its config");
    const [ran, hooks] = [join(parent, "hook-ran"), join(repos.web, ".hooks")];
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "pre-push"), `#!/bin/sh\necho "$2" >> '${ran}'\n`);
    chmodSync(join(hooks, "pre-push"), 0o755);
    repos.git(repos.web, "config", "core.hooksPath", ".hooks");
    repos.git(repos.web, "remote", "add", "sly", at(WEB));
    repos.git(repos.web, "remote", "set-url", "--push", "sly", at(API));
    try {
      const refused = push("sly", API);
      expect(refused).toMatchObject(REFUSED);
      expect(refused.stderr).toContain(`this loop may push only to ${WEB}, and this push goes to ${API}`);
      expect(push("origin", WEB)).toMatchObject({ ok: true, arrived: true });
      expect(readFileSync(ran, "utf8")).toContain(at(WEB));
      // What the docs say plainly: this one check is a hook, and --no-verify skips hooks.
      expect(push("sly", API, { flags: ["--no-verify"] })).toMatchObject({ ok: true, arrived: true });
    } finally {
      repos.git(repos.web, "config", "--unset", "core.hooksPath");
      repos.git(repos.web, "remote", "remove", "sly");
    }
  });

  it("stay fenced when the project file breaks under a running session", () => {
    const broken = twoRepos(join(parent, "broken"));
    broken.git(broken.web, "remote", "set-url", "origin", at(WEB));
    writeFileSync(broken.filePath, "{");
    const env = session(broken.web, broken.env);
    expect(push("origin", WEB, { env, cwd: broken.web })).toMatchObject({ ok: true, arrived: true });
    expect(push(at(API), API, { env, cwd: broken.web })).toMatchObject(REFUSED);
  });

  it("keep a git config the host already hands its children, and give it back without the fence", () => {
    const host = { ...repos.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Ada" };
    const env = session(repos.web, host);
    // Asked without `repos.git`: a host with no name of its own, as CI is, exits 1.
    const name = (of: NodeJS.ProcessEnv): string => spawnSync("git", ["config", "user.name"], { cwd: repos.web, env: of, encoding: "utf8" }).stdout.trim();
    expect(name(repos.env)).not.toBe("Ada");
    expect(name(env)).toBe("Ada");
    expect(push(at(API), API, { env })).toMatchObject(REFUSED);
    // The journal's push, to the harness's own repository, is made with this.
    expect(withoutPushFence(env)).toEqual(host);
    expect(push(at(API), API, { env: withoutPushFence(env) as NodeJS.ProcessEnv })).toMatchObject({ ok: true, arrived: true });
  });
});

describe("GitHub's addresses", () => {
  /** What git would push to, asked of git itself: nothing here touches the network. */
  const target = (address: string, entries: [string, string][], own: [string, string][] = []): string => {
    const all = [...own, ...entries];
    const env = {
      ...repos.env,
      GIT_CONFIG_COUNT: String(all.length),
      ...Object.fromEntries(all.flatMap(([key, value], n) => [[`GIT_CONFIG_KEY_${n}`, key], [`GIT_CONFIG_VALUE_${n}`, value]])),
    };
    const scratch = join(parent, "addresses");
    if (!existsSync(scratch)) repos.git(parent, "init", "-q", scratch);
    spawnSync("git", ["config", "remote.probe.url", address], { cwd: scratch, env: repos.env });
    return spawnSync("git", ["remote", "get-url", "--push", "probe"], { cwd: scratch, env, encoding: "utf8" }).stdout.trim();
  };
  const forms = (slug: string) => [
    `https://github.com/${slug}`, `https://github.com/${slug}.git`, `git@github.com:${slug}.git`, `github.com:${slug}.git`,
    `ssh://git@github.com/${slug}.git`, `ssh://git@ssh.github.com:443/${slug}.git`,
  ];

  it.each(["https://github.com/example-org/acme-web", "git@github.com:example-org/acme-web.git", "git@github-work:example-org/acme-web.git"])(
    "all lead to origin's own push address, or nowhere, with origin %s",
    (origin) => {
      const entries = fenceEntries(WEB, origin, [API, WEB, PAGES]);
      const own = `${origin.replace(/\.git$/, "")}.git`;
      for (const address of forms(WEB)) expect(target(address, entries), address).toBe(own);
      for (const slug of [API, ADMIN, PAGES, "someone/else"]) {
        for (const address of [...forms(slug), origin.replace(WEB, slug)]) {
          const reached = target(address, entries);
          expect(reached.startsWith("ralph-push-refused://") || reached.startsWith(`${own}-admin`), `${address} -> ${reached}`).toBe(true);
        }
      }
    },
  );

  it("lead nowhere for a sibling even when the user's own git config rewrites the whole host", () => {
    const entries = fenceEntries(WEB, "git@github.com:example-org/acme-web.git", [API, WEB]);
    const mine: [string, string][] = [["url.git@github.com:.pushInsteadOf", "https://github.com/"]];
    expect(target(`https://github.com/${API}.git`, entries, mine)).toContain("ralph-push-refused://");
    expect(target(`https://github.com/${WEB}.git`, entries, mine)).toBe("git@github.com:example-org/acme-web.git");
  });

  it("are read for the repository they name", () => {
    for (const address of forms(WEB)) expect(slugOf(address)).toBe(WEB);
    expect(slugOf("https://x-access-token:secret@github.com/example-org/acme-web.git/")).toBe(WEB);
    expect(pushRefusal("git@github.com:Example-Org/Acme-Web.git", WEB)).toBeNull();
    expect(pushRefusal("https://user:secret@github.com/example-org/acme-api", WEB)).toBe(`this loop may push only to ${WEB}, and this push goes to ${API}`);
    expect(pushRefusal("https://user:secret@nowhere", WEB)).not.toContain("secret");
  });
});

describe("a checkout whose origin is not its repository", () => {
  it("is right when the three agree", () => {
    expect(originProblem(repos.api, repos.env)).toBeNull();
    expect(originProblem(repos.web, fenced)).toBeNull();
  });

  it("says which of them is wrong, and is right again once mended", () => {
    const made = twoRepos(join(parent, "wrong"));
    const said = () => originProblem(made.web, made.env);
    const config = join(made.web, ".ralph", "config.json");
    const repo = (name: string) => writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), repo: name }));
    expect(said()).toBeNull();
    repo(API);
    expect(said()).toMatch(/config\.json says .*: correct the one that is wrong/);
    repo(WEB);
    made.git(made.web, "remote", "remove", "origin");
    expect(said()).toContain("no readable remote 'origin'");
    made.git(made.web, "remote", "add", "origin", at(API));
    expect(said()).toContain(`origin is ${API}`);
    made.git(made.web, "remote", "set-url", "origin", at(WEB));
    made.git(made.web, "remote", "set-url", "--push", "origin", at(ADMIN));
    expect(said()).toContain(`origin pushes to ${ADMIN}`);
    made.git(made.web, "remote", "set-url", "--push", "origin", at(WEB));
    expect(said()).toBeNull();
  });

  it("waits at the gate, asking for no work, and goes on by itself", async () => {
    let problem: string | null = "origin is example-org/acme-api";
    let asked = 0;
    const lines: string[] = [];
    const world: GateWorld = {
      now: () => new Date(0),
      nap: async () => void (problem = null),
      controlPending: () => false,
      supervisorGone: () => false,
      env: {},
      ppid: 1,
      out: (line: string) => lines.push(line),
      err: (line: string) => lines.push(line),
      originProblem: () => problem,
    } as unknown as GateWorld;
    const poll = async () => ((asked += 1), { kind: "work" as const, case: "#5" });
    const outcome = await runGate({ name: "frontier-gate", defaultPollSeconds: 1, poll }, [], world);
    expect(outcome.kind).toBe("work");
    expect(asked).toBe(1);
    expect(lines.join("\n")).toContain("origin is example-org/acme-api");
  });
});

describe("a project of one repository", () => {
  it("has no fence and no origin check, marked or not", () => {
    const lone = join(parent, "lone");
    repos.git(parent, "init", "-q", lone);
    expect(fenceEnv(lone, repos.env)).toBeNull();
    expect(originProblem(lone, repos.env)).toBeNull();
    const cli = spawnSync(BUN, [join(HOME, "loop", "push-fence.ts"), "env"], { cwd: lone, env: repos.env, encoding: "utf8" });
    expect([cli.status, cli.stdout, cli.stderr]).toEqual([0, "", ""]);
    expect(withoutPushFence(repos.env)).toBe(repos.env);
  });
});

it("hands ralph.sh the session's environment, NUL after each", () => {
  const cli = spawnSync(BUN, [join(HOME, "loop", "push-fence.ts"), "env"], { cwd: repos.web, env: repos.env, encoding: "utf8" });
  expect(cli.stderr).toBe("");
  const pairs = cli.stdout.split("\0").slice(0, -1);
  expect(pairs).toContain(`GH_REPO=${WEB}`);
  expect(pairs.every((pair) => /^[A-Z0-9_]+=/.test(pair))).toBe(true);
});
