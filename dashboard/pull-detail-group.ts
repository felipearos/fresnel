/**
 * The side panel's PR tab as registry decisions (#350). Each handler reads
 * `number` from the query (a 400 refusal unless it is a PR number), then
 * answers the adapter's PR or patch; a PR gh could not read is a 502 refusal
 * carrying its problem. The dispatcher owns the path and the 405. Without an
 * adapter both rows fall through to the chain, which then answers neither.
 */
import type { PullDetailView } from "./contracts";
import type { PullDetailAdapter } from "./pull-detail-adapter";
import { FALL_THROUGH, type RouteWorld } from "./route-table";

type PullDetailRows = Pick<RouteWorld, "GET /api/pull" | "GET /api/pull/diff">;

const NUMBER = /^[1-9][0-9]{0,8}$/;
const BAD_NUMBER = { status: 400, error: "number must be a pull request number" } as const;

const numberOf = (search: URLSearchParams): number | null => {
  const raw = search.get("number") ?? "";
  return NUMBER.test(raw) ? Number(raw) : null;
};

export function pullDetailGroup(pulls: PullDetailAdapter | undefined): PullDetailRows {
  if (pulls === undefined) return { "GET /api/pull": FALL_THROUGH, "GET /api/pull/diff": FALL_THROUGH };
  return {
    "GET /api/pull": async ({ search }) => {
      const number = numberOf(search);
      if (number === null) return BAD_NUMBER;
      const view = await pulls.view(number);
      // A view gh could not read carries only its problem: an upstream failure, not a PR.
      if ("problem" in view && !("number" in view)) return { status: 502, error: view.problem };
      return { body: view as PullDetailView };
    },
    "GET /api/pull/diff": async ({ search }) => {
      const number = numberOf(search);
      if (number === null) return BAD_NUMBER;
      return { body: await pulls.diff(number) };
    },
  };
}
