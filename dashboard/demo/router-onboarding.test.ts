/**
 * The demo's roster and onboarding writes (#104) driven as the operator page
 * drives them: Add agent and Delete agent on a crew project, Add project, and
 * the setup form walked through to a project whose loops run, every answer
 * read back through the GET views the page polls. The clock is injected and
 * moved by hand — never slept on — and the visitor's storage is an in-memory
 * store, so a second router over it is a reload.
 */
import { describe, expect, it } from "vitest";
import type {
  AddAgentResult,
  AddProjectResult,
  AgentPreflightView,
  AgentsView,
  DeleteAgentResult,
  FrontierRead,
  OnboardingRefusal,
  ProjectSetupView,
  ProjectSourcesView,
  ProjectsHealthView,
  ProjectsView,
  SetupDefaultsView,
  SetupSubmitResult,
  SetupValidation,
  StartResult,
  TrackerConnectReport,
} from "../contracts";
import { createDemoRouter, type DemoStore } from "./router";
import { DEMO_MAX_ADDED_PROJECTS } from "./world";

const BASE = "http://demo.local";
/** A fixed real instant the demo's clock starts from. */
const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
/** Real ms per simulated hour at the default speed (ten simulated ms per real ms). */
const SIM_HOUR = 6 * MINUTE;

type Router = (request: Request) => Promise<Response>;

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
function clock(start = T0): { now: () => number; set: (ms: number) => void; step: (ms: number) => void } {
  let at = start;
  return { now: () => at, set: (ms) => (at = ms), step: (ms) => (at += ms) };
}

const get = async <T>(router: Router, path: string): Promise<T> => {
  const response = await router(new Request(`${BASE}${path}`));
  expect(response.status, `${path}: ${await response.clone().text()}`).toBe(200);
  return (await response.json()) as T;
};

/** POST a JSON body as the page does; the status and the parsed answer. */
const post = async <T>(router: Router, path: string, body: unknown): Promise<{ status: number; body: T }> => {
  const response = await router(
    new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  );
  return { status: response.status, body: (await response.json()) as T };
};

/** A POST the test expects to be answered with `status` (200 by default). */
const send = async <T>(router: Router, path: string, body: unknown, status = 200): Promise<T> => {
  const answer = await post<T>(router, path, body);
  expect(answer.status, JSON.stringify(answer.body)).toBe(status);
  return answer.body;
};

/**
 * Moves the clock by `step` real ms until `seen` holds, at most `untilMs` past
 * where it stood; fails plainly when it never does. Bounded by the clock, never by a wait.
 */
async function until(time: { step: (ms: number) => void }, untilMs: number, seen: () => Promise<boolean>, step = 5 * SECOND): Promise<void> {
  for (let moved = 0; moved <= untilMs; moved += step) {
    if (await seen()) return;
    time.step(step);
  }
  throw new Error(`not seen within ${untilMs} real ms`);
}

/** The ticket a loop holds now, as its panel reads it. */
const issueOf = async (router: Router, project: string, loop: string): Promise<number | null> =>
  (await get<{ issue: number | null }>(router, `/api/p/${project}/loops/${loop}`)).issue;

const rosterOf = async (router: Router, project: string): Promise<string[]> =>
  (await get<AgentsView>(router, `/api/p/${project}/agents`)).roster.map((entry) => entry.name);

const readyOf = async (router: Router, project: string): Promise<number[]> =>
  ((await get<FrontierRead>(router, `/api/p/${project}/frontier`)).view?.ready ?? []).flatMap((group) => group.tickets.map((ticket) => ticket.number));

const healthOf = async (router: Router, project: string) =>
  (await get<ProjectsHealthView>(router, "/api/projects/health")).projects.find((entry) => entry.project === project);

/** A router over a fresh store, a minute of real time (ten simulated) into the world. */
function fresh() {
  const time = clock();
  const store = memoryStore();
  const router = createDemoRouter({ now: time.now, store });
  time.step(MINUTE);
  return { time, store, router };
}

describe("the demo's roster edits", () => {
  it("adds a coder as pending, and once started it joins the roster and later claims a ticket", async () => {
    const { time, router } = fresh();
    const added = await send<AddAgentResult>(router, "/api/p/pocket/agents", { name: "zoe" });
    expect(added).toMatchObject({ name: "zoe", outcome: "added", status: "ready", labels: null });
    expect(added.pr?.state).toBe("merged");

    const view = await get<AgentsView>(router, "/api/p/pocket/agents");
    expect(view.roster.map((entry) => entry.name)).not.toContain("zoe");
    expect(view.pending).toHaveLength(1);
    const card = view.pending[0]!;
    expect(card).toMatchObject({ name: "zoe", status: "ready", role: "coder", worktree: added.worktree, pr: added.pr });
    expect(card.readiness.map((item) => item.key)).toEqual(["roster-pr", "worktree", "labels", "lineup", "node-modules"]);
    expect(card.readiness.every((item) => item.state === "pass" && item.reason !== "")).toBe(true);
    time.step(SIM_HOUR);
    // Pending, it runs nowhere: no loop of the project's is zoe, so nothing is claimed by it.
    expect((await get<{ loops: { loop: string }[] }>(router, "/api/p/pocket/dashboard")).loops.map((loop) => loop.loop)).not.toContain("zoe");

    const preflight = await get<AgentPreflightView>(router, "/api/p/pocket/agents/preflight?name=zoe");
    expect(preflight).toMatchObject({ name: "zoe", item: { key: "preflight", state: "pass", effect: "blocks" } });

    const started = await send<StartResult>(router, "/api/p/pocket/agents/start", { name: "zoe" });
    expect(started).toMatchObject({ loop: "zoe", action: "start", outcome: "started", worktree: added.worktree });
    expect(started.pid).not.toBeNull();
    expect(started.at).toBe(new Date(time.now()).toISOString());
    const after = await get<AgentsView>(router, "/api/p/pocket/agents");
    expect(after.pending).toEqual([]);
    expect(after.roster.map((entry) => entry.name)).toContain("zoe");
    await until(time, 2 * SIM_HOUR, async () => (await issueOf(router, "pocket", "zoe")) !== null);

    expect((await send<StartResult>(router, "/api/p/pocket/agents/start", { name: "zoe" })).outcome).toBe("already-running");
    expect((await get<AgentPreflightView>(router, "/api/p/pocket/agents/preflight?name=zoe")).item.state).toBe("pass");
  });

  it("refuses a pending name twice, and Delete takes a pending agent out of pending", async () => {
    const { router } = fresh();
    await send<AddAgentResult>(router, "/api/p/pocket/agents", { name: "zoe" });
    const again = await send<AddAgentResult>(router, "/api/p/pocket/agents", { name: "zoe" });
    expect(again.outcome).toBe("refused");
    expect(again.why).not.toBe("");
    const deleted = await send<DeleteAgentResult>(router, "/api/p/pocket/agents/delete", { name: "zoe", confirm: true });
    expect(deleted).toMatchObject({ name: "zoe", outcome: "deleted" });
    const view = await get<AgentsView>(router, "/api/p/pocket/agents");
    expect(view.pending).toEqual([]);
    expect(view.roster.map((entry) => entry.name)).not.toContain("zoe");
    expect((await send<StartResult>(router, "/api/p/pocket/agents/start", { name: "zoe" })).outcome).toBe("refused");
  });

  it("refuses a start or a preflight it cannot answer, as the live routes do", async () => {
    const { router, store } = fresh();
    for (const project of ["tiny-cli", "legacy-portal", "new-docs"]) {
      const answer = await send<StartResult>(router, `/api/p/${project}/agents/start`, { name: "zoe" });
      expect(answer.outcome, project).toBe("refused");
      expect(answer.why).not.toBe("");
    }
    expect((await send<StartResult>(router, "/api/p/pocket/agents/start", { name: "nobody" })).outcome).toBe("refused");
    expect((await post<{ error: string }>(router, "/api/p/pocket/agents/start", { name: "Not A Name" })).status).toBe(400);
    expect((await router(new Request(`${BASE}/api/p/pocket/agents/preflight?name=nobody`))).status).toBe(404);
    expect((await router(new Request(`${BASE}/api/p/pocket/agents/preflight`))).status).toBe(400);
    expect(JSON.parse(store.value!).edits).toEqual([]);
  });

  it("refuses an eleventh coder on one project: every poll replays them all", async () => {
    const { router } = fresh();
    // pocket starts with two coders; eight more, started or waiting, fill it.
    for (const name of ["kai", "lea", "max", "nia", "oto", "pia", "quin", "rae"]) {
      expect((await send<AddAgentResult>(router, "/api/p/pocket/agents", { name })).outcome, name).toBe("added");
    }
    const full = await send<AddAgentResult>(router, "/api/p/pocket/agents", { name: "sol" });
    expect(full.outcome).toBe("refused");
    expect(full.why).toContain("10 coders");
  });

  it("removes a coder, and the ticket it held goes back on the ready list", async () => {
    const { time, router } = fresh();
    await until(time, 2 * SIM_HOUR, async () => (await issueOf(router, "pocket", "ada")) !== null);
    const held = (await issueOf(router, "pocket", "ada"))!;
    const refused = await post<{ error: string }>(router, "/api/p/pocket/agents/delete", { name: "ada" });
    expect(refused).toMatchObject({ status: 400, body: { error: "ConfirmationRequired" } });
    const deleted = await send<DeleteAgentResult>(router, "/api/p/pocket/agents/delete", { name: "ada", confirm: true });
    expect(deleted).toMatchObject({ name: "ada", outcome: "deleted" });
    expect(await rosterOf(router, "pocket")).not.toContain("ada");
    expect(await readyOf(router, "pocket")).toContain(held);
  });

  it("refuses what the demo does not edit, and records nothing", async () => {
    const { router, store } = fresh();
    for (const project of ["tiny-cli", "legacy-portal", "new-docs"]) {
      const answer = await send<AddAgentResult>(router, `/api/p/${project}/agents`, { name: "zoe" });
      expect(answer.outcome, project).toBe("refused");
      expect(answer.why).not.toBe("");
    }
    expect((await send<AddAgentResult>(router, "/api/p/new-docs/agents", { name: "zoe" })).why).toBe("Set the project up first.");
    expect((await send<AddAgentResult>(router, "/api/p/tiny-cli/agents", { name: "zoe" })).why).toContain("crew is fixed");
    expect((await send<AddAgentResult>(router, "/api/p/pocket/agents", { name: "ada" })).outcome).toBe("refused");
    expect((await send<AddAgentResult>(router, "/api/p/pocket/agents", { name: "zoe", role: "triager" })).why).toBe("The demo adds coder agents only.");
    expect((await send<DeleteAgentResult>(router, "/api/p/pocket/agents/delete", { name: "nobody", confirm: true })).outcome).toBe("refused");
    expect((await post<{ error: string }>(router, "/api/p/pocket/agents", { name: "Not A Name" })).status).toBe(400);
    expect(JSON.parse(store.value!).edits).toEqual([]);
  });
});

describe("the demo's onboarding", () => {
  it("adds a project that needs setup, and refuses it a second time", async () => {
    const { router } = fresh();
    const added = await send<AddProjectResult>(router, "/api/projects", { source: "local", path: "/home/demo/acme-blog" }, 201);
    expect(added).toMatchObject({ project: { id: "acme-blog", path: "/home/demo/acme-blog" }, status: "needs-setup" });
    expect((await get<ProjectsView>(router, "/api/projects")).projects.map((project) => project.id)).toContain("acme-blog");
    expect(await healthOf(router, "acme-blog")).toMatchObject({ health: "unknown", problemKind: "not-set-up" });
    const again = await post<OnboardingRefusal>(router, "/api/projects", { source: "local", path: "/home/demo/acme-blog" });
    expect(again).toMatchObject({ status: 409, body: { error: "AlreadyRegistered" } });
    const github = await send<AddProjectResult>(router, "/api/projects", { source: "github", repo: "example-org/acme-api" }, 201);
    expect(github.project).toMatchObject({ id: "acme-api", path: "/home/demo/acme-api", source: "github" });
  });

  it("reads ~ in a local path and a clone parent as the demo's home, as the live server does", async () => {
    const { router } = fresh();
    const local = await send<AddProjectResult>(router, "/api/projects", { source: "local", path: "~/acme-blog" }, 201);
    expect(local.project).toMatchObject({ id: "acme-blog", path: "/home/demo/acme-blog" });
    const cloned = await send<AddProjectResult>(router, "/api/projects", { source: "github", repo: "example-org/acme-api", parent: "~" }, 201);
    expect(cloned.project).toMatchObject({ id: "acme-api", path: "/home/demo/acme-api" });
    const nested = await send<AddProjectResult>(router, "/api/projects", { source: "github", repo: "example-org/acme-mobile", parent: "~/src" }, 201);
    expect(nested.project).toMatchObject({ id: "acme-mobile", path: "/home/demo/src/acme-mobile" });
  });

  it("refuses an added project past the demo's cap, and records nothing for it", async () => {
    const { router, store } = fresh();
    for (let index = 1; index <= DEMO_MAX_ADDED_PROJECTS; index++) {
      await send<AddProjectResult>(router, "/api/projects", { source: "local", path: `/home/demo/acme-${index}` }, 201);
    }
    const edits = JSON.parse(store.value!).edits.length;
    const full = await post<OnboardingRefusal>(router, "/api/projects", { source: "local", path: "/home/demo/acme-extra" });
    expect(full).toMatchObject({ status: 409, body: { error: "DemoProjectsFull" } });
    expect(JSON.parse(store.value!).edits.length).toBe(edits);
    expect((await get<ProjectsView>(router, "/api/projects")).projects.map((project) => project.id)).not.toContain("acme-extra");
  });

  it("walks new-docs through the setup form until its coder claims a ticket", async () => {
    const { time, router } = fresh();
    expect((await get<ProjectSetupView>(router, "/api/p/new-docs/setup")).status).toBe("needs-setup");
    const defaults = await get<SetupDefaultsView>(router, "/api/p/new-docs/setup/defaults");
    expect(await send<SetupValidation>(router, "/api/p/new-docs/setup/validate", { config: defaults.config })).toEqual({ valid: true, problems: [] });
    const tracker = await send<TrackerConnectReport>(router, "/api/p/new-docs/setup/tracker/test", { kind: "linear", apiKey: "lin_demo" });
    expect(tracker.ok).toBe(true);
    expect(await send(router, "/api/p/new-docs/setup/tracker/save", { kind: "linear", apiKey: "lin_demo", team: "DOCS" })).toEqual({ saved: true });
    const submitted = await send<SetupSubmitResult>(router, "/api/p/new-docs/setup", { config: defaults.config });
    expect(submitted).toMatchObject({ project: "new-docs", branch: "ralph-setup" });
    expect(submitted.files).toContain(".ralph/config.json");

    expect((await get<ProjectSetupView>(router, "/api/p/new-docs/setup")).status).toBe("ready");
    expect((await healthOf(router, "new-docs"))?.problemKind).not.toBe("not-set-up");
    const twice = await post<OnboardingRefusal>(router, "/api/p/new-docs/setup", { config: defaults.config });
    expect(twice).toMatchObject({ status: 409, body: { error: "NotNeedingSetup" } });
    await until(time, 2 * SIM_HOUR, async () => (await issueOf(router, "new-docs", "ralph")) !== null);
  });

  it("answers the setup form's malformed bodies as the live routes do", async () => {
    const { router } = fresh();
    expect((await post<OnboardingRefusal>(router, "/api/p/new-docs/setup/tracker/test", [])).status).toBe(400);
    expect((await post<OnboardingRefusal>(router, "/api/p/new-docs/setup/tracker/test", { kind: "linear" })).body.error).toBe("InvalidTracker");
    expect((await post<OnboardingRefusal>(router, "/api/p/new-docs/setup", {})).body.error).toBe("InvalidConfig");
    expect((await post<OnboardingRefusal>(router, "/api/projects", { source: "local", path: "acme-blog" })).status).toBe(422);
    const sources = await get<ProjectSourcesView>(router, "/api/projects/sources");
    expect(sources.checkouts).toContainEqual({ path: "/home/demo/acme-blog", registered: null });
  });

  it("keeps every edit across a reload", async () => {
    const { time, store, router } = fresh();
    await send<AddAgentResult>(router, "/api/p/pocket/agents", { name: "zoe" });
    await send<StartResult>(router, "/api/p/pocket/agents/start", { name: "zoe" });
    await send<AddAgentResult>(router, "/api/p/pocket/agents", { name: "yan" });
    await send<AddProjectResult>(router, "/api/projects", { source: "local", path: "/home/demo/acme-blog" }, 201);
    const defaults = await get<SetupDefaultsView>(router, "/api/p/new-docs/setup/defaults");
    await send<SetupSubmitResult>(router, "/api/p/new-docs/setup", { config: defaults.config });

    const reloaded = createDemoRouter({ now: time.now, store });
    expect(await rosterOf(reloaded, "pocket")).toContain("zoe");
    expect((await get<AgentsView>(reloaded, "/api/p/pocket/agents")).pending.map((agent) => agent.name)).toEqual(["yan"]);
    expect((await get<ProjectsView>(reloaded, "/api/projects")).projects.map((project) => project.id)).toContain("acme-blog");
    expect((await get<ProjectSetupView>(reloaded, "/api/p/new-docs/setup")).status).toBe("ready");
  });
});
