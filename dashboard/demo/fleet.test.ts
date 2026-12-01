/**
 * The demo's fleet at scale (#102), read through the router as the browser
 * reads it: the rail lists five projects with their rosters and trackers, the
 * busy `storefront` runs several coders at once without two ever holding one
 * ticket, every project answers CI health, and a poll at the age cap stays
 * small. The clock is injected and moved by hand, never slept on.
 */
import { describe, expect, it } from "vitest";
import { foldCiHealth } from "../ci-health-fold";
import { CI_RETRY_PER_DAY_DEFAULT, type Dashboard, type SentinelPanelView } from "../contracts";
import { ciHealthPanel } from "../ui/ci-health-model";
import { FINISHED_WATCHES_KEPT, FLAKE_EVIDENCE_KEPT, SENTINEL_ROWS_KEPT, type CrewSpec } from "./crew";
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
  it("lists all five projects, each new one with its roster's agents", async () => {
    const { json } = demo();
    const projects = await json<{ projects: { id: string }[] }>("/api/projects");
    expect(projects.projects.map((project) => project.id)).toEqual(["tiny-cli", "acme-shop", "storefront", "pocket", "ledger-api"]);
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
    for (let realMs = 0; realMs <= AGE_CAP; realMs += (6 * HOUR) / DEMO_SPEED) {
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
  });
});
