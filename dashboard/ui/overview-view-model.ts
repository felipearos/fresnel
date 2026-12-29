/**
 * What a page drawn from the overview read (`GET /api/loops`) shows while it
 * has no data (#614): a first read that failed says so, and a project that is
 * not set up says where its setup stands, instead of loading for ever. The
 * agents, backlog, ownership and reconciliation pages and the sidebar's Loops
 * group ask `overviewView`, a loop's page `loopPageView`. Pure, so the choice is
 * pinned in node rather than in a `.tsx` no test compiles.
 */
import { fullListView, type FullListView } from "./full-lists-model";
import type { SetupStamp } from "./onboarding-model";
import type { Read } from "./query-reads";

/** What stands in a page's place when it has no data and is not loading. */
export type OverviewProblem = { kind: "error"; message: string } | { kind: "not-ready"; setup: SetupStamp };

export type OverviewView<T> = FullListView<T> | OverviewProblem;

/**
 * Data wins, also the last answer through a failed poll. Without it, a
 * project that is not ready says so before any failure or skeleton: its reads
 * fail by design until the config lands.
 */
export function overviewView<T>(read: Read<T>, setup: SetupStamp | null): OverviewView<T> {
  const view = fullListView(read);
  return view.kind !== "data" && setup !== null ? { kind: "not-ready", setup } : view;
}

/**
 * Narrow a read to a part of its data. A part the data does not have reads as
 * a 404, the way the per-loop endpoint answers a loop the roster does not
 * list; also when the data was kept through a failed poll, since the roster
 * it holds is still the last one known.
 */
export function rowRead<T, U>(read: Read<T>, pick: (data: T) => U | null): Read<U> {
  if (read.state === "loading") return read;
  if (read.state === "error" && read.data === null) return { ...read, data: null };
  const data = pick(read.data as T);
  return data === null ? { state: "error", message: "HTTP 404", status: 404, data: null } : { ...read, data };
}

export type LoopPageView<R> =
  | { kind: "loading" }
  | { kind: "missing" }
  | OverviewProblem
  /** `problem`: why the loop's own panel could not be read, drawn above the page. */
  | { kind: "data"; data: R; problem: string | null };

/**
 * The loop page, from the loop's row of the overview and its own panel read.
 * The row draws the page. A panel that failed its first read leaves the
 * overview's capped rows on screen on purpose (#67), so it is only a notice
 * there; without a row it is what tells a missing loop from a slow roster.
 */
export function loopPageView<R>(row: Read<R>, panel: Read<unknown>, setup: SetupStamp | null): LoopPageView<R> {
  const panelView = fullListView(panel);
  const panelProblem = panelView.kind === "error" ? panelView.message : null;
  const panelMissing = panelProblem !== null && panel.state === "error" && panel.status === 404;

  if (row.state !== "loading" && row.data !== null) {
    return { kind: "data", data: row.data, problem: panelMissing ? null : panelProblem };
  }
  if (row.state === "error" && row.status === 404) return { kind: "missing" };
  if (setup !== null) return { kind: "not-ready", setup };
  if (panelMissing) return { kind: "missing" };
  if (row.state === "error") return { kind: "error", message: row.message };
  if (panelProblem !== null) return { kind: "error", message: panelProblem };
  return { kind: "loading" };
}
