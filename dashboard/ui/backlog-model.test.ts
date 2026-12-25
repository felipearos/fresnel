import { describe, expect, it } from "vitest";

import {
  REPO_NOT_SET_UP,
  type ClaimView,
  type FrontierRead,
  type FrontierTreeGroup,
  type FrontierTreeNode,
  type FrontierView,
  type ParkReason,
  type PullStatusView,
  type StuckReason,
} from "../contracts";
import {
  actorWords,
  type BacklogLoop,
  backlogNotes,
  EVERY_REPO,
  inRepository,
  NO_REPO,
  repoChoices,
  repositoryNotes,
  droppedByNumber,
  droppedTip,
  drawnIssues,
  droppedWord,
  duration,
  filterTree,
  foreignBlockerHref,
  foreignByNumber,
  holdingForeign,
  foreignBlockerState,
  matchCount,
  rootIndexOf,
  standaloneRoots,
  treeNumbers,
  forYouGroups,
  forYouRows,
  inFlightTip,
  runningTickets,
  since,
  staleNote,
  stuckTip,
  underBlock,
  waitingRows,
  waitingSummary,
} from "./backlog-model";
import { ticketActors, yours } from "./blocked-model";
import { capNote } from "./cap-model";

const NOW = Date.parse("2026-10-13T14:00:00Z");
const minutesAgo = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const stuck = (number: number, reason: string | null, at: string | null = null): StuckReason => ({
  number,
  title: `#${number}`,
  kind: "other",
  reason,
  pr: null,
  migration: null,
  at,
  park: null,
});

const park = (over: Partial<ParkReason> = {}): ParkReason => ({
  loop: "rita",
  label: "rita-blocked",
  pr: null,
  summary: "check test green on the PR",
  condition: { kind: "check", name: "test", on: "pr" },
  since: minutesAgo(30),
  budgetUntil: new Date(NOW + 45 * 60_000).toISOString(),
  remainingSeconds: 45 * 60,
  expired: false,
  escalatedAt: null,
  ...over,
});

const parked = (base: StuckReason, over: Partial<ParkReason> = {}): StuckReason => ({ ...base, park: park(over) });

const view = (patch: Partial<FrontierView>): FrontierView => ({
  ready: [],
  occupied: [],
  specs: [],
  inFlight: [],
  blocked: [],
  gates: [],
  stuck: [],
  tree: [],
  stuckReasons: [],
  untriaged: [],
  triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
  human: [],
  dropped: [],
  ...patch,
});

const claim = (issue: number, loop: string, claimedAt: string | null): ClaimView => ({
  issue,
  title: null,
  loop,
  status: "active",
  claimedAt,
  expiresAt: null,
  run: null,
  labeled: true,
  leased: claimedAt !== null,
});

const loop = (patch: Partial<BacklogLoop> & { loop: string }): BacklogLoop => ({
  role: "coder",
  supervisor: "alive",
  claims: [],
  issue: null,
  phase: null,
  lastEvent: null,
  ...patch,
});

const inFlight = (number: number, owner: string | null, claimText = `${owner}-wip`) => ({
  number,
  title: `#${number}`,
  loop: owner,
  claim: claimText,
  queued: true,
});

describe("duration", () => {
  it("reads as the two largest units", () => {
    expect(duration(30_000)).toBe("under a minute");
    expect(duration(42 * 60_000)).toBe("42m");
    expect(duration(3 * 3_600_000)).toBe("3h");
    expect(duration(3 * 3_600_000 + 12 * 60_000)).toBe("3h 12m");
    expect(duration(50 * 3_600_000)).toBe("2d 2h");
  });

  it("is null for a missing or unreadable time, never a made-up zero", () => {
    expect(since(null, NOW)).toBeNull();
    expect(since("not a date", NOW)).toBeNull();
    expect(since(minutesAgo(5), NOW)).toBe("5m");
  });
});

describe("running tickets", () => {
  it("spins only for a claim whose loop's supervisor is alive", () => {
    const frontier = view({ inFlight: [inFlight(1, "ralph"), inFlight(2, "rafa"), inFlight(3, null, "PR #9")] });
    const loops = [loop({ loop: "ralph" }), loop({ loop: "rafa", supervisor: "dead" })];
    expect([...runningTickets(frontier, loops)]).toEqual([1]);
  });
});

describe("in-flight hover text", () => {
  it("says who works it, for how long, and what the loop is doing on it", () => {
    const loops = [
      loop({
        loop: "ralph",
        issue: 2370,
        phase: "finish",
        claims: [claim(2370, "ralph", minutesAgo(192))],
        lastEvent: { name: "pr-wait", at: minutesAgo(4), detail: "PR #2378 ci, round 2" },
      }),
    ];
    expect(inFlightTip(inFlight(2370, "ralph"), loops, NOW)).toBe(
      "ralph is working it\nclaimed 3h 12m ago\nphase: finish\nlast: PR #2378 ci, round 2 (4m ago)",
    );
  });

  it("leaves out the phase when the loop is on another of its claims", () => {
    const loops = [loop({ loop: "ralph", issue: 7, phase: "verify", claims: [claim(8, "ralph", minutesAgo(10))] })];
    expect(inFlightTip(inFlight(8, "ralph"), loops, NOW)).toBe("ralph is working it\nclaimed 10m ago");
  });

  it("says a claim is held by a loop that is down, and an undated claim as unknown", () => {
    const loops = [loop({ loop: "rafa", supervisor: "dead", claims: [claim(5, "rafa", null)] })];
    expect(inFlightTip(inFlight(5, "rafa"), loops, NOW)).toBe(
      "claimed by rafa, whose loop is not running\nclaimed at an unknown time",
    );
  });

  it("names the claim itself when no loop holds it", () => {
    expect(inFlightTip(inFlight(2280, null, "PR #2348"), [], NOW)).toBe("claimed by PR #2348");
  });
});

describe("stuck hover text", () => {
  it("adds how long the block has stood to the reason", () => {
    expect(stuckTip(stuck(1, "blocked: red twice", minutesAgo(90)), NOW)).toBe("blocked: red twice\n\nstuck for 1h 30m");
    expect(stuckTip(stuck(1, "blocked: red twice"), NOW)).toBe("blocked: red twice");
    expect(stuckTip(undefined, NOW)).toBeUndefined();
  });

  it("leads with the park, then the reason, then the age", () => {
    expect(stuckTip(parked(stuck(1, "blocked: red twice", minutesAgo(90))), NOW)).toBe(
      "parked: waiting for check test green on the PR · 45m left\n\nblocked: red twice\n\nstuck for 1h 30m",
    );
    expect(stuckTip(parked(stuck(1, null), { expired: true, budgetUntil: minutesAgo(1) }), NOW)).toBe(
      "park ran out: check test green on the PR never held",
    );
  });
});

describe("for you", () => {
  const rowsOf = (patch: Partial<FrontierView>) => forYouRows(ticketActors(view(patch), null, [{ loop: "cido", role: "ci-doctor", supervisor: "alive" }], NOW));

  it("lists labelled tickets first, then stuck ones, each part in number order and each ticket once", () => {
    const rows = rowsOf({
      human: [
        { number: 2317, title: "Sign in with Apple", reason: "ready-for-human" },
        { number: 2100, title: "Out of scope", reason: "held" },
      ],
      stuckReasons: [stuck(2280, "AC3 needs a human"), stuck(1109, "PR #1276 red twice")],
    });
    expect(rows.map((row) => [row.number, row.actor.because, row.actor.line])).toEqual([
      [2100, "human", "held out of scope"],
      [2317, "human", "triaged for a person"],
      [1109, "block", "PR #1276 red twice"],
      [2280, "block", "AC3 needs a human"],
    ]);
  });

  it("lists a ticket both labelled and stuck once, by its block", () => {
    const rows = rowsOf({
      human: [{ number: 2317, title: "Sign in with Apple", reason: "ready-for-human" }],
      stuckReasons: [stuck(2317, "needs a human too")],
    });
    expect(rows.map((row) => [row.number, row.actor.line])).toEqual([[2317, "needs a human too"]]);
  });

  it("lists a block whatever its words, and one with none, but not a flake the ci-doctor has", () => {
    const rows = rowsOf({
      stuckReasons: [
        stuck(1, "blocked: draft PR #9 is code-complete, but nobody has seen it on an emulator or device"),
        stuck(2, null),
        { ...stuck(3, "needs-migration: PR #8"), kind: "migration" },
        { ...stuck(4, "blocked: needs a human"), kind: "ci-flake" },
      ],
    });
    expect(rows.map((row) => row.number)).toEqual([1, 2, 3]);
  });

  it("leaves a live park off even when its reason needs a human, and lists a spent one", () => {
    const rows = rowsOf({
      stuckReasons: [
        parked(stuck(1, "AC3 needs a human")),
        parked(stuck(2, "PR red twice"), { expired: true, budgetUntil: minutesAgo(5) }),
        parked(stuck(3, "PR red twice"), { budgetUntil: minutesAgo(1) }),
        parked(stuck(4, null), { expired: true, escalatedAt: minutesAgo(1), budgetUntil: minutesAgo(5) }),
      ],
    });
    expect(rows.map((row) => [row.number, row.actor.because])).toEqual([
      [2, "park"],
      [3, "park"],
      [4, "park"],
    ]);
  });
});

describe("for you in groups, and what waits on somebody else", () => {
  const DOCTOR = { loop: "cido", role: "ci-doctor", supervisor: "alive" } as const;
  const held = (issue: number): PullStatusView => ({ issue, pr: issue + 100, state: "green", draft: false, mergedAt: null, labels: ["hold"] });
  const actorsOf = (patch: Partial<FrontierView>, { pulls = [] as PullStatusView[], doctor = true } = {}) =>
    ticketActors(view(patch), pulls, doctor ? [DOCTOR] : [], NOW);
  const drawn = (actors: ReturnType<typeof actorsOf>) => forYouGroups(actors).map(({ id, items }) => [id, items.map((row) => row.number)]);
  const person = (number: number, reason: FrontierView["human"][number]["reason"]) => ({ number, title: `#${number}`, reason });
  const migration = (number: number): StuckReason => ({ ...stuck(number, "needs-migration: PR #8"), kind: "migration" });
  const flake = (number: number): StuckReason => ({ ...stuck(number, "blocked: flaky"), kind: "ci-flake" });

  it("puts what a person unblocks first and what they decide last, each group in its own order", () => {
    const actors = actorsOf(
      {
        stuckReasons: [stuck(8, "red twice"), stuck(3, null), migration(9), migration(2)],
        inFlight: [inFlight(7, null, "PR #107"), inFlight(4, null, "PR #104")],
        human: [
          person(10, "held"),
          person(11, "needs-info"),
          person(12, "ready-for-human"),
          person(13, "untriaged"),
          person(15, "no-repository"),
          person(14, "no-repository"),
        ],
      },
      { pulls: [held(7), held(4)] },
    );
    expect(drawn(actors)).toEqual([
      ["migration", [2, 9]],
      ["stuck", [3, 8]],
      ["pulls", [4, 7]],
      ["decide", [14, 15, 13, 12, 11, 10]],
    ]);
    expect(forYouGroups(actors).map((group) => group.heading)).toEqual(["Needs a migration", "Stuck", "Pull requests", "To decide"]);
  });

  it("leaves out an empty group, and has none when nothing waits on the operator", () => {
    expect(drawn(actorsOf({ human: [person(1, "held")] }))).toEqual([["decide", [1]]]);
    expect(forYouGroups(actorsOf({}))).toEqual([]);
  });

  it("puts a ticket labelled for a person and stuck in Stuck, once, even by its label alone", () => {
    expect(drawn(actorsOf({ human: [person(5, "ready-for-human")], stuckReasons: [stuck(5, "red twice")] }))).toEqual([["stuck", [5]]]);
    expect(drawn(actorsOf({ human: [person(5, "ready-for-human")], stuck: [{ number: 5, title: "#5", label: "rita-blocked" }] }))).toEqual([["stuck", [5]]]);
  });

  const mixed: Partial<FrontierView> = {
    stuckReasons: [
      { ...stuck(7, null), kind: "unknown" },
      parked(migration(6)),
      migration(5),
      flake(4),
      parked(stuck(3, "red twice"), { expired: true }),
      parked(stuck(2, "red twice"), { condition: { kind: "hold-lifted" } }),
      parked(stuck(1, "red twice")),
    ],
    human: [person(8, "untriaged")],
  };

  it.each([
    { doctor: true, waits: [1, 4, 6], summary: "2 parked, 1 with the ci-doctor", stuckRows: [2, 3, 7] },
    { doctor: false, waits: [1, 6], summary: "2 parked", stuckRows: [2, 3, 4, 7] },
  ])("splits every stuck ticket between the two lists (ci-doctor: $doctor)", ({ doctor, waits, summary, stuckRows }) => {
    const actors = actorsOf(mixed, { doctor });
    const waiting = waitingRows(actors);
    expect(waiting.map((row) => row.number)).toEqual(waits);
    expect(waitingSummary(waiting)).toBe(summary);
    expect(drawn(actors)).toEqual([["migration", [5]], ["stuck", stuckRows], ["decide", [8]]]);

    const grouped = forYouGroups(actors).flatMap((group) => group.items);
    const numbers = (rows: readonly { number: number }[]) => rows.map((row) => row.number).sort((a, b) => a - b);
    expect(numbers(grouped)).toEqual(numbers(yours(actors)));
    expect(numbers([...grouped.filter(underBlock), ...waiting])).toEqual(numbers([...actors.values()].filter(underBlock)));
  });

  it("leaves a count of zero out of the summary", () => {
    expect(waitingSummary(waitingRows(actorsOf({ stuckReasons: [flake(4)] })))).toBe("1 with the ci-doctor");
    expect(waitingSummary([])).toBe("");
  });

  it("drops the `blocked:` a loop starts its reason with, and only there", () => {
    const words = (reason: string) => actorWords(actorsOf({ stuckReasons: [stuck(1, reason)] }).get(1)!.actor!);
    expect(words("Blocked:  red twice")).toBe("red twice");
    expect(words("red twice, blocked: again")).toBe("red twice, blocked: again");
  });
});

describe("staleNote", () => {
  const view = { ready: [] } as unknown as FrontierView;
  const read = (over: Partial<FrontierRead>): FrontierRead => ({
    readAt: "2026-10-13T13:58:00Z",
    view,
    problem: null,
    ...over,
  });
  const time = (iso: string): string => iso.slice(11, 16);

  it("says nothing for a fresh backlog, or for none at all", () => {
    expect(staleNote(read({}), time)).toBeNull();
    expect(staleNote(read({ failedAt: null }), time)).toBeNull();
    expect(staleNote(read({ view: null, problem: "boom", failedAt: minutesAgo(1) }), time)).toBeNull();
  });

  it("names a GitHub throttle, with the kept read's time", () => {
    const problem = "GitHub rate limit (unspecified) — retry later (in ~60s): gh issue list failed";
    expect(staleNote(read({ problem, failedAt: minutesAgo(1) }), time)).toBe(
      "Stale since 13:58: GitHub is rate-limiting the read, retrying on its own.",
    );
  });

  it("finds the throttle after the warnings the census printed first", () => {
    const problem = "warning: branch claims unread\nGitHub rate limit (secondary) — retry later: gh failed";
    expect(staleNote(read({ problem, failedAt: minutesAgo(1) }), time)).toMatch(/GitHub is rate-limiting/);
  });

  it("falls back to a plain failure for any other reason", () => {
    expect(staleNote(read({ problem: "gh: not logged in", failedAt: minutesAgo(1) }), time)).toBe(
      "Stale since 13:58: the latest read failed, retrying on its own.",
    );
  });
});

describe("backlogNotes", () => {
  const time = (iso: string): string => iso.slice(11, 16);
  const repo = (key: string, problem: string | null = null, staleSince: string | null = null) => ({
    key, slug: `example-org/${key}`, home: false, url: null, problem, staleSince,
  });
  const read = (over: Partial<FrontierRead> = {}): FrontierRead => ({ readAt: "2026-10-13T13:52:00Z", view: view({}), problem: null, ...over });
  const shorts = (frontier: FrontierRead): string[] => backlogNotes(frontier, time).map((note) => note.short);
  const full = { max: 6, open: 6, pulls: 5, claims: 1 };

  it("says nothing when all is well, or when there is no backlog to warn about", () => {
    expect(backlogNotes(read({ view: view({ cap: { ...full, open: 5 } }), repos: [repo("api")] }), time)).toEqual([]);
    expect(backlogNotes(read({ view: null, problem: "boom", failedAt: minutesAgo(1), repos: [repo("api", "gone")] }), time)).toEqual([]);
  });

  it("has a short form for each kind", () => {
    expect(shorts(read({ view: view({ cap: full }) }))).toEqual(["No new claims: 6 of 6 open"]);
    expect(shorts(read({ view: view({ cap: { unread: "gh: not logged in" } }) }))).toEqual(["No new claims: pull requests not counted"]);
    expect(shorts(read({ repos: [repo("docs", "gone")] }))).toEqual(["docs not read"]);
    expect(shorts(read({ repos: [repo("docs", REPO_NOT_SET_UP)] }))).toEqual(["docs not set up"]);
    expect(shorts(read({ repos: [repo("web", "gone", "2026-10-13T13:40:00Z")] }))).toEqual(["web stale since 13:40"]);
    expect(shorts(read({ failedAt: minutesAgo(1) }))).toEqual(["Stale since 13:52"]);
  });

  it("puts the heaviest first, repositories in the project's order, each in the full words", () => {
    const frontier = read({
      view: view({ cap: full }),
      problem: "gh: not logged in",
      failedAt: minutesAgo(1),
      repos: [
        repo("web", "gone", "2026-10-13T13:40:00Z"),
        repo("docs", REPO_NOT_SET_UP),
        repo("app", "gone", "2026-10-13T13:45:00Z"),
        repo("api", "gone"),
        repo("site"),
      ],
    });
    expect(shorts(frontier)).toEqual([
      "No new claims: 6 of 6 open",
      "docs not set up",
      "api not read",
      "web stale since 13:40",
      "app stale since 13:45",
      "Stale since 13:52",
    ]);
    const said = new Map(repositoryNotes(frontier, time).map((note) => [note.repo, note.text]));
    const notes = backlogNotes(frontier, time);
    expect(notes.map((note) => note.text)).toEqual([
      capNote(full),
      ...["docs", "api", "web", "app"].map((key) => said.get(key)),
      staleNote(frontier, time),
    ]);
    expect(new Set(notes.map((note) => note.id)).size).toBe(notes.length);
  });
});

describe("dropped references", () => {
  const archive = { heading: "Blocked by", reference: "example-org/archive#165", reason: "not an issue of acme/widgets" };
  const ops = { heading: "Parent", reference: "OPS-12", reason: "not a ticket of ACME" };

  it("looks each ticket's dropped references up by number", () => {
    const view = { dropped: [{ number: 7, title: "Store schema", references: [archive, ops] }] } as unknown as FrontierView;
    const byNumber = droppedByNumber(view);
    expect(byNumber.get(7)).toEqual([archive, ops]);
    expect(byNumber.has(8)).toBe(false);
  });

  it("says ref or refs by how many were dropped", () => {
    expect(droppedWord([archive])).toBe("ignored ref");
    expect(droppedWord([archive, ops])).toBe("ignored refs");
  });

  it("lists each reference and why, and says what each heading's drop means", () => {
    expect(droppedTip([archive, ops])).toBe(
      "Blocked by: example-org/archive#165 — not an issue of acme/widgets\n" +
        "Parent: OPS-12 — not a ticket of ACME\n\n" +
        "A dropped blocker is not counted, so this ticket may only look unblocked.\n\n" +
        "A dropped parent is not counted, so this ticket is not grouped under that spec.",
    );
  });

  it("does not blame a blocker when only the parent was dropped", () => {
    expect(droppedTip([ops])).toBe(
      "Parent: OPS-12 — not a ticket of ACME\n\n" +
        "A dropped parent is not counted, so this ticket is not grouped under that spec.",
    );
  });

  it("reads a view without the field (an older host's snapshot) as nothing dropped", () => {
    expect(droppedByNumber({} as unknown as FrontierView).size).toBe(0);
  });
});

describe("foreign blockers", () => {
  it("links owner/repo#n to that repository's issue on GitHub", () => {
    expect(foreignBlockerHref("example-org/infra#15")).toBe("https://github.com/example-org/infra/issues/15");
    expect(foreignBlockerHref("example-org/acme.web-app#7")).toBe("https://github.com/example-org/acme.web-app/issues/7");
  });

  it("links nothing it cannot place", () => {
    expect(foreignBlockerHref("OPS-12")).toBeNull();
    expect(foreignBlockerHref("example-org/infra#x")).toBeNull();
  });

  it("counts an open or unreadable one as holding the ticket, never a closed one", () => {
    const open = { reference: "example-org/infra#15", state: "open" } as const;
    const closed = { reference: "example-org/infra#16", state: "closed" } as const;
    const unreadable = { reference: "example-org/private#9", state: "unreadable", reason: "read failed" } as const;
    expect(holdingForeign([open, closed, unreadable])).toEqual([open, unreadable]);
    expect(holdingForeign([closed])).toEqual([]);
  });

  it("finds a tree row's foreign blockers on its Blocked row", () => {
    const foreignBlockers = [{ reference: "example-org/infra#15", state: "open" as const }];
    const byNumber = foreignByNumber({
      blocked: [
        { number: 7, title: "x", blockers: [], foreignBlockers, stuck: null },
        { number: 8, title: "y", blockers: [3], stuck: null },
      ],
    });
    expect(byNumber.get(7)).toEqual(foreignBlockers);
    expect(byNumber.has(8)).toBe(false);
    expect(foreignByNumber({} as unknown as FrontierView).size).toBe(0);
  });

  it("says an unreadable one's reason beside its state", () => {
    expect(foreignBlockerState({ state: "open" })).toBe("open");
    expect(foreignBlockerState({ state: "closed" })).toBe("closed");
    expect(foreignBlockerState({ state: "unreadable", reason: "read failed" })).toBe("unreadable: read failed");
    expect(foreignBlockerState({ state: "unreadable" })).toBe("unreadable");
  });
});

describe("drawnIssues", () => {
  const node = (number: number, children: FrontierTreeNode[] = []): FrontierTreeNode => ({
    number,
    title: `#${number}`,
    state: "open",
    stuck: null,
    detail: null,
    otherBlockers: [],
    heldBy: null,
    frees: 0,
    human: null,
    children,
  });
  const group = (spec: number | null, roots: FrontierTreeNode[], complete = false): FrontierTreeGroup => ({
    spec: spec === null ? null : { number: spec, title: null, state: null, detail: null, stuck: null, blockers: [] },
    under: null,
    subSpecs: [],
    total: roots.length,
    complete,
    specStillOpen: false,
    roots,
  });

  it("takes open specs, their nested tickets and standalone tickets", () => {
    const drawn = drawnIssues({ tree: [group(10, [node(11, [node(12, [node(13)])])]), group(null, [node(20)])] });
    expect([...drawn].sort((a, b) => a - b)).toEqual([10, 11, 12, 13, 20]);
  });

  it("leaves out a finished spec, whose rows fold away", () => {
    expect(drawnIssues({ tree: [group(30, [node(31)], true)] }).size).toBe(0);
  });
});

describe("filterTree", () => {
  /** No ticket is the operator's. */
  const NONE: ReadonlySet<number> = new Set();
  const node = (
    number: number,
    over: Partial<FrontierTreeNode> = {},
    children: FrontierTreeNode[] = [],
  ): FrontierTreeNode => ({
    number,
    title: `ticket ${number}`,
    state: "open",
    stuck: null,
    detail: null,
    otherBlockers: [],
    heldBy: null,
    frees: 0,
    human: null,
    ...over,
    children,
  });
  const group = (spec: number | null, roots: FrontierTreeNode[], title: string | null = null): FrontierTreeGroup => ({
    spec: spec === null ? null : { number: spec, title, state: null, detail: null, stuck: null, blockers: [] },
    under: null,
    subSpecs: [],
    total: roots.length,
    complete: false,
    specStillOpen: false,
    roots,
  });
  const numbers = (groups: FrontierTreeGroup[]) => [...treeNumbers(groups)].sort((a, b) => a - b);

  it("draws everything on all with no text", () => {
    const tree = [group(1, [node(2, { state: "done" })])];
    expect(filterTree(tree, "", "all", NONE)).toEqual(tree);
  });

  it("hides closed tickets on open, and drops a spec left empty", () => {
    const tree = [group(1, [node(2, { state: "done" }), node(3)]), group(10, [node(11, { state: "done" })])];
    expect(numbers(filterTree(tree, "", "open", NONE))).toEqual([1, 3]);
  });

  it("keeps a closed blocker above an open match, so the chain still reads", () => {
    const tree = [group(1, [node(2, { state: "done" }, [node(3, { state: "blocked" })])])];
    expect(numbers(filterTree(tree, "", "blocked", NONE))).toEqual([1, 2, 3]);
  });

  it("finds a ticket by number or title words, and a spec's title lets its children through", () => {
    const tree = [group(1, [node(2, { title: "Fix the login flow" }), node(3)], "Auth rework")];
    expect(numbers(filterTree(tree, "#3", "all", NONE))).toEqual([1, 3]);
    expect(numbers(filterTree(tree, "login fix", "all", NONE))).toEqual([1, 2]);
    expect(numbers(filterTree(tree, "auth", "all", NONE))).toEqual([1, 2, 3]);
    expect(filterTree(tree, "nothing like it", "all", NONE)).toEqual([]);
  });

  it("keeps an open spec with no child tickets yet, and finds it by its number", () => {
    const tree = [group(40, [], "Empty spec"), group(1, [node(2, { state: "done" })])];
    expect(numbers(filterTree(tree, "", "open", NONE))).toEqual([40]);
    expect(numbers(filterTree(tree, "#40", "all", NONE))).toEqual([40]);
    expect(filterTree(tree, "", "you", NONE)).toEqual([]);
  });

  it("counts only the tickets that pass, not their specs or context rows", () => {
    const tree = [group(1, [node(2, { state: "done" }, [node(3, { state: "blocked" })])])];
    expect(matchCount(tree, "", "blocked", NONE)).toBe(1);
    expect(matchCount(tree, "", "all", NONE)).toBe(2);
  });

  it("shows only the operator's tickets on you, whatever their state, and never a closed one", () => {
    const tree = [group(null, [node(5, { state: "in-flight" }), node(6, { human: "needs-info" }), node(7, { state: "done" }), node(8, { state: "blocked" })])];
    expect(numbers(filterTree(tree, "", "you", new Set([5, 7, 8])))).toEqual([5, 8]);
    expect(matchCount(tree, "", "you", new Set([5, 7, 8]))).toBe(2);
  });

  it("keeps and counts a spec that itself waits on the operator, without its other tickets", () => {
    const tree = [group(1, [node(2)]), group(3, [node(4)])];
    expect(numbers(filterTree(tree, "", "you", new Set([1])))).toEqual([1]);
    expect(matchCount(tree, "", "you", new Set([1]))).toBe(1);
  });
});

describe("standaloneRoots and rootIndexOf", () => {
  const node = (number: number, children: FrontierTreeNode[] = []): FrontierTreeNode => ({
    number,
    title: `#${number}`,
    state: "open",
    stuck: null,
    detail: null,
    otherBlockers: [],
    heldBy: null,
    frees: 0,
    human: null,
    children,
  });
  const group = (spec: number | null, roots: FrontierTreeNode[]): FrontierTreeGroup => ({
    spec: spec === null ? null : { number: spec, title: null, state: null, detail: null, stuck: null, blockers: [] },
    under: null,
    subSpecs: [],
    total: roots.length,
    complete: false,
    specStillOpen: false,
    roots,
  });

  it("joins the parentless groups and finds the root that holds a nested ticket", () => {
    const roots = standaloneRoots([group(1, [node(2)]), group(null, [node(5)]), group(null, [node(6, [node(7)])])]);
    expect(roots.map((root) => root.number)).toEqual([5, 6]);
    expect(rootIndexOf(roots, 7)).toBe(1);
    expect(rootIndexOf(roots, 2)).toBe(-1);
  });
});

describe("a project of several repositories (#925)", () => {
  const node = (number: number, repo?: string, children: FrontierTreeNode[] = [], over: Partial<FrontierTreeNode> = {}): FrontierTreeNode => ({
    number, title: `#${number}`, state: "open", stuck: null, detail: null, otherBlockers: [], heldBy: null, frees: 0, human: null, children, ...(repo === undefined ? {} : { repo }), ...over,
  });
  const whole = view({
    ready: [
      { spec: { number: 10, title: "spec" }, staffingGroup: null, waiting: 0, tickets: [{ number: 1, title: "a", repo: "api", frees: 0, stuck: null }] },
      { spec: { number: 10, title: "spec" }, staffingGroup: null, waiting: 0, tickets: [{ number: 2, title: "b", repo: "web", frees: 0, stuck: null }] },
    ],
    specs: [{ number: 10, title: "spec", children: 3 }, { number: 11, title: "other", children: 1 }],
    inFlight: [{ ...inFlight(4, "ada"), repo: "api" }],
    human: [{ number: 5, title: "c", reason: "no-repository", detail: "no repository label: add repo:api or repo:web" }, { number: 6, title: "d", reason: "untriaged" }],
    tree: [
      { spec: { number: 10, title: "spec", state: "open", detail: null, stuck: null, blockers: [] }, under: null, subSpecs: [], total: 4, complete: false, specStillOpen: true, roots: [node(1, "api", [node(3, "web")]), node(2, "web")] },
      { spec: null, under: null, subSpecs: [], total: 1, complete: false, specStillOpen: false, roots: [node(4, "api")] },
      { spec: null, under: null, subSpecs: [], total: 1, complete: false, specStillOpen: false, roots: [node(5)] },
    ],
  });
  const read = (over: Partial<FrontierRead> = {}): FrontierRead => ({
    readAt: "2026-10-13T13:59:00Z",
    view: whole,
    problem: null,
    repos: ["api", "web"].map((key) => ({ key, slug: `example-org/${key}`, home: key === "api", url: null, problem: null, staleSince: null })),
    ...over,
  });

  it("offers no filter and no notes in a project of one", () => {
    const { repos: _repos, ...one } = read();
    expect(repoChoices(one)).toEqual([]);
    expect(repositoryNotes(one, String)).toEqual([]);
    expect(inRepository(whole, EVERY_REPO)).toBe(whole);
  });

  it("offers each repository, and the unplaced tickets while there are any", () => {
    expect(repoChoices(read())).toEqual([EVERY_REPO, "api", "web", NO_REPO]);
    expect(repoChoices(read({ view: { ...whole, human: [] } }))).toEqual([EVERY_REPO, "api", "web"]);
  });

  it("shows one repository's tickets, under the blockers they wait on", () => {
    const web = inRepository(whole, "web");
    expect(web.ready.flatMap((group) => group.tickets.map((ticket) => ticket.number))).toEqual([2]);
    expect(web.inFlight).toEqual([]);
    expect(web.human).toEqual([]);
    expect(web.specs.map((spec) => spec.number)).toEqual([10]);
    expect(web.tree).toHaveLength(1);
    expect(web.tree[0]!.roots.map((root) => [root.number, root.children.map((child) => child.number)])).toEqual([[1, [3]], [2, []]]);
    // The closed ones it counted stay counted: a filter is not progress.
    expect(web.tree[0]!.total).toBe(4);
    expect(inRepository(whole, "api").tree[0]!.total).toBe(2);
  });

  it("shows the tickets nobody can place, and not the untriaged ones", () => {
    const none = inRepository(whole, NO_REPO);
    expect(none.human.map((ticket) => ticket.number)).toEqual([5]);
    expect(none.tree.flatMap((group) => group.roots.map((root) => root.number))).toEqual([5]);
  });

  it("keeps a row's repository and what to do about it in For you", () => {
    const rows = forYouRows(ticketActors({ ...whole, stuckReasons: [{ ...stuck(9, "blocked: needs a human"), repo: "web" }] }, null, [], NOW));
    expect(rows[0]).toMatchObject({ number: 5, detail: "no repository label: add repo:api or repo:web" });
    expect(rows.find((row) => row.number === 9)?.repo).toBe("web");
  });

  it("names the repository that is stale and the one that could not be read", () => {
    const [api, web] = read().repos!;
    const notes = repositoryNotes(read({ repos: [{ ...api!, problem: "gone" }, { ...web!, problem: "GitHub rate limit reached", staleSince: "13:40" }] }), String);
    expect(notes.map((note) => note.text)).toEqual([
      "api could not be read, so what is ready or in flight there is missing. Retrying on its own.",
      "web is stale since 13:40: GitHub is rate-limiting the read, retrying on its own.",
    ]);
    // One that is not set up is no fault, and no retry will mend it (#926).
    const waits = repositoryNotes(read({ repos: [api!, { ...web!, problem: REPO_NOT_SET_UP }] }), String);
    expect(waits.map((note) => note.text)).toEqual(["web is not set up yet, so its tickets wait. Set it up in Settings, General."]);
    // With nothing read at all the page says so itself, with every reason.
    expect(repositoryNotes(read({ view: null }), String)).toEqual([]);
  });
});
