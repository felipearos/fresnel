/**
 * The demo's intake page fixtures (`intake-pages.ts`): the showcase
 * project draws every state the views can carry, one context gives one
 * answer, and nothing is stamped ahead of the request.
 *
 * Pure builders over a fixed clock: nothing is spawned and nothing waits.
 */
import { describe, expect, it } from "vitest";

import {
  INTAKE_ASSIGNEES,
  INTAKE_PR_STATES,
  INTAKE_STAGES,
  type IntakeStepView,
} from "../contracts";
import { TICKET_TABS, ticketsOf } from "../ui/intake-model";
import { intakeSignal, type IntakeSignalState } from "../ui/intake-signal-model";
import {
  demoIntake,
  demoIntakeMetrics,
  demoIntakeSession,
} from "./intake-pages";
import { SHOWCASE_ID, type DemoPageContext } from "./page-context";

const NOW = Date.parse("2026-12-02T15:00:00.000Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const contextOf = (id: string, overrides: Partial<DemoPageContext> = {}): DemoPageContext => ({
  id,
  path: `/home/demo/${id}`,
  repo: `example-org/${id}`,
  baseBranch: "main",
  tracker: { kind: "github", prefix: "#", link: `https://github.com/example-org/${id}/issues/{n}` },
  roster: [
    { name: "ralph", role: "coder" },
    { name: "clara", role: "clerk" },
  ],
  nowMs: NOW,
  ...overrides,
});

const showcase = contextOf(SHOWCASE_ID);
/** The demo's other projects, as the rail spells them, each on the tracker its fixture uses. */
const others: DemoPageContext[] = [
  contextOf("tiny-cli"),
  contextOf("legacy-portal"),
  contextOf("storefront"),
  contextOf("pocket", { tracker: { kind: "linear", prefix: "POC-", link: "https://linear.app/example-org/issue/POC-{n}" } }),
  contextOf("ledger-api", { tracker: { kind: "jira", prefix: "LED-", link: "https://example-org.atlassian.net/browse/LED-{n}" } }),
  contextOf("new-docs", { roster: [] }),
];

/** Every key of a record type, so a value added to the union fails the build until the list names it. */
const keysOf = <K extends string>(record: Record<K, true>): K[] => Object.keys(record) as K[];

const SIGNAL_STATES = keysOf<IntakeSignalState>({
  reported: true,
  waiting: true,
  confirmed: true,
  working: true,
  blocked: true,
  paused: true,
  review: true,
  "pr-open": true,
  "pr-draft": true,
  merged: true,
  "pr-closed": true,
  done: true,
  rejected: true,
  "wont-do": true,
  deciding: true,
  handoff: true,
  unknown: true,
});
const STEP_KINDS = keysOf<IntakeStepView["kind"]>({ slack: true, intake: true, team: true, pr: true });
/** Everything the module answers for a project, for the checks that hold over all of it. */
function everything(context: DemoPageContext): unknown[] {
  return [demoIntake(context), demoIntakeMetrics(context), demoIntakeSession(context)];
}

describe("the showcase's intake board", () => {
  const view = demoIntake(showcase);
  const tickets = view.tickets;

  it("is a live board with dozens of rows, more than one page of the table", () => {
    expect(view).toMatchObject({ v: 1, available: true, reason: null, mode: "live", source: "jira", loop: "clara" });
    expect(tickets.length).toBeGreaterThan(50);
    expect(new Set(tickets.map((ticket) => ticket.key)).size).toBe(tickets.length);
    expect(view.links.map((link) => link.group)).toEqual(expect.arrayContaining(["GitHub", "Jira"]));
  });

  it("carries every stage, assignee, step kind and PR state", () => {
    for (const stage of INTAKE_STAGES) expect(tickets.some((ticket) => ticket.stage === stage), stage).toBe(true);
    for (const assignee of [...INTAKE_ASSIGNEES, null]) expect(tickets.some((ticket) => ticket.assignee === assignee), String(assignee)).toBe(true);
    const steps = tickets.flatMap((ticket) => ticket.trail);
    for (const kind of STEP_KINDS) expect(steps.some((step) => step.kind === kind), kind).toBe(true);
    for (const state of INTAKE_PR_STATES) expect(steps.some((step) => step.kind === "pr" && step.state === state), state).toBe(true);
    expect(steps.some((step) => step.kind === "team" && step.held)).toBe(true);
  });

  it("draws every signal of the Seguimiento column, and fills every tab", () => {
    const drawn = new Set(tickets.map((ticket) => intakeSignal(ticket).state));
    for (const state of SIGNAL_STATES) expect(drawn.has(state), state).toBe(true);
    for (const tab of TICKET_TABS) expect(ticketsOf(tab.id, tickets).length, tab.id).toBeGreaterThan(0);
    // The canvas holds no more than its cap, and the Recientes tab is the canvas.
    expect(ticketsOf("recientes", tickets).length).toBeLessThanOrEqual(view.canvasRowCap ?? 0);
  });

  it("has the odd rows: no trail, blank fields, a long report, a duplicate, the new and the old", () => {
    expect(tickets.some((ticket) => ticket.trail.length === 0)).toBe(true);
    for (const field of ["app", "type", "priority", "difficulty", "storyPoints", "reporter", "created", "closedAt", "movedTo", "movedToUrl"] as const) {
      expect(tickets.some((ticket) => ticket[field] === null), `${field} null`).toBe(true);
      expect(tickets.some((ticket) => ticket[field] !== null), `${field} set`).toBe(true);
    }
    expect(tickets.some((ticket) => ticket.summary.length > 400 && ticket.summary.includes("\n"))).toBe(true);
    expect(tickets.some((ticket) => ticket.reports > 1)).toBe(true);
    const ages = tickets.flatMap((ticket) => (ticket.created === null ? [] : [NOW - Date.parse(ticket.created)]));
    expect(Math.min(...ages)).toBeLessThan(15 * MINUTE);
    expect(Math.max(...ages)).toBeGreaterThan(28 * DAY);
    expect(new Set(tickets.map((ticket) => ticket.reporter)).size).toBeGreaterThan(6);
  });
});

describe("the showcase's intake metrics", () => {
  const view = demoIntakeMetrics(showcase);

  it("has every table filled, with weeks enough to read a trend", () => {
    expect(view).toMatchObject({ v: 1, available: true, reason: null, loop: "clara" });
    expect(view.byWeek.length).toBeGreaterThanOrEqual(12);
    expect(new Set(view.byWeek.map((row) => row.key)).size).toBe(view.byWeek.length);
    for (const row of view.byWeek) expect(row.key).toMatch(/^\d{4}-W\d{2}$/);
    expect(view.byReporter.length).toBeGreaterThan(6);
    expect(view.byApp.length).toBeGreaterThan(3);
    expect(view.participation.length).toBe(view.byReporter.length);
    expect(view.precision.byField.length).toBeGreaterThan(8);
    expect(view.precision.byWeek.length).toBeGreaterThanOrEqual(12);
    expect(view.precision.corrections.length).toBeGreaterThan(10);
    // Both test modes counted, so the page says part of the numbers is test data.
    expect(view.modes.shadow).toBeGreaterThan(0);
    expect(view.modes.quiet).toBeGreaterThan(0);
    expect(view.skippedLines).toBeGreaterThan(0);
  });

  it("adds up: a report is valuable, noise, a duplicate or pending, and the modes count them all", () => {
    for (const row of [...view.byReporter, ...view.byApp, ...view.byWeek]) {
      expect(row.valuable + row.noise + row.pending + row.duplicates, row.key).toBe(row.reports);
      for (const count of [row.valuable, row.noise, row.pending, row.duplicates, row.confirmed]) expect(count).toBeGreaterThanOrEqual(0);
    }
    const total = (rows: readonly { reports: number }[]): number => rows.reduce((sum, row) => sum + row.reports, 0);
    expect(total(view.byApp)).toBe(total(view.byReporter));
    expect(total(view.byWeek)).toBe(total(view.byReporter));
    expect(view.modes.shadow + view.modes.quiet + view.modes.live).toBe(total(view.byReporter));
    expect(view.precision.exact).toBeLessThanOrEqual(view.precision.confirmed);
  });

  it("carries the blanks the tables draw as a dash, and each kind of corrected value", () => {
    expect(view.byReporter.some((row) => row.overrideRate === null && row.medianConfirmLatencyMs === null)).toBe(true);
    expect(view.byReporter.some((row) => row.label === undefined)).toBe(true);
    expect(view.byReporter.some((row) => row.label !== undefined)).toBe(true);
    expect(view.byReporter.some((row) => row.topChanges.length === 0)).toBe(true);
    expect(view.participation.some((row) => row.lastReportAt === null)).toBe(true);
    expect(view.precision.byField.some((row) => row.precision === null)).toBe(true);
    expect(view.precision.corrections.some((row) => row.by === null)).toBe(true);
    const sides = view.precision.corrections.flatMap((row) => [row.agent, row.human]);
    expect(sides.some((side) => side === null)).toBe(true);
    expect(sides.some((side) => typeof side === "number")).toBe(true);
    // Longer than the page shows of one side of a correction.
    expect(sides.some((side) => typeof side === "string" && side.length > 140)).toBe(true);
    const latencies = view.byReporter.flatMap((row) => (row.medianConfirmLatencyMs === null ? [] : [row.medianConfirmLatencyMs]));
    expect(Math.min(...latencies)).toBeLessThan(60 * MINUTE);
    expect(Math.max(...latencies)).toBeGreaterThan(2 * DAY);
  });
});

describe("the intake page of the other projects", () => {
  it("opens the metrics without a login, as the local dashboard does", () => {
    expect(demoIntakeSession(showcase)).toEqual({ access: "local" });
  });

  it("shows a smaller board of each project's own, and at least one with none", () => {
    const views = others.map((context) => demoIntake(context));
    const available = views.filter((view) => view.available);
    expect(views.some((view) => !view.available && view.reason !== null && view.tickets.length === 0)).toBe(true);
    expect(available.length).toBeGreaterThanOrEqual(2);
    for (const view of available) {
      expect(view.tickets.length).toBeGreaterThanOrEqual(5);
      expect(view.tickets.length).toBeLessThan(20);
    }
    expect(new Set(available.map((view) => JSON.stringify(view.tickets.map((ticket) => [ticket.key, ticket.summary])))).size).toBe(available.length);
  });

  it("has no clerk to read on a project with an empty roster", () => {
    const context = contextOf("new-docs", { roster: [] });
    expect(demoIntake(context)).toMatchObject({ available: false, loop: null, tickets: [] });
    expect(demoIntakeMetrics(context)).toMatchObject({ available: false, byReporter: [] });
    expect(demoIntakeMetrics(context).reason).toBe(demoIntake(context).reason);
  });

  it("keeps the metrics in step with the board", () => {
    for (const context of others) {
      const board = demoIntake(context);
      const metrics = demoIntakeMetrics(context);
      if (board.available) expect(metrics.byReporter.length, context.id).toBeGreaterThan(0);
      else expect(metrics.byReporter, context.id).toEqual([]);
    }
  });

  it("names the project's clerk and spells a team ticket with the project's tracker", () => {
    for (const context of [showcase, ...others]) {
      const view = demoIntake(context);
      const clerk = context.roster.find((loop) => loop.role === "clerk")?.name ?? null;
      expect(view.loop, context.id).toBe(clerk);
      expect(demoIntakeMetrics(context).loop, context.id).toBe(clerk);
      for (const ticket of view.tickets) {
        if (ticket.movedTo !== null) expect(ticket.movedTo.startsWith(context.tracker.prefix), `${context.id} ${ticket.key}`).toBe(true);
        for (const step of ticket.trail) {
          if (step.kind === "team" && step.key !== null) expect(step.key.startsWith(context.tracker.prefix)).toBe(true);
          if (step.kind === "pr") expect(step.repo.startsWith(context.repo)).toBe(true);
        }
      }
    }
    expect(demoIntake(contextOf(SHOWCASE_ID, { roster: [{ name: "ralph", role: "coder" }] })).loop).toBeNull();
  });
});

describe("every answer of the module", () => {
  it("is the same for one context, and differs between two projects", () => {
    for (const context of [showcase, ...others]) {
      expect(JSON.stringify(everything(context)), context.id).toBe(JSON.stringify(everything({ ...context })));
    }
    const boards = [contextOf("storefront"), contextOf("pocket")].map((context) => JSON.stringify(demoIntake(context)));
    expect(boards[0]).not.toBe(boards[1]);
    expect(JSON.stringify(demoIntake(showcase))).not.toBe(boards[0]);
    expect(JSON.stringify(demoIntakeMetrics(showcase))).not.toBe(JSON.stringify(demoIntakeMetrics(contextOf("storefront"))));
  });

  it("moves with the clock: the same ages an hour later", () => {
    const later = { ...showcase, nowMs: NOW + 60 * MINUTE };
    const created = (context: DemoPageContext): (number | null)[] =>
      demoIntake(context).tickets.map((ticket) => (ticket.created === null ? null : context.nowMs - Date.parse(ticket.created)));
    expect(created(later)).toEqual(created(showcase));
  });

  it("stamps nothing ahead of the request", () => {
    const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
    const stamps = (value: unknown): string[] => {
      if (typeof value === "string") return ISO.test(value) ? [value] : [];
      if (Array.isArray(value)) return value.flatMap(stamps);
      if (typeof value === "object" && value !== null) return Object.values(value).flatMap(stamps);
      return [];
    };
    for (const context of [showcase, ...others]) {
      const found = stamps(everything(context));
      for (const stamp of found) expect(Date.parse(stamp), `${context.id} ${stamp}`).toBeLessThanOrEqual(context.nowMs + 10 * MINUTE);
      for (const stamp of stamps([demoIntake(context), demoIntakeMetrics(context)])) expect(Date.parse(stamp), `${context.id} ${stamp}`).toBeLessThanOrEqual(context.nowMs);
    }
    expect(stamps(everything(showcase)).length).toBeGreaterThan(100);
  });

  it("holds no emoji and names nobody real", () => {
    const text = JSON.stringify([showcase, ...others].map(everything));
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    // Every address is the fictional organisation's (house rule 5).
    for (const [url] of text.matchAll(/https:\/\/[^"\\\s]+/g)) {
      expect(url, url).toMatch(/^https:\/\/(example-org\.atlassian\.net|example-org\.slack\.com|github\.com\/example-org|linear\.app\/example-org)\//);
    }
    for (const [address] of text.matchAll(/[\w.]+@[\w.]+/g)) expect(address).toMatch(/@example\.org$/);
  });
});
