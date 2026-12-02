/**
 * Automations, from the page's side of the process boundary.
 *
 * The page never writes an automation or a run itself: it runs the harness's
 * `automations.ts`, which owns the definitions under the XDG config home, the
 * runs under the XDG state home, and the systemd user timer that fires them.
 * So the scheduler and the page that edits it cannot disagree about where an
 * automation lives or what shape it has. This module names that one script
 * and its verbs, and narrows what it prints.
 *
 * Automations are the machine's, not a project's — one may reach every
 * registered project — so the adapter is global: it runs in the harness
 * checkout and sets no `RALPH_STATE_ROOT`.
 *
 * It owns the executor behind `guarded()`: a timeout, a missing `bun` or an
 * executor that rejects all read as a `problem`, never as a 500.
 */
import { join, resolve } from "node:path";

import { defaultBunPath, isRecord } from "./adapter";
import type { AutomationRunView, AutomationSpecView, AutomationView, AutomationsView, Env } from "./contracts";
import { guarded, type ExecResult, type Executor } from "./executor";

/** The command surface: one script, its verbs, each asked for JSON. */
export const AUTOMATIONS_SURFACE = {
  list: { script: "automations/automations.ts", args: ["list", "--json"] },
  save: { script: "automations/automations.ts", args: ["save", "--json"] },
  remove: { script: "automations/automations.ts", args: ["remove", "--json"] },
  enable: { script: "automations/automations.ts", args: ["enable", "--json"] },
  disable: { script: "automations/automations.ts", args: ["disable", "--json"] },
  run: { script: "automations/automations.ts", args: ["run", "--json"] },
} as const;

/** The flag naming the automation a verb acts on. */
export const AUTOMATIONS_ID_FLAG = "--id";

/** The CLI's own command, shown when the timer is not running and the CLI could not say. */
export const AUTOMATIONS_INSTALL_FALLBACK = "bun automations/automations.ts install-timer";

/** A write's answer: the thing it produced, or why it did not. */
/** `refused` is the CLI's exit 2, a request it turned down; anything else is a fault on the host. */
export type AutomationWrite<T> = { ok: true; value: T } | { ok: false; problem: string; refused: boolean };

export interface AutomationsAdapter {
  list(): Promise<AutomationsView>;
  save(spec: AutomationSpecView): Promise<AutomationWrite<AutomationView>>;
  remove(id: string): Promise<AutomationWrite<true>>;
  setEnabled(id: string, enabled: boolean): Promise<AutomationWrite<AutomationView>>;
  runNow(id: string): Promise<AutomationWrite<AutomationRunView>>;
}

export interface AutomationsAdapterConfig {
  /** The harness checkout `automations.ts` is run from, and its cwd. */
  cliDir: string;
  bunPath?: string;
  env?: Env;
  exec: Executor;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const EMPTY: Omit<AutomationsView, "problem"> = {
  automations: [],
  runs: [],
  timer: { active: false, lastTickAt: null, installCommand: AUTOMATIONS_INSTALL_FALLBACK },
};

/** The first line of stderr, else a sentence naming the verb and its status. */
function failureOf(verb: string, result: ExecResult): string {
  const first = text(result.stderr)?.split("\n")[0];
  if (first !== undefined) return first;
  const status = result.status === null ? "did not run" : `exited ${result.status}`;
  return `automations.ts ${verb} ${status} without saying why`;
}

function parsed(
  verb: string,
  result: ExecResult,
): { ok: true; value: Record<string, unknown> } | { ok: false; problem: string; refused: boolean } {
  if (result.status !== 0) return { ok: false, problem: failureOf(verb, result), refused: result.status === 2 };
  let value: unknown;
  try {
    value = JSON.parse(result.stdout);
  } catch {
    return {
      ok: false,
      problem: `automations.ts ${verb} did not print JSON: ${result.stdout.trim().slice(0, 200)}`,
      refused: false,
    };
  }
  if (!isRecord(value)) return { ok: false, problem: `automations.ts ${verb} printed an unexpected shape`, refused: false };
  return { ok: true, value };
}

const hasId = (value: unknown): boolean => isRecord(value) && typeof value.id === "string" && value.id !== "";

/**
 * Narrow `list --json`. The entries are the CLI's own shape and pass through;
 * only what the page indexes by — an id, the two arrays, the timer — is
 * checked, so one malformed entry drops out instead of blanking the page.
 */
export function parseAutomationsList(result: ExecResult): AutomationsView {
  const answer = parsed("list", result);
  if (!answer.ok) return { ...EMPTY, problem: answer.problem };
  const { automations, runs, timer } = answer.value;
  if (!Array.isArray(automations) || !Array.isArray(runs)) {
    return { ...EMPTY, problem: "automations.ts list printed no 'automations' or 'runs' list" };
  }
  const timerRecord = isRecord(timer) ? timer : {};
  return {
    automations: automations.filter(hasId) as AutomationView[],
    runs: runs.filter(hasId) as AutomationRunView[],
    timer: {
      active: timerRecord.active === true,
      lastTickAt: text(timerRecord.lastTickAt),
      installCommand: text(timerRecord.installCommand) ?? AUTOMATIONS_INSTALL_FALLBACK,
    },
    problem: null,
  };
}

/** Narrow a write that answers `{ <field>: <record with an id> }`. */
export function parseAutomationWrite<T>(verb: string, field: string, result: ExecResult): AutomationWrite<T> {
  const answer = parsed(verb, result);
  if (!answer.ok) return answer;
  const value = answer.value[field];
  if (!hasId(value)) return { ok: false, problem: `automations.ts ${verb} printed no '${field}'`, refused: false };
  return { ok: true, value: value as T };
}

export function parseAutomationRemove(result: ExecResult): AutomationWrite<true> {
  const answer = parsed("remove", result);
  if (!answer.ok) return answer;
  return answer.value.removed === true
    ? { ok: true, value: true }
    : { ok: false, problem: "automations.ts remove did not say it removed the automation", refused: false };
}

export function createAutomationsAdapter(config: AutomationsAdapterConfig): AutomationsAdapter {
  const cwd = resolve(config.cliDir);
  const bunPath = config.bunPath ?? defaultBunPath();
  const env: Env = { ...process.env, ...config.env };
  const exec = guarded(config.exec);
  const run = (verb: keyof typeof AUTOMATIONS_SURFACE, extra: string[] = [], input?: string): Promise<ExecResult> => {
    const surface = AUTOMATIONS_SURFACE[verb];
    const args = [join(cwd, surface.script), ...surface.args, ...extra];
    return exec({ command: bunPath, args, cwd, env, ...(input === undefined ? {} : { input }) });
  };
  return {
    list: async () => parseAutomationsList(await run("list")),
    // The spec goes on stdin: a prompt is free text, and argv is no place for it.
    save: async (spec) => parseAutomationWrite<AutomationView>("save", "automation", await run("save", [], JSON.stringify(spec))),
    remove: async (id) => parseAutomationRemove(await run("remove", [AUTOMATIONS_ID_FLAG, id])),
    setEnabled: async (id, enabled) =>
      parseAutomationWrite<AutomationView>(
        enabled ? "enable" : "disable",
        "automation",
        await run(enabled ? "enable" : "disable", [AUTOMATIONS_ID_FLAG, id]),
      ),
    runNow: async (id) => parseAutomationWrite<AutomationRunView>("run", "run", await run("run", [AUTOMATIONS_ID_FLAG, id])),
  };
}
