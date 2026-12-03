/**
 * The demo router driven as the browser drives it: a `Request` in, a
 * `Response` out, with the clock injected and advanced by hand (never slept
 * on) and an in-memory store standing in for the visitor's storage.
 */
import { describe, expect, it } from "vitest";
import { foldCiHealth } from "../ci-health-fold";
import { CI_RETRY_PER_DAY_DEFAULT, type Dashboard, type FrontierRead, type NotificationsView, type SentinelPanelView } from "../contracts";
import { ciHealthPanel } from "../ui/ci-health-model";
import { DEMO_REFUSED } from "./refusals";
import { createDemoRouter, DEMO_MAX_AGE_MS, DEMO_RESET_PATH, type DemoStore } from "./router";
import { advance, createWorld, DEMO_SEED, DEMO_SPEED, factsOf } from "./world";

const BASE = "http://demo.local";
/** A fixed real instant the demo's clock starts from. */
const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
/** How often a scan reads: every five real seconds, under a simulated minute at the default speed. */
const STEP = 5 * SECOND;

/** The visitor's storage, in memory. */
function memoryStore(initial: string | null = null): DemoStore & { value: string | null } {
  const store = {
    value: initial,
    load: () => store.value,
    save: (value: string) => {
      store.value = value;
    },
    clear: () => {
      store.value = null;
    },
  };
  return store;
}

/** A clock the test moves. */
function clock(start = T0): { now: () => number; set: (ms: number) => void } {
  let at = start;
  return { now: () => at, set: (ms) => (at = ms) };
}

const read = async (router: (request: Request) => Promise<Response>, path: string, init?: RequestInit) => {
  const response = await router(new Request(`${BASE}${path}`, init));
  return { status: response.status, type: response.headers.get("content-type"), body: await response.text() };
};

const panel = async (router: (request: Request) => Promise<Response>) =>
  JSON.parse((await read(router, "/api/p/tiny-cli/loops/ralph")).body) as {
    issue: number | null;
    phase: string | null;
    presence: { issues: { issue: number; state: string; pr: number | null }[] } | null;
  };

/** A path's JSON body. */
const body = async <T>(router: (request: Request) => Promise<Response>, path: string): Promise<T> => JSON.parse((await read(router, path)).body) as T;

/**
 * Reads at every `step` (default `STEP`) of real time from T0 up to `untilMs` past it, the
 * clock moved by hand, and hands each instant to `visit`; stops early once
 * `visit` says it has seen enough. Bounded by `untilMs`, never by a wait.
 */
async function scan(
  time: { set: (ms: number) => void },
  untilMs: number,
  visit: (ms: number) => Promise<boolean | void>,
  step: number = STEP,
): Promise<void> {
  for (let ms = 0; ms <= untilMs; ms += step) {
    time.set(T0 + ms);
    if ((await visit(ms)) === true) return;
  }
}

/** Every issue number the frontier read shows: ready, in flight, untriaged, or behind a PR. */
const frontierNumbers = (frontier: FrontierRead): number[] => [
  ...(frontier.view?.ready ?? []).flatMap((group) => group.tickets.map((ticket) => ticket.number)),
  ...(frontier.view?.inFlight ?? []).map((ticket) => ticket.number),
  ...(frontier.view?.untriaged ?? []).map((ticket) => ticket.number),
  ...(frontier.prs ?? []).map((pull) => pull.issue),
];

type Frontier = FrontierRead & { prs: { issue: number; pr: number; state: string }[] };
type LoopPanel = { issue: number | null; journal: { issue: number | null }[] };

describe("the demo router", () => {
  it("lists the demo projects", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const answer = await read(router, "/api/projects");
    expect(answer.status).toBe(200);
    expect(answer.type).toContain("application/json");
    expect(JSON.parse(answer.body).projects.map((project: { id: string }) => project.id)).toEqual(["storefront", "acme-shop", "pocket", "ledger-api", "tiny-cli", "legacy-portal", "kitchen-sink", "night-batch", "status-page", "new-docs"]);
  });

  it("answers the scoped and the unscoped project paths alike", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    // An unscoped path answers for the first project on the rail.
    const scoped = await read(router, "/api/p/storefront/loops");
    expect(scoped.status).toBe(200);
    expect((await read(router, "/api/loops")).body).toBe(scoped.body);
  });

  it("answers setup, sleep and agents from the world's facts, not from literals of its own", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const [facts] = factsOf(createWorld(DEMO_SEED), T0, "tiny-cli");
    expect(JSON.parse((await read(router, "/api/p/tiny-cli/setup")).body)).toEqual(facts!.setup);
    expect(JSON.parse((await read(router, "/api/p/tiny-cli/sleep")).body)).toEqual(facts!.sleep);
    const agents = JSON.parse((await read(router, "/api/p/tiny-cli/agents")).body);
    expect(agents).toMatchObject({ project: facts!.project.id, baseBranch: facts!.setup.baseBranch, pending: [], problem: null });
    expect(agents.roster).toEqual(facts!.snapshot.roster.map(({ name, role }) => ({ name, role })));
  });

  it("ships a ticket end to end and claims the next", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const phases = new Set<string>();
    const claimed: number[] = [];
    let opened: { issue: number; pr: number } | null = null;
    let merged: number | null = null;
    // Six real minutes at the default speed, read every five real seconds.
    for (let ms = 0; ms <= 6 * 60 * SECOND; ms += 5 * SECOND) {
      time.set(T0 + ms);
      const view = await panel(router);
      if (view.issue !== null && !claimed.includes(view.issue)) claimed.push(view.issue);
      if (view.phase !== null) phases.add(view.phase);
      for (const entry of view.presence?.issues ?? []) {
        if (entry.state === "pr" && entry.pr !== null && opened === null) opened = { issue: entry.issue, pr: entry.pr };
        if (entry.state === "merged" && merged === null) merged = entry.issue;
      }
    }
    expect(claimed.length, "the coder claimed a ticket, then a different one").toBeGreaterThanOrEqual(2);
    expect(new Set(claimed).size).toBe(claimed.length);
    expect([...phases]).toEqual(expect.arrayContaining(["implement", "verify", "review", "finish"]));
    expect(opened, "a PR opened").not.toBeNull();
    expect(merged, "the first ticket merged").toBe(claimed[0]);
    expect(opened!.issue).toBe(claimed[0]);
  });

  it("resets to a fresh world on POST, and only on POST", async () => {
    const time = clock();
    const store = memoryStore();
    const router = createDemoRouter({ now: time.now, store });
    time.set(T0 + 4 * 60 * SECOND);
    const before = await read(router, "/api/p/tiny-cli/dashboard");

    const asGet = await read(router, DEMO_RESET_PATH);
    expect([404, 405]).toContain(asGet.status);
    expect((await read(router, "/api/p/tiny-cli/dashboard")).body, "a GET reset nothing").toBe(before.body);

    const reset = await read(router, DEMO_RESET_PATH, { method: "POST" });
    expect(reset.status).toBe(200);
    expect(JSON.parse(reset.body)).toEqual({ ok: true });

    // A router created at the reset's instant, then both read a minute on.
    const fresh = createDemoRouter({ now: time.now, store: memoryStore() });
    time.set(T0 + 5 * 60 * SECOND);
    for (const path of ["/api/p/tiny-cli/dashboard", "/api/p/tiny-cli/loops", "/api/p/tiny-cli/controls", "/api/projects/health"]) {
      expect((await read(router, path)).body, path).toBe((await read(fresh, path)).body);
    }
    time.set(T0 + 4 * 60 * SECOND);
    expect((await read(router, "/api/p/tiny-cli/dashboard")).body, "the reset world is younger").not.toBe(before.body);
  });

  it("restores the visitor's world from the store", async () => {
    const time = clock();
    const store = memoryStore();
    const first = createDemoRouter({ now: time.now, store });
    time.set(T0 + 3 * 60 * SECOND);
    const second = createDemoRouter({ now: time.now, store });
    expect((await read(second, "/api/p/tiny-cli/dashboard")).body).toBe((await read(first, "/api/p/tiny-cli/dashboard")).body);
    // A router started now, over an empty store, is a different (younger) world.
    const younger = createDemoRouter({ now: time.now, store: memoryStore() });
    expect((await read(younger, "/api/p/tiny-cli/dashboard")).body).not.toBe((await read(first, "/api/p/tiny-cli/dashboard")).body);
  });

  it("starts fresh, without throwing, over a garbage or a throwing store", async () => {
    const time = clock();
    const reference = createDemoRouter({ now: time.now, store: memoryStore() });
    const expected = (await read(reference, "/api/p/tiny-cli/dashboard")).body;

    for (const garbage of ["not json", "{}", '{"seed":"1","origin":0}', "null", "[1,2]"]) {
      const store = memoryStore(garbage);
      const router = createDemoRouter({ now: time.now, store });
      expect((await read(router, "/api/p/tiny-cli/dashboard")).body, garbage).toBe(expected);
      expect(JSON.parse(store.value!), "the fresh origin was saved").toEqual({ seed: 1, origin: T0, commands: [], edits: [] });
    }

    const broken: DemoStore = {
      load: () => {
        throw new Error("storage blocked");
      },
      save: () => {
        throw new Error("storage full");
      },
      clear: () => {
        throw new Error("storage blocked");
      },
    };
    const router = createDemoRouter({ now: time.now, store: broken });
    expect((await read(router, "/api/p/tiny-cli/dashboard")).body).toBe(expected);
    expect((await read(router, DEMO_RESET_PATH, { method: "POST" })).status).toBe(200);
  });

  it("gives byte-identical bodies for the same seed and clock", async () => {
    const time = clock(T0 + 2 * 60 * SECOND);
    const one = createDemoRouter({ now: time.now, seed: 7, store: memoryStore(JSON.stringify({ seed: 7, origin: T0 })) });
    const two = createDemoRouter({ now: time.now, seed: 7, store: memoryStore(JSON.stringify({ seed: 7, origin: T0 })) });
    for (const path of [
      "/api/p/tiny-cli/dashboard",
      "/api/p/tiny-cli/loops/ralph/control",
      "/api/projects/health?selected=tiny-cli",
      "/api/p/acme-shop/dashboard",
      "/api/p/acme-shop/notifications",
      "/api/p/acme-shop/sentinel",
      "/api/p/acme-shop/frontier",
    ]) {
      expect((await read(one, path)).body, path).toBe((await read(two, path)).body);
    }
  });

  it("refuses what the demo does not do, and 404s what does not exist", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const refused = await read(router, "/api/p/tiny-cli/sleep", { method: "POST" });
    expect(refused.status).toBe(501);
    expect(JSON.parse(refused.body)).toEqual({ error: "NotInDemo", message: DEMO_REFUSED["POST /api/sleep"] });

    const unknown = await read(router, "/api/p/acme-other/loops");
    expect(unknown.status).toBe(404);
    expect(JSON.parse(unknown.body).error).toBe("UnknownProject");

    const nowhere = await read(router, "/api/p/tiny-cli/no-such-route");
    expect(nowhere.status).toBe(404);
    expect(JSON.parse(nowhere.body)).toEqual({ error: "not found" });

    const noLoop = await read(router, "/api/p/tiny-cli/loops/nobody");
    expect(noLoop.status).toBe(404);

    const wrongMethod = await read(router, "/api/p/tiny-cli/loops", { method: "POST" });
    expect(wrongMethod.status).toBe(405);
  });

  it("leaves the selected project out of the switcher's health", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const all = JSON.parse((await read(router, "/api/projects/health")).body);
    expect(all.projects.map((project: { project: string }) => project.project)).toEqual(["storefront", "acme-shop", "pocket", "ledger-api", "tiny-cli", "legacy-portal", "kitchen-sink", "night-batch", "status-page", "new-docs"]);
    const selected = JSON.parse((await read(router, "/api/projects/health?selected=tiny-cli")).body);
    expect(selected.selected).toBe("tiny-cli");
    expect(selected.projects.map((project: { project: string }) => project.project)).toEqual(["storefront", "acme-shop", "pocket", "ledger-api", "legacy-portal", "kitchen-sink", "night-batch", "status-page", "new-docs"]);
  });

  it("starts fresh over a stored world from the future or past the age cap", async () => {
    const time = clock(T0 + 10 * 60 * SECOND);
    const fresh = await panel(createDemoRouter({ now: time.now, store: memoryStore() }));
    for (const origin of [time.now() + 60 * SECOND, time.now() - DEMO_MAX_AGE_MS - SECOND, 0]) {
      const store = memoryStore(JSON.stringify({ seed: 1, origin }));
      const router = createDemoRouter({ now: time.now, store });
      expect(await panel(router)).toEqual(fresh);
      expect(JSON.parse(store.value!).origin).toBe(time.now());
    }
  });

  it("starts afresh when a tab stays open past the age cap", async () => {
    const time = clock();
    const store = memoryStore();
    const router = createDemoRouter({ now: time.now, store });
    time.set(T0 + DEMO_MAX_AGE_MS + SECOND);
    await read(router, "/api/p/tiny-cli/loops");
    expect(JSON.parse(store.value!).origin).toBe(T0 + DEMO_MAX_AGE_MS + SECOND);
  });

  it("answers a malformed escape with a 404, not a rejected request", async () => {
    const router = createDemoRouter({ now: clock().now, store: memoryStore() });
    expect((await read(router, "/api/p/tiny-cli/loops/%E0%A4/control")).status).toBe(404);
    expect((await read(router, "/api/p/%E0%A4/loops")).status).toBe(404);
  });

  it("turns a red PR green after the pr-medic acts", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    let red: { issue: number; pr: number } | null = null;
    let medicHeld = false;
    let green = false;
    // An hour of real time is ten simulated hours: far past the first ticket, which always goes red.
    await scan(time, 60 * MINUTE, async () => {
      const frontier = await body<Frontier>(router, "/api/p/acme-shop/frontier");
      const medi = await body<LoopPanel>(router, "/api/p/acme-shop/loops/medi");
      if (red === null) {
        const failing = frontier.prs.find((pull) => pull.state === "failing");
        if (failing !== undefined) red = { issue: failing.issue, pr: failing.pr };
      }
      if (red === null) return;
      if (medi.issue === red.issue) medicHeld = true;
      const now = frontier.prs.find((pull) => pull.pr === red!.pr);
      if (medicHeld && now !== undefined && (now.state === "green" || now.state === "merged")) green = true;
      return green;
    });
    expect(red, "a PR went red").not.toBeNull();
    expect(medicHeld, "the pr-medic held the red PR's issue").toBe(true);
    expect(green, "the red PR went green after the medic").toBe(true);
  });

  it("makes an untriaged issue ready after the triager acts", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const first = await body<Frontier>(router, "/api/p/acme-shop/frontier");
    const untriaged = (first.view?.untriaged ?? []).map((ticket) => ticket.number);
    expect(untriaged.length, "the backlog starts with untriaged issues").toBeGreaterThan(0);
    const target = untriaged[0]!;
    let moved = false;
    let journaled = false;
    await scan(time, 30 * MINUTE, async () => {
      const frontier = await body<Frontier>(router, "/api/p/acme-shop/frontier");
      const ready = (frontier.view?.ready ?? []).some((group) => group.tickets.some((ticket) => ticket.number === target));
      const inFlight = (frontier.view?.inFlight ?? []).some((ticket) => ticket.number === target);
      const pulled = frontier.prs.some((pull) => pull.issue === target);
      if (ready || inFlight || pulled) moved = true;
      const tria = await body<LoopPanel>(router, "/api/p/acme-shop/loops/tria");
      if (tria.journal.some((entry) => entry.issue === target)) journaled = true;
      return moved && journaled;
    });
    expect(moved, `#${target} left the untriaged pile for ready, in flight or a PR`).toBe(true);
    expect(journaled, `tria journaled a unit for #${target}`).toBe(true);
  });

  it("files new issues as simulated time passes", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const initial = Math.max(...frontierNumbers(await body<Frontier>(router, "/api/p/acme-shop/frontier")));
    let highest = initial;
    await scan(time, 30 * MINUTE, async () => {
      highest = Math.max(highest, ...frontierNumbers(await body<Frontier>(router, "/api/p/acme-shop/frontier")));
      return highest > initial;
    });
    expect(highest).toBeGreaterThan(initial);
  });

  it("files a sentinel ticket for a production error, and only where a sentinel runs", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    let ticket: number | null = null;
    let shown = false;
    await scan(time, 30 * MINUTE, async () => {
      const panel = await body<SentinelPanelView>(router, "/api/p/acme-shop/sentinel");
      expect(panel).toMatchObject({ rostered: true, problem: null });
      ticket ??= panel.issues?.issues.find((row) => row.state === "filed")?.ticketNumber ?? null;
      if (ticket === null) return;
      const frontier = await body<Frontier>(router, "/api/p/acme-shop/frontier");
      const titled = [
        ...(frontier.view?.ready ?? []).flatMap((group) => group.tickets),
        ...(frontier.view?.inFlight ?? []),
        ...(frontier.view?.untriaged ?? []),
      ].find((entry) => entry.number === ticket);
      shown = titled !== undefined && titled.title.startsWith("Production error: ");
      return shown;
    });
    expect(ticket, "the sentinel filed a ticket").not.toBeNull();
    expect(shown, `#${ticket} shows in the frontier as a production error`).toBe(true);
    expect(await body<SentinelPanelView>(router, "/api/p/tiny-cli/sentinel")).toEqual({ rostered: false, rules: null, issues: null, problem: null });
  });

  it("has the verifier follow a merged PR to its last check-in", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    let watched: number | null = null;
    let finished = false;
    // The last check-in is twelve simulated hours after the deploy: 72 real minutes and change.
    await scan(time, 90 * MINUTE, async () => {
      const dashboard = await body<Dashboard>(router, "/api/p/acme-shop/dashboard");
      const frontier = await body<Frontier>(router, "/api/p/acme-shop/frontier");
      const watches = dashboard.following?.view?.watches ?? [];
      if (watched === null) {
        const merged = frontier.prs.find((pull) => pull.state === "merged");
        // The watch opens once the merge has deployed, a few simulated minutes after it lands.
        if (merged === undefined || !watches.some((watch) => watch.pr === merged.pr)) return;
        watched = merged.pr;
      }
      finished = watches.find((watch) => watch.pr === watched)?.state === "finished";
      return finished;
    },
    // Every half real minute: a check-in is hours apart, and finer steps only cost a loaded host time.
    30 * SECOND);
    expect(watched, "a PR merged").not.toBeNull();
    expect(finished, `the watch on PR #${watched} finished`).toBe(true);
  });

  it("renders CI health from the raw store through the live fold", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const mains: string[] = [];
    let flaked = false;
    await scan(time, 30 * MINUTE, async (ms) => {
      const dashboard = await body<Dashboard>(router, "/api/p/acme-shop/dashboard");
      const nowMs = T0 + ms;
      const facts = factsOf(advance(createWorld(DEMO_SEED), ms * DEMO_SPEED), nowMs).find((entry) => entry.project.id === "acme-shop")!;
      expect(dashboard.ciHealth?.view).toEqual(foldCiHealth(facts.ciStore, CI_RETRY_PER_DAY_DEFAULT, nowMs, facts.ciWaits));
      expect(dashboard.ciHealth?.problem).toBeNull();
      expect(ciHealthPanel(dashboard)).not.toBeNull();
      if (dashboard.ciHealth?.view?.cases.some((kase) => kase.kind === "flake")) flaked = true;
      const main = dashboard.ciHealth?.view?.main?.state;
      if (main !== undefined && main !== mains.at(-1)) mains.push(main);
      return flaked && /red green/.test(mains.join(" "));
    },
    // Every half real minute (five simulated): a red main lasts about ten.
    30 * SECOND);
    expect(flaked, "a flake case shows").toBe(true);
    expect(mains.join(" "), "main went red, then green again").toMatch(/red green/);
    // tiny-cli has no doctor and no store: live still reads it, and a missing store folds to the empty view.
    const tiny = await body<Dashboard>(router, "/api/p/tiny-cli/dashboard");
    expect(tiny.ciHealth?.view).toEqual(foldCiHealth(null, CI_RETRY_PER_DAY_DEFAULT, time.now()));
    expect(ciHealthPanel(tiny), "no doctor rostered, so no panel").toBeNull();
  });

  it("raises notifications as events happen", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const first = await body<NotificationsView>(router, "/api/p/acme-shop/notifications");
    let grew = false;
    const kinds = new Set<string>();
    await scan(time, 30 * MINUTE, async () => {
      const feed = await body<NotificationsView>(router, "/api/p/acme-shop/notifications");
      if (feed.unread > first.unread && feed.recent.length > first.recent.length) grew = true;
      for (const entry of feed.recent) kinds.add(entry.kind);
      const ralph = await body<{ notifications: { loop: string }[] }>(router, "/api/p/acme-shop/loops/ralph/notifications");
      expect(new Set(ralph.notifications.map((entry) => entry.loop))).toEqual(new Set(ralph.notifications.length === 0 ? [] : ["ralph"]));
      return grew && ["pr-opened", "gate-failure", "pr-merged", "shared-blocker"].every((kind) => kinds.has(kind));
    });
    expect(grew, "unread and recent grew").toBe(true);
    expect([...kinds]).toEqual(expect.arrayContaining(["pr-opened", "gate-failure", "pr-merged", "shared-blocker"]));
  });
});

describe("the demo router's onboarding reads (#104)", () => {
  it("lists new-docs and marks it not set up in the switcher's health", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    time.set(T0 + MINUTE);
    const projects = await body<{ projects: { id: string }[] }>(router, "/api/projects");
    expect(projects.projects.map((project) => project.id).at(-1)).toBe("new-docs");
    const health = await body<{ projects: { project: string; health: string; problemKind?: string }[] }>(router, "/api/projects/health");
    expect(health.projects.find((project) => project.project === "new-docs")).toMatchObject({ health: "unknown", problemKind: "not-set-up" });
    const setup = await read(router, "/api/p/new-docs/setup");
    expect(setup.status).toBe(200);
    expect(JSON.parse(setup.body)).toMatchObject({ project: "new-docs", status: "needs-setup" });
    for (const path of ["/api/p/new-docs/dashboard", "/api/p/new-docs/agents", "/api/p/new-docs/notifications"]) {
      expect((await read(router, path)).status, path).toBeLessThan(300);
    }
  });

  it("loads a store saved without edits, and runs the edits a store holds", async () => {
    const time = clock();
    const old = memoryStore(JSON.stringify({ seed: DEMO_SEED, origin: T0, commands: [] }));
    expect((await read(createDemoRouter({ now: time.now, store: old }), "/api/projects")).status).toBe(200);
    expect(JSON.parse(old.value!).seed).toBe(DEMO_SEED);

    const edits = [
      { kind: "add-project", at: 0, project: "acme-blog", path: "/home/demo/acme-blog", repo: null },
      { kind: "setup", at: 0, project: "new-docs" },
      { kind: "setup", at: "soon", project: "acme-blog" },
    ];
    const stored = memoryStore(JSON.stringify({ seed: DEMO_SEED, origin: T0, commands: [], edits }));
    const router = createDemoRouter({ now: time.now, store: stored });
    time.set(T0 + MINUTE);
    const projects = await body<{ projects: { id: string }[] }>(router, "/api/projects");
    expect(projects.projects.map((project) => project.id).slice(-2)).toEqual(["new-docs", "acme-blog"]);
    expect(JSON.parse((await read(router, "/api/p/new-docs/setup")).body).status).toBe("ready");
    expect(JSON.parse((await read(router, "/api/p/acme-blog/setup")).body).status).toBe("needs-setup");
  });
});
