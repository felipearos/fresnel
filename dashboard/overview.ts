/**
 * The overview projection behind `GET /api/loops` (#67): the full `Dashboard`
 * cut to what the overview draws (see `DashboardOverview` in contracts.ts).
 *
 * Pure, and it builds new objects rather than deleting keys: the adapter may
 * hand the same dashboard to the next request, including `GET /api/dashboard`,
 * which must still see every field. The dropped fields are destructured out,
 * so they are gone from the JSON body and not only from the type. It imports
 * only `./contracts`: the route table, which the Vercel function and the UI
 * bundle, calls it.
 */
import {
  OVERVIEW_RECENT_ROWS,
  doctors,
  type CiHealthRead,
  type Dashboard,
  type DashboardLoop,
  type DashboardOverview,
  type FrontierOverviewRead,
  type FrontierRead,
  type LearningsRead,
  type MainCiView,
  type OverviewLoop,
  type OverviewPresenceView,
  type PresenceView,
} from "./contracts";

/** `recent` is oldest-first, so the newest rows are its tail, kept in order. */
export const overviewPresenceOf = (presence: PresenceView): OverviewPresenceView => ({
  ...presence,
  recent: presence.recent.slice(-OVERVIEW_RECENT_ROWS),
  recentTotal: presence.recent.length,
});

// `== null` rather than `=== null` here and below: the remote dashboard
// projects a pushed snapshot it parsed as untyped JSON, and a field a partial
// body leaves out must read as unknown, not fail the request with a 500.
export const overviewLoopOf = (loop: DashboardLoop): OverviewLoop => ({
  ...loop,
  presence: loop.presence == null ? null : overviewPresenceOf(loop.presence),
});

export const frontierOverviewOf = (frontier: FrontierRead): FrontierOverviewRead => {
  const { prs: _prs, pulls: _pulls, pullsProblem: _pullsProblem, trails: _trails, view, ...rest } = frontier;
  if (view == null) return { ...rest, view: null };
  const { tree: _tree, ...buckets } = view;
  return { ...rest, view: buckets };
};

/** Main as one read of a CI store says it; what a partial body leaves out is unread, never green. */
const mainStateOf = (read: CiHealthRead | null | undefined): MainCiView["state"] => read?.view?.main?.state ?? "unread";

/**
 * Main in each repository of the project, by the rules the CI page draws it
 * by: the home one only with a ci-doctor on the roster, since an old store
 * outlives the doctor that wrote it, and another one unless no doctor has
 * said a word of its main.
 */
export function mainCiOf({ loops, ciHealth, ciHealthOf }: Pick<Dashboard, "loops" | "ciHealth" | "ciHealthOf">): MainCiView[] {
  const home: MainCiView[] = doctors(loops).length === 0 ? [] : [{ repo: null, state: mainStateOf(ciHealth) }];
  const others = (ciHealthOf ?? []).map(({ repo, read }): MainCiView => ({ repo, state: mainStateOf(read) }));
  return [...home, ...others.filter(({ state }) => state !== "unknown")];
}

const openLearningsOf = (learnings: LearningsRead | null | undefined): number | null =>
  learnings == null ? null : learnings.sources.reduce((sum, { entries }) => sum + (entries?.length ?? 0), 0);

export function overviewOf(dashboard: Dashboard): DashboardOverview {
  const { learnings, ciHealth: _ciHealth, ciHealthOf: _ciHealthOf, loops, frontier, ...rest } = dashboard;
  return {
    ...rest,
    loops: loops.map(overviewLoopOf),
    frontier: frontier == null ? null : frontierOverviewOf(frontier),
    mainCi: mainCiOf(dashboard),
    openLearnings: openLearningsOf(learnings),
  };
}
