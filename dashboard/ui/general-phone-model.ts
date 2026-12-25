/**
 * A project's General settings on a phone (#1040): what each row says, the
 * name of a repository's sheet, and what that sheet holds. Pure;
 * `general-phone.tsx` and `project-repos-phone.tsx` draw it.
 */
import type { ProjectRepoView, ProjectSetupView, PullCap } from "../contracts";
import type { Tone } from "./agents-model";
import { capCount, capHolds, countFor } from "./cap-model";
import { type MissingCheckout, repoState } from "./project-repos-model";
import { MERGE_LABEL, type SettingsField, type SettingsModel } from "./settings-model";

/** The tones of a `RecordRow`'s mark used here; kept local, so this module stays free of React. */
type MarkTone = "good" | "warn" | "bad" | "info" | "quiet";

const MARK_TONE: Record<Tone, MarkTone> = { good: "good", warn: "warn", bad: "bad", info: "info", neutral: "quiet" };

/** The row "Most open pull requests": the count against the cap, and whether it holds new tickets. */
export function capRow(cap: number | null, count: PullCap | undefined): { value: string; held: boolean } {
  if (cap === null) return { value: "No limit", held: false };
  const counted = countFor(cap, count);
  if (counted === undefined) return { value: `At most ${cap}`, held: false };
  return { value: "unread" in counted ? `At most ${cap}, not counted` : capCount(counted), held: capHolds(counted) };
}

/** The row for the agents a repository joined after, or null when each has its worktrees. */
export function missingTitle(agents: readonly MissingCheckout[]): string | null {
  if (agents.length === 0) return null;
  return `${agents.length === 1 ? "1 agent has" : `${agents.length} agents have`} no worktree in a repository`;
}

/** Its address, or its folder's name when its clone names none. */
export const repoTitle = ({ slug, path }: ProjectRepoView): string => slug ?? (path.replace(/\/+$/, "").split("/").at(-1) || path);

/** `several`: the project has more than one, so a row says which tickets go to it. */
export function repoRow(repo: ProjectRepoView, several: boolean): { title: string; status: { tone: MarkTone; label: string }; facts: string[] } {
  const { word, tone } = repoState(repo);
  const facts = several ? [...(repo.label === null ? [] : [repo.label]), ...(repo.home ? ["first repository"] : [])] : [];
  return { title: repoTitle(repo), status: { tone: MARK_TONE[tone], label: word }, facts };
}

/** The name of its sheet. The only repository of a project with no file has no key, so its path stands in. */
export const repoRecord = ({ key, path }: ProjectRepoView): string => `repo:${key ?? path}`;

/** The setup whose form or progress its sheet shows, or null. The project's own page sets the first repository up. */
export function setupOf({ home, key, setup }: ProjectRepoView): ProjectSetupView | null {
  return home || key === null || setup === null || setup.status === "ready" ? null : setup;
}

/** The project's read-only facts, in the order the page lists them. With an invalid config only where it lives is known. */
export function aboutFields({ fields, location }: SettingsModel): SettingsField[] {
  const named = ["Repository", "Owner", MERGE_LABEL].flatMap((label) => fields?.find((field) => field.label === label) ?? []);
  return [...named, ...location.slice(0, 2)];
}
