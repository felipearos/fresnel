/**
 * The Jav page's edits, as pure functions over a copy of the config. They
 * never judge a candidate — `jav.ts --save` does — but they keep it
 * consistent: removing a label also drops it from every route, so the page
 * cannot build a route to a label that no longer exists.
 */
import type { JavConfigView, JavSaveResult, JavView } from "../contracts";
import type { FormFields } from "./form-draft-session";

/** What the starter (and a first switch-on) offers, so the operator starts from the usual three. */
export const SUGGESTED_LABELS = ["difficulty:easy", "difficulty:medium", "difficulty:hard"];

/**
 * The one-click starter: the suggested labels, less any the loop already uses
 * (`reserved`) or the config already lists, with every coder taking all of
 * them through the `default` route. A routing that drains every label and
 * idles no loop, so the page opens on something it can save and the operator
 * specialises by unticking, rather than building the grid cell by cell.
 * Routes a loop already has are kept: they still win over `default`.
 */
export function starterConfig(config: JavConfigView, reserved: readonly string[] = []): JavConfigView {
  const added = starterLabels(config, reserved);
  const labels = [...config.labels, ...added];
  const fallback = config.routes[DEFAULT_ROUTE] ?? [];
  const routes = { ...config.routes, [DEFAULT_ROUTE]: labels.filter((label) => fallback.includes(label) || added.includes(label)) };
  return { ...config, labels, routes };
}

/** The labels the starter would add: the suggested ones the loop does not reserve and the config does not list. */
export const starterLabels = (config: JavConfigView, reserved: readonly string[] = []): string[] =>
  SUGGESTED_LABELS.filter((label) => !reserved.includes(label) && !config.labels.includes(label));

export function setEnabled(config: JavConfigView, enabled: boolean, reserved: readonly string[] = []): JavConfigView {
  // A first switch-on starts from the starter, not from bare labels nobody takes.
  if (enabled && config.labels.length === 0) return { ...starterConfig(config, reserved), enabled };
  return { ...config, enabled };
}

export function addLabel(config: JavConfigView, label: string): JavConfigView {
  const name = label.trim();
  if (name === "" || config.labels.includes(name)) return config;
  return { ...config, labels: [...config.labels, name] };
}

export function removeLabel(config: JavConfigView, label: string): JavConfigView {
  const routes = Object.fromEntries(
    Object.entries(config.routes).map(([loop, taken]) => [loop, taken.filter((name) => name !== label)]),
  );
  return { ...config, labels: config.labels.filter((name) => name !== label), routes };
}

/** Give or take one label from one loop. Labels stay in the order `labels` lists them. */
export function toggleRoute(config: JavConfigView, loop: string, label: string): JavConfigView {
  const taken = config.routes[loop] ?? [];
  const next = taken.includes(label) ? taken.filter((name) => name !== label) : [...taken, label];
  const ordered = config.labels.filter((name) => next.includes(name));
  const routes = { ...config.routes };
  if (ordered.length === 0) delete routes[loop];
  else routes[loop] = ordered;
  return { ...config, routes };
}

/** Why a label cannot be added, or null. A hint only; the save is the judge. */
export function labelHint(config: JavConfigView, reserved: readonly string[], label: string): string | null {
  const name = label.trim();
  if (name === "") return null;
  if (reserved.includes(name)) return `'${name}' is a label the loop already uses.`;
  if (config.labels.includes(name)) return `'${name}' is already listed.`;
  return null;
}

/** The route key for every loop of the project without a route of its own. */
export const DEFAULT_ROUTE = "default";

/**
 * Labels no loop takes: with Jav on, their tickets would never be picked.
 *
 * `loops` is the loops a route may name — `JavReport.loops`, the routable ones.
 * Resolved through each loop's own route then `DEFAULT_ROUTE`, exactly as
 * `validateJav` does, so the warning this drives and the refusal the save
 * returns cannot disagree: a `default` route drains a label only when some
 * routable loop actually falls back to it.
 */
export const strandedLabels = (config: JavConfigView, loops: readonly string[]): string[] => {
  const taken = new Set(loops.flatMap((loop) => config.routes[loop] ?? config.routes[DEFAULT_ROUTE] ?? []));
  return config.labels.filter((label) => !taken.has(label));
};

/**
 * Loops that take nothing — no route of their own and no `default` route to
 * fall back on: with Jav on, they wait for work that never comes.
 */
export const idleLoops = (config: JavConfigView, loops: readonly string[]): string[] =>
  loops.filter((loop) => (config.routes[loop] ?? config.routes[DEFAULT_ROUTE] ?? []).length === 0);

/**
 * Whether routing is on with a backlog nobody is going to label (#147).
 *
 * With Jav on, a ticket carrying no difficulty label is invisible to every
 * coder — and labelling it is the triager's job. A project that turns routing
 * on and staffs no triager has therefore built a queue with no drain, and the
 * only place that is visible is this page.
 *
 * An unknown untriaged count (`null`, the frontier could not be read) is not
 * evidence, so it does not warn: a warning on a failed read would cry wolf
 * every time the tracker was slow.
 */
export const needsTriager = (
  config: JavConfigView,
  intake: { untriaged: number | null; triagers: readonly string[] },
): boolean => config.enabled && (intake.untriaged ?? 0) > 0 && intake.triagers.length === 0;

export const sameConfig = (a: JavConfigView, b: JavConfigView): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * How many edits separate two routings, for the sheet's "n unsaved" and its
 * close guard: the switch, each label added or removed, and each loop–label
 * tick that differs. A removed label's ticks go with it, so they are not
 * counted twice.
 */
export function javChangedCount(a: JavConfigView, b: JavConfigView): number {
  const labelDiff = a.labels.filter((label) => !b.labels.includes(label)).length + b.labels.filter((label) => !a.labels.includes(label)).length;
  const shared = a.labels.filter((label) => b.labels.includes(label));
  const loops = new Set([...Object.keys(a.routes), ...Object.keys(b.routes)]);
  let ticks = 0;
  for (const loop of loops) {
    for (const label of shared) {
      if ((a.routes[loop] ?? []).includes(label) !== (b.routes[loop] ?? []).includes(label)) ticks += 1;
    }
  }
  return (a.enabled === b.enabled ? 0 : 1) + labelDiff + ticks;
}

/**
 * The routing form's fields for the form draft session (#328). It has no
 * always-follow field: the switch is part of the draft, saved with the rest.
 */
export const javFields: FormFields<JavView, JavConfigView, { config: JavConfigView }, JavSaveResult> = {
  fromView: (view) => view.config,
  // A reorder changes no label and no tick but is still a change: at least one whenever the configs differ.
  changedCount: (a, b) => (sameConfig(a, b) ? 0 : Math.max(1, javChangedCount(a, b))),
  // The routing's checks are `models/jav.ts`'s, judged on save; the sheet
  // already shows the stranded-label and idle-loop warnings itself.
  problems: () => [],
  body: (form) => ({ config: form }),
  // Never reached (body is never null), but the session needs one.
  notSaved: () => ({ tone: "bad", text: "Not saved" }),
  // An answer without a boolean `valid`, or a refusal naming no problem, is not
  // one the sheet can read: the session refuses it as empty rather than drawing
  // "Not saved" over an empty list.
  answer(value) {
    if (typeof value !== "object" || value === null) return null;
    const { valid, problems } = value as { valid?: unknown; problems?: unknown };
    if (typeof valid !== "boolean") return null;
    const listed = Array.isArray(problems) ? problems.filter((p): p is string => typeof p === "string") : [];
    if (!valid && listed.length === 0) return null;
    return { valid, problems: listed };
  },
  // A 2xx answering `valid: false` is a failed save, and lists its problems.
  settle: (answer) =>
    answer.valid
      ? { landed: true, notice: { tone: "good", text: "Saved. Loops use it from their next ticket." } }
      : { landed: false, notice: { tone: "bad", text: "Not saved", items: answer.problems } },
};
