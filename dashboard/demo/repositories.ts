/**
 * The `kitchen-sink` project's repositories (#925): `api`, its home, and
 * beside it every state another one can be in. `web` is shown from an earlier
 * read, since its latest failed, and `docs` could not be read at all.
 *
 * Browser-safe, like the rest of the showcase.
 */
import { emptyCiHealthView } from "../ci-health-fold";
import {
  CI_RETRY_PER_DAY_DEFAULT,
  type FrontierRead,
  type FrontierTicket,
  type FrontierTreeNode,
  type FrontierView,
  type ProjectReposView,
  type ProjectSetupView,
  type PullRowView,
  type RepositoryCiHealth,
  type StuckReason,
} from "../contracts";
import { MINUTE, HOUR } from "./sim";

/** The tickets `web` builds: ready ones, one an agent has in flight there, one it gave up on, and one blocked by an `api` ticket. */
const WEB: ReadonlySet<number> = new Set([4113, 4114, 4118, 4155, 4156]);
/** What is asked of whoever filed a ticket nobody can place, as the frontier words it. */
const UNPLACED: ReadonlyMap<number, string> = new Map([
  [4153, "more than one repository label: repo:api and repo:web"],
  [4154, "no repository label: add repo:api or repo:web or repo:docs"],
]);
/** Untriaged: nobody has labelled them at all yet, which is no fault of theirs. */
const UNLABELLED: ReadonlySet<number> = new Set([4132, 4134]);

const TITLES: Record<number, string> = {
  4154: "Explain the export limits where people meet them",
  4155: "Remember the last tab on every device",
  4156: "Move the web client to the new sign-in page",
};

const place = <T extends FrontierTicket>(ticket: T): T => {
  if (UNPLACED.has(ticket.number) || UNLABELLED.has(ticket.number)) return ticket;
  return { ...ticket, repo: WEB.has(ticket.number) ? "web" : "api" };
};

/** Its loops are at the cap, so its idle coders say what holds them. */
export const SHOWCASE_CAP = { max: 6, open: 6, pulls: 5, claims: 1 };

/** The showcase's backlog, with each ticket in its repository and the ones only a second repository makes possible. */
function placed(view: FrontierView, ago: (ms: number) => string): FrontierView {
  const own = (number: number): FrontierTicket => ({ number, title: TITLES[number]! });
  const node = (number: number, over: Partial<FrontierTreeNode>): FrontierTreeNode => ({ ...own(number), state: "open", stuck: null, detail: null, otherBlockers: [], heldBy: null, frees: 0, human: null, children: [], ...over });
  const lone = (root: FrontierTreeNode): FrontierView["tree"][number] => ({ spec: null, under: null, subSpecs: [], total: 1, complete: false, specStillOpen: false, roots: [root] });
  const walk = (each: FrontierTreeNode): FrontierTreeNode => ({ ...place(each), children: each.children.map(walk) });
  const stuck: StuckReason = { ...own(4156), kind: "other", reason: "the new sign-in page is not deployed to staging yet", pr: 311, migration: null, at: ago(7 * HOUR), park: null };
  const unplaced = [...UNPLACED].filter(([number]) => !view.human.some((ticket) => ticket.number === number));
  return {
    ...view,
    cap: SHOWCASE_CAP,
    ready: view.ready.map((group) => ({ ...group, tickets: group.tickets.map(place) })),
    occupied: view.occupied.map(place),
    // `wes` is at work there; its supervisor at home waits its turn.
    inFlight: [...view.inFlight.filter((ticket) => ticket.number !== 4155), { ...own(4155), loop: "wes", claim: "wes-wip", queued: true }].map(place),
    blocked: view.blocked.map(place),
    stuck: [...view.stuck, { ...own(4156), label: "wes-blocked" }].map(place),
    stuckReasons: [...view.stuckReasons, stuck].map(place),
    tree: [
      // The home backlog has it too, as `inFlight` above: a ticket is in the tree once.
      ...view.tree.filter((group) => !group.roots.some((root) => root.number === 4155)),
      lone(node(4155, { state: "in-flight", detail: "wes-wip" })),
      lone(node(4156, { state: "blocked", stuck: "wes-blocked" })),
      ...unplaced.map(([number, detail]) => lone(node(number, { human: "no-repository", detail }))),
    ].map((group) => ({ ...group, roots: group.roots.map(walk) })),
    human: [...view.human, ...unplaced.map(([number, detail]) => ({ ...own(number), reason: "no-repository" as const, detail }))],
  };
}

/** `web`'s open pull requests: one shares its number with an `api` one, and the two are not the same. */
function webPulls(ago: (ms: number) => string): PullRowView[] {
  const row = (number: number, title: string, over: Partial<PullRowView>): PullRowView => ({ number, title, repo: "web", state: "green", draft: false, head: "", author: "example-bot", review: null, additions: 40, deletions: 8, closes: [], updatedAt: ago(20 * MINUTE), ...over });
  return [
    row(7102, TITLES[4155]!, { state: "testing", head: "wes/4155-remember-the-last-tab-on-every-device", additions: 133, deletions: 17, closes: [4155], updatedAt: ago(6 * MINUTE) }),
    row(311, TITLES[4156]!, { state: "failing", head: "wes/4156-move-the-web-client-to-the-new-sign-in", draft: true, closes: [4156], updatedAt: ago(7 * HOUR) }),
    row(309, "Name the empty states", { head: "noor/empty-states", author: "noor", review: "approved", updatedAt: ago(26 * HOUR) }),
  ];
}

/** The home repository's read as the whole project's: the others' rows beside its own, and how each was read. */
export function inRepositories(read: FrontierRead, repoUrl: string, ago: (ms: number) => string): FrontierRead {
  const owner = repoUrl.replace(/^https:\/\/github\.com\//, "").replace(/\/.*$/, "");
  const repo = (key: string, over: { home?: boolean; url?: string; problem?: string; staleSince?: string } = {}) => {
    const slug = over.url?.replace("https://github.com/", "") ?? `${owner}/kitchen-sink-${key}`;
    return { key, slug, home: over.home ?? false, url: over.url ?? `https://github.com/${slug}`, problem: over.problem ?? null, staleSince: over.staleSince ?? null };
  };
  return {
    ...read,
    view: read.view === null ? null : placed(read.view, ago),
    prs: [
      ...(read.prs ?? []),
      { issue: 4155, pr: 7102, repo: "web", state: "testing", draft: false, mergedAt: null },
      { issue: 4156, pr: 311, repo: "web", state: "failing", draft: true, mergedAt: null },
    ],
    pulls: [...(read.pulls ?? []), ...webPulls(ago)].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")),
    pullsProblem: "docs: gh: Could not resolve to a Repository with the name 'example-org/kitchen-sink-docs'.",
    repos: [
      repo("api", { home: true, url: repoUrl }),
      repo("web", { problem: "the tracker did not answer within 60 s", staleSince: ago(9 * MINUTE) }),
      repo("docs", { problem: "its checkout /home/demo/kitchen-sink-docs is gone" }),
    ],
  };
}

/** The other repositories' CI: `web`'s doctor sees a green main, and no doctor has read `docs`. */
export function repositoriesCi(nowMs: number, ago: (ms: number) => string): RepositoryCiHealth[] {
  const empty = emptyCiHealthView(CI_RETRY_PER_DAY_DEFAULT, nowMs);
  const readAt = ago(0);
  return [
    { repo: "web", read: { readAt, view: { ...empty, main: { state: "green", since: ago(31 * HOUR), build: 2_214 } }, problem: null } },
    { repo: "docs", read: { readAt, view: empty, problem: null } },
  ];
}

/** The Settings page's list: `docs` is the one whose setup nobody can tell, since its checkout is gone. */
export function showcaseRepos(slug: string, path: string, setup: ProjectSetupView): ProjectReposView {
  const row = (key: string) => ({ key, slug: `${slug}-${key}`, label: `repo:${key}`, path: `${path}-${key}`, home: false, setup, problem: null });
  return {
    name: "Kitchen sink",
    cap: SHOWCASE_CAP.max,
    repos: [{ ...row("api"), slug, path, home: true }, row("web"), { ...row("docs"), setup: null, problem: `no directory at ${path}-docs` }],
  };
}
