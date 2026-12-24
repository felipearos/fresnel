/**
 * The repositories of the project on the page (#925), and how a ticket or a
 * pull request says which one it is in.
 *
 * Set once from the snapshot (`setRepositories`), like the tracker's links
 * (`issue-link.ts`): every view that names a pull request needs them. A project
 * of one repository has none here, so nothing below draws or links anything
 * different there.
 *
 * A pull request that names no repository is in the home one, in a row, a tab
 * and an address alike, so links from before a project had several still open.
 */
import type { RepositoryView } from "../contracts";
import type { PanelTab } from "./side-panel-model";

export type Repositories = readonly Pick<RepositoryView, "key" | "slug" | "home" | "url">[];

let current: Repositories = [];

/** The project the page is showing; null or absent means it has one repository. */
export function setRepositories(repos: Repositories | null | undefined): void {
  current = repos ?? [];
}

export const repositories = (): Repositories => current;

/** `repo` as a pull request's tab, row and address write it: absent when it is the home repository. */
export function awayRepo(repo: string | undefined, repos: Repositories = current): string | undefined {
  return repos.some((entry) => entry.key === repo && entry.home) ? undefined : repo;
}

/** The repository's page on GitHub. `repoUrl` is home's, as the loops report it; null when there is nowhere to link. */
export function repoPage(repoUrl: string | null, repo: string | undefined, repos: Repositories = current): string | null {
  const away = awayRepo(repo, repos);
  // Another repository's number under home's address would open somebody else's pull request.
  return away === undefined ? repoUrl : (repos.find((entry) => entry.key === away)?.url ?? null);
}

export function pullHref(repoUrl: string | null, pr: number, repo?: string, repos: Repositories = current): string | null {
  const page = repoPage(repoUrl, repo, repos);
  return page === null ? null : `${page}/pull/${pr}`;
}

export function pullTab(number: number, repo?: string): Extract<PanelTab, { kind: "pull" }> {
  const away = awayRepo(repo);
  return { kind: "pull", number, ...(away === undefined ? {} : { repo: away }) };
}

/** The repository's key to draw beside a pull request, or null in a project of one, where it would say nothing. */
export function pullRepo(repo: string | undefined): string | null {
  return current.length < 2 ? null : (repo ?? current.find((entry) => entry.home)?.key ?? null);
}

/** The same for a ticket, where an absent repository means nobody can tell. */
export function ticketRepo(repo: string | undefined): string | null {
  return current.length < 2 ? null : (repo ?? null);
}
