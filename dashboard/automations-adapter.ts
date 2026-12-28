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
 * It asks through the harness (`cli-read.ts`), which never rejects: a timeout,
 * a missing `bun` or a crash all read as a `problem`, never as a 500.
 */
import { isRecord } from "./adapter";
import type { Harness, HarnessAnswer, HarnessSurface } from "./cli-read";
import type { AutomationRunView, AutomationSpecView, AutomationView, AutomationsView } from "./contracts";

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
  harness: Harness;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const EMPTY: Omit<AutomationsView, "problem"> = {
  automations: [],
  runs: [],
  timer: { active: false, lastTickAt: null, installCommand: AUTOMATIONS_INSTALL_FALLBACK },
};

const recordOf = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) throw new Error("printed an unexpected shape");
  return value;
};

const hasId = (value: unknown): boolean => isRecord(value) && typeof value.id === "string" && value.id !== "";

/**
 * Narrow `list --json`. The entries are the CLI's own shape and pass through;
 * only what the page indexes by — an id, the two arrays, the timer — is
 * checked, so one malformed entry drops out instead of blanking the page.
 */
function narrowList(value: unknown): AutomationsView {
  const { automations, runs, timer } = recordOf(value);
  if (!Array.isArray(automations) || !Array.isArray(runs)) throw new Error("printed no 'automations' or 'runs' list");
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
const narrowWritten =
  <T>(field: string) =>
  (value: unknown): T => {
    const written = recordOf(value)[field];
    if (!hasId(written)) throw new Error(`printed no '${field}'`);
    return written as T;
  };

function narrowRemoved(value: unknown): true {
  if (recordOf(value).removed !== true) throw new Error("did not say it removed the automation");
  return true;
}

// Every verb touches small files on this host; `run` starts its automation and does not wait for it.
const SURFACE = { script: "automations/automations.ts", timeoutMs: 30_000 };
const narrowAutomation = narrowWritten<AutomationView>("automation");

/** The command surface: one script, its verbs, each asked for JSON. */
export const AUTOMATIONS_SURFACE = {
  list: { ...SURFACE, args: ["list", "--json"], narrow: narrowList },
  save: { ...SURFACE, args: ["save", "--json"], narrow: narrowAutomation },
  remove: { ...SURFACE, args: ["remove", "--json"], narrow: narrowRemoved },
  enable: { ...SURFACE, args: ["enable", "--json"], narrow: narrowAutomation },
  disable: { ...SURFACE, args: ["disable", "--json"], narrow: narrowAutomation },
  run: { ...SURFACE, args: ["run", "--json"], narrow: narrowWritten<AutomationRunView>("run") },
} satisfies Record<string, HarnessSurface<unknown>>;

const written = <T>(answer: HarnessAnswer<T>): AutomationWrite<T> =>
  answer.ok ? { ok: true, value: answer.value } : { ok: false, problem: answer.why, refused: answer.status === 2 };

export function createAutomationsAdapter(config: AutomationsAdapterConfig): AutomationsAdapter {
  const at = config.harness.at({});
  const naming = (id: string) => ({ args: [AUTOMATIONS_ID_FLAG, id] });
  return {
    list: async () => {
      const answer = await at.ask(AUTOMATIONS_SURFACE.list);
      return answer.ok ? answer.value : { ...EMPTY, problem: answer.why };
    },
    // The spec goes on stdin: a prompt is free text, and argv is no place for it.
    save: async (spec) => written(await at.ask(AUTOMATIONS_SURFACE.save, { input: JSON.stringify(spec) })),
    remove: async (id) => written(await at.ask(AUTOMATIONS_SURFACE.remove, naming(id))),
    setEnabled: async (id, enabled) =>
      written(await at.ask(enabled ? AUTOMATIONS_SURFACE.enable : AUTOMATIONS_SURFACE.disable, naming(id))),
    runNow: async (id) => written(await at.ask(AUTOMATIONS_SURFACE.run, naming(id))),
  };
}
