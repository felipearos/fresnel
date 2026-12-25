/**
 * The Labels page's decisions: which labels the loops need, which of those the
 * repository is missing, and the repository's labels no loop needs. `.tsx` has
 * no tests, so what the page shows is pinned in `labels-model.test.ts`.
 */
import {
  CODER_FRONTIER_LABELS,
  type LabelsView,
  type LabelUserView,
  type LoopRole,
  type ProjectLabelView,
} from "../contracts";

export interface LabelsPage {
  /** Labels at least one roster loop needs, missing ones first, then by name. */
  needed: ProjectLabelView[];
  /** Labels the repository has and no loop needs, by name. */
  other: ProjectLabelView[];
  /** How many needed labels the repository is known not to have. */
  missing: number;
}

const byName = (a: ProjectLabelView, b: ProjectLabelView): number => a.name.localeCompare(b.name);

export function labelsPage(view: LabelsView): LabelsPage {
  const needed = view.labels.filter((label) => label.usedBy.length > 0);
  // Missing first: a missing claim label is a loop that cannot start.
  needed.sort((a, b) => Number(a.onRepo !== false) - Number(b.onRepo !== false) || byName(a, b));
  return {
    needed,
    other: view.labels.filter((label) => label.usedBy.length === 0).sort(byName),
    missing: needed.filter((label) => label.onRepo === false).length,
  };
}

/**
 * The swatch colour, or null for one that is not a six-digit hex: the value is
 * the repository's, and only a colour is ever put into a style.
 */
export function swatch(color: string | null): string | null {
  return color !== null && /^[0-9a-f]{6}$/i.test(color) ? `#${color}` : null;
}

/** The repository's issues and pull requests carrying the label. */
export function labelHref(repo: string | null, name: string): string | null {
  return repo === null ? null : `https://github.com/${repo}/issues?q=${encodeURIComponent(`label:"${name}"`)}`;
}

/** The command that creates a missing label, as the preflight's remedy spells it. */
export function createCommand(repo: string | null, name: string): string {
  const quoted = /^[A-Za-z0-9._:/-]+$/.test(name) ? name : `'${name.replace(/'/g, "'\\''")}'`;
  return `gh label create ${quoted}${repo === null ? "" : ` --repo ${repo}`}`;
}

/** The phone's folds. Every label of the view is in exactly one, by name. */
export interface PhoneLabels {
  /** Needed by a loop, and the repository is known not to have it. */
  missing: ProjectLabelView[];
  /** Needed by a loop, and the repository could not be read: unknown is not missing. */
  unchecked: ProjectLabelView[];
  /** Needed by a loop, and on the repository. */
  present: ProjectLabelView[];
  /** Needed by no loop. */
  other: ProjectLabelView[];
}

export function phoneLabels(view: LabelsView): PhoneLabels {
  const { needed, other } = labelsPage(view);
  const having = (onRepo: boolean | null) => needed.filter((label) => label.onRepo === onRepo).sort(byName);
  return { missing: having(false), unchecked: having(null), present: having(true), other };
}

/**
 * The loops in a few words. Three are all named, since "and 1 more" takes as
 * much room as the name it hides.
 */
export function loopsText(users: readonly LabelUserView[]): string {
  const loops = users.map((user) => user.loop);
  if (loops.length > 3) return `${loops[0]}, ${loops[1]} and ${loops.length - 2} more`;
  if (loops.length < 2) return loops.join("");
  return `${loops.slice(0, -1).join(", ")} and ${loops[loops.length - 1]}`;
}

export function neededBy(label: ProjectLabelView): string | null {
  return label.usedBy.length === 0 ? null : `Needed by ${loopsText(label.usedBy)}`;
}

/**
 * The loops whose start check asks for the label. A coder reads the frontier
 * labels to pick work, and its check does not ask for them. The check creates a
 * few labels itself (`CREATED_LABELS` in `roles/roles.ts`) and refuses a loop
 * only when it cannot; the count takes those too, as #1059 asks.
 */
export function cannotStart(label: ProjectLabelView): LabelUserView[] {
  const frontier = CODER_FRONTIER_LABELS.some((name) => labelKey(name) === labelKey(label.name));
  return label.usedBy.filter((user) => !(frontier && user.role === "coder"));
}

/** What a missing label stops, or null when it is not known to be missing or no loop needs it. */
export function stopsText(label: ProjectLabelView): string | null {
  if (label.onRepo !== false || label.usedBy.length === 0) return null;
  const stopped = cannotStart(label);
  return stopped.length === 0 ? "Coders cannot pick work by it" : `${loopsText(stopped)} cannot start`;
}

/** The page's answer in one title, and the line under it. */
export function headline(view: LabelsView): { title: string; line: string | null } {
  const { needed } = labelsPage(view);
  if (needed.length === 0) return { title: "No loop's labels could be read", line: null };

  // Before a read problem: a label known to be missing stops a loop whatever else was not read.
  const missing = needed.filter((label) => label.onRepo === false);
  if (missing.length > 0) {
    // By name, since one loop often misses several of its labels at once.
    const stopped = new Set(missing.flatMap(cannotStart).map((user) => user.loop)).size;
    const pickWork = `Coders cannot pick work by ${missing.length === 1 ? "it" : "them"}`;
    return {
      title: `${missing.length} ${missing.length === 1 ? "label" : "labels"} missing`,
      line: stopped === 0 ? pickWork : `${stopped} ${stopped === 1 ? "loop" : "loops"} cannot start`,
    };
  }

  if (needed.some((label) => label.onRepo === null)) {
    return { title: "Labels not checked", line: "The repository's labels could not be read" };
  }
  // A loop whose labels were not read may need one that is missing.
  if (view.problems.length > 0) return { title: "No missing label found", line: "The check is not complete" };
  return { title: "No label is missing", line: `All ${needed.length} are on the repository` };
}

/** One command per missing label, in the order of the phone's rows. */
export function createCommands(view: LabelsView): string[] {
  return phoneLabels(view).missing.map((label) => createCommand(view.repo, label.name));
}

/** The words on the button that opens the create commands, and the title over them. */
export function commandsWords(count: number): { button: string; title: string } {
  return count === 1
    ? { button: "Show the create command", title: "Create 1 missing label" }
    : { button: `Show the ${count} create commands`, title: `Create ${count} missing labels` };
}

/** What the label means, or null: GitHub hands back an empty description for a label that has none. */
export function descriptionOf(label: ProjectLabelView): string | null {
  return label.description === null || label.description.trim() === "" ? null : label.description;
}

/** Line two of a row in a fold: what the label means, else who needs it. */
export function rowFact(label: ProjectLabelView): string | null {
  return descriptionOf(label) ?? neededBy(label);
}

export function labelState(
  label: ProjectLabelView,
): "Missing from the repository" | "On the repository" | "Not checked" {
  if (label.onRepo === null) return "Not checked";
  return label.onRepo ? "On the repository" : "Missing from the repository";
}

/** The loops that need a label under their roles, both in the order given. */
export function loopsByRole(users: readonly LabelUserView[]): { role: LoopRole; loops: string[] }[] {
  const groups = new Map<LoopRole, string[]>();
  for (const { role, loop } of users) {
    const loops = groups.get(role);
    if (loops === undefined) groups.set(role, [loop]);
    else loops.push(loop);
  }
  return [...groups].map(([role, loops]) => ({ role, loops }));
}

/**
 * What an open label is remembered by. GitHub's names are unique whatever
 * their case, and the spelling may change between two reads.
 */
export function labelKey(name: string): string {
  return name.toLowerCase();
}

/** The label a key names, or null when it is gone from the view. */
export function findLabel(view: LabelsView, key: string): ProjectLabelView | null {
  return view.labels.find((label) => labelKey(label.name) === labelKey(key)) ?? null;
}
