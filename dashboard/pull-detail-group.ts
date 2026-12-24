/**
 * The side panel's PR tab as registry decisions (#350). Each handler reads
 * `number` from the query (a 400 refusal unless it is a PR number) and, in a
 * project of several repositories, `repo` (the home one without it, #925), then
 * answers the adapter's PR or patch; a PR or patch gh could not read is a 502
 * refusal carrying its problem, since the page's Query layer keeps the last
 * good answer over a refusal but would replace it with a 200. The dispatcher
 * owns the path and the 405. Without an adapter neither row is served.
 */
import type { PullDetailView } from "./contracts";
import type { PullDetailAdapter } from "./pull-detail-adapter";
import { NOT_SERVED, type RouteWorld } from "./route-table";

type PullDetailRows = Pick<RouteWorld, "GET /api/pull" | "GET /api/pull/diff">;

const NUMBER = /^[1-9][0-9]{0,8}$/;
const BAD_NUMBER = { status: 400, error: "number must be a pull request number" } as const;

const NO_REPOSITORY = { status: 404, error: "this project has no such repository" } as const;

const numberOf = (search: URLSearchParams): number | null => {
  const raw = search.get("number") ?? "";
  return NUMBER.test(raw) ? Number(raw) : null;
};

/** The adapter of the repository with this key, or null when the project has none by it. */
export type PullsOf = (repo: string) => PullDetailAdapter | null;

export function pullDetailGroup(pulls: PullDetailAdapter | undefined, pullsOf: PullsOf = () => null): PullDetailRows {
  if (pulls === undefined) return { "GET /api/pull": NOT_SERVED, "GET /api/pull/diff": NOT_SERVED };
  const adapterFor = (search: URLSearchParams): PullDetailAdapter | null => {
    const repo = search.get("repo");
    return repo === null ? pulls : pullsOf(repo);
  };
  return {
    "GET /api/pull": async ({ search }) => {
      const number = numberOf(search);
      if (number === null) return BAD_NUMBER;
      const adapter = adapterFor(search);
      if (adapter === null) return NO_REPOSITORY;
      const view = await adapter.view(number);
      // A view gh could not read carries only its problem: an upstream failure, not a PR.
      if ("problem" in view && !("number" in view)) return { status: 502, error: view.problem };
      return { body: view as PullDetailView };
    },
    "GET /api/pull/diff": async ({ search }) => {
      const number = numberOf(search);
      if (number === null) return BAD_NUMBER;
      const adapter = adapterFor(search);
      if (adapter === null) return NO_REPOSITORY;
      const diff = await adapter.diff(number);
      if ("problem" in diff) return { status: 502, error: diff.problem };
      return { body: diff };
    },
  };
}
