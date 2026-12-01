import {
  DOCTOR_DISABLE_REPAIR,
  type DoctorCheckView,
  type DoctorHistoryEntry,
  type DoctorPluginView,
  type DoctorRepairView,
  type DoctorStepView,
  type DoctorView,
} from "../contracts";
import { since } from "./backlog-model";

/**
 * Fold one answer into what the panel shows.
 *
 * A diagnosis is the whole picture and replaces it. A repair or Fix all
 * answers for its one plugin, so it replaces that plugin's checks and leaves
 * every other plugin's as they were; the steps and the history are the
 * newest answer's either way.
 */
export function mergeDoctorView(previous: DoctorView | null, next: DoctorView, scope: string | null): DoctorView {
  if (previous === null || scope === null || next.problem !== null) return next;
  const replaced = new Map(next.plugins.map((plugin) => [plugin.plugin, plugin]));
  const plugins = previous.plugins.map((plugin) => replaced.get(plugin.plugin) ?? plugin);
  for (const plugin of next.plugins) {
    if (!previous.plugins.some((row) => row.plugin === plugin.plugin)) plugins.push(plugin);
  }
  return { ...next, plugins };
}

export type Tone = "good" | "bad" | "warn" | "neutral";

export const STEP_TONE: Record<DoctorStepView["result"], Tone> = {
  repaired: "good",
  failed: "bad",
  "not-repairable": "warn",
};

/**
 * Every repair label the panel has been shown, keyed `plugin:check:repair`.
 *
 * A check that passes offers no repairs any more, so the label of the repair
 * that fixed it is gone from the answer that says so. Kept across answers, the
 * result and the history can still name it the way its button did.
 */
export type RepairLabels = ReadonlyMap<string, string>;

export function repairLabelsOf(view: DoctorView, previous: RepairLabels = new Map()): Map<string, string> {
  const labels = new Map(previous);
  for (const plugin of view.plugins) {
    for (const check of plugin.checks) {
      for (const repair of check.repairs) labels.set(`${plugin.plugin}:${check.id}:${repair.id}`, repair.label);
    }
  }
  return labels;
}

/** A check's own repairs, default first: turning the plugin off is offered once, by the card. */
export function checkRepairs(check: DoctorCheckView): DoctorRepairView[] {
  const own = check.repairs.filter((repair) => repair.id !== DOCTOR_DISABLE_REPAIR);
  return [...own.filter((repair) => repair.default), ...own.filter((repair) => !repair.default)];
}

/**
 * Turning the plugin off, when a failing check offers it: the server takes it
 * as a repair on a check, so the card's one offer carries the first such check.
 */
export function disableOffer(plugin: DoctorPluginView): { check: string; label: string } | null {
  for (const check of plugin.checks) {
    if (check.status !== "fail") continue;
    const disable = check.repairs.find((repair) => repair.id === DOCTOR_DISABLE_REPAIR);
    if (disable !== undefined) return { check: check.id, label: disable.label };
  }
  return null;
}

export const fixAllLabel = (failing: number): string => `Fix ${failing} check${failing === 1 ? "" : "s"}`;

export interface CheckOutcome {
  tone: Tone;
  text: string;
}

/** What the newest repair or Fix all did, per check, said on the check it touched. */
export function checkOutcomes(plugin: string, steps: readonly DoctorStepView[], labels: RepairLabels): Map<string, CheckOutcome> {
  const outcomes = new Map<string, CheckOutcome>();
  for (const step of steps) {
    const label = step.action === null ? null : (labels.get(`${plugin}:${step.check}:${step.action}`) ?? step.action);
    const text =
      step.result === "repaired"
        ? `Fixed just now${label === null ? "" : ` · ${label}`}`
        : step.result === "failed"
          ? `Repair failed: ${step.why}`
          : `Can't be repaired from here: ${step.why}`;
    outcomes.set(step.check, { tone: STEP_TONE[step.result], text });
  }
  return outcomes;
}

export interface HistoryRow {
  key: string;
  /** The repair's label (its id when none was seen), or "Fix all". */
  what: string;
  result: string;
  tone: Tone;
  /** How long ago, the way the rest of the dashboard says it. */
  when: string;
  at: string;
  why: string;
}

export interface RepairHistory {
  /** Repairs and Fix all runs, newest first. */
  rows: HistoryRow[];
  /** The diagnoses, folded: every page load records one, so listing them buries the repairs. */
  checkups: { count: number; last: string } | null;
}

const RESULT_TONE: Record<string, Tone> = {
  healthy: "good",
  repaired: "good",
  failing: "warn",
  stopped: "warn",
  "not-repairable": "warn",
  failed: "bad",
};

const ago = (at: string, nowMs: number): string => {
  const span = since(at, nowMs);
  return span === null ? at : span === "under a minute" ? "just now" : `${span} ago`;
};

/** One plugin's recorded repairs, newest first, and how many check-ups ran. */
export function repairHistory(history: readonly DoctorHistoryEntry[], plugin: string, labels: RepairLabels, nowMs: number): RepairHistory {
  const mine = history.map((entry, index) => ({ entry, index })).filter(({ entry }) => entry.plugin === plugin);
  const diagnoses = mine.filter(({ entry }) => entry.kind === "diagnosis");
  const rows = mine
    .filter(({ entry }) => entry.kind !== "diagnosis")
    .reverse()
    .map(({ entry, index }) => {
      const action = entry.action ?? "?";
      const label = labels.get(`${plugin}:${entry.check ?? ""}:${action}`);
      const what =
        entry.kind === "fix-all" ? "Fix all" : `${label ?? action}${entry.via === "fix-all" ? " (Fix all)" : ""}`;
      return {
        key: `${entry.at}-${index}`,
        what,
        result: entry.result,
        tone: RESULT_TONE[entry.result] ?? "neutral",
        when: ago(entry.at, nowMs),
        at: entry.at,
        why: entry.why,
      };
    });
  const last = diagnoses.at(-1);
  return { rows, checkups: last === undefined ? null : { count: diagnoses.length, last: ago(last.entry.at, nowMs) } };
}

/**
 * Whether the Fix panel shows, from the plugins the project's config enables
 * (null: the snapshot did not say). Plugins are off by default, so a project
 * with none sees no panel anywhere. Locally the doctor is still asked — a run
 * may enable one through `RALPH_PLUGINS` — but a placeholder holds the place
 * only when the config names one, so a project without plugins never flickers.
 * The remote page cannot ask the doctor: it says the checks run locally, and
 * only for a project that has a plugin to check.
 */
export type DoctorPresence = { kind: "hidden" } | { kind: "ask"; placeholder: string | null } | { kind: "remote"; plugins: string };

export function doctorPresence(plugins: readonly string[] | null | undefined, remote: boolean): DoctorPresence {
  const named = plugins ?? [];
  if (remote) return named.length === 0 ? { kind: "hidden" } : { kind: "remote", plugins: named.join(", ") };
  if (named.length === 0) return { kind: "ask", placeholder: null };
  return { kind: "ask", placeholder: named.length === 1 ? `Checking the ${named[0]} plugin…` : `Checking the ${named.join(", ")} plugins…` };
}
