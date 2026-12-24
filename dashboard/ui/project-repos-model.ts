/**
 * The project's repositories in Settings and the change being planned (#926):
 * what a row says about its setup, the body each change is sent as, and what a
 * plan offers to fill in. Pure; `project-repos.tsx` draws it.
 *
 * Nothing here says whether a change is allowed. The dry run does, in the
 * harness's words, and the change is sent as the dry run was.
 */
import type { DashboardLoop, ProjectReposRequest, ProjectReposResult, ProjectRepoView } from "../contracts";
import type { Tone } from "./agents-model";
import { missingCheckouts } from "./crew-model";

export interface RepoStateView {
  word: string;
  tone: Tone;
  /** What it means for the tickets, or why it could not be told. */
  detail: string;
  /** The setup pull request, while one is open. */
  url: string | null;
}

export function repoState({ setup, problem, key }: ProjectRepoView): RepoStateView {
  if (setup === null) return { word: "Unknown", tone: "warn", detail: problem ?? "Its setup could not be read.", url: null };
  // Home's tickets have nowhere else to be, so there is nothing to say about them.
  const wait = key === null ? "No agent can start here" : "Its tickets wait";
  switch (setup.status) {
    case "ready":
      return { word: "Ready", tone: "good", detail: `Its config is on ${setup.baseBranch}.`, url: null };
    case "setup-pending":
      return {
        word: setup.pr?.number == null ? "Setup PR open" : `Setup PR #${setup.pr.number} open`,
        tone: "info",
        detail: `${wait} until it is merged into ${setup.baseBranch}.`,
        url: setup.pr?.url ?? null,
      };
    case "needs-setup":
      return { word: "Not set up", tone: "warn", detail: `${wait} until it has a Ralph config.`, url: null };
  }
}

/** What may be typed before a repository is added. Blank means what the plan offers. */
export interface AddDraft {
  key: string;
  label: string;
  homeKey: string;
  homeLabel: string;
}
export const EMPTY_ADD: AddDraft = { key: "", label: "", homeKey: "", homeLabel: "" };

export function addBody(path: string, draft: AddDraft): Extract<ProjectReposRequest, { action: "add" }> {
  const typed = (Object.keys(draft) as (keyof AddDraft)[]).flatMap((field) => (draft[field].trim() === "" ? [] : [[field, draft[field].trim()]]));
  return { action: "add", path, ...Object.fromEntries(typed) };
}

/** What each blank field will be, out of the plan: the repository being added is the last of the project's. */
export function offered(plan: ProjectReposResult | null): AddDraft {
  const added = plan?.repos.at(-1);
  const home = plan?.repos[0];
  return { key: added?.key ?? "", label: added?.label ?? "", homeKey: home?.key ?? "", homeLabel: home?.label ?? "" };
}

/** A plan's step, as the CLI words it, at the start of a line. A name or a path it starts with stays as it is spelled. */
export const sentence = (step: string): string => (/^[a-z]+(\s|$)/.test(step) ? step.charAt(0).toUpperCase() + step.slice(1) : step);

/** An agent with no worktree in a repository its tickets can already be built in (#927). */
export interface MissingCheckout {
  loop: string;
  repos: string[];
}

/**
 * The agents there were before a repository joined. One whose setup is not
 * merged is left out: there is no config to make a worktree from yet.
 */
export function agentsWithout(loops: readonly Pick<DashboardLoop, "loop" | "supervisors">[], repos: readonly ProjectRepoView[]): MissingCheckout[] {
  const ready = new Set(repos.flatMap(({ key, setup }) => (key !== null && setup?.status === "ready" ? [key] : [])));
  return loops.flatMap((entry) => {
    const missing = missingCheckouts(entry).filter((repo) => ready.has(repo));
    return missing.length === 0 ? [] : [{ loop: entry.loop, repos: missing }];
  });
}
