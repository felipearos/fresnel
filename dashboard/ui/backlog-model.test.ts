import { afterEach, describe, expect, it } from "vitest";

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
  activeBacklogFilters,
  actorWords,
  type BacklogLoop,
  backlogNotes,
  countStateRows,
  EVERY_REPO,
  inRepository,
  NO_REPO,
  repoChoices,
  repositoryNotes,
  repoWord,
  resultCount,
  searchStateRows,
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
  nestHeld,
  openBlockers,
  rowFact,
  type RowSources,
  type RowTicket,
  ticketMark,
  treeProgress,
  rootIndexOf,
  standaloneRoots,
  treeNumbers,
  forYouGroups,
  forYouRows,
  inFlightFact,
  inFlightTip,
  runningTickets,
  since,
  staleNote,
  stateRows,
  stuckTip,
  underBlock,
  waitingRows,
  waitingSummary,
} from "./backlog-model";
import { type NextActor, type TicketActor, yours } from "./blocked-model";
import { ticketActors } from "./ticket-read";
import { capNote } from "./cap-model";
import { setTrackerLinks } from "./issue-link";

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

describe("the rows of By spec on a phone (#1004)", () => {
  afterEach(() => setTrackerLinks(null));

  const node = (number: number, over: Partial<FrontierTreeNode> = {}): FrontierTreeNode => ({
    number,
    title: `#${number}`,
    state: "open",
    stuck: null,
    detail: null,
    otherBlockers: [],
    heldBy: null,
    frees: 0,
    human: null,
    children: [],
    ...over,
  });
  const group = (roots: FrontierTreeNode[], spec: Partial<NonNullable<FrontierTreeGroup["spec"]>> = {}): FrontierTreeGroup => ({
    spec: { number: 10, title: "The spec", state: "open", detail: null, stuck: null, blockers: [], ...spec },
    under: null,
    subSpecs: [],
    total: roots.length,
    complete: false,
    specStillOpen: false,
    roots,
  });
  const pull = (state: PullStatusView["state"], over: Partial<PullStatusView> = {}): PullStatusView => ({
    issue: 1,
    pr: 7,
    state,
    draft: false,
    mergedAt: null,
    ...over,
  });
  const actor = (who: NextActor["who"], line: string, over: Partial<NextActor> = {}): NextActor => ({
    who,
    name: "ada",
    running: null,
    line,
    because: "claim",
    ...over,
  });
  /** The sources of ticket 1, by what is known of it. */
  const from = (
    known: { actor?: NextActor; reason?: StuckReason; pr?: PullStatusView; blockers?: number[]; running?: boolean } & Partial<Pick<RowSources, "foreign">> = {},
  ): RowSources => {
    const entry: TicketActor = { number: 1, title: "#1", stuck: null, reason: known.reason, human: null, detail: null, actor: known.actor ?? null };
    return {
      actors: new Map([[1, entry]]),
      running: new Set(known.running ? [1] : []),
      prs: known.pr === undefined ? null : new Map([[1, known.pr]]),
      blockers: new Map(known.blockers === undefined ? [] : [[1, known.blockers]]),
      foreign: known.foreign ?? new Map(),
      nowMs: NOW,
    };
  };
  const fact = (ticket: Partial<RowTicket>, known: Parameters<typeof from>[0] = {}) => rowFact(node(1, ticket), from(known));

  describe("nestHeld", () => {
    it("hangs an occupied ticket under the root that holds its group, and marks it held", () => {
      const drawn = nestHeld([node(1, { children: [node(3)] }), node(2, { state: "occupied", heldBy: 1 })]);
      expect(drawn.map((root) => [root.number, root.held])).toEqual([[1, false]]);
      expect(drawn[0]!.children.map((child) => [child.number, child.held])).toEqual([[3, false], [2, true]]);
    });

    it("leaves it where it is when the holder is no root here", () => {
      const roots = [node(1, { children: [node(3)] }), node(2, { heldBy: 3 }), node(4, { heldBy: 99 }), node(5, { heldBy: 5 })];
      expect(nestHeld(roots).map((root) => root.number)).toEqual([1, 2, 4, 5]);
    });
  });

  describe("openBlockers", () => {
    it("joins the Blocked row's, the node's others and the ticket it hangs under, sorted", () => {
      const tree = [group([node(7, { children: [node(1, { state: "blocked", otherBlockers: [9, 3] })] })])];
      const blocked = [{ number: 1, title: "#1", blockers: [9, 7, 2], stuck: null }];
      expect([...openBlockers(view({ tree, blocked }))]).toEqual([[1, [2, 3, 7, 9]]]);
    });

    it("does not count the holder it hangs under", () => {
      const tree = [group([node(7, { children: [node(1, { heldBy: 7, otherBlockers: [4] }), node(2, { heldBy: 7 })] })])];
      expect([...openBlockers(view({ tree }))]).toEqual([[1, [4]]]);
    });

    it("drops a closed one, also one the tree names only later", () => {
      const tree = [
        group([node(7, { state: "done", children: [node(1, { otherBlockers: [3, 4, 20] })] }), node(3, { state: "done" })]),
        group([], { number: 20, state: "done" }),
      ];
      expect([...openBlockers(view({ tree }))]).toEqual([[1, [4]]]);
    });

    it("gives a spec's own", () => {
      expect(openBlockers(view({ tree: [group([], { blockers: [8, 4] })] })).get(10)).toEqual([4, 8]);
    });
  });

  describe("ticketMark", () => {
    const mark = (state: RowTicket["state"], known: Parameters<typeof from>[0] = {}) => ticketMark({ number: 1, state }, from(known));
    const mine = actor("you", "triaged for a person");

    it("tells a merged ticket from a closed one, whoever it waited for", () => {
      expect(mark("done", { pr: pull("merged"), actor: mine })).toBe("merged");
      expect(mark("done", { pr: pull("queued") })).toBe("closed");
      expect(mark("done")).toBe("closed");
    });

    it("puts the operator's own before a merge, and a merge before the claim", () => {
      expect(mark("in-flight", { actor: mine, pr: pull("queued"), running: true })).toBe("yours");
      expect(mark("in-flight", { pr: pull("queued"), running: true })).toBe("merging");
    });

    it("runs only while its loop does", () => {
      expect(mark("in-flight", { running: true })).toBe("running");
      expect(mark("in-flight", { actor: actor("loop", "works on it") })).toBe("claimed");
    });

    it("is the state's own name otherwise", () => {
      for (const state of ["ready", "occupied", "blocked", "open"] as const) expect(mark(state, { pr: pull("testing"), running: true })).toBe(state);
    });
  });

  describe("rowFact", () => {
    const mine = actor("you", "blocked: needs a key");
    const nobody = actor("nobody", "nobody has it: it is a draft", { name: "Nobody" });
    const works = actor("loop", "works on it", { running: true });
    const waits = actor("wait", "waits on PR #9", { name: "Waiting" });
    const livePark = parked(stuck(1, "blocked: red twice"));

    it("says of a done ticket only which PR merged it", () => {
      const rest = { actor: mine, blockers: [2] };
      expect(fact({ state: "done", heldBy: 3, frees: 2 }, { ...rest, pr: pull("merged") })).toBe("merged in PR #7");
      expect(fact({ state: "done", heldBy: 3, frees: 2 }, { ...rest, pr: pull("failing") })).toBeNull();
      expect(fact({ state: "done" })).toBeNull();
    });

    it("says what the operator has to do before what blocks it", () => {
      expect(fact({ state: "blocked" }, { actor: mine, blockers: [2] })).toBe("needs a key");
    });

    it("names its blockers before its holder, the ones in another repository last", () => {
      const foreign: RowSources["foreign"] = new Map([
        [1, [
          { reference: "example-org/infra#15", state: "open" },
          { reference: "example-org/infra#16", state: "closed" },
          { reference: "example-org/infra#17", state: "unreadable" },
        ]],
      ]);
      expect(fact({ heldBy: 3 }, { blockers: [2, 4] })).toBe("blocked by #2, #4");
      expect(fact({ heldBy: 3 }, { blockers: [2], foreign })).toBe("blocked by #2, example-org/infra#15, example-org/infra#17");
      expect(fact({}, { foreign })).toBe("blocked by example-org/infra#15, example-org/infra#17");
      expect(fact({}, { foreign: new Map([[1, [{ reference: "example-org/infra#16", state: "closed" }]]]) })).toBeNull();
    });

    it("spells a ticket as its tracker does", () => {
      setTrackerLinks({ kind: "linear", prefix: "ACME-", link: null });
      expect(fact({}, { blockers: [2] })).toBe("blocked by ACME-2");
      expect(fact({ heldBy: 3 })).toBe("held by ACME-3");
    });

    it("names its holder before saying that nobody has it", () => {
      expect(fact({ state: "occupied", heldBy: 3 }, { actor: nobody })).toBe("held by #3");
    });

    it("says nobody has it before its PR's state", () => {
      expect(fact({}, { actor: nobody, pr: pull("failing") })).toBe("nobody has it: it is a draft");
    });

    it("says its PR is failing or testing before its block and who works on it", () => {
      expect(fact({ stuck: "ada-blocked" }, { actor: waits, reason: livePark, pr: pull("failing") })).toBe("PR #7 failing");
      expect(fact({ state: "in-flight" }, { actor: works, pr: pull("testing") })).toBe("PR #7 testing");
    });

    it("gives its block's word before who acts on it", () => {
      expect(fact({ stuck: "ada-blocked" }, { actor: waits, reason: livePark, pr: pull("green") })).toBe("parked");
      expect(fact({ stuck: "ada-blocked" }, { actor: actor("doctor", "flaky test"), reason: { ...stuck(1, null), kind: "ci-flake" } })).toBe("flaky test");
      expect(fact({ stuck: "ada-blocked" })).toBe("ada-blocked");
    });

    it("counts a block record whose label is gone as a block", () => {
      expect(fact({}, { actor: waits, reason: livePark })).toBe("parked");
    });

    it("says who works on it, or what it waits for, before a PR that is well", () => {
      expect(fact({ state: "in-flight", detail: "ada-wip" }, { actor: works, pr: pull("queued") })).toBe("ada works on it");
      expect(fact({ state: "in-flight" }, { actor: { ...works, running: false } })).toBe("ada (not running) works on it");
      expect(fact({}, { actor: waits, pr: pull("green") })).toBe("waits on PR #9");
    });

    it("gives a claim no actor stands behind, unless it is only the PR itself", () => {
      expect(fact({ state: "in-flight", detail: "branch ada/1-thing" }, { pr: pull("green") })).toBe("branch ada/1-thing");
      expect(fact({ state: "in-flight", detail: "PR #7" }, { pr: pull("green") })).toBe("PR #7 ready to merge");
      expect(fact({ state: "in-flight", detail: "PR #7" })).toBe("PR #7");
      expect(fact({ state: "open", detail: "ada-wip" })).toBeNull();
    });

    it("says where any other open PR stands before what the ticket frees", () => {
      expect(fact({ frees: 2 }, { pr: pull("queued") })).toBe("PR #7 merging");
      expect(fact({ frees: 2 }, { pr: pull("open") })).toBe("PR #7 no checks");
      expect(fact({ frees: 2 }, { pr: pull("merged") })).toBe("frees 2 tickets");
    });

    it("says what it frees, else nothing", () => {
      expect(fact({ state: "ready", frees: 1 })).toBe("frees 1 ticket");
      expect(fact({ state: "ready", frees: 3 })).toBe("frees 3 tickets");
      expect(fact({ state: "ready" })).toBeNull();
      expect(rowFact(node(2), from())).toBeNull();
    });
  });

  describe("inFlightFact", () => {
    const works = actor("loop", "works on it", { running: true });
    const flying = (known: Parameters<typeof from>[0], ticket: Partial<RowTicket> = {}) =>
      inFlightFact(node(1, { state: "in-flight", ...ticket }), from(known));

    it("adds where the PR stands to who works on the ticket", () => {
      expect(flying({ actor: works, pr: pull("green") })).toBe("ada, PR #7 ready to merge");
      expect(flying({ pr: pull("open") }, { detail: "branch ada/1-thing" })).toBe("branch ada/1-thing, PR #7 no checks");
    });

    it("puts who works on it before a PR's standing that stood alone", () => {
      expect(flying({ actor: works, pr: pull("testing") })).toBe("ada, PR #7 testing");
      expect(flying({ actor: actor("person", "works on it", { name: "grace" }), pr: pull("failing") })).toBe("grace, PR #7 failing");
    });

    it("says who works on it before what blocks it, and what blocks one that nobody claimed", () => {
      expect(flying({ actor: works, blockers: [3] })).toBe("ada works on it");
      expect(flying({ actor: works, blockers: [3], pr: pull("testing") })).toBe("ada, PR #7 testing");
      expect(flying({ blockers: [3], pr: pull("testing") })).toBe("blocked by #3, PR #7 testing");
    });

    it("names a medic that works on it", () => {
      expect(flying({ actor: actor("medic", "works on PR #7", { name: "medi", running: true }), pr: pull("failing") })).toBe("medi works on PR #7, failing");
    });

    it("leaves the standing alone when nobody has claimed it", () => {
      expect(flying({ pr: pull("testing") })).toBe("PR #7 testing");
      expect(flying({ actor: actor("wait", "waits on PR #9", { because: "pull" }), pr: pull("failing") })).toBe("PR #7 failing");
      expect(flying({ actor: actor("medic", "a medic may take it", { name: "A medic", because: "pull" }), pr: pull("failing") })).toBe("PR #7 failing");
    });

    it("never names one PR twice", () => {
      const onIt = actor("loop", "works on PR #7", { running: true });
      expect(flying({ actor: onIt, pr: pull("testing") })).toBe("ada works on PR #7, testing");
      expect(flying({ actor: onIt, pr: pull("green") })).toBe("ada works on PR #7, ready to merge");
    });

    it("does not take a longer number for the PR's own", () => {
      expect(flying({ actor: actor("wait", "waits on PR #71", { because: "pull" }), pr: pull("green") })).toBe("waits on PR #71, PR #7 ready to merge");
    });

    it("returns what the operator has to do as it is", () => {
      expect(flying({ actor: actor("you", "blocked: needs a key"), pr: pull("failing") })).toBe("needs a key");
    });

    it("is rowFact's when no PR is open", () => {
      expect(flying({ actor: works })).toBe("ada works on it");
      expect(flying({ actor: works, pr: pull("merged") })).toBe("ada works on it");
      expect(flying({})).toBeNull();
      expect(flying({ actor: works, pr: pull("merged") }, { state: "done" })).toBe("merged in PR #7");
    });
  });

  describe("stateRows", () => {
    const listed = (number: number) => ({ number, title: `#${number}` });
    const pick = (number: number, frees = 0) => ({ ...listed(number), frees, stuck: null });
    const readyGroup = (spec: number | null, tickets: number[], waiting = 0) => ({
      spec: spec === null ? null : { number: spec, title: `Spec ${spec}` },
      staffingGroup: null,
      waiting,
      tickets: tickets.map((number) => pick(number)),
    });
    const heads = (ready: FrontierView["ready"]) =>
      stateRows(view({ ready })).ready.map(({ heading, items }) => [heading, items.map(({ ticket }) => ticket.number)]);

    it("has no rows for an empty view", () => {
      expect(stateRows(view({}))).toEqual({ ready: [], inFlight: [], occupied: [], blocked: [], gates: [], specsAndStuck: [], others: [] });
    });

    it("heads a ready group with its spec, and what waits behind it", () => {
      expect(heads([readyGroup(10, [1]), readyGroup(20, [3, 2], 2)])).toEqual([
        ["Spec 10 · #10", [1]],
        ["Spec 20 · #20 · 2 behind this one", [3, 2]],
      ]);
    });

    it("names a group's staffing group in its heading", () => {
      expect(heads([{ ...readyGroup(10, [1], 1), staffingGroup: "reports" }])).toEqual([["Spec 10 · #10 · reports · 1 behind this one", [1]]]);
    });

    it("has a claimed spec in flight whatever its heading says", () => {
      const inFlight = [{ ...listed(10), loop: "ada", claim: "ada-wip", queued: true }];
      expect(stateRows(view({ tree: [group([], { state: "open" })], inFlight })).inFlight[0]!.ticket).toMatchObject({ state: "in-flight", detail: "ada-wip" });
    });

    it("merges the groups of no spec that follow each other, and heads them only after a spec's", () => {
      expect(heads([readyGroup(null, [1]), readyGroup(null, [2]), readyGroup(10, [3]), readyGroup(null, [4]), readyGroup(null, [5], 1)])).toEqual([
        [undefined, [1, 2]],
        ["Spec 10 · #10", [3]],
        ["Standalone", [4, 5]],
      ]);
      expect(stateRows(view({ ready: [readyGroup(null, [1])] })).ready[0]).not.toHaveProperty("heading");
    });

    it("takes a ticket the tree does not have from its list, in the list's order", () => {
      const rows = stateRows(
        view({
          ready: [{ ...readyGroup(null, []), tickets: [{ ...pick(1, 2), stuck: "ada-blocked", repo: "api" }] }],
          inFlight: [{ ...listed(3), loop: "ada", claim: "ada-wip", queued: true }, { ...listed(2), loop: null, claim: "PR #7", queued: true }],
          occupied: [{ ...listed(4), heldBy: 1 }],
          blocked: [{ ...listed(5), blockers: [1], stuck: "rita-blocked" }],
          gates: [listed(6)],
          specs: [{ ...listed(9), children: 6 }, { ...listed(8), children: 1 }],
          stuck: [{ ...listed(7), label: "ada-blocked" }],
        }),
      );
      const ticket = (number: number, state: RowTicket["state"], over: Partial<RowTicket> = {}) => ({
        ticket: { number, state, stuck: null, heldBy: null, frees: 0, detail: null, ...over },
        title: `#${number}`,
      });
      expect(rows).toEqual({
        ready: [{ items: [{ ...ticket(1, "ready", { frees: 2, stuck: "ada-blocked" }), repo: "api" }] }],
        inFlight: [ticket(3, "in-flight", { detail: "ada-wip" }), ticket(2, "in-flight", { detail: "PR #7" })],
        occupied: [ticket(4, "occupied", { heldBy: 1 })],
        blocked: [ticket(5, "blocked", { stuck: "rita-blocked" })],
        gates: [ticket(6, "open")],
        specsAndStuck: [
          { ...ticket(9, "open"), otherwise: "parent of 6 tickets" },
          { ...ticket(8, "open"), otherwise: "parent of 1 ticket" },
          ticket(7, "open", { stuck: "ada-blocked" }),
        ],
        others: [],
      });
    });

    it("takes a ticket from the tree at any depth", () => {
      const said = { state: "in-flight", stuck: "ada-blocked", heldBy: 3, frees: 4, detail: "ada-wip" } as const;
      const tree = [group([node(5, { children: [node(6, { children: [node(1, said)] })] })])];
      const blocked = [{ ...listed(1), blockers: [], stuck: "rita-blocked" }];
      expect(stateRows(view({ tree, blocked })).blocked[0]!.ticket).toEqual({ number: 1, ...said });
    });

    it("lets the list say what the tree's node leaves out", () => {
      const tree = [group([node(1, { state: "occupied" }), node(2, { state: "in-flight" }), node(3, { state: "blocked" })])];
      const rows = stateRows(
        view({
          tree,
          occupied: [{ ...listed(1), heldBy: 2 }],
          inFlight: [{ ...listed(2), loop: "ada", claim: "ada-wip", queued: true }],
          blocked: [{ ...listed(3), blockers: [2], stuck: "ada-blocked" }],
        }),
      );
      expect(rows.occupied[0]!.ticket.heldBy).toBe(2);
      expect(rows.inFlight[0]!.ticket.detail).toBe("ada-wip");
      expect(rows.blocked[0]!.ticket.stuck).toBe("ada-blocked");
    });

    it("takes a spec from its heading, open when that has no state", () => {
      const tree = [group([], { state: "in-flight", detail: "ada-wip", stuck: "ada-blocked" }), group([], { number: 20, state: null })];
      const specs = [{ ...listed(10), children: 0 }, { ...listed(20), children: 0 }];
      expect(stateRows(view({ tree, specs })).specsAndStuck.map(({ ticket }) => ticket)).toEqual([
        { number: 10, state: "in-flight", detail: "ada-wip", stuck: "ada-blocked", heldBy: null, frees: 0 },
        { number: 20, state: "open", detail: null, stuck: null, heldBy: null, frees: 0 },
      ]);
    });

    it("lets a heading win over the node of the same ticket", () => {
      const tree = [group([], { state: "blocked" }), group([node(10, { state: "open", frees: 2 })], { number: 20 })];
      expect(stateRows(view({ tree, gates: [listed(10)] })).gates[0]!.ticket).toMatchObject({ state: "blocked", frees: 2 });
    });
  });

  describe("the search of By state (#1006)", () => {
    const titled = (number: number, title: string) => ({ number, title });
    const pick = (number: number, title: string) => ({ ...titled(number, title), frees: 0, stuck: null });
    const readyGroup = (spec: number, tickets: ReturnType<typeof pick>[]) => ({
      spec: titled(spec, `Spec ${spec}`),
      staffingGroup: null,
      waiting: 0,
      tickets,
    });
    /** Every list holds a ticket about billing; #5 is blocked and a gate, #9 a spec and a gate. */
    const everyView = () =>
      view({
        ready: [
          readyGroup(10, [pick(1, "Billing page"), pick(2, "Login page"), pick(11, "Export the billing")]),
          readyGroup(20, [pick(3, "Login form")]),
        ],
        inFlight: [
          { ...titled(4, "Billing table"), loop: "ada", claim: "ada-wip", queued: true },
          { ...titled(12, "Login table"), loop: "rita", claim: "rita-wip", queued: true },
        ],
        occupied: [{ ...titled(6, "Billing copy"), heldBy: 4 }],
        blocked: [{ ...titled(5, "Billing export"), blockers: [4], stuck: null }],
        gates: [titled(5, "Billing export"), titled(9, "Billing spec")],
        specs: [{ ...titled(9, "Billing spec"), children: 2 }],
        stuck: [{ ...titled(7, "Billing email"), label: "ada-blocked" }],
        // #1 is ready, so its list has it already; #14 is closed.
        tree: [
          group([
            node(1, { state: "ready", title: "Billing page", children: [node(13, { title: "Billing is slow", repo: "api" })] }),
            node(14, { state: "done", title: "Billing, the old one" }),
          ]),
        ],
      });
    const everyList = () => stateRows(everyView());
    const numbers = (query: string) => {
      const { ready, ...lists } = searchStateRows(everyList(), query);
      const of = (items: (typeof lists)["gates"]) => items.map(({ ticket }) => ticket.number);
      return {
        ready: ready.map(({ heading, items }) => [heading, of(items)]),
        ...Object.fromEntries(Object.entries(lists).map(([name, items]) => [name, of(items)])),
      };
    };

    it("gives the same rows back for a blank query", () => {
      const rows = everyList();
      expect(searchStateRows(rows, "")).toBe(rows);
      expect(searchStateRows(rows, "  ")).toBe(rows);
    });

    it("cuts every list to a word, in order, and drops a ready group with no match", () => {
      expect(numbers("billing")).toEqual({
        ready: [["Spec 10 · #10", [1, 11]]],
        inFlight: [4],
        occupied: [6],
        blocked: [5],
        gates: [5, 9],
        specsAndStuck: [9, 7],
        others: [13],
      });
    });

    it("finds an open ticket that no list has, which only For you shows without a search", () => {
      expect(searchStateRows(everyList(), "slow").others).toEqual([expect.objectContaining({ title: "Billing is slow", repo: "api" })]);
    });

    it.each(["5", "#5"])("finds a ticket by its number, typed as %s", (query) => {
      expect(numbers(query)).toEqual({ ready: [], inFlight: [], occupied: [], blocked: [5], gates: [5], specsAndStuck: [], others: [] });
    });

    it("finds an open spec that is not queued, one whose tickets have all closed too, but not a closed one", () => {
      const tree = [
        group([node(2)], { number: 30, title: "Billing plan" }),
        { ...group([node(3, { state: "done" })], { number: 31, title: "Billing, all built" }), complete: true, specStillOpen: true },
        group([node(4)], { number: 32, title: "Billing, closed", state: null }),
      ];
      expect(searchStateRows(stateRows(view({ tree })), "billing").others.map(({ ticket }) => ticket.number)).toEqual([30, 31]);
    });

    it("leaves out a ticket of another repository that the tree keeps for the one under it", () => {
      const whole = view({
        occupied: [{ ...titled(1, "Billing table"), repo: "api", heldBy: 9 }],
        blocked: [{ ...titled(2, "Billing page"), repo: "web", blockers: [1], stuck: null }],
        tree: [group([node(1, { state: "occupied", title: "Billing table", repo: "api", children: [node(2, { state: "blocked", title: "Billing page", repo: "web" })] })], { state: "done" })],
      });
      const rows = searchStateRows(stateRows(inRepository(whole, "web"), "web"), "billing");
      expect(rows.blocked.map(({ ticket }) => ticket.number)).toEqual([2]);
      expect(rows.others).toEqual([]);
    });

    it("leaves the rows it was given as they were", () => {
      const rows = everyList();
      searchStateRows(rows, "billing");
      expect(rows).toEqual(everyList());
    });

    it("counts a ticket in two lists once", () => {
      const rows = everyList();
      // The ten in the lists, #13 and the spec #10.
      expect(countStateRows(rows)).toBe(12);
      expect(countStateRows(searchStateRows(rows, "#5"))).toBe(1);
      expect(countStateRows(stateRows(view({})))).toBe(0);
    });
  });

  describe("resultCount", () => {
    it("counts a spec with no ticket yet beside the tickets, once", () => {
      const groups = [group([node(1), node(2)]), group([], { number: 20, title: "Billing" })];
      expect(resultCount(groups, "", "open", new Set())).toBe(3);
      expect(resultCount(groups, "billing", "open", new Set())).toBe(1);
      expect(resultCount(groups, "", "you", new Set([20]))).toBe(1);
      expect(resultCount(groups, "nothing like it", "open", new Set())).toBe(0);
    });
  });

  describe("the filters named beside the search (#1006)", () => {
    it("says a repository choice in words", () => {
      expect([EVERY_REPO, NO_REPO, "api"].map(repoWord)).toEqual(["All repositories", "No repository", "api"]);
    });

    it("names none at the defaults", () => {
      expect(activeBacklogFilters({ repo: EVERY_REPO, show: "open", mode: "tree" })).toEqual([]);
    });

    it("names the repository first, then what the tree shows", () => {
      expect(activeBacklogFilters({ repo: "api", show: "you", mode: "tree" })).toEqual([
        { id: "repo", label: "api" },
        { id: "show", label: "Show: For you" },
      ]);
    });

    it("leaves out what the tree shows in By state, which does not read it", () => {
      expect(activeBacklogFilters({ repo: NO_REPO, show: "all", mode: "buckets" })).toEqual([{ id: "repo", label: "No repository" }]);
    });
  });

  describe("treeProgress", () => {
    it("counts every nested ticket, each under one of for you, blocked and ready", () => {
      const roots = [
        node(1, { state: "ready", children: [node(2, { state: "blocked", children: [node(3, { state: "blocked" })] }), node(4, { state: "done" })] }),
        node(5, { state: "ready" }),
        node(6, { state: "in-flight" }),
      ];
      expect(treeProgress(roots, 7, new Set([3, 5]))).toBe("5 open · 2 done · 2 for you · 1 blocked · 1 ready");
    });

    it("leaves out what is zero, and a closed ticket that was the operator's", () => {
      expect(treeProgress([node(1)], 1, new Set())).toBe("1 open");
      expect(treeProgress([node(1, { state: "done" })], 3, new Set([1]))).toBe("3 done");
      expect(treeProgress([node(1), node(2)], 1, new Set())).toBe("2 open");
    });

    it("says when a spec has no tickets yet", () => {
      expect(treeProgress([], 0, new Set())).toBe("no tickets yet");
    });

    it("names the sub-specs only of a spec with no ticket of its own", () => {
      expect(treeProgress([], 0, new Set(), 2)).toBe("2 sub-specs");
      expect(treeProgress([], 0, new Set(), 1)).toBe("1 sub-spec");
      expect(treeProgress([node(1)], 1, new Set(), 2)).toBe("1 open");
    });
  });
});
