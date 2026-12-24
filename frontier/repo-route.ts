/**
 * Which repository of a project a ticket is built in (#918).
 *
 * One rule, read from the ticket's labels and never guessed: exactly one of the
 * project's repository labels sends it to that repository. None, two, or a
 * `repo:*` label the project does not know is a reason to leave the ticket
 * alone and say why. The parent's label is not inherited and no repository is a
 * default: a wrong guess builds the ticket in the wrong place.
 *
 * Once claimed, the claim decides and not the label, so a label edited halfway
 * does not move the work. A project of one repository has no scope (null), and
 * every ticket is `here`, labelled or not.
 */
import { leaseStatus, type ClaimLease } from "../claims/claim-lease";
import { membershipOf, ProjectUnreadableError } from "../projects/project-file";
import { repoConfigText } from "../projects/repo-config";

export interface RouteRepo {
  key: string;
  slug: string;
  label: string;
  /** Its clone is there, says it belongs to this project and has a Ralph config: something can build a ticket sent to it. */
  ready: boolean;
}

/** The repositories of a project, as one of its checkouts sees them. */
export interface RepoScope {
  /** The key of the checkout's own repository. */
  own: string;
  home: string;
  repos: readonly RouteRepo[];
}

export type RepoRoute =
  | { kind: "here"; repo: string | null }
  | { kind: "elsewhere"; repo: string }
  /** Nothing may claim it. `why` is one plain clause, for the operator. */
  | { kind: "unclear"; why: string };

const HERE: RepoRoute = { kind: "here", repo: null };

/** The scope of the checkout at `root`, or null in a project of one repository. Throws when its project cannot be read. */
export function repoScopeOf(root: string, env: Record<string, string | undefined> = process.env): RepoScope | null {
  const membership = membershipOf(root, env);
  if (membership.kind === "none") return null;
  if (membership.kind === "unreadable") throw new ProjectUnreadableError(membership.reason);
  const { project, repo } = membership;
  if (project.repos.length < 2) return null;
  const ready = (key: string, path: string): boolean => {
    const there = membershipOf(path, env);
    if (there.kind !== "member" || there.project.id !== project.id || there.repo.key !== key) return false;
    // This checkout read its own config to get here.
    return key === repo.key || repoConfigText(path) !== null;
  };
  return {
    own: repo.key,
    home: project.home,
    repos: project.repos.map(({ key, path, slug, label }) => ({ key, slug, label, ready: ready(key, path) })),
  };
}

/**
 * The labels of a ticket a role files about its own repository (a red `main`, a
 * finding on a pull request): that repository's, or none in a project of one.
 * Never throws: with none, the ticket waits for a person to route it.
 */
export function ownRepoLabels(root: string, env: Record<string, string | undefined> = process.env): string[] {
  const membership = membershipOf(root, env);
  return membership.kind === "member" && membership.project.repos.length > 1 ? [membership.repo.label] : [];
}

const routeTo = (scope: RepoScope, key: string): RepoRoute =>
  key === scope.own ? { kind: "here", repo: key } : { kind: "elsewhere", repo: key };

/** Where a ticket with these labels is built. Labels compare in any letter case, as the trackers do. */
export function repoRouteOf(labels: Iterable<string>, scope: RepoScope | null): RepoRoute {
  if (scope === null) return HERE;
  const named = new Set<RouteRepo>();
  const unknown = new Set<string>();
  for (const label of labels) {
    const name = label.trim().toLowerCase();
    const repo = scope.repos.find((entry) => entry.label.toLowerCase() === name);
    if (repo !== undefined) named.add(repo);
    else if (name.startsWith("repo:")) unknown.add(label);
  }
  if (unknown.size > 0) return { kind: "unclear", why: `${[...unknown].join(" and ")} is not a repository of this project` };
  if (named.size > 1) return { kind: "unclear", why: `more than one repository label: ${[...named].map((repo) => repo.label).join(" and ")}` };
  const [repo] = named;
  if (repo === undefined) return { kind: "unclear", why: `no repository label: add ${scope.repos.map((entry) => entry.label).join(" or ")}` };
  if (!repo.ready) return { kind: "unclear", why: `repository ${repo.key} is not set up on this host` };
  return routeTo(scope, repo.key);
}

/**
 * Where a ticket's work is, for one somebody may hold: where `lease` was taken
 * when its claim label is still on the ticket, else what the labels say. A
 * lease with no repository is from before the project had a second one, so it
 * is the home repository's.
 */
export function claimedRouteOf(labels: ReadonlySet<string>, scope: RepoScope | null, lease: ClaimLease | null | undefined): RepoRoute {
  if (scope === null) return HERE;
  if (lease && labels.has(lease.claim)) return routeTo(scope, lease.repo ?? scope.home);
  return repoRouteOf(labels, scope);
}

/** `claimedRouteOf` for the frontier: a lapsed lease is a claim anybody may take over, so the labels decide again. */
export function frontierRouteOf(labels: ReadonlySet<string>, scope: RepoScope | null, lease: ClaimLease | null, nowMs: number): RepoRoute {
  if (scope === null) return HERE;
  return claimedRouteOf(labels, scope, lease !== null && leaseStatus(lease, { nowMs }) !== "expired" ? lease : null);
}

/** Why a checkout may not claim a ticket with this route, or null when it may. */
export function routeObstruction(route: RepoRoute | undefined): string | null {
  if (route === undefined || route.kind === "here") return null;
  return route.kind === "elsewhere" ? `built in repository ${route.repo}` : route.why;
}

/**
 * Of the open tickets carrying a loop's claim label `claim`, the ones it left
 * unfinished in this checkout's repository. One claimed elsewhere is that
 * repository's supervisor's to resume. One nobody can place is resumed by no
 * one, and `say` hears about it: building it here would be a guess.
 *
 * `labelsOf` is asked only about a claim with no lease of its own, so the usual
 * answer costs the tracker nothing. It may throw: an unread claim is not "none".
 */
export async function claimsHere<T extends { number: number }>(
  issues: readonly T[],
  claim: string,
  scope: RepoScope | null,
  io: {
    leases: () => Readonly<Record<string, ClaimLease>>;
    labelsOf: (number: number) => Promise<readonly string[]>;
    say: (line: string) => void;
  },
): Promise<T[]> {
  if (scope === null || issues.length === 0) return [...issues];
  const leases = io.leases();
  const here: T[] = [];
  for (const issue of issues) {
    const lease = leases[String(issue.number)];
    const labels = lease?.claim === claim ? [claim] : await io.labelsOf(issue.number);
    const route = claimedRouteOf(new Set(labels), scope, lease);
    if (route.kind === "here") here.push(issue);
    if (route.kind === "unclear") {
      io.say(`#${issue.number} carries ${claim}, and nothing says which repository it is built in (${route.why}); not resuming it`);
    }
  }
  return here;
}

/** The plan's closure parents this checkout may close. Closing one is a claim like any other, so its label says where. */
export function parentsHere(
  parents: readonly number[],
  open: readonly { number: number; labels?: readonly string[] }[],
  scope: RepoScope | null,
): number[] {
  if (scope === null) return [...parents];
  const labels = new Map(open.map((issue) => [issue.number, issue.labels ?? []]));
  return parents.filter((number) => repoRouteOf(labels.get(number) ?? [], scope).kind === "here");
}
