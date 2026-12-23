#!/usr/bin/env bun
/**
 * Give up on the pull request a medic's spent backoff waited with, and leave
 * the loop free for the next one.
 *
 * Why it exists: loggd, 2026-12-23. The project's only medic waited on one
 * pull request until its backoff budget ran out, and the supervisor stopped the
 * loop for a person, as it does for every role. Nothing starts a loop that
 * stopped blocked, so every other red pull request waited on a medic that was
 * not there. A budget spent on one case ends the case, not the loop.
 *
 * `ralph.sh` runs this, with no model turn, when a pr-medic's
 * `backoff.ts wait` comes back spent. In order: check that nothing in this
 * checkout would be lost, read the pull request, tell the operator, release the
 * claim to `<loop>-blocked` through `case.ts`, and detach at the base branch.
 *
 * The operator is told once `case.ts` has accepted the release and before it
 * writes anything: a pull request that turns out to be closed raises no alert,
 * and a run that dies between the two has still raised it. The occurrence names
 * the pull request and the backoff, so a second try raises no second one.
 *
 * On a shared blocker the loop that won the escalation carries it for the whole
 * host (`backoff-exhausted.json`), so it is told even when its own pull request
 * needs nothing.
 *
 *   put-down.ts
 *
 * Exit 0: the case is over, ask the gate for the next one. 75: GitHub did not
 * answer; the spent backoff stands and may be tried again. 1: it cannot be put
 * down, stop for a person as before. 64: usage.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { RATE_LIMITED_EXIT } from "../frontier/github-rate-limit";
import { type BackoffState, defaultNotify, EXHAUSTED_RELATIVE_PATH, type Notify, readState, STATE_RELATIVE_PATH } from "../loop/backoff";
import { projectRoot } from "../loop/paths";
import { type CaseDeps, type CaseProject, caseProject, type CaseView, halfBlocked, liveDeps, reading, REFUSED_EXIT, run, type Verdict, VIEW_FIELDS } from "./case";

const PREFIX = "pr-medic/put-down";

/** What a spent shared episode left for the supervisor (`loop/backoff.ts`). */
export interface Spent {
  event: "backoff-exhausted" | "backoff-exhausted-shared";
  why: string;
}

export interface PutDownDeps {
  loop: string;
  project: CaseProject;
  cases: CaseDeps;
  /** What only this checkout holds, or null when leaving it loses nothing. Throws when git cannot say. */
  unsaved: () => string | null;
  notify: Notify;
  /** Leave the case's branch for the base branch. */
  detach: () => void;
  log: (line: string) => void;
}

export type Outcome = "over" | "unanswered" | "halt";

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** `6h`, `1h 30m`, `45m`, `20s`. */
export function duration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${Math.floor(seconds)}s`;
  const hours = Math.floor(minutes / 60);
  return [hours > 0 ? `${hours}h` : "", minutes % 60 > 0 ? `${minutes % 60}m` : ""].filter(Boolean).join(" ");
}

/** What was waited on and for how long. A shared episode's own words win: `waitedSeconds` is only this loop's part of it. */
export function waitedFor(state: BackoffState, spent: Spent | null): string {
  if (spent !== null) return oneLine(spent.why);
  const waited = `waited ${duration(state.waitedSeconds)}`;
  return state.blocker === null
    ? `${waited} with no change; no blocker was named`
    : `${waited} on something that has not cleared: ${oneLine(state.blocker.summary)}`;
}

/** Put the backoff's pull request down. Never throws. */
export async function putDown(state: BackoffState | null, spent: Spent | null, deps: PutDownDeps): Promise<{ outcome: Outcome; why: string }> {
  const { loop, project, cases } = deps;
  const halt = (why: string) => ({ outcome: "halt" as const, why });
  try {
    if (state === null) return halt("no backoff can be read");
    const { pr } = state;
    if (pr === null) return halt("the backoff names no pull request");
    const unsaved = deps.unsaved();
    if (unsaved !== null) return halt(`the checkout holds ${unsaved}`);

    const waited = waitedFor(state, spent);
    let told = false;
    const tell = async (subject: string, body: string): Promise<void> => {
      if (told) return;
      told = true;
      try {
        await deps.notify([
          "push", "--kind", "ticket-blocked", "--priority", "high",
          "--occurrence", `ticket-blocked:pr-${pr}:${state.since}`,
          "--subject", subject, "--body", body,
        ]);
      } catch (error) {
        deps.log(`the alert about #${pr} failed: ${message(error)}`);
      }
    };
    const tellBlocked = () => tell(`PR #${pr} blocked`, `blocked: PR #${pr}: ${waited}. ${loop} takes other work. Remove ${loop}-blocked from it to give it back to the medics.`);
    // Told here at the latest: with GitHub away nobody can see the claim is
    // stuck. In words that hold whichever way the second try goes, since a
    // repeat of this occurrence is not sent.
    const unanswered = async (why: string) => {
      await tell(`PR #${pr} needs a person`, `blocked: PR #${pr}: ${waited}. GitHub did not confirm that ${loop} let go of it; ${loop} tries once more, then stops. If it carries ${loop}-blocked, remove that to give it back to the medics.`);
      return { outcome: "unanswered" as const, why };
    };

    const read = (): CaseView | string => {
      const ran = cases.gh(["pr", "view", String(pr), "--repo", project.repo, "--json", VIEW_FIELDS]);
      if (ran.status !== 0) return oneLine(`${ran.stderr} ${ran.stdout}`) || `gh exited ${ran.status}`;
      try {
        return JSON.parse(ran.stdout) as CaseView;
      } catch (error) {
        return message(error);
      }
    };
    /** `case.ts`, whose exits 75 and 1 (a throw, here) both mean GitHub did not answer. */
    const release = async (verb: "blocked" | "drop", comment?: string): Promise<Verdict | string> => {
      try {
        const verdict = await run({ ...cases, accepted: tellBlocked }, project, { verb, pr, loop, comment });
        return verdict.exit === RATE_LIMITED_EXIT ? verdict.lines.join(" ") : verdict;
      } catch (error) {
        return message(error);
      }
    };
    const over = (why: string) => {
      deps.detach();
      return { outcome: "over" as const, why };
    };
    /** Why there is nothing to put down, or null while the case is this loop's. */
    const moved = (view: CaseView): string | null => {
      const r = reading(view, project, loop);
      if (r.standing === "closed") return `it is ${r.state.toLowerCase()}`;
      if (r.standing === "draft") return "it is a draft";
      return r.claim.includes(`${loop}-wip`) || halfBlocked(view, project, loop) ? null : `it carries no ${loop}-wip`;
    };
    const nothing = async (view: CaseView, why: string) => {
      // Before the claim: a try that stops there is followed by one whose
      // record says the escalation was somebody else's.
      if (spent?.event === "backoff-exhausted") await tell("A shared blocker has not cleared", `${waited}. PR #${pr}, which ${loop} waited with, needs nothing: ${why}.`);
      if (reading(view, project, loop).claim.includes(`${loop}-wip`)) {
        const dropped = await release("drop");
        if (typeof dropped === "string") return { outcome: "unanswered" as const, why: dropped };
        if (dropped.exit !== 0) return halt(dropped.lines.join(" "));
      }
      return over(`nothing to put down on #${pr}: ${why}`);
    };

    const first = read();
    if (typeof first === "string") {
      // `case.ts` reads for itself, so a single failed read is not the end.
      deps.log(`#${pr} could not be read: ${first}`);
    } else {
      const why = moved(first);
      if (why !== null) return await nothing(first, why);
    }

    const comment = [
      `blocked: ${waited}`,
      "",
      `The ${loop} loop spent its waiting budget here and takes other work. Remove \`${loop}-blocked\` to give this pull request back to the medics.`,
    ].join("\n");
    const blocked = await release("blocked", comment);
    if (typeof blocked === "string") return await unanswered(blocked);
    if (blocked.exit === 0) return over(blocked.lines.join(" "));
    if (blocked.exit !== REFUSED_EXIT) return halt(blocked.lines.join(" "));
    const again = read();
    if (typeof again === "string") return await unanswered(again);
    const why = moved(again);
    return why === null ? halt(blocked.lines.join(" ")) : await nothing(again, why);
  } catch (error) {
    return halt(message(error));
  }
}

/* --------------------------------------------------------------------------
 * The real reads and writes, each bounded, and the CLI.
 * ----------------------------------------------------------------------- */

const TIMEOUT_MS = 60_000;

function git(args: string[], cwd: string): string {
  const out = spawnSync("git", args, { cwd, encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  if (out.error) throw new Error(`git ${args[0]}: ${out.error.message}`);
  if (out.status !== 0) throw new Error(`git ${args[0]} exited ${out.status ?? out.signal}: ${(out.stderr ?? "").trim()}`);
  return out.stdout.trim();
}

/** Git's own files for an operation that has not finished: what they track is on no branch yet. */
const UNFINISHED: readonly [string, string][] = [
  ["rebase-merge", "a rebase in progress"],
  ["rebase-apply", "a rebase in progress"],
  ["MERGE_HEAD", "a merge in progress"],
  ["CHERRY_PICK_HEAD", "a cherry-pick in progress"],
];

/** Commits on a local branch stay there whatever is checked out, so they are not counted. */
export function unsavedWork(cwd: string): string | null {
  for (const [file, what] of UNFINISHED) {
    if (existsSync(resolve(cwd, git(["rev-parse", "--git-path", file], cwd)))) return what;
  }
  if (git(["status", "--porcelain", "--untracked-files=normal"], cwd) !== "") return "uncommitted changes or untracked files";
  if (git(["branch", "--show-current"], cwd) !== "") return null;
  return git(["rev-list", "--count", "HEAD", "--not", "--branches", "--remotes"], cwd) === "0" ? null : "commits on no branch and no remote";
}

/** The shared episode's record, or null: missing and malformed are both "this loop's own". */
export function readSpent(path: string): Spent | null {
  try {
    const { event, why } = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if ((event !== "backoff-exhausted" && event !== "backoff-exhausted-shared") || typeof why !== "string" || why.trim() === "") return null;
    return { event, why };
  } catch {
    return null;
  }
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): Promise<number> {
  if (argv.length > 0) {
    console.error("usage: put-down.ts");
    return 64;
  }
  const project = caseProject(projectRoot(cwd, env));
  const result = await putDown(readState(join(cwd, STATE_RELATIVE_PATH)), readSpent(join(cwd, EXHAUSTED_RELATIVE_PATH)), {
    loop: env.RALPH_LOOP_NAME?.trim() ?? "",
    project,
    cases: {
      ...liveDeps(cwd, env),
      // Shorter than the verb's own bound, so that a `gh` that hangs still
      // leaves the alert time to go out before `ralph.sh` ends the whole.
      gh: (args) => {
        const out = spawnSync("gh", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: TIMEOUT_MS });
        return { status: out.status ?? 1, stdout: out.stdout ?? "", stderr: out.error?.message ?? out.stderr ?? "" };
      },
    },
    unsaved: () => unsavedWork(cwd),
    notify: defaultNotify(env, cwd),
    detach: () => void git(["switch", "--detach", `origin/${env.RALPH_BASE_BRANCH?.trim() || "main"}`], cwd),
    log: (line) => console.log(`${PREFIX}: ${line}`),
  });
  const said = { over: "", unanswered: "GitHub did not answer: ", halt: "not put down: " }[result.outcome];
  console.log(`${PREFIX}: ${said}${result.why}`);
  return { over: 0, unanswered: RATE_LIMITED_EXIT, halt: 1 }[result.outcome];
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error: unknown) => {
      console.error(`${PREFIX}: ${message(error)}`);
      process.exitCode = 1;
    },
  );
}
