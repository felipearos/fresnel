/**
 * The showcase project (`kitchen-sink`) and the two quiet ones exist so a
 * visitor can see every state the page draws. These tests pin that promise
 * against the contract's own lists: a state added to a list fails here until
 * the showcase shows it.
 */
import { describe, expect, it } from "vitest";
import { aggregateDashboard } from "../aggregate";
import { foldCiHealth } from "../ci-health-fold";
import {
  ACTOR_STAGES,
  ACTOR_STATES,
  BLOCK_KINDS,
  CI_CASE_KINDS,
  CI_CASE_STATES,
  CI_REVERT_STATES,
  CONNECTOR_STATES,
  FOLLOWING_STATES,
  FOLLOWING_WOULD_BE,
  HUMAN_REASONS,
  ISSUE_STATES,
  LOOP_ROLES,
  LOOP_STATUSES,
  PARK_CONDITION_KINDS,
  PHASES,
  PULL_STATES,
  REVIEW_DECISIONS,
  SENTINEL_ISSUE_STATES,
  STOP_KINDS,
  TREE_STATES,
  type FrontierTreeNode,
  type ProjectsHealthView,
} from "../contracts";
import { SENTINEL_MODES } from "../../loop/sentinel-rules";
import { STOP_CONFIRMATIONS } from "../control-adapter";
import { historyView, mergeFeeds, notificationFeed } from "../records";
import { ACTOR_KINDS, yours } from "../ui/blocked-model";
import { ticketActors } from "../ui/ticket-read";
import { overviewOf } from "../overview";
import { cardLabel, cardStatus, pipeline, stoppedTickets } from "../ui/factory-views-model";
import { demoConnectors } from "./connectors";
import { SHOWCASE_ID, type DemoPageContext } from "./page-context";
import { NIGHT_BATCH_ID, STATUS_PAGE_ID, nightBatchFacts, statusPageFacts } from "./quiet";
import { showcaseRepos } from "./repositories";
import { createDemoRouter } from "./router";
import { SHOWCASE_ROSTER, showcaseFacts } from "./showcase";

const NOW = Date.UTC(2027, 0, 15, 12, 0, 0);
const facts = showcaseFacts(NOW);
const dashboard = aggregateDashboard(facts.snapshot, { nowMs: NOW });
const frontier = facts.snapshot.frontier!.view!;

/** Every value of `list` appears among `seen`. */
const covers = <T>(seen: Iterable<T>, list: readonly T[]): void => {
  const have = new Set(seen);
  expect(list.filter((value) => !have.has(value))).toEqual([]);
};

const EMOJI = /\p{Extended_Pictographic}/u;

describe("the showcase project", () => {
  it("has a loop of every role and in every status", () => {
    covers(SHOWCASE_ROSTER.map((entry) => entry.role), LOOP_ROLES);
    covers(dashboard.loops.map((loop) => loop.loopStatus), LOOP_STATUSES);
    covers(dashboard.loops.flatMap((loop) => (loop.phase === null ? [] : [loop.phase])), PHASES);
    covers(dashboard.loops.flatMap((loop) => (loop.stopReason === null ? [] : [loop.stopReason.kind])), STOP_KINDS);
    covers(dashboard.loops.flatMap((loop) => loop.actors.map((actor) => actor.stage)), ACTOR_STAGES);
    covers(facts.snapshot.loops.flatMap((loop) => loop.presence?.actors.map((actor) => actor.state) ?? []), ACTOR_STATES);
    covers(dashboard.loops.flatMap((loop) => loop.presence?.issues.map((issue) => issue.state) ?? []), ISSUE_STATES);
    // Every loop the roster names is drawn from a worktree, and the checkout nobody owns is listed apart.
    expect(dashboard.loops.every((loop) => loop.present)).toBe(true);
    expect(dashboard.unattributed).toHaveLength(1);
    expect(dashboard.reconciliation.orphaned.length + dashboard.reconciliation.prunable.length).toBeGreaterThanOrEqual(3);
  });

  it("shows a failed run's reason, a retry mid-schedule and one that is spent", () => {
    const failures = dashboard.loops.filter((loop) => loop.runnerFailure.state === "failed");
    expect(failures.map((loop) => loop.loop)).toEqual(["ivy", "jax"]);
    expect(dashboard.loops.find((loop) => loop.loop === "ivy")!.retry).toMatchObject({ spent: false });
    expect(dashboard.loops.find((loop) => loop.loop === "jax")!.retry).toMatchObject({ spent: true, nextAt: null });
    expect(dashboard.loops.filter((loop) => loop.usage !== null).length).toBeGreaterThanOrEqual(2);
    expect(dashboard.loops.filter((loop) => (loop.timeline ?? []).length > 0).length).toBeGreaterThanOrEqual(3);
  });

  it("holds a claim in every standing: active, expired, unlabelled and contested", () => {
    covers(dashboard.ownership.issues.map((entry) => entry.status), ["active", "expired", "unknown", "contested"] as const);
    expect(dashboard.ownership.contested).toEqual([4101]);
  });

  it("holds every kind of control record", () => {
    const reads = Object.values(facts.controls);
    covers(reads.map((read) => read.kind), ["none", "record", "unreadable"] as const);
    const records = reads.flatMap((read) => (read.kind === "record" ? [read.record] : []));
    covers(records.flatMap((record) => (record.hold === null ? [] : [record.hold.kind])), ["pause", "approval"] as const);
    covers(records.flatMap((record) => (record.stop === null ? [] : [record.stop.confirmation])), STOP_CONFIRMATIONS);
    covers(records.flatMap((record) => record.applied.map((entry) => entry.outcome)), ["applied", "refused", "replayed", "needs-reconfirmation", "not-for-this-loop"] as const);
    expect(records.some((record) => record.gates.length > 1)).toBe(true);
    expect(records.some((record) => record.deferrals.length > 0)).toBe(true);
    expect(records.some((record) => record.degraded !== null && record.givenUp.length > 0)).toBe(true);
    expect(records.some((record) => record.gateQuestion !== null)).toBe(true);
  });

  it("fills every bucket of the backlog and every state of its tree", () => {
    for (const bucket of ["ready", "occupied", "specs", "inFlight", "blocked", "gates", "stuck", "tree", "stuckReasons", "untriaged", "human", "dropped"] as const) {
      expect(frontier[bucket].length, bucket).toBeGreaterThan(0);
    }
    const nodes: FrontierTreeNode[] = [];
    const walk = (node: FrontierTreeNode): void => {
      nodes.push(node);
      node.children.forEach(walk);
    };
    frontier.tree.forEach((group) => group.roots.forEach(walk));
    covers(nodes.map((node) => node.state), TREE_STATES);
    covers(nodes.flatMap((node) => (node.human === null ? [] : [node.human])), HUMAN_REASONS);
    covers(frontier.human.map((entry) => entry.reason), HUMAN_REASONS);
    covers(frontier.stuckReasons.map((reason) => reason.kind), BLOCK_KINDS);
    covers(frontier.stuckReasons.flatMap((reason) => (reason.park === null ? [] : [reason.park.condition.kind])), PARK_CONDITION_KINDS);
    expect(frontier.stuckReasons.some((reason) => reason.park?.expired === true && reason.park.escalatedAt !== null)).toBe(true);
    expect(Object.values(frontier.triage).every((count) => count > 0)).toBe(true);
    expect(frontier.inFlight.some((entry) => entry.queued)).toBe(true);
    expect(frontier.inFlight.some((entry) => entry.loop === null)).toBe(true);
    expect(frontier.tree.some((group) => group.complete && group.specStillOpen)).toBe(true);
    expect(frontier.tree.some((group) => group.under !== null)).toBe(true);
    // Held by an issue in another repository: one open, one unreadable with its reason (#577).
    const foreign = frontier.blocked.flatMap((row) => row.foreignBlockers ?? []);
    expect(foreign.some((blocker) => blocker.state === "open")).toBe(true);
    expect(foreign.some((blocker) => blocker.state === "unreadable" && blocker.reason)).toBe(true);
    const foreignHeld = new Set(frontier.blocked.filter((row) => (row.foreignBlockers ?? []).length > 0).map((row) => row.number));
    expect(nodes.some((node) => foreignHeld.has(node.number))).toBe(true);
    // Deep enough to draw a blocker under a blocker under a blocker.
    const depth = (node: FrontierTreeNode): number => 1 + Math.max(0, ...node.children.map(depth));
    expect(Math.max(...frontier.tree.flatMap((group) => group.roots.map(depth)))).toBeGreaterThanOrEqual(4);
  });

  it("shows every answer to who acts next, by every way of reaching the operator (#942)", () => {
    const actors = ticketActors(frontier, facts.snapshot.frontier!.prs, dashboard.loops, NOW, facts.snapshot.frontier!.tickets);
    const said = [...actors.values()].flatMap((entry) => (entry.actor === null ? [] : [entry.actor]));
    covers(said.map((actor) => actor.who), ACTOR_KINDS);
    covers(yours(actors).map((entry) => entry.actor.because), ["human", "block", "park", "pull", "assigned"] as const);
    // A medic at work and one that may come, a loop that is down, and a wait whose PR is known.
    covers(said.map((actor) => actor.running), [true, false, null]);
    expect(actors.get(4102)!.actor).toMatchObject({ who: "medic", name: "medi", running: true });
    expect(actors.get(4163)!.actor).toMatchObject({ who: "wait", line: "waits on PR #7102" });
    expect(actors.get(4164)!.actor).toMatchObject({ who: "medic", line: "a medic may take it: lux is not running" });
    expect(actors.get(4165)!.actor).toMatchObject({ who: "nobody", line: "nobody has it: ada takes it before new work" });
    expect(actors.get(4166)!.actor).toMatchObject({ who: "doctor", name: "doc" });
    // Both blocked shapes keep their open PR.
    for (const number of [4160, 4161]) expect(actors.get(number)!.actor).toMatchObject({ who: "you", because: "block" });
  });

  it("fills both lists above the Pipeline, and draws every tone a card has", () => {
    const rows = pipeline([{ id: "kitchen-sink", outcome: { state: "read" }, dashboard: overviewOf(dashboard), frontier: facts.snapshot.frontier! }], NOW);
    const { you, nobody } = stoppedTickets(rows, NOW);
    // The operator's own ticket leads: another waits behind it.
    expect(you.slice(0, 2).map(({ chip }) => chip.number)).toEqual([4094, 4169]);
    expect(nobody.length).toBeGreaterThan(0);
    const chips = Object.values(rows[0]!.columns).flat();
    covers(chips.map((chip) => cardStatus(chip, NOW).tone), ["bad", "warn", "muted", "info"] as const);
    expect(chips.find((chip) => chip.number === 4170)!.behind).toEqual({ number: 4169, yours: true });
    expect(chips.some((chip) => cardLabel(chip.labels) !== null)).toBe(true);
  });

  it("has several repositories, one of each standing, and the states only they make possible (#925)", () => {
    const read = facts.snapshot.frontier!;
    expect(facts.project.name).toBeTruthy();
    expect(read.repos!.filter((repo) => repo.home)).toHaveLength(1);
    expect(read.repos!.some((repo) => repo.problem === null)).toBe(true);
    expect(read.repos!.some((repo) => repo.problem !== null && repo.staleSince !== null)).toBe(true);
    expect(read.repos!.some((repo) => repo.problem !== null && repo.staleSince === null)).toBe(true);
    // Both ways a ticket's repository can be unclear, each saying what to do.
    const unplaced = frontier.human.filter((entry) => entry.reason === "no-repository");
    expect(unplaced.map((entry) => entry.detail).sort()).toEqual([expect.stringContaining("more than one repository label"), expect.stringContaining("no repository label: add")]);
    // One number, two repositories, and a blocker in one that holds a ticket in the other.
    const numbers = read.pulls!.map((pull) => pull.number);
    const twice = read.pulls!.filter((pull) => numbers.filter((number) => number === pull.number).length > 1);
    expect(new Set(twice.map((pull) => pull.repo ?? "api")).size).toBe(2);
    const repoOf = new Map(frontier.tree.flatMap((group) => group.roots.flatMap(function rows(node): [number, string | undefined][] { return [[node.number, node.repo], ...node.children.flatMap(rows)]; })));
    expect(frontier.blocked.some((row) => row.blockers.some((blocker) => repoOf.get(blocker) !== undefined && repoOf.get(blocker) !== row.repo))).toBe(true);
    // Settings lists the same ones, the one with no checkout as unknown (#926).
    const listed = showcaseRepos("example-org/kitchen-sink", facts.project.path, facts.setup);
    expect(listed.name).toBe(facts.project.name);
    expect(listed.repos.map(({ key, home }) => [key, home])).toEqual(read.repos!.map(({ key, home }) => [key, home]));
    expect(listed.repos.filter((repo) => repo.setup === null).map((repo) => repo.problem !== null)).toEqual([true]);
    expect(facts.snapshot.ciHealthOf!.map((entry) => entry.repo).sort()).toEqual(read.repos!.filter((repo) => !repo.home).map((repo) => repo.key).sort());
  });

  it("names every ticket it mentions", () => {
    const untitled = [...frontier.ready.flatMap((group) => group.tickets), ...frontier.blocked, ...frontier.inFlight, ...frontier.stuck, ...frontier.human].filter((entry) => /^Ticket \d+$/.test(entry.title));
    expect(untitled).toEqual([]);
  });

  it("shows a pull request in every state and under every review decision", () => {
    covers(facts.snapshot.frontier!.prs!.map((pull) => pull.state), PULL_STATES);
    const pulls = facts.snapshot.frontier!.pulls!;
    covers(pulls.flatMap((pull) => (pull.review === null ? [] : [pull.review])), REVIEW_DECISIONS);
    expect(pulls.some((pull) => pull.review === null)).toBe(true);
    expect(pulls.some((pull) => pull.draft)).toBe(true);
  });

  it("folds its CI store into every kind of case, in every state", () => {
    const view = foldCiHealth(facts.ciStore, 6, NOW, facts.ciWaits);
    expect(view.main.state).toBe("red");
    const kinds = [...view.cases.map((entry) => entry.kind), ...view.incidents.map((entry) => entry.kind), ...(view.parked.length > 0 ? (["parked"] as const) : [])];
    covers(kinds, CI_CASE_KINDS);
    covers([...view.cases, ...view.incidents, ...view.parked].map((entry) => entry.state), CI_CASE_STATES);
    covers(view.reverts.map((revert) => revert.state), CI_REVERT_STATES);
    // The doctor holds what its unexpired leases name, and a lapsed lease holds nothing.
    expect(view.held.map((entry) => entry.heldBy)).toEqual(["doc", "doc"]);
    expect(view.retries).toMatchObject({ count: 6, cap: 6, today: true });
    expect(view.parked.some((entry) => entry.unparks.length > 1)).toBe(true);
    expect(view.lostTime.reds).toBeGreaterThan(0);
    expect(view.metrics.recorded).toBe(true);
    expect(view.metrics.days.filter((day) => day.knownFlakeReds > 0).length).toBeGreaterThanOrEqual(10);
    expect(view.waits.day.ciIterations).toBeGreaterThan(0);
    expect(dashboard.loops.find((loop) => loop.loop === "doc")!.case).toBeNull();
  });

  it("follows merges at every stage of their check-ins, to every verdict", () => {
    const watches = facts.snapshot.following!.view!.watches;
    covers(watches.map((watch) => watch.state), FOLLOWING_STATES);
    covers(watches.flatMap((watch) => (watch.verdict === null ? [] : [watch.verdict.verdict])), ["verified", "ticket", "revert", "needs-human", "inconclusive", "unexercised"] as const);
    covers(watches.flatMap((watch) => watch.wouldBe.map((entry) => entry.verdict)), FOLLOWING_WOULD_BE);
    covers(watches.map((watch) => watch.mode), ["act", "observe", "report"] as const);
    expect(watches.some((watch) => watch.state === "finished" && watch.verdict === null)).toBe(true);
    expect(watches.some((watch) => watch.notVerifiableLive.length > 0)).toBe(true);
    expect(watches.some((watch) => watch.round > 1)).toBe(true);
    // One check-in is overdue: the verifier is behind, which the panel says.
    expect(watches.some((watch) => watch.nextCheckIn !== null && Date.parse(watch.nextCheckIn.dueAt) < NOW)).toBe(true);
  });

  it("lists a sentinel issue in every state, both modes, and a day at its cap", () => {
    const { issues, rules } = facts.sentinel!;
    covers(issues.issues.map((row) => row.state), SENTINEL_ISSUE_STATES);
    covers(issues.issues.map((row) => row.mode), SENTINEL_MODES);
    expect(issues.issues.some((row) => row.cycle > 1 && row.regressedAfter !== null)).toBe(true);
    expect(issues.today).toMatchObject({ filed: rules.maxPerDay, alerted: true });
  });

  it("lists a reviewed pull request posted, observed, skipped and failed, under today's cap", () => {
    const { pulls, rules } = facts.reviewer!;
    const rows = pulls.pulls;
    expect(rules.mode).toBe("comment");
    expect(rows.some((row) => row.state === "posted" && row.posted !== null && row.posted.reviewId !== null && row.runs !== null && row.runs.every((run) => run.ok))).toBe(true);
    expect(rows.some((row) => row.state === "observed" && row.posted !== null && row.posted.reviewId === null)).toBe(true);
    expect(rows.some((row) => row.state === "skipped" && row.skipped !== null)).toBe(true);
    expect(rows.some((row) => row.state === "failed" && (row.runs ?? []).some((run) => !run.ok && run.why !== null))).toBe(true);
    expect(rows.some((row) => (row.state === "seen" || row.state === "reviewing") && row.runs === null)).toBe(true);
    expect(pulls.today.reviews).toBeLessThan(rules.maxPerDay);
  });

  it("raises every kind of alert the harness pages, delivered every way", () => {
    const feeds = SHOWCASE_ROSTER.map(({ name }) => notificationFeed(name, { feed: { state: "read", text: facts.notifications[name] ?? "" }, readMark: { state: "missing" } }));
    const merged = mergeFeeds(feeds, new Date(NOW).toISOString());
    const all = feeds.flatMap((feed) => feed.notifications);
    expect(new Set(all.map((entry) => entry.kind)).size).toBeGreaterThanOrEqual(30);
    covers(all.map((entry) => entry.priority), ["high", "normal"] as const);
    covers(all.flatMap((entry) => entry.deliveries.map((delivery) => delivery.state)), ["delivered", "failed", "skipped", "unconfirmed"] as const);
    covers(all.flatMap((entry) => entry.deliveries.map((delivery) => delivery.channel)), ["plugin", "github"] as const);
    expect(all.some((entry) => entry.unsent !== null)).toBe(true);
    expect(new Set(all.map((entry) => entry.id)).size).toBe(all.length);
    expect(merged.unread).toBe(all.length);
    expect(all.every((entry) => Date.parse(entry.at) <= NOW)).toBe(true);
  });

  it("records an audit history from every source, a pending command and an unreadable log among them", () => {
    const views = SHOWCASE_ROSTER.map(({ name }) => historyView(name, facts.history![name]!, new Date(NOW).toISOString()));
    const entries = views.flatMap((view) => view.entries);
    covers(entries.map((entry) => entry.source), ["command", "signal", "repair"] as const);
    expect(entries.some((entry) => entry.failedCheck !== null)).toBe(true);
    expect(entries.some((entry) => entry.signals.length > 1)).toBe(true);
    expect(views.some((view) => view.problems.length > 0)).toBe(true);
  });

  it("reports a checkout that is dirty, one with unpushed work and one nobody could read", () => {
    const checkouts = Object.values(facts.checkouts!);
    expect(checkouts.some((checkout) => checkout.dirty && (checkout.unpushed?.length ?? 0) > 0)).toBe(true);
    expect(checkouts.some((checkout) => !checkout.readable)).toBe(true);
    expect(checkouts.some((checkout) => checkout.readable && checkout.unpushed === null)).toBe(true);
  });

  it("carries learnings for the project and the harness, one waiting to be filed", () => {
    const { sources } = facts.snapshot.learnings!;
    expect(sources.map((source) => source.scope)).toEqual(["project", "harness"]);
    expect(sources.flatMap((source) => source.entries).some((entry) => entry.fixPending)).toBe(true);
    expect(sources.every((source) => source.fixed.length > 0)).toBe(true);
  });

  it("is the same for one instant, ages with the clock, and carries no emoji", () => {
    expect(showcaseFacts(NOW)).toEqual(facts);
    const later = showcaseFacts(NOW + 60_000);
    expect(later.snapshot.loops[0]!.state!.heartbeat).not.toBe(facts.snapshot.loops[0]!.state!.heartbeat);
    // A journal file keeps its name as the clock moves: the page keys rows by it.
    expect(later.snapshot.loops[0]!.journal!.map((entry) => entry.name)).toEqual(facts.snapshot.loops[0]!.journal!.map((entry) => entry.name));
    expect(EMOJI.test(JSON.stringify(facts))).toBe(false);
  });

  it("connects, fails to connect and cannot tell, with the page's problems", () => {
    const context: DemoPageContext = { id: SHOWCASE_ID, path: facts.project.path, repo: `example-org/${SHOWCASE_ID}`, baseBranch: "main", tracker: facts.snapshot.tracker!, roster: SHOWCASE_ROSTER, nowMs: NOW };
    const view = demoConnectors(context);
    covers(view.slots.flatMap((slot) => slot.connectors.map((connector) => connector.state)), CONNECTOR_STATES);
    expect(view.problems.length).toBeGreaterThan(0);
    expect(view.slots.flatMap((slot) => slot.connectors).some((connector) => connector.via !== undefined)).toBe(true);
    // A project not set up has chosen nothing, and one on Linear reads its tickets from Linear.
    expect(demoConnectors({ ...context, id: "new-docs", roster: [] }).slots.flatMap((slot) => slot.connectors).every((connector) => connector.state === "not-connected")).toBe(true);
    const linear = demoConnectors({ ...context, id: "pocket", tracker: { kind: "linear", prefix: "POC-", link: null }, roster: [{ name: "ada", role: "coder" }] });
    expect(linear.slots[0]!.connectors.find((connector) => connector.id === "linear")!.state).toBe("connected");
    expect(linear.slots[0]!.connectors.find((connector) => connector.id === "github-issues")!.state).toBe("not-connected");
  });
});

describe("the quiet projects", () => {
  it("night-batch is asleep with its loops parked, each still holding its ticket", () => {
    const asleep = nightBatchFacts(1, NOW);
    expect(asleep.project.id).toBe(NIGHT_BATCH_ID);
    expect(asleep.sleep).toMatchObject({ asleep: true, by: "dashboard", problem: null });
    expect(Date.parse(asleep.sleep.since!)).toBeLessThan(NOW);
    expect(asleep.snapshot.loops.length).toBeGreaterThanOrEqual(4);
    for (const loop of asleep.snapshot.loops) {
      expect(loop.state!.stage).toBe("paused");
      expect(loop.state!.lastEvent).toMatchObject({ name: "control-hold", at: asleep.sleep.since });
      expect(loop.supervisor).toBe("alive");
      // Nothing after the sleep: the world stopped where it was.
      expect(loop.presence!.issues.every((issue) => Date.parse(issue.at) <= Date.parse(asleep.sleep.since!))).toBe(true);
    }
    const leases = asleep.snapshot.claims!.leases!;
    expect(leases.length).toBeGreaterThan(0);
    expect(leases.every((lease) => Date.parse(lease.expiresAt) > NOW)).toBe(true);
    // Frozen: a minute later the same tickets are in the same hands.
    expect(nightBatchFacts(1, NOW + 60_000).snapshot.frontier!.view).toEqual(asleep.snapshot.frontier!.view);
  });

  it("status-page waits on its setup PR, checks still running", () => {
    const pending = statusPageFacts(NOW);
    expect(pending.project.id).toBe(STATUS_PAGE_ID);
    expect(pending.setup.status).toBe("setup-pending");
    const { checks, recap } = pending.setup.pr!;
    expect(checks!.passed + checks!.failed + checks!.pending).toBe(checks!.total);
    expect(recap!.loops.length).toBeGreaterThan(0);
    expect(pending.snapshot.roster).toEqual([]);
  });

  it("the rail draws the sleeping project's moon and the showcase as needing its operator", async () => {
    const router = createDemoRouter({ now: () => NOW });
    const health = (await (await router(new Request("http://demo.local/api/projects/health"))).json()) as ProjectsHealthView;
    const of = (id: string) => health.projects.find((entry) => entry.project === id)!;
    expect(of(NIGHT_BATCH_ID).sleep).toMatchObject({ why: expect.any(String) });
    expect(of(NIGHT_BATCH_ID).health).toBe("idle");
    expect(of("tiny-cli").sleep).toBeNull();
    expect(of(SHOWCASE_ID).health).toBe("needs-you");
    expect(of(SHOWCASE_ID).needs.map((need) => need.reason)).toEqual(expect.arrayContaining(["approval", "errored", "blocked"]));
    expect(of(STATUS_PAGE_ID).problemKind).toBe("not-set-up");
  });
});
