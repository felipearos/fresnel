import { describe, expect, it } from "vitest";

import type { FrontierTreeNode, FrontierView, ParkCondition, ParkReason, PullStatusView, StuckReason } from "../contracts";
import {
  actorName,
  conditionText,
  noStuckGroups,
  parkLive,
  parkText,
  stuckGroups,
  stuckReasonsByNumber,
  stuckWord,
  whoActs,
  yours,
  type ActorLoop,
  type ActorTicket,
} from "./blocked-model";
import { ticketActors } from "./ticket-read";

const NOW = Date.parse("2026-11-11T12:00:00Z");
const up = (loop: string, role: ActorLoop["role"]): ActorLoop => ({ loop, role, supervisor: "alive" });
const down = (loop: string, role: ActorLoop["role"]): ActorLoop => ({ loop, role, supervisor: "dead" });
const LOOPS: ActorLoop[] = [up("rafa", "coder"), down("rita", "coder"), up("medi", "pr-medic"), up("cido", "ci-doctor")];
const at = (minutes: number): string => new Date(NOW + minutes * 60_000).toISOString();

const park = (over: Partial<ParkReason> = {}): ParkReason => ({
  loop: "rita",
  label: "rita-blocked",
  pr: 42,
  summary: "#700 to land",
  condition: { kind: "reference", ref: "#700" },
  since: at(-60),
  budgetUntil: at(90),
  remainingSeconds: 90 * 60,
  expired: false,
  escalatedAt: null,
  ...over,
});

/** The three ways a park is spent: expired, escalated, or past its budget by the page's clock though the view says live. */
const SPENT: [string, ParkReason][] = [
  ["expired", park({ expired: true, budgetUntil: at(-5), remainingSeconds: 0 })],
  ["escalated", park({ expired: true, escalatedAt: at(-1), budgetUntil: at(-5), remainingSeconds: 0 })],
  ["past its budget by the page clock", park({ budgetUntil: at(-1) })],
];

const reason = (number: number, kind: StuckReason["kind"], parked: ParkReason | null = null): StuckReason => ({
  number,
  title: `#${number}`,
  kind,
  reason: null,
  pr: null,
  migration: null,
  at: null,
  park: parked,
});

const view = (stuckReasons: StuckReason[]): FrontierView => ({
  ready: [],
  occupied: [],
  specs: [],
  inFlight: [],
  blocked: [],
  gates: [],
  stuck: [],
  tree: [],
  stuckReasons,
  untriaged: [],
  triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
  human: [],
  dropped: [],
});

describe("stuck groups", () => {
  it("puts migration blocks apart, and unknown reasons with the other reasons", () => {
    const groups = stuckGroups(view([reason(1109, "other"), reason(1219, "migration"), reason(1040, "unknown")]), LOOPS, NOW);
    expect(groups.migration.map((r) => r.number)).toEqual([1219]);
    expect(groups.other.map((r) => r.number)).toEqual([1109, 1040]);
  });

  it("is empty for a backlog with nothing stuck", () => {
    expect(stuckGroups(view([]), LOOPS, NOW)).toEqual(noStuckGroups());
  });

  it("puts a flake block under the ci-doctor rather than under needs-triage", () => {
    // The third acceptance criterion of felipearos/ralph#160: the doctor
    // unparks it unasked, so an operator has nothing to do and the ticket must
    // not be counted among the ones that need a look.
    const groups = stuckGroups(view([reason(1557, "ci-flake"), reason(1109, "other"), reason(1219, "migration")]), LOOPS, NOW);
    expect(groups.doctor.map((r) => r.number)).toEqual([1557]);
    expect(groups.other.map((r) => r.number)).toEqual([1109]);
    expect(groups.migration.map((r) => r.number)).toEqual([1219]);
  });

  it("partitions: every stuck ticket is in exactly one group", () => {
    const reasons = [
      reason(1, "migration"),
      reason(2, "ci-flake"),
      reason(3, "other"),
      reason(4, "unknown"),
      reason(5, "ci-flake"),
    ];
    const groups = stuckGroups(view(reasons), LOOPS, NOW);
    const placed = [...groups.parked, ...groups.migration, ...groups.doctor, ...groups.other].map((r) => r.number);
    expect([...placed].sort((left, right) => left - right)).toEqual([1, 2, 3, 4, 5]);
    expect(new Set(placed).size).toBe(placed.length);
  });

  it("keeps the empty partition's keys the same as a real one, so a reader cannot fall behind", () => {
    expect(Object.keys(noStuckGroups()).sort()).toEqual(
      Object.keys(stuckGroups(view([reason(1, "migration"), reason(2, "ci-flake"), reason(3, "other")]), LOOPS, NOW)).sort(),
    );
  });

  it("names a migration block by what it needs, and any other by its label", () => {
    const byNumber = stuckReasonsByNumber(view([reason(1219, "migration"), reason(1109, "other")]));
    expect(stuckWord("rafa-blocked", byNumber.get(1219), NOW)).toBe("needs migration");
    expect(stuckWord("ralph-blocked", byNumber.get(1109), NOW)).toBe("ralph-blocked");
    expect(stuckWord("remo-blocked", byNumber.get(1), NOW)).toBe("remo-blocked");
  });

  it("says a flake block is a flaky test, so the ci-doctor's intake does not read as human triage", () => {
    const byNumber = stuckReasonsByNumber(view([reason(1557, "ci-flake"), reason(1109, "other")]));
    expect(stuckWord("ralph-blocked", byNumber.get(1557), NOW)).toBe("flaky test");
    expect(stuckWord("ralph-blocked", byNumber.get(1109), NOW)).toBe("ralph-blocked");
  });
});

describe("parks", () => {
  it("puts a live-parked ticket under parked, ahead of its kind, and nowhere else", () => {
    const groups = stuckGroups(view([reason(1, "migration", park()), reason(2, "other", park()), reason(3, "migration")]), LOOPS, NOW);
    expect(groups.parked.map((r) => r.number)).toEqual([1, 2]);
    expect(groups.migration.map((r) => r.number)).toEqual([3]);
    expect(groups.other).toEqual([]);
  });

  it.each(SPENT)("puts a %s park in a group a person acts on, never the doctor's", (_, spent) => {
    const groups = stuckGroups(
      view([reason(1, "migration", spent), reason(2, "ci-flake", spent), reason(3, "other", spent), reason(4, "ci-flake")]),
      LOOPS,
      NOW,
    );
    expect(groups.parked).toEqual([]);
    expect(groups.migration.map((r) => r.number)).toEqual([1]);
    expect(groups.other.map((r) => r.number)).toEqual([2, 3]);
    expect(groups.doctor.map((r) => r.number)).toEqual([4]);
    expect(parkLive(spent, NOW)).toBe(false);
    // A migration's badge already names the person's next step; any other says the park ran out.
    expect(stuckWord("rita-blocked", reason(1, "migration", spent), NOW)).toBe("needs migration");
    expect(stuckWord("rita-blocked", reason(2, "ci-flake", spent), NOW)).toBe("park ran out");
  });

  it("calls a live park parked, whatever the kind", () => {
    expect(parkLive(park(), NOW)).toBe(true);
    expect(stuckWord("rita-blocked", reason(1, "migration", park()), NOW)).toBe("parked");
  });

  it("says what a live park waits for and how long it has left by the page clock", () => {
    expect(parkText(park(), NOW)).toBe("parked: waiting for #700 to land · 1h 30m left");
  });

  it("names the condition that never held once a park is spent", () => {
    expect(parkText(SPENT[0]![1], NOW)).toBe("park ran out: #700 to land never held");
    expect(parkText(SPENT[1]![1], NOW)).toBe("park ran out: #700 to land never held · escalated");
    expect(parkText(SPENT[2]![1], NOW)).toBe("park ran out: #700 to land never held");
  });

  it("shows no time left on a hold, which never runs out", () => {
    const held = { ...SPENT[0]![1], condition: { kind: "hold-lifted" as const }, expired: false, budgetUntil: "2036-01-01T00:00:00Z" };
    expect(parkText(held, NOW)).toBe("parked: waiting for a person to take `hold` off the PR");
  });

  it("words each condition kind", () => {
    const cases: [ParkCondition, string][] = [
      [{ kind: "reference", ref: "#123" }, "#123 to land"],
      [{ kind: "check", name: "test", on: "pr" }, "check test green on the PR"],
      [{ kind: "check", name: "deploy", on: "main" }, "check deploy green on main"],
      [{ kind: "step", check: "buildkite", step: "e2e" }, "buildkite step e2e green"],
      [{ kind: "label-removed", label: "needs-design" }, "label needs-design removed"],
      [{ kind: "hold-lifted" }, "a person to take `hold` off the PR"],
      [{ kind: "migration-lane" }, "the PR whose migration goes first to land"],
    ];
    for (const [condition, text] of cases) expect(conditionText(condition)).toBe(text);
  });
});

describe("who acts next", () => {
  const NO_MEDIC = LOOPS.filter((loop) => loop.role !== "pr-medic");
  const MEDIC_DOWN = [...NO_MEDIC, down("medi", "pr-medic")];
  const blocked = (over: Partial<StuckReason> = {}): Partial<ActorTicket> => ({
    stuck: "rafa-blocked",
    reason: { ...reason(7, "other"), reason: "blocked: PR #50 red twice", ...over },
  });
  const pr = (labels: string[] | undefined, over: Partial<PullStatusView> = {}): Partial<ActorTicket> => ({
    pull: { issue: 7, pr: 50, state: "failing", draft: false, mergedAt: null, branch: "fix/thing", waitsOn: null, ...(labels && { labels }), ...over },
    claim: { loop: null, claim: "PR #50" },
  });
  const claimed = (claim: string, loop: string | null = null): Partial<ActorTicket> => ({ claim: { loop, claim } });
  const act = (ticket: Partial<ActorTicket>, loops: readonly ActorLoop[] = LOOPS) =>
    whoActs({ stuck: null, reason: undefined, human: null, detail: null, claim: null, behind: false, pull: undefined, ...ticket }, loops, NOW);
  const said = (ticket: Partial<ActorTicket>, loops?: readonly ActorLoop[]): string | null => {
    const actor = act(ticket, loops);
    return actor === null ? null : `${actor.who} | ${actorName(actor)} | ${actor.line}`;
  };
  const HOLD: ParkCondition = { kind: "hold-lifted" };
  const DECIDE: ParkCondition = { kind: "label-removed", label: "rita-blocked" };

  const TABLE: [string, Partial<ActorTicket>, string | null, (readonly ActorLoop[])?][] = [
    // 1: a park only a person can end
    ["1: a hold", blocked({ park: park({ condition: HOLD }) }), "you | You | take `hold` off PR #42: blocked: PR #50 red twice"],
    ["1: a hold past its budget", blocked({ park: park({ condition: HOLD, budgetUntil: at(-1) }) }), "you | You | take `hold` off PR #42: blocked: PR #50 red twice"],
    ["1: a decision", blocked({ park: park({ condition: DECIDE }) }), "you | You | decide, then take `rita-blocked` off: blocked: PR #50 red twice"],
    ["1: a decision with no reason", blocked({ reason: null, park: park({ condition: DECIDE, summary: "pick a colour" }) }), "you | You | decide, then take `rita-blocked` off: pick a colour"],
    // 2: any other live park
    ["2: a reference", blocked({ park: park() }), "wait | Waiting | waits for #700 to land"],
    ["2: a summary that does not name it", blocked({ park: park({ summary: "the schema change" }) }), "wait | Waiting | waits for the schema change (#700 to land)"],
    ["2: a summary naming a longer number", blocked({ park: park({ summary: "#7001 and more" }) }), "wait | Waiting | waits for #7001 and more (#700 to land)"],
    ["2: a check", blocked({ park: park({ summary: "", condition: { kind: "check", name: "test", on: "main" } }) }), "wait | Waiting | waits for check test green on main"],
    ["2: a flake under a live park", blocked({ kind: "ci-flake", park: park() }), "wait | Waiting | waits for #700 to land"],
    // 3: a flake
    ["3: a flake", blocked({ kind: "ci-flake" }), "doctor | cido | flaky test"],
    ["3: a flake, doctor down", blocked({ kind: "ci-flake" }), "doctor | cido (not running) | flaky test", [down("cido", "ci-doctor")]],
    ["4: a flake with no doctor", blocked({ kind: "ci-flake" }), "you | You | blocked: PR #50 red twice", [up("rafa", "coder")]],
    // 4: any other block
    ["4: a migration names its file", blocked({ kind: "migration", reason: "needs-migration: draft PR #50 ready", migration: "migrations/1.sql" }), "you | You | needs-migration: draft PR #50 ready · migrations/1.sql"],
    ["4: a migration already naming it", blocked({ kind: "migration", reason: "needs-migration: apply migrations/1.sql", migration: "migrations/1.sql" }), "you | You | needs-migration: apply migrations/1.sql"],
    ["4: a spent park", blocked({ park: SPENT[0]![1] }), "you | You | park ran out: #700 to land never held · blocked: PR #50 red twice"],
    ["4: a spent park on a flake", blocked({ kind: "ci-flake", reason: null, park: SPENT[1]![1] }), "you | You | park ran out: #700 to land never held · escalated"],
    ["4: no reason", blocked({ kind: "unknown", reason: null }), "you | You | no block reason found"],
    ["4: a label with no record at all", { stuck: "rafa-blocked" }, "you | You | no block reason found"],
    // 5: a human reason
    ["5: triaged for a person", { human: "ready-for-human" }, "you | You | triaged for a person"],
    ["5: held", { human: "held" }, "you | You | held out of scope"],
    ["5: no repository", { human: "no-repository" }, "you | You | does not say which repository builds it"],
    ["5: two repositories", { human: "no-repository", detail: "more than one repository label: repo:api and repo:web" }, "you | You | more than one repository label: repo:api and repo:web"],
    // 6: hold and a give-up on the PR
    ["6: hold", pr(["hold"]), "you | You | `hold` is on PR #50"],
    ["6: a medic gave up", pr(["medi-blocked"]), "you | You | medi gave up on PR #50"],
    ["6: a loop nobody knows gave up", pr(["gone-blocked"]), "you | You | `gone-blocked` is on PR #50"],
    // 7: a claim on the PR
    ["7: a medic", pr(["merge-rescue", "medi-wip"]), "medic | medi | works on PR #50"],
    ["7: a medic that is down", pr(["medi-wip"]), "medic | medi (not running) | works on PR #50", MEDIC_DOWN],
    ["7: a loop nobody knows", pr(["gone-wip"]), "loop | gone-wip | works on PR #50"],
    // 8: a wait on another PR
    ["8: a known PR", pr(["waits-on-pr"], { waitsOn: { pr: 40 } }), "wait | Waiting | waits on PR #40"],
    ["8: a PR not known yet", pr(["waits-on-pr"], { waitsOn: { pr: null } }), "wait | Waiting | waits on another PR"],
    ["8: a wait that is over", pr(["waits-on-pr"], { waitsOn: null }), "medic | A medic | a medic may take it"],
    // 9: a handed-over draft
    ["9: a handed-over draft", pr(["merge-handoff"], { draft: true }), "you | You | the handed-over PR #50 is a draft"],
    // 10: handed to a person to merge
    ["10: a coder's done, green", pr(["rafa-done"], { state: "green", branch: "rafa/7-x" }), "you | You | PR #50 was handed to a person to merge"],
    ["10: a coder's done, red", pr(["rafa-done"], { branch: "rafa/7-x" }), "you | You | PR #50 was handed to a person to merge"],
    ["10: a coder's done on another branch", pr(["rafa-done"], { state: "green", branch: "rita/7-x" }), null],
    ["10: a coder's done, queued", pr(["rafa-done"], { state: "queued", branch: "rafa/7-x" }), null],
    ["10: a coder's done, handed to the queue", pr(["rafa-done", "merge-handoff"], { state: "green", branch: "rafa/7-x" }), null],
    ["10: a medic's done, green", pr(["medi-done"], { state: "green" }), "you | You | medi left PR #50 green, for a person to merge"],
    ["10: a medic's done, the coder down", pr(["medi-done"], { state: "green", branch: "rita/7-x" }), "you | You | medi left PR #50 green, for a person to merge"],
    ["10: a medic's done, the coder running", pr(["medi-done"], { state: "green", branch: "rafa/7-x" }), null],
    ["10: a medic's done, red again", pr(["medi-done"]), "medic | A medic | a medic may take it"],
    // 11: a claim on the ticket
    ["11: a loop", claimed("rafa-wip", "rafa"), "loop | rafa | works on it"],
    ["11: a loop that is down", claimed("rita-wip", "rita"), "loop | rita (not running) | works on it"],
    ["11: a loop nobody knows", claimed("gone-wip", "gone"), "loop | gone-wip | works on it"],
    ["11: a claim label with no loop read off it", claimed("gone-wip"), "loop | gone-wip | works on it"],
    ["11: a person", claimed("assigned to octocat"), "person | octocat | works on it"],
    ["11: the operator's own", { ...claimed("assigned to octocat"), mine: true }, "you | You | assigned to you"],
    ["11: the operator's own, with a red PR a medic may take", { ...pr([]), mine: true }, "you | You | assigned to you"],
    ["11: the operator's own, claimed by a loop", { ...claimed("rafa-wip", "rafa"), mine: true }, "loop | rafa | works on it"],
    ["11: the operator's own, claimed by a loop nobody knows", { ...claimed("gone-wip"), mine: true }, "loop | gone-wip | works on it"],
    ["11: the operator's own, behind another ticket", { mine: true, behind: true }, null],
    ["11: only a PR", claimed("PR #50"), null],
    ["11: only a branch", claimed("branch rafa/7-x"), null],
    // 12 and 13: a medic
    ["12: rescue", pr(["merge-rescue"], { branch: "rafa/7-x" }), "medic | A medic | none has taken it yet"],
    ["12: handed over", pr(["merge-handoff"], { branch: "rafa/7-x" }), "medic | A medic | none has taken it yet"],
    ["13: no loop's branch", pr([]), "medic | A medic | a medic may take it"],
    ["13: a stopped coder's", pr([], { branch: "rita/7-x" }), "medic | A medic | a medic may take it: rita is not running"],
    // 14: nobody
    ["14: handed over, no medic running", pr(["merge-rescue"], { branch: "rafa/7-x" }), "nobody | Nobody | nobody has it: no medic is running, so it goes back to its loop", MEDIC_DOWN],
    ["14: a draft", pr([], { draft: true, branch: "rafa/7-x" }), "nobody | Nobody | nobody has it: it is a draft"],
    ["14: a running coder's", pr([], { branch: "rafa/7-x" }), "nobody | Nobody | nobody has it: rafa takes it before new work"],
    ["14: a stopped coder's, no medic", pr([], { branch: "rita/7-x" }), "nobody | Nobody | nobody has it", NO_MEDIC],
    ["14: no loop's, no medic", pr([]), "nobody | Nobody | nobody has it", NO_MEDIC],
    // the order between the rows
    ["a blocked ticket whose PR a medic holds", { ...pr(["medi-wip"]), ...blocked() }, "you | You | blocked: PR #50 red twice"],
    ["a held PR whose ticket is claimed", { ...pr(["hold"]), ...claimed("rafa-wip", "rafa") }, "you | You | `hold` is on PR #50"],
    ["a given-up PR a medic still marks", pr(["medi-wip", "medi-blocked"]), "you | You | medi gave up on PR #50"],
    ["a waiting PR whose ticket is claimed", { ...pr(["waits-on-pr"], { waitsOn: { pr: 40 } }), ...claimed("rafa-wip", "rafa") }, "wait | Waiting | waits on PR #40"],
    ["a claimed ticket with a red PR", { ...pr([]), ...claimed("rafa-wip", "rafa") }, "loop | rafa | works on it"],
    // behind another ticket
    ["a red PR behind another ticket", { ...pr([]), claim: null, behind: true }, null],
    ["a red rescue behind another ticket", { ...pr(["merge-rescue"]), claim: null, behind: true }, null],
    ["a hold behind another ticket", { ...pr(["hold"]), claim: null, behind: true }, "you | You | `hold` is on PR #50"],
    // nothing to say, or nothing known
    ["ready", {}, null],
    ["green", pr([], { state: "green" }), null],
    ["testing", pr([], { state: "testing" }), null],
    ["merged", pr(["hold"], { state: "merged" }), null],
    ["labels not known, red", pr(undefined), null],
    ["labels not known, claimed", { ...pr(undefined), ...claimed("rafa-wip", "rafa") }, "loop | rafa | works on it"],
  ];

  it.each(TABLE)("%s", (_name, ticket, expected, loops) => {
    expect(said(ticket, loops)).toBe(expected);
  });

  it("names the loop that takes a red PR nobody has, and none for one that stays", () => {
    expect(act(pr([], { branch: "rafa/7-x" }))!.next).toBe("rafa");
    expect(act(pr(["merge-rescue"], { branch: "rafa/7-x" }), MEDIC_DOWN)!.next).toBe("rafa");
    // Its loop does not take a draft back, and a stopped one takes nothing.
    expect(act(pr([], { draft: true, branch: "rafa/7-x" }))!.next).toBeUndefined();
    expect(act(pr([], { branch: "rita/7-x" }), NO_MEDIC)!.next).toBeUndefined();
  });

  const node = (number: number, state: FrontierTreeNode["state"], over: Partial<FrontierTreeNode> = {}): FrontierTreeNode => ({
    number,
    title: `#${number}`,
    state,
    stuck: null,
    detail: null,
    otherBlockers: [],
    heldBy: null,
    frees: 0,
    human: null,
    children: [],
    ...over,
  });

  it("gathers a ticket from every part of the view, once, and leaves closed ones out", () => {
    const backlog: FrontierView = {
      ...view([reason(1, "migration"), reason(5, "other"), reason(6, "other")]),
      tree: [
        {
          spec: { number: 9, title: "spec", state: "open", detail: null, stuck: "rafa-blocked", blockers: [] },
          under: null,
          subSpecs: [],
          total: 3,
          complete: false,
          specStillOpen: false,
          roots: [node(1, "in-flight", { stuck: "rafa-blocked", children: [node(2, "blocked")] }), node(6, "done", { stuck: "rafa-blocked" })],
        },
      ],
      inFlight: [
        { number: 1, title: "#1", loop: null, claim: "PR #50", queued: true },
        { number: 3, title: "#3", loop: null, claim: "PR #51", queued: true },
      ],
      human: [
        { number: 4, title: "#4", reason: "needs-info" },
        { number: 7, title: "#7", reason: "no-repository", detail: "no repository label: add repo:api or repo:web" },
      ],
    };
    const pull = (issue: number, labels: string[]): PullStatusView => ({ issue, pr: issue + 50, state: "failing", draft: false, mergedAt: null, labels, branch: "x", waitsOn: null });
    const actors = ticketActors(backlog, [pull(1, []), pull(2, []), pull(3, ["hold"])], LOOPS, NOW);
    expect([...actors.keys()].sort()).toEqual([1, 2, 3, 4, 5, 7, 9]);
    // 2 is behind 1: a red PR there says nothing about who has it.
    expect(actors.get(2)!.actor).toBeNull();
    expect(yours(actors).map((entry) => [entry.number, entry.actor.because])).toEqual([
      [1, "block"],
      [3, "pull"],
      [4, "human"],
      [5, "block"],
      [7, "human"],
      [9, "block"],
    ]);
    expect(actors.get(7)!.actor!.line).toBe("no repository label: add repo:api or repo:web");
  });

  it("puts no ticket of the operator's in a group that says nobody has to act", () => {
    const hold = reason(1, "other", park({ condition: HOLD }));
    const decide = reason(2, "migration", park({ condition: DECIDE }));
    const flake = reason(3, "ci-flake");
    const live = reason(4, "other", park());
    const all = view([hold, decide, flake, live]);
    for (const loops of [LOOPS, [up("rafa", "coder")]]) {
      const groups = stuckGroups(all, loops, NOW);
      const mine = new Set(yours(ticketActors(all, null, loops, NOW)).map((entry) => entry.number));
      expect([...groups.parked, ...groups.doctor].filter((entry) => mine.has(entry.number))).toEqual([]);
      expect([...groups.migration, ...groups.other].filter((entry) => !mine.has(entry.number))).toEqual([]);
    }
  });
});
