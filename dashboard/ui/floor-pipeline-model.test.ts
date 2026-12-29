import { describe, expect, it } from "vitest";

import type { NextActor } from "./blocked-model";
import type { AgentState, ProjectRead, ReadOutcome } from "./factory-model";
import { type AgentLine, type ChipTrail, type PipelineRow, STAGE_COLUMNS, stageHealth, type TicketChip, type TrailStep } from "./factory-views-model";
import {
  chipTrouble,
  emptyStageLine,
  FIRST_STAGE,
  healthLine,
  offTicket,
  readRows,
  sheetTab,
  STAGES,
  stageLine,
  stageProjects,
  standsLine,
  ticketsRead,
} from "./floor-pipeline-model";
import { tabKey } from "./side-panel-model";

const NOW = Date.parse("2026-10-13T14:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

const card = (number: number, over: Partial<TicketChip> = {}): TicketChip => ({
  key: `acme:${number}`,
  number,
  title: `ticket ${number}`,
  url: null,
  agent: null,
  pr: null,
  held: null,
  heldKind: null,
  shippedAt: null,
  trail: null,
  act: null,
  labels: [],
  frees: 0,
  behind: null,
  aside: false,
  ...over,
});

const trail = (over: Partial<ChipTrail> = {}): ChipTrail => ({
  iterations: 0,
  bounces: null,
  claimedAt: null,
  ms: null,
  ciMs: 0,
  queueMs: 0,
  failedBuild: null,
  steps: [],
  earlier: 0,
  all: [],
  ...over,
});

const step = (startedAgo: number, ms: number, over: Partial<TrailStep> = {}): TrailStep => ({
  kind: "iteration",
  n: 1,
  startedAt: ago(startedAgo),
  ms,
  live: false,
  label: "remo · done",
  tone: "muted",
  ended: "done",
  failed: [],
  url: null,
  ...over,
});

const agent = (state: AgentState): TicketChip["agent"] => ({ loop: "remo", state, href: "/p/acme/loops/remo" });
const pull = (state: NonNullable<TicketChip["pr"]>["state"]): TicketChip["pr"] => ({ number: 90, state, url: null, known: true });
const act = (over: Partial<NextActor> = {}): NextActor => ({ who: "loop", name: "remo", running: true, line: "works on it", because: "claim", ...over });

/** Nothing has run on it for five hours. */
const quiet = trail({ ms: 6 * HOUR, all: [step(6 * HOUR, HOUR)] });

const failing = (number: number) => card(number, { pr: pull("failing") });
const stopped = (number: number) => card(number, { agent: agent("blocked") });
const stuck = (number: number) => card(number, { trail: quiet });
const merged = (number: number, shippedAt: string | null) => card(number, { pr: pull("merged"), shippedAt });

const row = (id: string, columns: Partial<PipelineRow["columns"]> = {}, bench: AgentLine[] = []): PipelineRow => ({
  id,
  bench,
  columns: { queued: [], coding: [], review: [], shipped: [], ...columns },
});

const numbers = (chips: readonly TicketChip[] | undefined) => chips?.map((chip) => chip.number);

it("names the stages in the order a ticket goes through them, and opens on the pull requests", () => {
  expect(STAGES.map(([stage]) => stage)).toEqual([...STAGE_COLUMNS]);
  expect(STAGES.map(([, title]) => title)).toEqual(["Queued", "Coding", "PR and CI", "Shipped"]);
  expect(FIRST_STAGE).toBe("review");
});

describe("a ticket's trouble", () => {
  it("is the first that applies: failing, then stopped, then stuck", () => {
    const all = card(1, { pr: pull("failing"), agent: agent("blocked"), heldKind: "stuck", held: "stuck (remo)" });
    expect(chipTrouble(all, NOW)).toBe("failing");
    expect(chipTrouble({ ...all, pr: pull("open") }, NOW)).toBe("stopped");
    expect(chipTrouble({ ...all, pr: null, agent: null }, NOW)).toBe("stuck");
  });

  it("is stuck in flight when nothing has moved it for hours", () => {
    expect(chipTrouble(stuck(1), NOW)).toBe("stuck");
    // No trail, or held in the queue: nobody can say it went quiet.
    expect(chipTrouble(card(1), NOW)).toBeNull();
    expect(chipTrouble(card(1, { trail: quiet, held: "waits behind a pick", heldKind: "occupied" }), NOW)).toBeNull();
  });

  it("is never slowness, and never a shipped ticket's", () => {
    const slow = card(1, { agent: agent("working"), trail: trail({ ms: 9 * HOUR, all: [step(9 * HOUR, 9 * HOUR, { live: true, ended: null })] }) });
    expect(chipTrouble(slow, NOW)).toBeNull();
    expect(chipTrouble(card(1, { pr: pull("merged"), agent: agent("blocked"), trail: quiet }), NOW)).toBeNull();
  });
});

describe("where a ticket stands", () => {
  const says = (over: Partial<TicketChip>) => standsLine(card(1, over), NOW);

  it("says when a shipped ticket merged, or only that it did", () => {
    expect(says({ pr: pull("merged"), shippedAt: ago(12 * MINUTE) })).toEqual({ text: "Merged 12m ago", tone: "good" });
    expect(says({ pr: pull("merged"), shippedAt: "soon" })).toEqual({ text: "Merged", tone: "good" });
    expect(says({ pr: pull("merged") })).toEqual({ text: "Merged", tone: "good" });
  });

  it("puts failing checks before who acts on them", () => {
    expect(says({ pr: pull("failing") })).toEqual({ text: "Checks failing", tone: "bad" });
    expect(says({ pr: pull("failing"), act: act({ running: false, line: "has to fix it" }) })).toEqual({
      text: "Checks failing · remo (not running): has to fix it",
      tone: "bad",
    });
  });

  it("says who acts next, louder when it is the operator and loudest when something is wrong", () => {
    expect(says({ act: act({ because: "pull", line: "answers the review" }), pr: pull("testing") })).toEqual({ text: "remo: answers the review", tone: "muted" });
    const you = act({ who: "you", name: "You", running: null, line: "answer it" });
    expect(says({ act: you, held: "triaged for a person", heldKind: "human" })).toEqual({ text: "You: answer it", tone: "warn" });
    expect(says({ act: you, held: "stuck (remo)", heldKind: "stuck" })).toEqual({ text: "You: answer it", tone: "bad" });
  });

  it("does not repeat a running agent's claim, nor say that a stopped one works on it", () => {
    expect(says({ act: act(), agent: agent("working"), pr: pull("testing") })).toEqual({ text: "Checks running", tone: "warn" });
    expect(says({ act: act(), agent: agent("working") })).toEqual({ text: "Being coded", tone: "muted" });
    expect(says({ act: act(), agent: agent("blocked") })).toEqual({ text: "Stopped", tone: "bad" });
    // Whose claim it is still matters when that loop is not running, or is a person.
    expect(says({ act: act({ running: false }), agent: agent("down") })).toEqual({ text: "remo (not running): works on it", tone: "muted" });
    expect(says({ act: act({ who: "nobody", name: "Nobody", running: null, line: "nobody has it", because: "pull" }), pr: pull("green"), trail: quiet })).toEqual({
      text: "Stuck · Nobody: nobody has it",
      tone: "bad",
    });
  });

  it("says why a queued ticket waits when nobody is named", () => {
    expect(says({ held: "stuck (remo)", heldKind: "stuck" })).toEqual({ text: "Stuck (remo)", tone: "bad" });
    expect(says({ held: "waits behind a pick", heldKind: "occupied", pr: pull("open") })).toEqual({ text: "Waits behind a pick", tone: "muted" });
  });

  it("says where its pull request stands", () => {
    expect(says({ pr: pull("queued"), trail: quiet })).toEqual({ text: "In the merge queue", tone: "info" });
    // Green, but nothing has moved it for hours: the row must not read as good news.
    expect(says({ pr: pull("green"), trail: quiet })).toEqual({ text: "Checks green, not queued yet · stuck", tone: "bad" });
  });

  it("says what went wrong on the way before how long it has been coded", () => {
    expect(says({ trail: quiet })).toEqual({ text: "No agent on it for 5h", tone: "bad" });
    const retried = trail({ ms: HOUR, all: [step(HOUR, MINUTE, { ended: "retry later" }), step(MINUTE, MINUTE, { live: true, ended: null })] });
    expect(says({ agent: agent("working"), trail: retried })).toEqual({ text: "1 try ended unfinished", tone: "warn" });
    expect(says({ agent: agent("blocked"), trail: retried })).toEqual({ text: "Stopped · 1 try ended unfinished", tone: "bad" });
    // An agent is on it, so the trail has no words of its own for the quiet.
    expect(says({ agent: agent("idle"), trail: quiet })).toEqual({ text: "Stuck", tone: "bad" });
    expect(says({ agent: agent("working"), trail: trail({ ms: 20 * MINUTE }) })).toEqual({ text: "Being coded for 20m", tone: "muted" });
    expect(says({ trail: trail() })).toEqual({ text: "Being coded", tone: "muted" });
  });

  it("falls back to its agent, and to the queue", () => {
    expect(says({ agent: agent("working") })).toEqual({ text: "Being coded", tone: "muted" });
    expect(says({ agent: agent("blocked") })).toEqual({ text: "Stopped", tone: "bad" });
    expect(says({})).toEqual({ text: "Ready next", tone: "muted" });
  });
});

describe("a stage's projects", () => {
  const opens = (rows: PipelineRow[]) => stageProjects(rows, "review", NOW).map((project) => [project.id, project.startsOpen]);

  it("leaves out a project with nothing in the stage", () => {
    expect(stageProjects([row("a", { coding: [card(1)] }), row("b", { review: [card(2)] })], "review", NOW).map(({ id }) => id)).toEqual(["b"]);
    expect(stageProjects([], "review", NOW)).toEqual([]);
  });

  it("puts the ones with trouble first and opens each of them", () => {
    expect(opens([row("a", { review: [failing(1)] }), row("b", { review: [card(2)] }), row("c", { review: [failing(3)] })])).toEqual([
      ["a", true],
      ["c", true],
      ["b", false],
    ]);
    expect(opens([row("a", { review: [card(1)] }), row("b", { review: [stopped(2)] })])).toEqual([
      ["b", true],
      ["a", false],
    ]);
  });

  it("opens only the first when nothing is wrong", () => {
    expect(opens([row("b", { review: [card(1)] }), row("a", { review: [card(2)] })])).toEqual([
      ["b", true],
      ["a", false],
    ]);
  });

  it.each(["coding", "review"] as const)("lists what went wrong first in %s, ties as given, and leaves its input alone", (stage) => {
    const chips = [card(9), stuck(8), failing(7), card(2), stopped(6), failing(3), stuck(1), stopped(4)];
    const rows = [row("a", { [stage]: chips })];
    const before = structuredClone(rows);
    const [project] = stageProjects(rows, stage, NOW);
    expect(project?.groups).toHaveLength(1);
    expect(project?.groups[0]).toMatchObject({ key: "all", title: null });
    expect(numbers(project?.groups[0]?.chips)).toEqual([7, 3, 6, 4, 8, 1, 9, 2]);
    expect(project).toMatchObject({ count: 8, summary: "2 failing · 2 stopped · 2 stuck" });
    expect([...(project?.troubled ?? [])].sort()).toEqual([1, 3, 4, 6, 7, 8].map((number) => `acme:${number}`));
    expect(rows).toEqual(before);
  });

  it("has no summary when nothing is wrong, and leaves the zeros out of one", () => {
    const [bad, good] = stageProjects([row("a", { coding: [card(1)] }), row("b", { coding: [stopped(2)] })], "coding", NOW);
    expect(bad?.summary).toBe("1 stopped");
    expect(good?.summary).toBeNull();
  });

  it("groups the queue by why a ticket waits, and loses none of an unknown kind", () => {
    const held = (number: number, heldKind: TicketChip["heldKind"]) => card(number, { held: "waits", heldKind });
    const chips = [card(5), card(2), held(10, "occupied"), held(9, null), held(8, "blocked"), held(7, "stuck"), held(6, "human"), held(4, "human")];
    const rows = [row("a", { queued: chips })];
    const before = structuredClone(rows);
    const [project] = stageProjects(rows, "queued", NOW);
    expect(project?.groups.map((group) => [group.key, group.title, numbers(group.chips)])).toEqual([
      ["ready", "Ready next", [5, 2]],
      ["human", "On a person", [6, 4]],
      ["stuck", "Stuck", [7]],
      ["blocked", "Blocked behind another", [9, 8]],
      ["occupied", "Behind a pick", [10]],
    ]);
    expect(project).toMatchObject({ count: 8, summary: "2 ready · 2 on a person · 1 stuck · 2 blocked · 1 behind a pick", troubled: ["acme:7"] });
    expect(rows).toEqual(before);
  });

  it("leaves the queue's empty groups out", () => {
    const [project] = stageProjects([row("a", { queued: [card(1, { held: "waits", heldKind: "blocked" })] })], "queued", NOW);
    expect(project?.groups.map(({ key }) => key)).toEqual(["blocked"]);
    expect(project?.summary).toBe("1 blocked");
  });

  it("keeps the shipped in the order given and says when the newest merged", () => {
    const [timed, untimed] = stageProjects(
      [row("a", { shipped: [merged(3, "soon"), merged(2, ago(2 * HOUR)), merged(1, ago(12 * MINUTE))] }), row("b", { shipped: [merged(4, null)] })],
      "shipped",
      NOW,
    );
    expect(numbers(timed?.groups[0]?.chips)).toEqual([3, 2, 1]);
    expect(timed).toMatchObject({ summary: "last 12m ago", troubled: [] });
    expect(untimed?.summary).toBeNull();
  });
});

describe("a stage's health", () => {
  const line = (stage: (typeof STAGE_COLUMNS)[number], ...chips: TicketChip[]) => healthLine(stage, stageHealth([row("a", { [stage]: chips })]), NOW);

  it("says what the desktop's column head says", () => {
    expect(line("queued", card(1), card(2, { held: "stuck", heldKind: "stuck" }))).toEqual({ text: "1 ready · 1 held", tone: "muted" });
    expect(line("coding", card(1, { trail: trail({ ms: 3 * HOUR + 2 * MINUTE, iterations: 5 }) }))).toEqual({ text: "oldest 3h 2m · 5 iterations", tone: "muted" });
    expect(line("coding", card(1, { trail: trail({ iterations: 1 }) })).text).toBe("1 iteration");
    expect(line("review", card(1, { pr: pull("failing"), trail: trail({ ciMs: 12 * MINUTE }) }))).toEqual({ text: "1 failing · 12m on CI", tone: "bad" });
    expect(line("review", card(1, { pr: pull("green") }))).toEqual({ text: "none failing", tone: "good" });
    const day = Array.from({ length: 60 }, (_, index) => merged(index, ago(5 * MINUTE)));
    expect(line("shipped", ...day)).toEqual({ text: "2.5/h · last 5m ago", tone: "muted" });
    expect(line("shipped", merged(1, null)).text).toBe("0.0/h");
  });

  it("says so when the stage is empty", () => {
    expect(STAGE_COLUMNS.map((stage) => line(stage))).toEqual(
      ["nothing queued", "nothing in hand", "no open PR", "nothing merged"].map((text) => ({ text, tone: "muted" })),
    );
  });
});

describe("an empty stage", () => {
  const read = (id: string, outcome: ReadOutcome, tickets?: ReadOutcome): ProjectRead => ({ id, outcome, dashboard: null, frontier: null, tickets });
  const good: ReadOutcome = { state: "read" };
  const bad: ReadOutcome = { state: "failed", message: "no answer" };

  it("claims it for every project only when every one was read", () => {
    const words = (reads: ProjectRead[]) => STAGE_COLUMNS.map((stage) => emptyStageLine(stage, reads));
    expect(words([read("a", good, good), read("b", good)])).toEqual([
      "Nothing queued.",
      "Nothing in hand.",
      "No open PR.",
      "Nothing merged in the last 24 hours.",
    ]);
    expect(words([read("a", good, good), read("b", bad)])).toEqual([
      "Nothing queued on the projects that were read.",
      "Nothing in hand on the projects that were read.",
      "No open PR on the projects that were read.",
      "Nothing merged in the last 24 hours on the projects that were read.",
    ]);
  });

  it("counts a project whose tickets were not read as not read", () => {
    expect(emptyStageLine("review", [read("a", good, good), read("b", good, bad)])).toBe("No open PR on the projects that were read.");
    expect(emptyStageLine("review", [read("a", good, bad)])).toBe("No project could be read.");
    expect(emptyStageLine("review", [read("a", good, { state: "loading" })])).toBe("Reading every project…");
  });
});

describe("a stage read in part", () => {
  const read = (id: string, tickets: ReadOutcome): ProjectRead => ({ id, outcome: { state: "read" }, dashboard: null, frontier: null, tickets });
  const good: ReadOutcome = { state: "read" };
  const bad: ReadOutcome = { state: "failed", message: "no answer" };
  const wait: ReadOutcome = { state: "loading" };
  const rows = [row("a", { review: [card(1, { pr: pull("green") })] }), row("b", { coding: [card(2)] })];
  const line = (...reads: ProjectRead[]) => stageLine("review", stageHealth(rows), reads, NOW);

  it("gives no all-clear before every project's tickets were read", () => {
    expect(line(read("a", good), read("b", good))).toEqual({ text: "none failing", tone: "good" });
    expect(line(read("a", good), read("b", wait))).toEqual({ text: "Reading the tickets…", tone: "muted" });
    expect(line(read("a", good), read("b", bad))).toEqual({ text: "none failing on the projects that were read", tone: "muted" });
  });

  it("stages no project whose tickets are still being read, and opens none for being first", () => {
    expect(readRows(rows, [read("a", good), read("b", wait)]).map(({ id }) => id)).toEqual(["a"]);
    expect(readRows(rows, [read("a", good), read("b", bad)]).map(({ id }) => id)).toEqual(["a", "b"]);
    expect(stageProjects(rows, "review", NOW, true).map(({ startsOpen }) => startsOpen)).toEqual([false]);
    expect(stageProjects([row("a", { review: [failing(1)] })], "review", NOW, true)[0]!.startsOpen).toBe(true);
  });

  it("takes a ticket for gone only when its project's tickets were read", () => {
    const reads = [read("a", good), read("b", wait), read("c", bad)];
    expect(["a:1", "b:1", "c:1", "d:1"].map((key) => ticketsRead(reads, key))).toEqual([true, false, false, false]);
  });
});

it("names the agents on no ticket and counts the ones that are down", () => {
  const benched = (loop: string, state: AgentState, issue: number | null = null): AgentLine => ({
    key: `acme:${loop}`,
    project: "acme",
    loop,
    state,
    lines: [],
    hover: { role: "coder", ticket: null, case: null, phase: null, last: null, age: null, stop: null },
    href: `/p/acme/loops/${loop}`,
    role: "coder",
    issue,
    title: null,
    issueRef: issue === null ? null : `#${issue}`,
    issueUrl: null,
    phase: null,
    doing: "between tickets",
    lastAt: null,
  });
  expect(
    offTicket([
      row("a", {}, [benched("tria", "idle"), benched("remo", "down"), benched("medi", "paused"), benched("doc", "down"), benched("rita", "working", 50)]),
      row("b", { coding: [card(1)] }),
      row("c", {}, [benched("rulo", "down")]),
      row("d", {}, [benched("clara", "working", 7)]),
    ]),
  ).toEqual([
    { project: "a", awake: ["tria", "medi"], down: 2 },
    { project: "c", awake: [], down: 1 },
  ]);
});

it("finds the ticket or pull request a second view is named after", () => {
  const tabs = [{ kind: "ticket", number: 12 }, { kind: "pull", number: 90 }, { kind: "pull", number: 90, repo: "web:app" }] as const;
  for (const tab of tabs) expect(sheetTab(tabKey(tab))).toEqual(tab);
  for (const other of [null, "", "tickets:", "ticket:0", "ticket:12:web", "log"]) expect(sheetTab(other)).toBeNull();
});
