/**
 * A project's sleep, from the page's side of the process boundary.
 *
 * The page never writes the sleep marker itself: it runs the harness's
 * `loop/project-sleep.ts`, which owns the marker's file and format in the repo's
 * git common directory, so the loops that read it and the page that sets it
 * cannot disagree about where it lives. This module names that one script and
 * its three verbs, and narrows what it prints.
 *
 * It asks through the harness (`cli-read.ts`), which never rejects, so a
 * timeout, a missing `bun` or a crash all read as a view with a `problem`,
 * never as a 500: a broken sleep CLI must not take the project's header with it.
 *
 * The CLI runs in the project's registered checkout with `RALPH_STATE_ROOT`
 * set to it, as the other per-project adapters do; any worktree of the repo
 * resolves to the same git common directory, so which one does not matter.
 */
import { isRecord } from "./adapter";
import type { Harness, HarnessSurface } from "./cli-read";
import type { ProjectSleepView } from "./contracts";

/**
 * The flags a sleep may carry; `by` is always the page, so the marker says who
 * set it. `until` is an ISO instant: the page sends UTC, so the CLI never reads
 * it in a zone.
 */
export const PROJECT_SLEEP_FLAGS = { why: "--why", until: "--until", by: "--by", byPage: "dashboard" } as const;

export interface ProjectSleepAdapter {
  status(): Promise<ProjectSleepView>;
  sleep(why: string | null, until: string | null): Promise<ProjectSleepView>;
  wake(): Promise<ProjectSleepView>;
}

export interface ProjectSleepAdapterConfig {
  harness: Harness;
  /** The project's registered checkout: the CLI's cwd and its state root. */
  root: string;
}

const AWAKE: Omit<ProjectSleepView, "problem"> = { asleep: false, since: null, why: null, by: null, until: null };

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

/**
 * Narrow one answer. JSON that is not version 1 of the view is refused; an
 * asleep view without a `since` is too, because "asleep since when" is what
 * the page shows.
 */
function narrowProjectSleep(value: unknown): ProjectSleepView {
  if (!isRecord(value) || value.version !== 1 || typeof value.asleep !== "boolean") {
    throw new Error(`printed an unexpected shape: ${JSON.stringify(value).slice(0, 200)}`);
  }
  if (!value.asleep) return { ...AWAKE, problem: null };
  const since = text(value.since);
  if (since === null || Number.isNaN(Date.parse(since))) {
    throw new Error("reports the project asleep without a readable 'since'");
  }
  // A wake time the page cannot read is dropped, not a problem: the project is
  // still asleep, and "until woken" is the safe reading of it.
  const until = text(value.until);
  const readableUntil = until !== null && !Number.isNaN(Date.parse(until)) ? until : null;
  return { asleep: true, since, why: text(value.why), by: text(value.by), until: readableUntil, problem: null };
}

// The CLI reads or writes one small file in the git common directory.
const SURFACE = { script: "loop/project-sleep.ts", timeoutMs: 20_000, narrow: narrowProjectSleep };

/** The sleep's command surface: one script, three verbs, each asked for JSON. */
export const PROJECT_SLEEP_SURFACE = {
  status: { ...SURFACE, args: ["status", "--json"] },
  sleep: { ...SURFACE, args: ["sleep", "--json"] },
  wake: { ...SURFACE, args: ["wake", "--json"] },
} satisfies Record<string, HarnessSurface<ProjectSleepView>>;

export function createProjectSleepAdapter(config: ProjectSleepAdapterConfig): ProjectSleepAdapter {
  const at = config.harness.at({ root: config.root });
  const run = async (verb: keyof typeof PROJECT_SLEEP_SURFACE, args: string[] = []): Promise<ProjectSleepView> => {
    const answer = await at.ask(PROJECT_SLEEP_SURFACE[verb], { args });
    return answer.ok ? answer.value : { ...AWAKE, problem: answer.why };
  };
  return {
    status: () => run("status"),
    sleep: (why, until) =>
      run("sleep", [
        ...(why === null ? [] : [PROJECT_SLEEP_FLAGS.why, why]),
        ...(until === null ? [] : [PROJECT_SLEEP_FLAGS.until, until]),
        PROJECT_SLEEP_FLAGS.by,
        PROJECT_SLEEP_FLAGS.byPage,
      ]),
    wake: () => run("wake"),
  };
}
