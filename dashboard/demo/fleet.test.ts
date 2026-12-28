/**
 * The demo's fleet at scale (#102), read through the router as the browser
 * reads it: the rail lists five projects with their rosters and trackers, the
 * busy `storefront` runs several coders at once without two ever holding one
 * ticket, every project answers CI health, and a poll at the age cap stays
 * small. The clock is injected and moved by hand, never slept on.
 */
import { describe, expect, it } from "vitest";
import { foldCiHealth } from "../ci-health-fold";
import { CI_RETRY_PER_DAY_DEFAULT, type Dashboard, type ReviewerPanelView, type SentinelPanelView } from "../contracts";
import { ciHealthPanel } from "../ui/ci-health-model";
import { crewFacts, FINISHED_WATCHES_KEPT, FLAKE_EVIDENCE_KEPT, MERGED_PRS_KEPT, NOTIFICATIONS_KEPT, SENTINEL_ROWS_KEPT, type CrewSpec } from "./crew";
import { LEDGER_API, POCKET, STOREFRONT } from "./fleet";
import { createDemoRouter, DEMO_MAX_AGE_MS, type DemoStore } from "./router";
import { advance, createWorld, DEMO_SEED, DEMO_SPEED, factsOf } from "./world";

const BASE = "http://demo.local";
const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The newest moment a stored world still lives: one real minute short of the age cap. */
const AGE_CAP = DEMO_MAX_AGE_MS - MINUTE;

function memoryStore(): DemoStore {
  let value: string | null = null;
  return { load: () => value, save: (next) => void (value = next), clear: () => void (value = null) };
}

/** A router over a clock the test moves. */
function demo() {
  let at = T0;
  const router = createDemoRouter({ now: () => at, store: memoryStore() });
  const text = async (path: string): Promise<string> => {
    const response = await router(new Request(`${BASE}${path}`));
    expect(response.status, path).toBe(200);
    return response.text();
  };
  return { set: (realMs: number) => void (at = T0 + realMs), text, json: async <T>(path: string): Promise<T> => JSON.parse(await text(path)) as T };
}

const FLEET: readonly CrewSpec[] = [STOREFRONT, POCKET, LEDGER_API];

describe("the demo fleet at scale", () => {
  it("lists all ten projects, each new one with its roster's agents", async () => {
    const { json } = demo();
    const projects = await json<{ projects: { id: string }[] }>("/api/projects");
    expect(projects.projects.map((project) => project.id)).toEqual(["storefront", "acme-shop", "pocket", "ledger-api", "tiny-cli", "legacy-portal", "kitchen-sink", "night-batch", "status-page", "new-docs"]);
    const health = await json<{ projects: { project: string; agents: { loop: string }[] }[] }>("/api/projects/health");
    const agents = (id: string) => health.projects.find((entry) => entry.project === id)?.agents.length;
    expect(agents("storefront")).toBe(9);
    expect(agents("pocket")).toBe(3);
    expect(agents("ledger-api")).toBe(5);
  });

  it("carries each project's tracker and a backlog near its size", async () => {
    const { set, json } = demo();
    const expected = {
      storefront: { kind: "github", prefix: "#" },
      pocket: { kind: "linear", prefix: "POC-", link: "https://linear.app/example-org/issue/POC-{n}" },
      "ledger-api": { kind: "jira", prefix: "LED-", link: "https://example-org.atlassian.net/browse/LED-{n}" },
    } as const;
    for (const realMs of [0, HOUR, 12 * HOUR]) {
      set(realMs);
      for (const spec of FLEET) {
        const dashboard = await json<Dashboard>(`/api/p/${spec.id}/dashboard`);
        expect(dashboard.tracker).toMatchObject(expected[spec.id as keyof typeof expected]);
        const view = dashboard.frontier!.view!;
        const ready = view.ready.reduce((sum, group) => sum + group.tickets.length, 0);
        const open = ready + view.untriaged.length;
        expect(open, `${spec.id} open at ${realMs}`).toBeGreaterThanOrEqual(spec.openBacklogCap - spec.coders.length - 2);
        expect(open, `${spec.id} open at ${realMs}`).toBeLessThanOrEqual(spec.openBacklogCap + 6);
        expect(ready, `${spec.id} ready at ${realMs}`).toBeGreaterThanOrEqual(spec.openBacklogCap / 2);
        // Without a triager nothing waits on triage.
        if (spec.triager === null) expect(view.untriaged).toEqual([]);
      }
    }
  });

  it("runs storefront's coders in parallel, never two on one ticket", async () => {
    const { set, json } = demo();
    let mostBusy = 0;
    // Every six simulated hours over the whole 240: modest, as each read replays the world from its start.
    for (let realMs = 0; realMs <= AGE_CAP; realMs += (12 * HOUR) / DEMO_SPEED) {
      set(realMs);
      const dashboard = await json<Dashboard>("/api/p/storefront/dashboard");
      // The coders' tickets: the medic and the verifier rightly work on a coder's ticket beside it.
      const held = dashboard.loops.filter((loop) => loop.role === "coder" && loop.issue !== null).map((loop) => loop.issue!);
      const leases = dashboard.loops.flatMap((loop) => loop.claims.filter((claim) => claim.leased).map((claim) => claim.issue));
      const inFlight = dashboard.frontier!.view!.inFlight.map((entry) => entry.number);
      for (const list of [held, leases, inFlight]) expect(new Set(list).size, `at ${realMs}: ${list.join(" ")}`).toBe(list.length);
      expect([...inFlight].sort()).toEqual([...leases].sort());
      mostBusy = Math.max(mostBusy, inFlight.length);
    }
    expect(mostBusy, "coders holding a ticket at once").toBeGreaterThanOrEqual(3);
  });

  it("answers CI health for every project, drawing the panel only where a ci-doctor runs", async () => {
    const { set, json } = demo();
    set(2 * HOUR);
    for (const id of ["tiny-cli", "acme-shop", "storefront", "pocket", "ledger-api"]) {
      const dashboard = await json<Dashboard>(`/api/p/${id}/dashboard`);
      expect(dashboard.ciHealth?.problem, id).toBeNull();
      expect(dashboard.ciHealth?.view, id).not.toBeNull();
      if (id === "acme-shop" || id === "storefront") {
        expect(ciHealthPanel(dashboard), id).not.toBeNull();
      } else {
        expect(dashboard.ciHealth?.view, id).toEqual(foldCiHealth(null, CI_RETRY_PER_DAY_DEFAULT, T0 + 2 * HOUR));
        expect(ciHealthPanel(dashboard), id).toBeNull();
      }
    }
  });

  it("keeps a poll of the busy project small at the age cap", async () => {
    const { set, text, json } = demo();
    set(AGE_CAP);
    const raw = await text("/api/p/storefront/dashboard");
    // A bound with margin over the ~0.8 MB the capped lists leave.
    expect(raw.length).toBeLessThan(1_500_000);
    const watches = (JSON.parse(raw) as Dashboard).following!.view!.watches;
    expect(watches.filter((watch) => watch.state === "finished").length).toBeLessThanOrEqual(FINISHED_WATCHES_KEPT);
    expect(watches.some((watch) => watch.state === "in-progress")).toBe(true);
    const sentinel = await json<SentinelPanelView>("/api/p/ledger-api/sentinel");
    expect(sentinel.issues!.issues.length).toBeLessThanOrEqual(SENTINEL_ROWS_KEPT);
    expect(sentinel.issues!.today.filed).toBeGreaterThan(0);
    // The raw ci-doctor store keeps only each flake's newest runs.
    const facts = factsOf(advance(createWorld(DEMO_SEED), AGE_CAP * DEMO_SPEED), T0 + AGE_CAP).find((entry) => entry.project.id === "storefront")!;
    const cases = Object.values((facts.ciStore as { cases: Record<string, { kind: string; evidence: unknown[] }> }).cases);
    expect(cases.some((kase) => kase.kind === "flake")).toBe(true);
    for (const kase of cases) expect(kase.evidence.length).toBeLessThanOrEqual(FLAKE_EVIDENCE_KEPT);
    // Each coder's feed and the frontier's merged PRs keep only their newest entries.
    for (const name of STOREFRONT.coders) {
      expect(facts.notifications[name]!.trim().split("\n").length, name).toBe(NOTIFICATIONS_KEPT);
    }
    const merged = facts.snapshot.frontier!.prs!.filter((pull) => pull.state === "merged");
    expect(merged.length).toBe(MERGED_PRS_KEPT);
  });

  it("answers the Reviewer panel for the kitchen sink, and not rostered where no reviewer runs", async () => {
    const { json } = demo();
    const reviewer = await json<ReviewerPanelView>("/api/p/kitchen-sink/reviewer");
    expect(reviewer).toMatchObject({ rostered: true, problem: null });
    expect(reviewer.rules!.mode).toBe("comment");
    expect(reviewer.pulls!.pulls.length).toBeGreaterThan(0);
    expect(reviewer.pulls!.today.reviews).toBeLessThan(reviewer.rules!.maxPerDay);
    expect(await json<ReviewerPanelView>("/api/p/storefront/reviewer")).toEqual({ rostered: false, rules: null, pulls: null, problem: null });
  });

  it("keeps main red while a regression is open, however many coders merge into it", () => {
    type Store = {
      main: { state: string };
      cases: Record<string, { kind: string; state: string; fixedAt?: { build: number } }>;
      builds: { number: number; branch: string; state: string }[];
    };
    const occurrence = (id: string): number => Number(id.slice(id.lastIndexOf(":") + 1));
    const blockers = (notifications: Record<string, string>): { oldest: number; lines: Map<string, string> } => {
      const lines = notifications[STOREFRONT.coders[0]!]!.trim().split("\n").map((line) => JSON.parse(line) as { id: string; kind: string; iteration: number; body: string });
      return {
        oldest: occurrence(lines[0]!.id),
        lines: new Map(lines.filter((line) => line.kind === "shared-blocker").map((line) => [line.id, `${line.iteration} ${line.body}`])),
      };
    };
    let sawFixing = false;
    let sawFixed = false;
    let previous = new Map<string, string>();
    for (let elapsed = 30 * MINUTE; elapsed <= 24 * HOUR; elapsed += 13 * MINUTE) {
      const facts = crewFacts(STOREFRONT, DEMO_SEED, elapsed, T0);
      const store = facts.ciStore as Store;
      for (const [key, kase] of Object.entries(store.cases)) {
        if (kase.kind !== "regression") continue;
        if (kase.state === "fixing") {
          sawFixing = true;
          expect(store.main.state, `${key} at ${elapsed}`).toBe("red");
        } else if (kase.fixedAt !== undefined) {
          sawFixed = true;
          // The fix names its own build: a passing build on main, not whichever build started next.
          const build = store.builds.find((entry) => entry.number === kase.fixedAt!.build);
          if (build !== undefined) expect(build, `${key} at ${elapsed}`).toMatchObject({ branch: STOREFRONT.baseBranch, state: "passed" });
        }
      }
      // A blocker alert already raised reads the same at every later look, while the feed's cap still keeps it.
      const current = blockers(facts.notifications);
      for (const [id, text] of previous) if (occurrence(id) >= current.oldest) expect(current.lines.get(id), id).toBe(text);
      previous = current.lines;
    }
    expect(sawFixing).toBe(true);
    expect(sawFixed).toBe(true);
  });

  // Apart from the test above for its budget: together they replayed the crew 470 times, up to 5 s on a slow runner.
  it("keeps main red minute by minute over the first hours, where two merges a few seconds apart can straddle a red", () => {
    type Store = { main: { state: string }; cases: Record<string, { kind: string; state: string }> };
    for (let elapsed = MINUTE; elapsed <= 6 * HOUR; elapsed += MINUTE) {
      const store = crewFacts(STOREFRONT, DEMO_SEED, elapsed, T0).ciStore as Store;
      const fixing = Object.values(store.cases).some((kase) => kase.kind === "regression" && kase.state === "fixing");
      expect(store.main.state, `at ${elapsed / MINUTE}m`).toBe(fixing ? "red" : "green");
    }
  });

  it("runs each project on draws of its own, not in step with the others", () => {
    // The first merge's time: the same instant in every project would mean the first coders move in step.
    const first = (spec: CrewSpec) =>
      crewFacts(spec, DEMO_SEED, 6 * HOUR, T0)
        .snapshot.frontier!.prs!.filter((pull) => pull.state === "merged")
        .map((pull) => pull.mergedAt!)
        .sort()[0];
    const firsts = [STOREFRONT, POCKET, LEDGER_API].map(first);
    expect(firsts.every((at) => at !== undefined)).toBe(true);
    expect(new Set(firsts).size).toBe(firsts.length);
  });

  it("keeps a capped notification's id as the feed runs on", () => {
    const feedAt = (realMs: number): Map<string, string> => {
      const facts = factsOf(advance(createWorld(DEMO_SEED), realMs * DEMO_SPEED), T0 + realMs).find((entry) => entry.project.id === "storefront")!;
      const lines = facts.notifications[STOREFRONT.coders[0]!]!.trim().split("\n").map((line) => JSON.parse(line) as { id: string; subject: string; kind: string });
      return new Map(lines.map((line) => [line.id, `${line.kind} ${line.subject}`]));
    };
    const earlier = feedAt(AGE_CAP - 2 * HOUR);
    const later = feedAt(AGE_CAP);
    const shared = [...later.keys()].filter((id) => earlier.has(id));
    // Both feeds are full, the later one moved on, and every line both kept reads the same.
    expect(shared.length).toBeGreaterThan(0);
    expect(shared.length).toBeLessThan(NOTIFICATIONS_KEPT);
    for (const id of shared) expect(later.get(id), id).toBe(earlier.get(id));
  });
});
