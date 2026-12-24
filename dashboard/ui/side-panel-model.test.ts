import { describe, expect, it } from "vitest";

import type { FrontierTreeNode, FrontierView, PullRowView } from "../contracts";
import type { ActorLoop } from "./blocked-model";
import {
  closeTab,
  doneTicketTitle,
  focusAfterClose,
  INITIAL_PANEL,
  loopOfPull,
  matches,
  openTab,
  pageHasPanel,
  pullGroupOf,
  pullGroups,
  restorePanel,
  shortAge,
  tabKeyTarget,
  ticketRows,
  type PanelState,
} from "./side-panel-model";

const NOW = Date.parse("2026-12-01T20:00:00Z");

const LOOPS: ActorLoop[] = [
  { loop: "acme-loop", role: "coder", supervisor: "alive" },
  { loop: "rafa", role: "coder", supervisor: "alive" },
  { loop: "acme-doctor", role: "ci-doctor", supervisor: "alive" },
];

const node = (number: number, state: FrontierTreeNode["state"], extra: Partial<FrontierTreeNode> = {}): FrontierTreeNode => ({
  number,
  title: `ticket ${number}`,
  state,
  stuck: null,
  detail: null,
  otherBlockers: [],
  heldBy: null,
  frees: 0,
  human: null,
  children: [],
  ...extra,
});

const view = (roots: FrontierTreeNode[], extra: Partial<FrontierView> = {}): FrontierView => ({
  ready: [],
  occupied: [],
  specs: [],
  inFlight: [],
  blocked: [],
  gates: [],
  stuck: [],
  tree: [{ spec: { number: 1, title: "spec", state: null, detail: null, stuck: null, blockers: [] }, under: null, subSpecs: [], total: roots.length, complete: false, specStillOpen: true, roots }],
  stuckReasons: [],
  untriaged: [],
  triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
  human: [],
  dropped: [],
  ...extra,
});

const pull = (number: number, extra: Partial<PullRowView> = {}): PullRowView => ({
  number,
  title: `pr ${number}`,
  state: "green",
  draft: false,
  head: `ralph/${number}`,
  author: "example-bot",
  review: null,
  additions: 1,
  deletions: 0,
  closes: [],
  updatedAt: null,
  ...extra,
});

describe("the panel's tabs", () => {
  it("opens the Tickets and PRs lists first, closed", () => {
    expect(INITIAL_PANEL).toEqual({ open: false, tabs: [{ kind: "tickets" }, { kind: "pulls" }], active: 0 });
  });

  it("adds a ticket or PR as its own tab, and focuses it instead when it is already open", () => {
    const once = openTab(INITIAL_PANEL, { kind: "pull", number: 812 });
    expect(once).toEqual({ open: true, tabs: [...INITIAL_PANEL.tabs, { kind: "pull", number: 812 }], active: 2 });
    const back = openTab({ ...once, active: 0 }, { kind: "pull", number: 812 });
    expect(back.tabs).toHaveLength(3);
    expect(back.active).toBe(2);
    expect(openTab(once, { kind: "ticket", number: 812 }).tabs).toHaveLength(4);
  });

  it("moves focus to the neighbour when the shown tab closes, and keeps it otherwise", () => {
    const three: PanelState = { open: true, tabs: [{ kind: "tickets" }, { kind: "pulls" }, { kind: "pull", number: 1 }], active: 2 };
    expect(closeTab(three, 2).active).toBe(1);
    expect(closeTab({ ...three, active: 1 }, 1).active).toBe(1);
    expect(closeTab({ ...three, active: 2 }, 0).active).toBe(1);
    expect(closeTab({ ...three, active: 0 }, 2).active).toBe(0);
    expect(closeTab({ open: true, tabs: [{ kind: "tickets" }], active: 0 }, 0)).toEqual({ open: true, tabs: [], active: null });
  });

  it("names the tab that takes focus after a close, or the launcher when none is left", () => {
    const tabs: PanelState["tabs"] = [{ kind: "tickets" }, { kind: "pulls" }, { kind: "pull", number: 1 }];
    const closing = (index: number) => focusAfterClose(closeTab({ open: true, tabs, active: index }, index));
    expect(closing(0)).toBe(0);
    expect(closing(1)).toBe(1);
    expect(closing(2)).toBe(1);
    // Closing a tab that is not the shown one: focus goes to the shown one, at its new index.
    expect(focusAfterClose(closeTab({ open: true, tabs, active: 2 }, 0))).toBe(1);
    expect(focusAfterClose(closeTab({ open: true, tabs: [{ kind: "tickets" }], active: 0 }, 0))).toBe("launcher");
  });

  it("moves with the arrows, wrapping, and jumps with Home and End", () => {
    expect(tabKeyTarget("ArrowLeft", 1, 3)).toBe(0);
    expect(tabKeyTarget("ArrowRight", 1, 3)).toBe(2);
    expect(tabKeyTarget("ArrowLeft", 0, 3)).toBe(2);
    expect(tabKeyTarget("ArrowRight", 2, 3)).toBe(0);
    expect(tabKeyTarget("Home", 2, 3)).toBe(0);
    expect(tabKeyTarget("End", 0, 3)).toBe(2);
  });

  it("stays on a single tab, and moves nowhere with no tab or on another key", () => {
    for (const key of ["ArrowLeft", "ArrowRight", "Home", "End"]) {
      expect(tabKeyTarget(key, 0, 1), key).toBe(0);
      expect(tabKeyTarget(key, 0, 0), key).toBeNull();
    }
    expect(tabKeyTarget("ArrowDown", 1, 3)).toBeNull();
    expect(tabKeyTarget("a", 1, 3)).toBeNull();
  });

  it("restores a saved state, and falls back on a malformed one", () => {
    const saved: PanelState = { open: true, tabs: [{ kind: "pulls" }, { kind: "ticket", number: 4 }], active: 1 };
    expect(restorePanel(JSON.stringify(saved))).toEqual(saved);
    expect(restorePanel(null)).toEqual(INITIAL_PANEL);
    expect(restorePanel("{not json")).toEqual(INITIAL_PANEL);
    expect(restorePanel(JSON.stringify({ open: true, tabs: [{ kind: "ticket" }, { kind: "pulls" }], active: 7 }))).toEqual({
      open: true,
      tabs: [{ kind: "pulls" }],
      active: 0,
    });
  });
});

describe("the ticket list", () => {
  it("groups the open tickets by what they need, operator first, and leaves closed ones out", () => {
    const rows = ticketRows(
      view(
        [
          node(10, "ready"),
          node(11, "in-flight", { children: [node(12, "blocked"), node(13, "done")] }),
          node(14, "open", { human: "needs-info" }),
          node(15, "occupied"),
          node(16, "open"),
        ],
        { inFlight: [{ number: 11, title: "ticket 11", loop: "acme-loop", claim: "acme-loop-wip", queued: false }], blocked: [{ number: 12, title: "ticket 12", blockers: [11], stuck: null }] },
      ),
      [{ issue: 11, pr: 812, state: "failing", draft: false, mergedAt: null }],
      LOOPS,
      NOW,
    );
    expect(rows.map((row) => [row.number, row.group])).toEqual([
      [14, "needs-you"],
      [12, "blocked"],
      [11, "in-flight"],
      [10, "ready"],
      [15, "ready"],
      [16, "waiting"],
    ]);
    const working = rows.find((row) => row.number === 11);
    expect(working?.loop).toBe("acme-loop");
    expect(working?.pull?.pr).toBe(812);
    expect(working?.spec).toEqual({ number: 1, title: "spec" });
    expect(rows.find((row) => row.number === 12)?.blockers).toEqual([11]);
  });

  it("puts a stuck ticket under Needs you, and under Blocked when somebody else acts on it, whatever its state", () => {
    const flake = { number: 21, title: "ticket 21", kind: "ci-flake" as const, reason: "flaky", pr: null, migration: null, at: null, park: null };
    const rows = ticketRows(
      view([node(20, "ready", { stuck: "acme-loop-blocked" }), node(21, "ready", { stuck: "acme-loop-blocked" }), node(22, "ready")], {
        // 22's label was not read with its row: the block record alone holds it.
        stuckReasons: [flake, { ...flake, number: 22 }],
      }),
      null,
      LOOPS,
      NOW,
    );
    expect(rows.map((row) => [row.number, row.group, row.act?.who])).toEqual([
      [20, "needs-you", "you"],
      [21, "blocked", "doctor"],
      [22, "blocked", "doctor"],
    ]);
  });

  it("gives a ticket of the operator's a row when neither the tree nor the claims hold it", () => {
    const rows = ticketRows(
      view([node(10, "ready")], {
        human: [{ number: 50, title: "ask", reason: "needs-info" }],
        blocked: [
          { number: 51, title: "stuck behind", blockers: [10], stuck: "acme-loop-blocked" },
          // Not the operator's, and nothing here draws it today either.
          { number: 52, title: "behind", blockers: [10], stuck: null },
        ],
      }),
      null,
      LOOPS,
      NOW,
    );
    expect(rows).toMatchObject([
      { number: 50, title: "ask", group: "needs-you", state: "open", human: "needs-info", stuck: null, blockers: [] },
      { number: 51, title: "stuck behind", group: "needs-you", state: "blocked", stuck: "acme-loop-blocked", blockers: [10] },
      { number: 10, group: "ready", act: null },
    ]);
  });

  it("lists an open spec as a ticket of its own, even with no open children", () => {
    const specOnly: FrontierView = {
      ...view([]),
      tree: [{ spec: { number: 40, title: "a spec", state: "in-flight", detail: null, stuck: null, blockers: [] }, under: null, subSpecs: [], total: 0, complete: false, specStillOpen: true, roots: [] }],
    };
    expect(ticketRows(specOnly, null, LOOPS, NOW).map((row) => [row.number, row.group, row.spec])).toEqual([[40, "in-flight", null]]);
    const doneSpec: FrontierView = { ...specOnly, tree: [{ ...specOnly.tree[0]!, spec: { ...specOnly.tree[0]!.spec!, state: "done" } }] };
    expect(ticketRows(doneSpec, null, LOOPS, NOW)).toEqual([]);
  });

  it("lists a ticket the tree repeats only once", () => {
    expect(ticketRows(view([node(30, "ready"), node(31, "open", { children: [node(30, "ready")] })]), null, LOOPS, NOW)).toHaveLength(2);
  });
});

describe("the PR list", () => {
  it("groups the open PRs by what they need and drops empty groups", () => {
    const groups = pullGroups([pull(1, { state: "failing" }), pull(2), pull(3, { draft: true, state: "failing" }), pull(4, { state: "queued" })]);
    expect(groups.map((entry) => [entry.group, entry.rows.map((row) => row.number)])).toEqual([
      ["failing", [1]],
      ["ready", [2, 4]],
      ["drafts", [3]],
    ]);
  });

  it("keeps a green PR whose review is still owed out of Ready to merge", () => {
    expect(pullGroupOf(pull(1, { review: "changes-requested" }))).toBe("review");
    expect(pullGroupOf(pull(2, { review: "review-required" }))).toBe("review");
    expect(pullGroupOf(pull(3, { review: "approved" }))).toBe("ready");
    // In the merge queue it is already past review.
    expect(pullGroupOf(pull(4, { state: "queued", review: "review-required" }))).toBe("ready");
  });

  it("files a PR with no checks reported under No checks, not Testing", () => {
    expect(pullGroupOf(pull(1, { state: "open" }))).toBe("unchecked");
    expect(pullGroupOf(pull(2, { state: "testing" }))).toBe("testing");
  });
});

describe("what the backlog alone knows (#862)", () => {
  it("lists a ticket in flight that no spec's tree holds, once", () => {
    const inFlight = [12, 14].map((number) => ({ number, title: `flying ${number}`, loop: "rafa", claim: "rafa-wip", queued: true }));
    const rows = ticketRows(view([node(12, "in-flight")], { inFlight }), null, LOOPS, NOW);
    expect(rows.map(({ number, title, loop, group }) => [number, title, loop, group])).toEqual([
      [12, "ticket 12", "rafa", "in-flight"],
      [14, "flying 14", "rafa", "in-flight"],
    ]);
  });

  it("finds a closed ticket's title anywhere in the tree, and no open or unknown one", () => {
    const tree = view([node(2, "ready", { children: [node(3, "done", { title: "Shipped" })] })]);
    expect(doneTicketTitle(tree, 3)).toBe("Shipped");
    expect(doneTicketTitle(tree, 2)).toBeNull();
    expect(doneTicketTitle(tree, 99)).toBeNull();
  });

  it("finds a closed spec's title", () => {
    const tree = view([]);
    tree.tree[0]!.spec = { ...tree.tree[0]!.spec!, state: "done", title: "The spec" };
    expect(doneTicketTitle(tree, 1)).toBe("The spec");
  });

  const flying = view([node(12, "in-flight"), node(13, "ready")], {
    inFlight: [{ number: 12, loop: "rafa" }] as unknown as FrontierView["inFlight"],
  });

  it("names the loop whose ticket the pull request closes", () => {
    expect(loopOfPull(pull(40, { closes: [12], head: "fix" }), ticketRows(flying, null, LOOPS, NOW), true)).toBe("rafa");
    expect(loopOfPull(pull(40, { closes: [13], head: "fix" }), ticketRows(flying, null, LOOPS, NOW), true)).toBeNull();
    // On Linear or Jira, 12 is an unrelated GitHub issue.
    expect(loopOfPull(pull(40, { closes: [12], head: "fix" }), ticketRows(flying, null, LOOPS, NOW), false)).toBeNull();
  });

  it("names it from the branch where a pull request names no ticket", () => {
    expect(loopOfPull(pull(40, { head: "rafa/12-poster" }), ticketRows(flying, null, LOOPS, NOW), false)).toBe("rafa");
    expect(loopOfPull(pull(40, { head: "rafa/12" }), ticketRows(flying, null, LOOPS, NOW), false)).toBe("rafa");
    expect(loopOfPull(pull(40, { head: "rafa/120-poster" }), ticketRows(flying, null, LOOPS, NOW), false)).toBeNull();
    expect(loopOfPull(pull(40, { head: "remo/12-poster" }), ticketRows(flying, null, LOOPS, NOW), false)).toBeNull();
  });
});

describe("filtering and ages", () => {
  it("matches any field, case-insensitively, and an empty query matches everything", () => {
    expect(matches("POSTER", 812, "Retry the poster fetch")).toBe(true);
    expect(matches("812", 812, "x")).toBe(true);
    expect(matches("nope", 812, "x", null)).toBe(false);
    expect(matches("  ", 812)).toBe(true);
  });

  it("writes one coarse unit", () => {
    expect(shortAge(new Date(NOW - 30_000).toISOString(), NOW)).toBe("now");
    expect(shortAge(new Date(NOW - 4 * 60_000).toISOString(), NOW)).toBe("4m");
    expect(shortAge(new Date(NOW - 3 * 3_600_000).toISOString(), NOW)).toBe("3h");
    expect(shortAge(new Date(NOW - 50 * 3_600_000).toISOString(), NOW)).toBe("2d");
    expect(shortAge(null, NOW)).toBeNull();
    expect(shortAge("garbage", NOW)).toBeNull();
  });

  it.each([
    [60_000 - 1, "now"],
    [60_000, "1m"],
    [3_600_000 - 1, "59m"],
    [3_600_000, "1h"],
    [24 * 3_600_000 - 1, "23h"],
    [24 * 3_600_000, "1d"],
    // A loop's clock ahead of the browser's.
    [-5 * 60_000, "now"],
  ])("rounds an age of %i ms down to %s", (ago, age) => {
    expect(shortAge(new Date(NOW - ago).toISOString(), NOW)).toBe(age);
  });
});

describe("pageHasPanel", () => {
  it("carries the panel only on the pages that draw tickets or pull requests", () => {
    for (const page of ["agents", "loop", "backlog", "ci", "notifications", "ownership", "reconciliation", "states"]) expect(pageHasPanel(page), page).toBe(true);
    for (const page of ["usage", "learnings", "evals", "labels", "automations", "connectors", "settings", "factory", "host-settings"]) {
      expect(pageHasPanel(page), page).toBe(false);
    }
  });
});

describe("a project of several repositories (#925)", () => {
  it("opens the same number of two repositories as two tabs, and restores both", () => {
    const both = openTab(openTab(INITIAL_PANEL, { kind: "pull", number: 12 }), { kind: "pull", number: 12, repo: "web" });
    expect(both.tabs).toHaveLength(4);
    expect(openTab(both, { kind: "pull", number: 12, repo: "web" })).toEqual(both);
    expect(restorePanel(JSON.stringify(both))).toEqual(both);
  });

  it("says which repository builds a ticket, and which loop is on a pull request of the same number", () => {
    const rows = ticketRows(
      view([node(1, "in-flight", { repo: "api" }), node(2, "in-flight", { repo: "web" }), node(3, "open")], {
        inFlight: [
          { number: 1, title: "t", repo: "api", loop: "ada", claim: "ada-wip", queued: true },
          { number: 2, title: "t", repo: "web", loop: "wes", claim: "wes-wip", queued: true },
        ],
      }),
      [
        { issue: 1, pr: 12, state: "green", draft: false, mergedAt: null },
        { issue: 2, pr: 12, repo: "web", state: "green", draft: false, mergedAt: null },
      ],
      LOOPS,
      NOW,
    );
    expect(rows.map((row) => [row.number, row.repo])).toEqual([[1, "api"], [2, "web"], [3, undefined]]);
    expect(loopOfPull(pull(12, { head: "x" }), rows, true)).toBe("ada");
    expect(loopOfPull(pull(12, { head: "x", repo: "web" }), rows, true)).toBe("wes");
  });
});
