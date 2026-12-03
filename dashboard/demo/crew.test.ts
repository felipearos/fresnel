/**
 * The demo's crew project (#101), `acme-shop`, read the way the dashboard
 * reads it: through `aggregateDashboard` over its facts and `foldCiHealth`
 * over its ci-doctor store, never the simulation's internals. Pins that each
 * of the crew does its part within a floor of simulated time, and that the
 * facts are the same however the clock was stepped.
 */
import { describe, expect, it } from "vitest";
import { aggregateDashboard } from "../aggregate";
import { foldCiHealth } from "../ci-health-fold";
import { STOREFRONT } from "./fleet";
import { ACME_SHOP, book, crewFacts, numberBuilds, type Busy, type CrewSpec, type RosterChange } from "./crew";
import { CREW_WARM_MS, DEMO_SEED, advance, createWorld, factsOf, type DemoProjectFacts, type DemoWorld } from "./world";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse("2026-12-01T12:00:00.000Z");

function crewAt(world: DemoWorld): DemoProjectFacts {
  const facts = factsOf(world, NOW, "acme-shop")[0];
  expect(facts).toBeDefined();
  return facts!;
}

function shown(world: DemoWorld) {
  const facts = crewAt(world);
  const dashboard = aggregateDashboard(facts.snapshot, { nowMs: NOW });
  const loop = (name: string) => dashboard.loops.find((entry) => entry.loop === name)!;
  return { facts, dashboard, loop, ci: foldCiHealth(facts.ciStore, 3, NOW) };
}

/** Each simulated minute from the start up to `minutes`, as the dashboard would draw it. */
function* minutes(count: number) {
  let world = createWorld(DEMO_SEED);
  for (let minute = 1; minute <= count; minute++) {
    world = advance(world, MINUTE);
    yield { minute, ...shown(world) };
  }
}

describe("the demo's crew project", () => {
  it("lists the busy storefront first, then acme-shop with the whole crew running, then the rest", () => {
    const projects = factsOf(advance(createWorld(DEMO_SEED), 5 * MINUTE), NOW);
    expect(projects.map((entry) => entry.project.id)).toEqual(["storefront", "acme-shop", "pocket", "ledger-api", "tiny-cli", "legacy-portal", "kitchen-sink", "night-batch", "status-page", "new-docs"]);
    const { dashboard, facts } = shown(advance(createWorld(DEMO_SEED), 5 * MINUTE));
    expect(dashboard.loops.map(({ loop, role }) => [loop, role])).toEqual([
      ["ralph", "coder"],
      ["medi", "pr-medic"],
      ["doc", "ci-doctor"],
      ["tria", "triager"],
      ["senti", "sentinel"],
      ["veri", "verifier"],
    ]);
    for (const loop of dashboard.loops) {
      expect(loop).toMatchObject({ present: true, loopStatus: "running", supervisor: "alive" });
      expect(facts.controls[loop.loop]?.kind).toBe("record");
      expect(facts.notifications[loop.loop]).toBeTypeOf("string");
    }
    expect(dashboard.following?.view).not.toBeNull();
    expect(facts.sentinel?.rules).toMatchObject({ enabled: true, mode: "file" });
  });

  it("sends the first PR's red CI to the medic, who holds the issue until it merges", () => {
    let failing: { issue: number; pr: number } | null = null;
    let medicHeld = false;
    for (const { loop, facts } of minutes(4 * 60)) {
      const prs = facts.snapshot.frontier?.prs ?? [];
      if (failing === null) {
        const red = prs.find((entry) => entry.state === "failing");
        if (red !== undefined) failing = { issue: red.issue, pr: red.pr };
        continue;
      }
      if (loop("medi").issue === failing.issue) {
        medicHeld = true;
        expect(loop("medi").actors[0]?.lastAction).toContain(`#${failing.pr}`);
      }
      if (prs.find((entry) => entry.pr === failing!.pr)?.state === "merged") break;
    }
    expect(failing).not.toBeNull();
    expect(medicHeld).toBe(true);
    const { facts } = shown(advance(createWorld(DEMO_SEED), 4 * HOUR));
    expect(facts.snapshot.frontier?.prs?.find((entry) => entry.pr === failing!.pr)?.state).toBe("merged");
    expect(facts.notifications.ralph).toContain('"kind":"gate-failure"');
  });

  it("triages an untriaged issue to ready, with tria's journal unit for it", () => {
    const start = shown(advance(createWorld(DEMO_SEED), 0)).facts.snapshot.frontier!.view!;
    expect(start.untriaged.length).toBeGreaterThanOrEqual(1);
    expect(start.human.every((entry) => entry.reason === "untriaged")).toBe(true);
    expect(start.triage.intake).toBe(start.untriaged.length);
    const waiting = start.untriaged[0]!.number;
    const readyNumbers = start.ready.flatMap((group) => group.tickets.map((ticket) => ticket.number));
    expect(readyNumbers).not.toContain(waiting);

    const { loop, facts } = shown(advance(createWorld(DEMO_SEED), 30 * MINUTE));
    const view = facts.snapshot.frontier!.view!;
    expect(view.ready.flatMap((group) => group.tickets.map((ticket) => ticket.number))).toContain(waiting);
    expect(view.untriaged.map((ticket) => ticket.number)).not.toContain(waiting);
    const tria = loop("tria");
    expect(tria.triage?.units.some((unit) => unit.issue === waiting)).toBe(true);
    expect(tria.triage?.writesLastHour).toBeGreaterThanOrEqual(1);
    expect(tria.triage?.maxWrites).toBe(20);
  });

  it("files new issues as the coder claims, so the highest issue number grows", () => {
    const highest = (world: DemoWorld) => {
      const view = crewAt(world).snapshot.frontier!.view!;
      return Math.max(...view.tree.flatMap((group) => group.roots.map((root) => root.number)));
    };
    expect(highest(advance(createWorld(DEMO_SEED), 2 * HOUR))).toBeGreaterThan(highest(advance(createWorld(DEMO_SEED), 0)));
  });

  it("has the sentinel file a ready Production error ticket and record it filed", () => {
    const { facts, loop } = shown(advance(createWorld(DEMO_SEED), 30 * MINUTE));
    const filed = facts.sentinel!.issues.issues.find((row) => row.state === "filed");
    expect(filed).toBeDefined();
    expect(filed!.ticket).toBe(`#${filed!.ticketNumber}`);
    const ready = facts.snapshot.frontier!.view!.ready.flatMap((group) => group.tickets);
    const ticket = ready.find((entry) => entry.number === filed!.ticketNumber);
    expect(ticket?.title.startsWith("Production error: ")).toBe(true);
    expect(loop("senti").journal?.some((entry) => entry.outcome === "filed" && entry.issue === filed!.ticketNumber)).toBe(true);
    expect(facts.sentinel!.issues.today.filed).toBeLessThanOrEqual(facts.sentinel!.rules.maxPerDay);
  });

  it("has the verifier follow a merged PR, and finish it with a verdict after its last check-in", () => {
    const { facts, dashboard, loop } = shown(advance(createWorld(DEMO_SEED), 14 * HOUR));
    const merged = new Set((facts.snapshot.frontier?.prs ?? []).filter((entry) => entry.state === "merged").map((entry) => entry.pr));
    const watches = dashboard.following!.view!.watches;
    expect(watches.length).toBeGreaterThanOrEqual(1);
    expect(watches.every((watch) => merged.has(watch.pr))).toBe(true);
    expect(watches.some((watch) => watch.state === "in-progress" && watch.nextCheckIn !== null)).toBe(true);
    const finished = watches.find((watch) => watch.state === "finished");
    expect(finished?.verdict).toMatchObject({ verdict: "ok", act: false });
    expect(finished).toMatchObject({ checkInsDone: 3, checkInsTotal: 3, nextCheckIn: null });
    expect(loop("veri").journal?.some((entry) => entry.outcome === "verified")).toBe(true);
  });

  it("keeps every deployed watch, a finished one older than a day included, each opened at its deploy", () => {
    const { facts, dashboard } = shown(advance(createWorld(DEMO_SEED), 40 * HOUR));
    const merged = (facts.snapshot.frontier?.prs ?? []).filter((entry) => entry.state === "merged");
    const watches = dashboard.following!.view!.watches;
    // At most the latest merge is still deploying, so has no watch yet.
    expect(watches.length).toBeGreaterThanOrEqual(merged.length - 1);
    const opened = watches.map((watch) => Date.parse(watch.openedAt));
    const finishedOpened = watches.filter((watch) => watch.state === "finished").map((watch) => Date.parse(watch.openedAt));
    expect(Math.max(...opened) - Math.min(...finishedOpened)).toBeGreaterThan(24 * HOUR);
    expect(watches.every((watch) => watch.openedAt >= watch.deployedAt!)).toBe(true);
  });

  it("orders watches as the live view does, and records a check-in only once the verifier finishes it", () => {
    let overlapping = false;
    let checking = false;
    for (const { minute, dashboard, loop } of minutes(14 * 60)) {
      if (minute % 2 !== 0) continue;
      const watches = dashboard.following?.view?.watches ?? [];
      const progress = watches.filter((watch) => watch.state === "in-progress");
      const finishedAt = watches.findIndex((watch) => watch.state === "finished");
      if (finishedAt !== -1) expect(watches.slice(finishedAt).every((watch) => watch.state === "finished")).toBe(true);
      const due = progress.map((watch) => watch.nextCheckIn?.dueAt ?? "\uffff");
      expect(due).toEqual([...due].sort());
      const opened = watches.filter((watch) => watch.state === "finished").map((watch) => watch.openedAt);
      expect(opened).toEqual([...opened].sort().reverse());
      if (progress.length >= 2) overlapping = true;
      const working = loop("veri").issue;
      if (working !== null) {
        const watch = watches.find((entry) => entry.ticket === working);
        // The loop is still on this check-in: the watch has no verdict from it yet.
        expect(watch?.state).toBe("in-progress");
        checking = true;
      }
    }
    expect(overlapping, "two watches in progress at once").toBe(true);
    expect(checking, "the verifier seen mid check-in").toBe(true);
  });

  it("turns main red after a merge, with doc holding the regression, then green again", () => {
    let red = false;
    let heldByDoc = false;
    let greenAgain = false;
    for (const { ci, loop } of minutes(4 * 60)) {
      if (ci.main.state === "red") {
        red = true;
        const held = ci.held.find((entry) => entry.kind === "regression");
        if (held?.heldBy === "doc") heldByDoc = true;
        expect(loop("doc").issue).toBeNull();
        expect(loop("doc").actors[0]?.lastAction).toContain("main");
      } else if (red && ci.main.state === "green") {
        greenAgain = true;
        expect(ci.held).toEqual([]);
        expect(ci.cases.some((entry) => entry.kind === "regression" && entry.state === "fixed")).toBe(true);
        break;
      }
    }
    expect(red).toBe(true);
    expect(heldByDoc).toBe(true);
    expect(greenAgain).toBe(true);
    const { facts, ci } = shown(advance(createWorld(DEMO_SEED), 4 * HOUR));
    expect(facts.notifications.ralph).toContain('"kind":"shared-blocker"');
    expect(ci.main.since).not.toBeNull();
    expect(ci.main.build).not.toBeNull();
    expect(ci.cases.some((entry) => entry.kind === "flake")).toBe(true);
    expect(ci.metrics.recorded).toBe(true);
  });

  it("writes notification lines with ids unique per loop", () => {
    const { facts } = shown(advance(createWorld(DEMO_SEED), 6 * HOUR));
    for (const text of Object.values(facts.notifications)) {
      const ids = text
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as { event: string; id: string });
      expect(ids.every((row) => row.event === "raised")).toBe(true);
      expect(new Set(ids.map((row) => row.id)).size).toBe(ids.length);
    }
    expect(facts.notifications.ralph).toContain('"kind":"pr-merged"');
  });

  it("reads the same facts however the clock was stepped", () => {
    const total = 6 * HOUR;
    const once = advance(createWorld(DEMO_SEED), total);
    let stepped = createWorld(DEMO_SEED);
    let spent = 0;
    for (let index = 0; index < 97; index++) {
      // Uneven steps, the last one landing exactly on the total.
      const step = index === 96 ? total - spent : Math.floor((total / 97) * (index % 3 === 0 ? 0.5 : 1.2));
      stepped = advance(stepped, step);
      spent += step;
    }
    expect(spent).toBe(total);
    expect(factsOf(stepped, NOW)).toEqual(factsOf(once, NOW));
  });

  it("keeps the past as it was when the world runs on", () => {
    // What a poll at t1 showed must read the same at a later t2: the issues
    // filed, the builds started and the alerts raised by t1 keep their
    // numbers, titles and ids, whatever happened after.
    const t1 = 3 * HOUR;
    const t2 = 9 * HOUR;
    const early = crewAt(advance(createWorld(DEMO_SEED), t1));
    const late = crewAt(advance(createWorld(DEMO_SEED), t2));
    const filed = (facts: DemoProjectFacts) =>
      new Map(
        (facts.sentinel?.issues.issues ?? []).filter((row) => row.ticketNumber !== null).map((row) => [row.ticketNumber!, row.title]),
      );
    for (const [number, title] of filed(early)) expect(filed(late).get(number), `sentinel ticket #${number}`).toBe(title);
    type Build = { number: number; branch: string; startedAt: string };
    const builds = (facts: DemoProjectFacts, nowMs: number, elapsed: number) =>
      // Keyed by the simulated start, which does not drift with the clock the way the stamp does.
      new Map(((facts.ciStore as { builds: Build[] }).builds).map((build) => [Date.parse(build.startedAt) - nowMs + elapsed, `${build.number} ${build.branch}`]));
    const earlyBuilds = builds(early, NOW, t1);
    const lateBuilds = builds(late, NOW, t2);
    expect(earlyBuilds.size).toBeGreaterThan(0);
    for (const [start, build] of earlyBuilds) expect(lateBuilds.get(start), `the build started at ${start}`).toBe(build);
    const ids = (text: string) => new Set(text.split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { id: string }).id));
    const lateIds = ids(late.notifications.ralph!);
    for (const id of ids(early.notifications.ralph!)) expect(lateIds.has(id), id).toBe(true);
  });
});

/* ------------------------------------------------------------------ engine */

/** A test-only busy project (#102): four coders on one backlog, no medic and no sentinel, on a Linear-style tracker. */
const MULTI: CrewSpec = {
  ...ACME_SHOP,
  id: "acme-multi",
  path: "/home/demo/acme-multi",
  repoUrl: "https://github.com/example-org/acme-multi",
  tracker: { kind: "linear", prefix: "POC-", link: "https://linear.app/example-org/issue/POC-{n}" },
  coders: ["ana", "bo", "cy", "dee"],
  medic: null,
  sentinel: null,
  initialReady: 36,
  initialUntriaged: 4,
  openBacklogCap: 40,
};
const LONG = 240 * HOUR;

/** The open backlog at a look: what is ready plus what still waits on triage. */
const openOf = (facts: DemoProjectFacts): number => {
  const view = facts.snapshot.frontier!.view!;
  return view.ready.reduce((sum, group) => sum + group.tickets.length, 0) + view.untriaged.length;
};

describe("the crew engine", () => {
  it("never lets two coders hold one issue, and keeps several busy at once", () => {
    let mostBusy = 0;
    for (let elapsed = 0; elapsed <= LONG; elapsed += 9 * HOUR + 7 * MINUTE) {
      const { snapshot } = crewFacts(MULTI, DEMO_SEED, elapsed, NOW);
      const leases = snapshot.claims!.leases!.map((lease) => lease.issue);
      const inFlight = snapshot.frontier!.view!.inFlight.map((entry) => entry.number);
      const held = snapshot.loops
        .filter((loop) => MULTI.coders.includes(loop.identity ?? "") && loop.presence?.issue != null)
        .map((loop) => loop.presence!.issue!);
      for (const list of [leases, inFlight, held]) expect(new Set(list).size, `at ${elapsed}`).toBe(list.length);
      expect([...inFlight].sort()).toEqual([...leases].sort());
      expect([...held].sort()).toEqual([...leases].sort());
      // A held issue is no longer open.
      const ready = snapshot.frontier!.view!.ready.flatMap((group) => group.tickets.map((ticket) => ticket.number));
      expect(leases.filter((issue) => ready.includes(issue))).toEqual([]);
      mostBusy = Math.max(mostBusy, leases.length);
    }
    expect(mostBusy).toBeGreaterThanOrEqual(3);
  });

  it("keeps the past as it was however the clock was stepped, naming the coder that merged", () => {
    const merges = (elapsed: number) =>
      new Map(
        (crewFacts(MULTI, DEMO_SEED, elapsed, NOW).snapshot.loops[0]!.journal ?? [])
          .filter((entry) => entry.outcome === "merged")
          .map((entry) => [entry.issue, entry.loop]),
      );
    const big = merges(100 * HOUR);
    expect(new Set(big.values()).size).toBeGreaterThanOrEqual(2);
    for (const name of big.values()) expect(MULTI.coders).toContain(name);
    // Many small looks on the way to the same moment each agree on what was merged, and by whom.
    const earlier = merges(99 * HOUR);
    for (const [issue, loop] of earlier) if (big.has(issue)) expect(big.get(issue), `${issue}`).toBe(loop);
    const last = crewFacts(MULTI, DEMO_SEED, 100 * HOUR, NOW).snapshot.frontier!.prs!;
    // Stamps read against the clock, so compare simulated times.
    const simAt = (stamp: string | null, at: number) => Date.parse(stamp!) - NOW + at;
    for (let elapsed = 98 * HOUR; elapsed <= 100 * HOUR; elapsed += 17 * MINUTE) {
      const step = crewFacts(MULTI, DEMO_SEED, elapsed, NOW).snapshot.frontier!.prs!.filter((entry) => entry.state === "merged");
      // The frontier keeps only the newest merges, so compare the ones both looks still hold.
      const kept = step.filter((pr) => last.some((entry) => entry.pr === pr.pr));
      expect(kept.length).toBeGreaterThan(0);
      for (const pr of kept) {
        const later = last.find((entry) => entry.pr === pr.pr);
        expect(later).toMatchObject({ issue: pr.issue, state: "merged" });
        expect(simAt(later!.mergedAt, 100 * HOUR)).toBe(simAt(pr.mergedAt, elapsed));
      }
    }
    expect(crewFacts(MULTI, DEMO_SEED, 100 * HOUR, NOW)).toEqual(crewFacts(MULTI, DEMO_SEED, 100 * HOUR, NOW));
  });

  it("books a serial loop's work into the first gap that fits, never moving what is booked", () => {
    const busy: Busy = [];
    expect(book(busy, 10, 5)).toBe(10);
    expect(book(busy, 30, 5)).toBe(30);
    // Overlapping the first span: waits for it to end.
    expect(book(busy, 12, 5)).toBe(15);
    // Fits the gap left between 20 and 30.
    expect(book(busy, 20, 10)).toBe(20);
    // No gap left before 35.
    expect(book(busy, 11, 3)).toBe(35);
    expect(busy).toEqual([
      { startAt: 10, endAt: 15 },
      { startAt: 15, endAt: 20 },
      { startAt: 20, endAt: 30 },
      { startAt: 30, endAt: 35 },
      { startAt: 35, endAt: 38 },
    ]);
  });

  it("has the one verifier finish one check-in at a time, however close the merges land", () => {
    // Four coders merge close together; each verdict still waits for the verifier's minute on the one before.
    const verified = (crewFacts(MULTI, DEMO_SEED, LONG, NOW).snapshot.loops[0]!.journal ?? [])
      .flatMap((entry) => (entry.outcome === "verified" && entry.at !== null ? [Date.parse(entry.at)] : []));
    expect(verified.length).toBeGreaterThan(1);
    for (let index = 1; index < verified.length; index++) expect(verified[index]! - verified[index - 1]!).toBeGreaterThanOrEqual(MINUTE);
  });

  it("holds the open backlog near its cap over a whole long visit, the sentinel's filings included", () => {
    for (const spec of [MULTI, ACME_SHOP]) {
      for (let elapsed = 2 * HOUR; elapsed <= LONG; elapsed += 6 * HOUR + 11 * MINUTE) {
        const open = openOf(crewFacts(spec, DEMO_SEED, elapsed, NOW));
        expect(open, `${spec.id} at ${elapsed}`).toBeLessThanOrEqual(spec.openBacklogCap + 6);
        expect(open, `${spec.id} at ${elapsed}`).toBeGreaterThanOrEqual(spec.openBacklogCap - spec.coders.length - 2);
      }
    }
  });

  it("drops each missing role's loop and every effect of it", () => {
    const at = 14 * HOUR;
    const roles = ["medic", "doctor", "triager", "sentinel", "verifier"] as const;
    for (const role of roles) {
      const spec: CrewSpec = { ...ACME_SHOP, [role]: null };
      const facts = crewFacts(spec, DEMO_SEED, at, NOW);
      const gone = ACME_SHOP[role]!;
      expect(facts.snapshot.roster.map((loop) => loop.name), role).not.toContain(gone);
      expect(facts.snapshot.loops.map((loop) => loop.identity), role).not.toContain(gone);
      expect(Object.keys(facts.controls), role).not.toContain(gone);
      expect(Object.keys(facts.notifications), role).not.toContain(gone);
      const journal = facts.snapshot.loops[0]!.journal ?? [];
      expect(journal.some((entry) => entry.loop === gone), role).toBe(false);
      const view = facts.snapshot.frontier!.view!;
      if (role === "medic") {
        expect(facts.notifications.ralph).toContain('"kind":"gate-failure"');
        expect(facts.notifications.ralph).not.toContain("pr-medic");
        expect(facts.notifications.ralph).toContain("ralph fixes it");
      }
      if (role === "doctor") {
        expect(facts.ciStore).toBeNull();
        expect(facts.notifications.ralph).not.toContain('"kind":"shared-blocker"');
      }
      if (role === "triager") {
        expect(view.untriaged).toEqual([]);
        expect(view.human).toEqual([]);
        expect(view.triage.intake).toBe(0);
      }
      if (role === "sentinel") {
        expect(facts.sentinel).toBeNull();
        expect(view.ready.flatMap((group) => group.tickets).some((ticket) => ticket.title.startsWith("Production error: "))).toBe(false);
      }
      if (role === "verifier") {
        expect(facts.snapshot.following).toBeUndefined();
        expect(journal.some((entry) => entry.outcome === "verified")).toBe(false);
      }
    }
  });

  it("names no medic in a red PR's coder detail when the project has none", () => {
    let seen = false;
    for (let elapsed = 0; elapsed <= 6 * HOUR && !seen; elapsed += MINUTE) {
      const facts = crewFacts(MULTI, DEMO_SEED, elapsed, NOW);
      for (const loop of facts.snapshot.loops) {
        const detail = loop.presence?.issues.find((entry) => entry.state === "pr")?.detail ?? "";
        if (!detail.startsWith("CI is red")) continue;
        seen = true;
        expect(detail).toContain(`${loop.identity} is fixing it`);
        expect(detail).not.toContain("pr-medic");
      }
    }
    expect(seen).toBe(true);
  });

  it("spells every ticket the way the project's tracker does", () => {
    const linear: CrewSpec = { ...ACME_SHOP, tracker: MULTI.tracker };
    const facts = crewFacts(linear, DEMO_SEED, 14 * HOUR, NOW);
    expect(facts.snapshot.tracker).toEqual(MULTI.tracker);
    const watches = facts.snapshot.following!.view!.watches;
    expect(watches.length).toBeGreaterThan(0);
    for (const watch of watches) expect(watch.ticketRef).toBe(`POC-${watch.ticket}`);
    expect(watches.find((watch) => watch.verdict !== null)?.verdict?.reason.startsWith("POC-")).toBe(true);
    const filed = facts.sentinel!.issues.issues.filter((row) => row.ticketNumber !== null);
    expect(filed.length).toBeGreaterThan(0);
    for (const row of filed) expect(row.ticket).toBe(`POC-${row.ticketNumber}`);
    expect(facts.notifications.ralph).toMatch(/for POC-\d+/);
    expect(facts.notifications.ralph).not.toMatch(/for #\d+/);
  });

  it("takes a coder added mid-run onto the roster from its time on, leaving the past as it was", () => {
    const joins = 10 * HOUR;
    const changes: RosterChange[] = [{ at: joins, name: "eve", change: "add" }];
    const names = (facts: DemoProjectFacts) => facts.snapshot.roster.map((loop) => loop.name);
    expect(names(crewFacts(MULTI, DEMO_SEED, joins - MINUTE, NOW, changes))).not.toContain("eve");
    const joined = crewFacts(MULTI, DEMO_SEED, joins, NOW, changes);
    expect(names(joined).slice(0, 5)).toEqual([...MULTI.coders, "eve"]);
    expect(joined.snapshot.loops.map((loop) => loop.identity)).toContain("eve");
    expect(Object.keys(joined.controls)).toContain("eve");
    // Up to the add, every claim and merge is the world's without it.
    const plain = crewFacts(MULTI, DEMO_SEED, joins, NOW);
    expect(joined.snapshot.frontier!.prs).toEqual(plain.snapshot.frontier!.prs);
    expect(joined.snapshot.claims).toEqual(plain.snapshot.claims);

    let claimed: number | null = null;
    for (let elapsed = joins; elapsed <= joins + 6 * HOUR; elapsed += 7 * MINUTE) {
      const { snapshot } = crewFacts(MULTI, DEMO_SEED, elapsed, NOW, changes);
      const leases = snapshot.claims!.leases!;
      // One issue, one holder, the new coder included.
      expect(new Set(leases.map((lease) => lease.issue)).size, `at ${elapsed}`).toBe(leases.length);
      claimed ??= leases.find((lease) => lease.loop === "eve")?.issue ?? null;
    }
    expect(claimed).not.toBeNull();

    // The merges that landed before the add are the same, later looks included.
    const later = joins + 4 * HOUR;
    const simAt = (stamp: string | null) => Date.parse(stamp!) - NOW + later;
    const before = (facts: DemoProjectFacts) =>
      (facts.snapshot.frontier!.prs ?? []).filter((entry) => entry.state === "merged" && simAt(entry.mergedAt) < joins).map((entry) => [entry.pr, entry.issue]);
    const withEve = before(crewFacts(MULTI, DEMO_SEED, later, NOW, changes));
    expect(withEve.length).toBeGreaterThan(0);
    expect(withEve).toEqual(before(crewFacts(MULTI, DEMO_SEED, later, NOW)));
  });

  it("ignores an add of a name already on the roster, and an edit whose time has not come", () => {
    const at = 10 * HOUR;
    const plain = crewFacts(MULTI, DEMO_SEED, at, NOW);
    expect(crewFacts(MULTI, DEMO_SEED, at, NOW, [{ at: HOUR, name: "bo", change: "add" }, { at: HOUR, name: "tria", change: "add" }])).toEqual(plain);
    expect(crewFacts(MULTI, DEMO_SEED, at, NOW, [{ at: at + 1, name: "bo", change: "remove" }, { at: at + 1, name: "eve", change: "add" }])).toEqual(plain);
    expect(crewFacts(MULTI, DEMO_SEED, at, NOW, [{ at: HOUR, name: "nobody", change: "remove" }, { at: HOUR, name: "tria", change: "remove" }])).toEqual(plain);
  });

  it("drops a removed coder's ticket in flight back on the ready set, for another coder to take", () => {
    // A moment when bo holds a ticket, in the world without the remove.
    let leaves = 10 * HOUR;
    const heldBy = (elapsed: number) => crewFacts(MULTI, DEMO_SEED, elapsed, NOW).snapshot.claims!.leases!.find((lease) => lease.loop === "bo");
    while (heldBy(leaves) === undefined && leaves < 40 * HOUR) leaves += 5 * MINUTE;
    expect(heldBy(leaves), "bo never held a ticket within 40 simulated hours").toBeDefined();
    const issue = heldBy(leaves)!.issue;
    const plain = crewFacts(MULTI, DEMO_SEED, leaves, NOW);
    const droppedPr = (plain.snapshot.frontier!.prs ?? []).find((entry) => entry.issue === issue && entry.state !== "merged")?.pr ?? null;
    const changes: RosterChange[] = [{ at: leaves, name: "bo", change: "remove" }];

    const left = crewFacts(MULTI, DEMO_SEED, leaves, NOW, changes);
    expect(left.snapshot.roster.map((loop) => loop.name)).not.toContain("bo");
    expect(left.snapshot.loops.map((loop) => loop.identity)).not.toContain("bo");
    expect(Object.keys(left.controls)).not.toContain("bo");
    expect(left.snapshot.claims!.leases!.map((lease) => lease.issue)).not.toContain(issue);
    const view = left.snapshot.frontier!.view!;
    expect(view.ready.flatMap((group) => group.tickets.map((ticket) => ticket.number))).toContain(issue);
    // Its merges before it left stay in the history.
    const boMerged = (facts: DemoProjectFacts) =>
      (facts.snapshot.loops[0]!.journal ?? []).filter((entry) => entry.loop === "bo" && entry.outcome === "merged").map((entry) => entry.issue);
    expect(boMerged(left).length).toBeGreaterThan(0);
    expect(boMerged(left)).toEqual(boMerged(plain));
    // A remove of a name no longer on the roster changes nothing more.
    expect(crewFacts(MULTI, DEMO_SEED, leaves, NOW, [...changes, { at: leaves + 1, name: "bo", change: "remove" }])).toEqual(left);

    let retaken: string | null = null;
    let elapsed = leaves;
    for (; elapsed <= leaves + 12 * HOUR && retaken === null; elapsed += 5 * MINUTE) {
      retaken = crewFacts(MULTI, DEMO_SEED, elapsed, NOW, changes).snapshot.claims!.leases!.find((lease) => lease.issue === issue)?.loop ?? null;
    }
    expect(retaken).not.toBeNull();
    expect(retaken).not.toBe("bo");
    // The PR numbers never repeat: the dropped claim's number is never handed out again.
    const prs = crewFacts(MULTI, DEMO_SEED, elapsed + 6 * HOUR, NOW, changes).snapshot.frontier!.prs ?? [];
    expect(new Set(prs.map((entry) => entry.pr)).size).toBe(prs.length);
    if (droppedPr !== null) expect(prs.map((entry) => entry.pr)).not.toContain(droppedPr);
    const merged = prs.find((entry) => entry.issue === issue && entry.state === "merged");
    expect(merged).toBeDefined();
  });

  it("keeps every build's number when a removed coder's PR build had already run", () => {
    // A moment when ralph's in-flight PR has already shown a red build, in the world without the remove.
    const redShown = (elapsed: number) => {
      const facts = crewFacts(ACME_SHOP, DEMO_SEED, elapsed, NOW);
      const held = facts.snapshot.claims!.leases!.find((lease) => lease.loop === "ralph")?.issue;
      const pr = (facts.snapshot.frontier!.prs ?? []).find((entry) => entry.issue === held && entry.state !== "merged")?.pr;
      return pr !== undefined && ((facts.ciStore as { builds: { pr: number | null; state: string }[] }).builds).some((build) => build.pr === pr && build.state === "failed");
    };
    let leaves = 1 * HOUR;
    while (!redShown(leaves) && leaves < 80 * HOUR) leaves += 5 * MINUTE;
    expect(redShown(leaves), "ralph never had a red PR build shown within 80 simulated hours").toBe(true);
    type Build = { number: number; startedAt: string };
    // Number to simulated start, which does not drift with the clock the way the stamp does.
    const numbers = (facts: DemoProjectFacts, elapsed: number) =>
      new Map(((facts.ciStore as { builds: Build[] }).builds).map((build) => [build.number, Date.parse(build.startedAt) - NOW + elapsed]));
    const changes: RosterChange[] = [
      { at: leaves, name: "ralph", change: "remove" },
      { at: leaves, name: "zed", change: "add" },
    ];
    // What the page showed just before the remove, and what it shows long after: a number still names the same build.
    const shownBefore = numbers(crewFacts(ACME_SHOP, DEMO_SEED, leaves, NOW), leaves);
    const later = leaves + 12 * HOUR;
    const shownAfter = numbers(crewFacts(ACME_SHOP, DEMO_SEED, later, NOW, changes), later);
    expect(shownAfter.size).toBeGreaterThan(0);
    for (const [number, start] of shownAfter) {
      if (shownBefore.has(number)) expect(start, `build ${number}`).toBe(shownBefore.get(number));
      else expect(start, `build ${number} is new, so it started after the remove`).toBeGreaterThanOrEqual(leaves);
    }
  });

  it("keeps a retained build's number when a dropped claim's build started in the same millisecond", () => {
    // Before the remove the dropped claim's build sits in claim order; after it, it is pushed last.
    const retained = { id: "retained", startedAt: 10 * MINUTE, order: 4 };
    const dropped = { id: "dropped", startedAt: 10 * MINUTE, order: 2 };
    const seed = { id: "seed", startedAt: -30 * MINUTE, order: -1 };
    const before = numberBuilds([seed, dropped, retained], HOUR, 100);
    const after = numberBuilds([seed, retained, dropped], HOUR, 100);
    const numberOf = (builds: { id: string; number: number }[], id: string) => builds.find((build) => build.id === id)?.number;
    expect(numberOf(after, "retained")).toBe(numberOf(before, "retained"));
    expect(numberOf(after, "dropped")).toBe(numberOf(before, "dropped"));
    expect(after.map((build) => build.number)).toEqual([100, 101, 102]);
  });

  it("adds a removed name back as a new coder, and reads the same facts for the same edits", () => {
    const changes: RosterChange[] = [
      { at: 5 * HOUR, name: "cy", change: "remove" },
      { at: 8 * HOUR, name: "cy", change: "add" },
      { at: 9 * HOUR, name: "fay", change: "add" },
    ];
    const at = 20 * HOUR;
    const facts = crewFacts(MULTI, DEMO_SEED, at, NOW, changes);
    expect(facts.snapshot.roster.filter((loop) => loop.role === "coder").map((loop) => loop.name)).toEqual(["ana", "bo", "dee", "cy", "fay"]);
    expect(facts).toEqual(crewFacts(MULTI, DEMO_SEED, at, NOW, changes));
    const leases = facts.snapshot.claims!.leases!.map((lease) => lease.issue);
    expect(new Set(leases).size).toBe(leases.length);
  });
  it("opens a warmed world on two weeks of history, at the spec's calmer red rates", () => {
    const cold = factsOf(createWorld(DEMO_SEED), NOW, "storefront")[0]!;
    const warm = factsOf(createWorld(DEMO_SEED, [], [], CREW_WARM_MS), NOW, "storefront")[0]!;
    const merged = (facts: DemoProjectFacts) => (facts.snapshot.frontier?.prs ?? []).filter((entry) => entry.state === "merged").length;
    expect(merged(cold)).toBe(0);
    expect(merged(warm)).toBeGreaterThan(100);
    // The project was added the warm-up ago, and the ci-doctor has a day's metrics for each day since.
    expect(Date.parse(warm.project.addedAt)).toBe(NOW - CREW_WARM_MS);
    expect(Object.keys((warm.ciStore as { metrics: object }).metrics).length).toBeGreaterThanOrEqual(14);
    expect(warm.ciWaits?.week.ciIterations).toBeGreaterThan(100);
    // GitHub numbers issues and PRs from one counter: after two weeks no ticket shares a number with a PR, a standing one included.
    for (const id of ["storefront", "acme-shop"]) {
      const { frontier } = factsOf(createWorld(DEMO_SEED, [], [], CREW_WARM_MS), NOW, id)[0]!.snapshot;
      const issues = new Set([...frontier!.view!.tree.flatMap((group) => [...(group.spec === null ? [] : [group.spec.number]), ...group.roots.map((node) => node.number)]), ...(frontier!.prs ?? []).map((entry) => entry.issue)]);
      const pulls = [...(frontier!.prs ?? []).map((entry) => entry.pr), ...(frontier!.pulls ?? []).map((pull) => pull.number)];
      expect(pulls.length).toBeGreaterThan(0);
      for (const pull of pulls) expect(issues.has(pull), `${id} #${pull}`).toBe(false);
    }
    // The same engine, the same spec: only the clock's start and the red rates differ.
    const { learnings: _learnings, ...snapshot } = warm.snapshot;
    expect(snapshot).toEqual(crewFacts(STOREFRONT, DEMO_SEED, CREW_WARM_MS, NOW).snapshot);
    // A roster edit is stamped on the world's clock, which starts at 0 however long the project has run.
    const edits = [
      { kind: "add-agent", at: MINUTE, project: "storefront", name: "eve" },
      { kind: "start-agent", at: 2 * MINUTE, project: "storefront", name: "eve" },
    ] as const;
    const names = (elapsed: number) => factsOf(advance(createWorld(DEMO_SEED, [], edits, CREW_WARM_MS), elapsed), NOW, "storefront")[0]!.snapshot.roster.map((loop) => loop.name);
    expect(names(MINUTE)).not.toContain("eve");
    expect(names(3 * MINUTE)).toContain("eve");
  });

  it("writes six of every eight user issues under a spec, and draws each open spec with its shipped tickets", () => {
    const view = crewFacts(STOREFRONT, DEMO_SEED, 30 * HOUR, NOW).snapshot.frontier!.view!;
    const specs = view.tree.filter((group) => group.spec !== null);
    expect(specs.length).toBeGreaterThan(10);
    expect(new Set(specs.map((group) => group.spec!.number)).size).toBe(specs.length);
    expect(new Set(specs.map((group) => group.spec!.title)).size).toBe(specs.length);
    for (const group of specs) {
      expect(group.spec!.title).toMatch(/^Spec: /);
      expect(group.roots.length).toBeGreaterThan(0);
      expect(group.roots.length).toBeLessThanOrEqual(6);
      expect(group.total).toBe(group.roots.length);
      // Open while one of its tickets is: a spec whose tickets all shipped leaves the tree.
      expect(group.roots.some((node) => node.state !== "done")).toBe(true);
    }
    // A spec partly shipped shows its merged tickets beside the open ones.
    let partlyShipped = false;
    for (let elapsed = HOUR; elapsed <= 12 * HOUR && !partlyShipped; elapsed += 10 * MINUTE) {
      const tree = crewFacts(STOREFRONT, DEMO_SEED, elapsed, NOW).snapshot.frontier!.view!.tree;
      partlyShipped = tree.some((group) => group.spec !== null && group.roots.some((node) => node.state === "done"));
    }
    expect(partlyShipped).toBe(true);
    expect(view.specs.map((spec) => spec.number)).toEqual(specs.map((group) => group.spec!.number));
    // Every open ticket is drawn once, under its spec or alone, and a ready one names the same spec.
    const drawn = view.tree.flatMap((group) => group.roots.filter((node) => node.state !== "done").map((node) => node.number));
    expect(new Set(drawn).size).toBe(drawn.length);
    const specOf = new Map(view.tree.flatMap((group) => group.roots.map((node) => [node.number, group.spec?.number ?? null] as const)));
    for (const group of view.ready) expect(group.spec?.number ?? null).toBe(specOf.get(group.tickets[0]!.number));
    // A project that names no specs keeps every ticket alone.
    const flat = crewFacts({ ...STOREFRONT, specTitles: undefined }, DEMO_SEED, 30 * HOUR, NOW).snapshot.frontier!.view!;
    expect(flat.tree.every((group) => group.spec === null)).toBe(true);
    expect(flat.specs).toEqual([]);
  });

  it("lists each open PR for the side panel, and the checkouts no loop owns", () => {
    let seen = 0;
    for (let elapsed = 0; elapsed <= 6 * HOUR; elapsed += 5 * MINUTE) {
      const { snapshot } = crewFacts(STOREFRONT, DEMO_SEED, elapsed, NOW);
      const open = (snapshot.frontier!.prs ?? []).filter((entry) => entry.state !== "merged");
      const listed = snapshot.frontier!.pulls ?? [];
      // The loops' own lead the list; the standing ones (a bot's, a person's) follow, numbered below the first PR, closing nothing.
      const standing = listed.filter((pull) => pull.number < STOREFRONT.firstPr);
      expect(standing).toHaveLength(STOREFRONT.standingPulls!.length);
      for (const pull of standing) expect(pull.closes).toEqual([]);
      expect(listed.slice(-standing.length)).toEqual(standing);
      const pulls = listed.filter((pull) => pull.number >= STOREFRONT.firstPr);
      expect(pulls.map((pull) => pull.number).sort()).toEqual(open.map((entry) => entry.pr).sort());
      for (const pull of pulls) {
        const pr = open.find((entry) => entry.pr === pull.number)!;
        expect(pull).toMatchObject({ state: pr.state, closes: [pr.issue], draft: false });
        expect(pull.head).toMatch(new RegExp(`^[a-z]+/${pr.issue}-`));
        expect(pull.additions).toBeGreaterThan(0);
        expect(Date.parse(pull.updatedAt!)).toBeLessThanOrEqual(NOW);
      }
      seen += pulls.length;
    }
    expect(seen).toBeGreaterThan(0);
    // A PR's diffstat never changes between reads.
    const at = (elapsed: number) => (crewFacts(STOREFRONT, DEMO_SEED, elapsed, NOW).snapshot.frontier!.pulls ?? []).filter((pull) => pull.closes.length > 0);
    for (const pull of at(3 * HOUR)) {
      const later = at(3 * HOUR + MINUTE).find((entry) => entry.number === pull.number);
      if (later !== undefined) expect([later.additions, later.deletions]).toEqual([pull.additions, pull.deletions]);
    }
    // A CI wait counts where it ended, at green: a PR green and not yet merged is in the CI median already, and in no queue one.
    for (let elapsed = HOUR; elapsed <= 6 * HOUR; elapsed += 5 * MINUTE) {
      const facts = crewFacts(STOREFRONT, DEMO_SEED, elapsed, NOW);
      expect(facts.ciWaits!.day.ciIterations).toBeGreaterThanOrEqual(facts.ciWaits!.day.queueIterations);
      expect(facts.ciWaits!.week.ciIterations).toBeGreaterThanOrEqual(facts.ciWaits!.day.ciIterations);
    }
    const { reconciliation } = crewFacts(STOREFRONT, DEMO_SEED, HOUR, NOW).snapshot;
    expect(reconciliation.orphaned).toEqual(["/home/demo/worktrees/storefront/fay-loop"]);
    expect(reconciliation.prunable).toHaveLength(2);
    // None of them is a roster loop's own checkout.
    const worktrees = crewFacts(STOREFRONT, DEMO_SEED, HOUR, NOW).snapshot.loops.map((loop) => loop.worktree);
    for (const path of [...reconciliation.orphaned, ...reconciliation.prunable]) expect(worktrees).not.toContain(path);
  });
});
