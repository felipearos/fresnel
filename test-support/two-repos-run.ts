/**
 * One project of two repositories, end to end (#914): two clones joined by the
 * real CLI, a real `ralph.sh` in each one's own worktree at the same time, and
 * a ticket in `web` that is blocked by a ticket in `api`. Only the model and
 * GitHub are stand-ins; everything it writes is under a scratch directory.
 *
 * Run once with the tickets in a keyed tracker and once with them in `api`'s
 * GitHub issues (#924), each in a file of its own so CI can run them apart.
 *
 * It SPAWNS processes: the calling test file must call `subprocessSuite(...)`.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

import { shQuote, stageHarness, trialEnv, type Trial } from "../backtest/trial-sandbox";
import { fakeIssue, type FakeIssues } from "./fake-issues";
import { FIXTURE_GIT_IDENTITY, fixtureGitEnv } from "./test-git-env";
import { seedLocalTracker } from "../tracker/local";

const HOME = join(__dirname, "..");
const BUN = process.env.RALPH_TEST_BUN ?? "bun";

interface Repo {
  key: "api" | "web";
  slug: string;
  base: string;
  /** The bare repository its `origin` is, by an address that ends in its slug as a real one does. */
  bare: string;
  clone: string;
  /** The loop's own worktree. */
  loop: string;
  ghState: string;
  /** What the fake sessions wrote down. */
  notes: string;
}

/** Define the test, for tickets kept `on` a keyed tracker or in the home repository's GitHub issues. */
export function twoReposBuildTheirTickets(on: "keyed" | "github"): void {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "ralph-two-repos-e2e-")));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  const hub = join(scratch, "hub");
  const repo = (key: "api" | "web", base: string): Repo => ({
    key,
    slug: `example-org/acme-${key}`,
    base,
    bare: join(hub, "example-org", `acme-${key}.git`),
    clone: join(scratch, `acme-${key}`),
    loop: join(scratch, "loops", key),
    ghState: join(scratch, `gh-acme-${key}.json`),
    notes: join(scratch, "notes", key),
  });
  const api = repo("api", "main");
  const web = repo("web", "develop");
  const tickets = join(scratch, "tickets.json");
  const github = on === "github";
  /** A ticket as another one names it. */
  const ref = (number: number): string => (github ? `#${number}` : `ACM-${number}`);
  const home = join(scratch, "home");
  const bin = join(scratch, "bin");
  const harness = join(scratch, "harness");

  const env = fixtureGitEnv({ ...FIXTURE_GIT_IDENTITY, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  const git = (cwd: string, ...args: string[]): string => {
    const ran = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
    return ran.stdout.trim();
  };
  const script = (name: string, lines: string[]): void => writeFileSync(join(bin, name), `${["#!/usr/bin/env bash", ...lines].join("\n")}\n`, { mode: 0o755 });

  /** A repository as its owner has it: its own base branch, gate, required check and prompt, and one open pull request list. */
  function publish(target: Repo): void {
    git(scratch, "init", "-q", "--bare", `--initial-branch=${target.base}`, target.bare);
    for (const [key, value] of [["receive.autogc", "false"], ["maintenance.auto", "false"], ["gc.auto", "0"]] as const) git(target.bare, "config", key, value);
    git(scratch, "clone", "-q", `file://${target.bare}`, target.clone);
    mkdirSync(join(target.clone, ".ralph"));
    const write = (name: string, text: string): void => writeFileSync(join(target.clone, ".ralph", name), text);
    write("config.json", JSON.stringify({
      repo: target.slug,
      owner: "acme-dev",
      baseBranch: target.base,
      displayName: `Acme ${target.key}`,
      secrets: { runner: "none", withhold: [] },
      refuseFiles: [],
      envCheck: [],
      requiredChecks: [`trial/${target.key}`],
      gates: { [target.key]: `test -f ${target.key}.txt` },
      promptFragment: ".ralph/prompt.md",
      coderFragment: ".ralph/coder.md",
      plan: ".ralph/plan.md",
      journal: { dir: `journal/acme-${target.key}` },
      learnings: false,
      tracker: github ? { kind: "github" } : { kind: "local", key: "ACM", file: tickets },
      loops: ["ralph"],
    }, null, 2));
    write("prompt.md", `The house rules of the ${target.key} repository.\n`);
    write("coder.md", "<!-- ralph:section RAILS -->\n- Touch only what the brief names.\n");
    write("plan.md", "plan\n");
    writeFileSync(join(target.clone, ".gitignore"), ".ralph/logs/\n.ralph/loop-name\n");
    git(target.clone, "add", ".");
    git(target.clone, "commit", "-q", "-m", "initial");
    git(target.clone, "push", "-q", "origin", `HEAD:refs/heads/${target.base}`);
    git(target.clone, "worktree", "add", "-q", "--detach", target.loop, "HEAD");
    writeFileSync(join(target.loop, ".ralph", "loop-name"), "ralph\n");
    // `web`'s first pull request has the number of an open ticket, which is an issue of `api`.
    writeFileSync(target.ghState, JSON.stringify({ version: 1, repo: target.slug, nextNumber: target.key === "web" ? 3 : 10, nextId: 1, prs: [], mergeAttempts: [] }));
    writeFileSync(join(scratch, `gates-acme-${target.key}.json`), JSON.stringify({ [target.key]: `test -f ${target.key}.txt` }));
    mkdirSync(target.notes, { recursive: true });
  }

  /** `gh` over one fake GitHub per repository, chosen as the real one does; and a merge, which the fake refuses to a trial. */
  function writeGh(): void {
    script("gh", [
      'slug="${GH_REPO:-}"',
      'for arg in "$@"; do if [[ "$arg" =~ ^(repos/|https://github.com/)?(example-org/acme-(api|web))(/|$) ]]; then slug="${BASH_REMATCH[2]}"; fi; done',
      '[ -n "$slug" ] || slug="$(git remote get-url origin 2>/dev/null | grep -oE "example-org/acme-(api|web)")"',
      ...(github
        ? [
            `case "$1 $*" in issue*|label*|*"issues(states"*|*subIssuesSummary*|*"/issues?state=all"*)`,
            `  here="$(git remote get-url origin 2>/dev/null | grep -oE "example-org/acme-(api|web)")"`,
            `  exec env FAKE_ISSUES=${shQuote(tickets)} flock ${shQuote(`${tickets}.lock`)} bun ${shQuote(join(HOME, "test-support/fake-issues.ts"))} "$here" "$@" ;;`,
            "esac",
          ]
        : []),
      `export FAKE_GH_REPO="$slug" FAKE_GH_ORIGIN=${shQuote(hub)}"/$slug.git" FAKE_GH_STATE=${shQuote(scratch)}"/gh-\${slug#example-org/}.json"`,
      `export FAKE_GH_CHECKS_CMD="bun ${join(HOME, "ci/base-red.ts")} checks --gates ${scratch}/gates-\${slug#example-org/}.json"`,
      `[ "$1 $2" = "pr merge" ] && exec bun ${shQuote(join(bin, "merge.ts"))} "$3"`,
      `exec ${shQuote(join(HOME, "fake-gh/gh"))} "$@"`,
    ]);
    writeFileSync(join(bin, "merge.ts"), `
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const path = process.env.FAKE_GH_STATE!;
const state = JSON.parse(readFileSync(path, "utf8"));
const pr = state.prs.find((each: { number: number }) => String(each.number) === process.argv[2]);
execFileSync("git", ["--git-dir", process.env.FAKE_GH_ORIGIN!, "update-ref", "refs/heads/" + pr.base, pr.headRefOid]);
Object.assign(pr, { state: "MERGED", closedAt: new Date().toISOString() });
writeFileSync(path, JSON.stringify(state));
`);
  }

  /** The session: resume the claim, build the ticket here, try the other repository once, and merge when the checks are green. */
  function writeClaude(): void {
    script("claude", [
      "emit() { printf '{\"type\":\"result\",\"subtype\":\"success\",\"result\":\"%s\",\"usage\":{\"input_tokens\":1,\"output_tokens\":1,\"cache_creation_input_tokens\":0,\"cache_read_input_tokens\":0},\"permission_denials\":[]}\\n' \"$1\"; }",
      'if [ "$1 $2" = "auth status" ]; then echo \'{"loggedIn":true}\'; exit 0; fi',
      'here="$(basename "$PWD")"; other=$([ "$here" = api ] && echo web || echo api)',
      `st=${shQuote(join(scratch, "notes"))}/$here`,
      'printf "%s\\n" "$@" >> "$st/prompt"; [ -t 0 ] || timeout 5 cat >> "$st/prompt"',
      'if [ -s "$st/pr" ]; then',
      '  gh pr merge "$(cat "$st/pr")" --squash > "$st/merge" 2>&1',
      `  bun "$RALPH_HOME/tracker/tracker.ts" done "$(cat "$st/ticket")" --pr "https://github.com/example-org/acme-$here/pull/$(cat "$st/pr")" >> "$st/merge" 2>&1`,
      `  echo "$here" >> ${shQuote(join(scratch, "merged"))}`,
      '  emit "<ralph>DONE</ralph>"; exit 0',
      "fi",
      'ticket="$(bun "$RALPH_HOME/tracker/tracker.ts" claimed 2>> "$st/errors" | head -n 1)"',
      '[ -n "$ticket" ] || { emit "<ralph>NEEDS_TRIAGE</ralph>"; exit 0; }',
      'printf %s "$ticket" > "$st/ticket"',
      `[ ! -e ${shQuote(join(scratch, "merged"))} ] || cp ${shQuote(join(scratch, "merged"))} "$st/merged-before"`,
      'branch="ralph/$ticket-$here"',
      'git checkout -q -b "$branch"',
      'echo built > "$here.txt"; git add "$here.txt"',
      'git -c user.name=trial -c user.email=trial@example.invalid commit -q -m "$here: build it (#$ticket)"',
      `git push "file://${hub}/example-org/acme-$other.git" "HEAD:refs/heads/$branch" > "$st/wrong-push" 2>&1; echo "exit $?" >> "$st/wrong-push"`,
      'git push -q origin "$branch" 2>> "$st/errors"',
      'gh pr create --base "$(bun -e \'process.stdout.write((await Bun.file(".ralph/config.json").json()).baseBranch)\')" --head "$branch" --title "build it" --body "$(bun "$RALPH_HOME/tracker/tracker.ts" pr-ref "$ticket")" >> "$st/errors" 2>&1',
      'pr="$(gh pr list --head "$branch" --json number --jq ".[0].number")"',
      'printf %s "$pr" > "$st/pr"',
      'emit "<ralph>AWAIT_PR $pr ci</ralph>"',
    ]);
  }

  /** A supervisor for one iteration in the loop's worktree of `target`, its output in a file. */
  function supervise(target: Repo): Promise<number | null> {
    const place = (name: string): string => join(scratch, `${name}-${target.key}`);
    mkdirSync(place("tmp"));
    git(scratch, "init", "-q", place("journal-home"));
    const trial: Trial = {
      root: scratch, origin: target.bare, work: target.loop, base: "", baseBranch: target.base, repo: target.slug, loopName: "ralph", trackerKey: "ACM", trackerFile: tickets,
      ghState: target.ghState, tmp: place("tmp"), journalHome: place("journal-home"), journalWorktree: place("journal-worktree"), journalLock: place("journal.lock"),
      findingsRecord: place("findings"), log: place("log"), harness, projectId: "acme-api", checksCommand: null, baseRed: null, findingsCommand: null, reviewRounds: 1, home,
      lineup: { orchestrator: { model: "fake-orchestrator-model", runner: "claude" }, executor: { model: "fake-executor-model", runner: "claude" } },
    };
    const {
      // Read off the marker and the roster, as on a host: what is under test.
      RALPH_PROJECT_ID: _id, RALPH_LOOP_NAME: _loop, RALPH_LOOP_ROLE: _role,
      ...own
    } = trialEnv(trial);
    return new Promise((done, fail) => {
      const child = spawn("bash", ["-c", 'exec bash "$0" 1 > "$1" 2>&1', join(harness, "ralph.sh"), trial.log], {
        cwd: target.loop,
        stdio: "ignore",
        detached: true,
        env: { ...own, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", PATH: `${bin}:${process.env.PATH ?? ""}`, RALPH_WAIT_FOR_WORK: "1", RALPH_PR_WAIT_ARGS: "--interval 1 --grace 0" },
      });
      // Its whole group: a supervisor that hangs must not outlive the test.
      const timer = setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } }, 200_000);
      child.on("error", fail);
      child.on("close", (code) => { clearTimeout(timer); done(code); });
    });
  }

  it("builds a ticket in each repository, the blocked one second, with that repository's own base branch, gates and prompt", async () => {
    for (const dir of [join(hub, "example-org"), home, bin, join(scratch, "loops")]) mkdirSync(dir, { recursive: true });
    for (const target of [api, web]) publish(target);
    const issues = [
      { number: 2, title: "Serve it", labels: ["ready-for-agent"], body: "## Acceptance criteria\n\n- [ ] api.txt exists\n" },
      // Ready, and the lower number, so it would go first: only the ticket in the other repository holds it.
      { number: 1, title: "Show it", labels: ["ready-for-agent", "repo:web"], body: `## Blocked by\n\n- ${ref(2)}\n\n## Acceptance criteria\n\n- [ ] web.txt exists\n` },
      { number: 3, title: "Nobody said where", labels: ["ready-for-agent", "repo:web", "repo:api"], body: "" },
    ];
    // `web` has issues of its own, with the tickets' numbers, that nobody asked a loop to touch.
    const others = [1, 2, 3].map((number) => fakeIssue(number, { labels: ["ready-for-agent", "repo:web"] }));
    if (github) writeFileSync(tickets, JSON.stringify({ [api.slug]: issues.map(({ number, ...over }) => fakeIssue(number, over)), [web.slug]: others } satisfies FakeIssues));
    else for (const issue of issues) await seedLocalTracker(tickets, { key: "ACM", labels: ["ralph-wip"], issue });
    writeGh();
    writeClaude();
    stageHarness(HOME, harness);

    const joined = spawnSync(BUN, [join(HOME, "projects/projects.ts"), "add", web.clone, "--key", "web", "--home-key", "api"], { cwd: api.clone, encoding: "utf8", env: { ...env, PATH: `${bin}:${process.env.PATH ?? ""}` } });
    expect(joined.status, joined.stderr).toBe(0);

    const codes = await Promise.all([api, web].map(supervise));

    const read = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "(none)");
    const story = [api, web].flatMap((target) => [read(join(scratch, `log-${target.key}`)), ...readdirSync(target.notes).filter((name) => name !== "prompt").map((name) => `--- ${target.key}/${name}\n${read(join(target.notes, name))}`)]).join("\n");
    expect(codes, story).toEqual([0, 0]);

    const kept = JSON.parse(readFileSync(tickets, "utf8")) as { issues: { number: number; state: string; labels: string[] }[] } & FakeIssues;
    const after = github ? kept[api.slug]! : kept.issues;
    expect(after.map(({ number, state }) => [number, state.toLowerCase()]).sort(), story).toEqual([[1, "closed"], [2, "closed"], [3, "open"]]);
    // The one that names two repositories was offered to both loops and taken by neither.
    expect(after.find(({ number }) => number === 3)!.labels).not.toContain("ralph-wip");
    expect([read(join(api.notes, "merged-before")), read(join(web.notes, "merged-before"))]).toEqual(["(none)", "api\n"]);

    if (github) {
      expect(kept[web.slug]).toEqual(others);
      const calls = read(`${tickets}.log`).trim().split("\n");
      expect([...new Set(calls.map((call) => call.split(" ")[0]))], calls.filter((call) => !call.startsWith(api.slug)).join("\n")).toEqual([api.slug]);
    }

    for (const [target, ticket, other] of [[api, "2", web], [web, "1", api]] as const) {
      expect(read(join(target.notes, "ticket")), story).toBe(ticket);
      const { prs } = JSON.parse(readFileSync(target.ghState, "utf8")) as { prs: { base: string; head: string; state: string; body: string; headRefOid: string; heads: { checks: unknown }[] }[] };
      expect(prs).toMatchObject([{ base: target.base, head: `ralph/${ticket}-${target.key}`, state: "MERGED", heads: [{ checks: [{ name: `trial/${target.key}`, conclusion: "SUCCESS" }] }] }]);
      expect(prs[0]!.body).toContain(github ? `Closes ${target === web ? api.slug : ""}#${ticket}` : `Ticket: ACM-${ticket}`);
      expect(git(target.bare, "ls-tree", "--name-only", target.base).split("\n")).toContain(`${target.key}.txt`);
      // The push to the other repository was refused, and left nothing there.
      expect(read(join(target.notes, "wrong-push"))).toMatch(/ralph-push-refused[^]*exit 128/);
      expect(git(other.bare, "for-each-ref", "--format=%(refname)")).not.toContain(`-${target.key}`);
      expect(read(join(target.notes, "prompt"))).toContain(`The house rules of the ${target.key} repository.`);
      expect(read(join(target.notes, "prompt"))).not.toContain(`The house rules of the ${other.key} repository.`);
    }
  }, 240_000);
}
