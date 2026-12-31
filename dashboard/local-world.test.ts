import { describe, expect, it } from "vitest";
import type { EvalPatchesView, EvalSetCaseDetail, EvalsView, PullDetailView, PullDiffView } from "./contracts";
import { ControlRouteError } from "./command-requests";
import type { EvalsAdapter } from "./evals-adapter";
import { localWorld, type LocalWorldDeps } from "./local-world";
import type { PullDetailAdapter } from "./pull-detail-adapter";
import { pullDetailGroup } from "./pull-detail-group";
import type { AgentsDeps } from "./agents";
import { agentsRosterGroup, type ProjectRemovalDeps } from "./agents-roster-group";
import { automationsGroup, type AutomationsGroupDeps } from "./automations-group";
import { chatGroup, type ChatGroupDeps } from "./chat-group";
import { claudeAccountsGroup } from "./claude-accounts-group";
import { connectorsGroup } from "./connectors-group";
import { controlGroup, type ControlGroupDeps } from "./control-group";
import { controlViewGroup, type ControlViewGroupDeps } from "./control-view-group";
import { dashboardGroup, type DashboardGroupDeps } from "./dashboard-group";
import { doctorGroup } from "./doctor-group";
import { evalsGroup } from "./evals-group";
import type { GateRunner } from "./gate-run";
import { hostSettingsGroup } from "./host-settings-group";
import { pushGroup } from "./push-group";
import { harnessVersionGroup } from "./harness-version-group";
import { intakeGroup } from "./intake-group";
import { javGroup } from "./jav-group";
import { learningsFileGroup } from "./learnings-file-group";
import { lifecycleGroup, type LifecycleGroupDeps } from "./lifecycle-group";
import { lineupGroup } from "./lineup-group";
import { onboardingGroup, type OnboardingGroupDeps } from "./onboarding-group";
import { outputGroup, type OutputGroupDeps } from "./output-group";
import { projectSleepGroup } from "./project-sleep-group";
import { projectReposGroup, type ProjectReposGroupDeps } from "./project-repos-group";
import { projectsGroup, type ProjectsGroupDeps } from "./projects-group";
import { recordsGroup, type RecordsGroupDeps } from "./records-group";
import { remoteOnlyGroup } from "./remote-only-group";
import { settingsGroup } from "./settings-group";
import { streamGroup, type StreamGroupDeps } from "./stream-group";
import { ticketDetailGroup } from "./ticket-detail-group";
import { ticketOpenGroup } from "./ticket-open-group";
import { usageGroup, type UsageGroupDeps } from "./usage-group";
import { NOT_SERVED, ROUTE_TABLE, dispatchRoute, routeIdOf, type RouteId, type RouteWorld } from "./route-table";

const PULL_ROWS: readonly RouteId[] = ["GET /api/pull", "GET /api/pull/diff"];
/** The chat's rows its group answers once the chat is configured. */
const CHAT_ROWS: readonly RouteId[] = [
  "POST /api/chat",
  "GET /api/chat/<id>",
  "DELETE /api/chat/<id>",
  "POST /api/chat/<id>/turn",
  "GET /api/chat/<id>/events",
  "POST /api/chat/<id>/mode",
  "POST /api/chat/<id>/stop-and-fix",
  "POST /api/chat/<id>/handback",
];
const CONTROL_ROWS: readonly RouteId[] = ["POST /api/control"];
/** The eight small per-project features' rows (#351): handlers once their adapter is given, not served without it. */
const SMALL_ROWS: readonly RouteId[] = [
  "GET /api/ticket",
  "GET /api/ticket/openers",
  "GET /api/ticket/work",
  "POST /api/ticket/open",
  "GET /api/jav",
  "POST /api/jav/save",
  "GET /api/sleep",
  "POST /api/sleep",
  "GET /api/claude-accounts",
  "POST /api/claude-accounts",
  "GET /api/connectors",
  "POST /api/connectors/test",
  "POST /api/connectors/save",
  "POST /api/connectors/remove",
  "POST /api/learnings/file",
  "POST /api/doctor",
];
/** The project's reads (#354), handlers once their reads are given. */
const READ_ROWS: readonly RouteId[] = [
  "GET /api/dashboard",
  "GET /api/loops",
  "GET /api/ownership",
  "GET /api/frontier",
  "GET /api/loops/<loop>",
  "GET /api/controls",
  "GET /api/loops/<loop>/control",
  "GET /api/usage",
  "GET /api/stream",
  "GET /api/loops/<loop>/output",
];
/** The Evals tab's eight reads and thirteen writes (#368, #369), not served without an adapter. */
const EVALS_ROWS: readonly RouteId[] = [
  "GET /api/evals",
  "GET /api/evals/patches",
  "GET /api/evals/patch",
  "GET /api/evals/set",
  "GET /api/evals/set/case",
  "GET /api/evals/suggestions",
  "GET /api/evals/inbox",
  "GET /api/evals/proposals",
  "POST /api/evals/start",
  "POST /api/evals/stop",
  "POST /api/evals/set/add",
  "POST /api/evals/set/edit",
  "POST /api/evals/set/retire",
  "POST /api/evals/set/check",
  "POST /api/evals/set/keep",
  "POST /api/evals/inbox/add",
  "POST /api/evals/inbox/start",
  "POST /api/evals/inbox/dismiss",
  "POST /api/evals/improve/propose",
  "POST /api/evals/set/calibrate",
  "POST /api/evals/proposals/open-pr",
];
/** The notification feed's and audit history's rows (#355), handlers once the records are given. */
const RECORDS_ROWS: readonly RouteId[] = [
  "GET /api/notifications",
  "GET /api/notifications/unread",
  "GET /api/loops/<loop>/notifications",
  "GET /api/loops/<loop>/history",
  "POST /api/notifications/read",
];
/** The registered projects' two top-level reads (#355), handlers once the registry's reads are given. */
const PROJECTS_ROWS: readonly RouteId[] = ["GET /api/projects", "GET /api/projects/health"];
/** The host settings', push devices' (#871), harness reading's (#941) and intake rows (#352): handlers once their dependency is given, not served without it. */
const HOST_ROWS: readonly RouteId[] = [
  "GET /api/host-settings",
  "POST /api/host-settings",
  "GET /api/push",
  "POST /api/push/devices",
  "GET /api/harness-version",
  "POST /api/harness-update",
  "GET /api/intake",
  "GET /api/intake/metrics",
  "GET /api/intake/session",
];
/** The lineup's rows (#352): handed to the editor once it is given, not served without it. */
const LINEUP_ROWS: readonly RouteId[] = [
  "GET /api/lineup",
  "GET /api/roots",
  "GET /api/lineup/catalog",
  "GET /api/lineup/updates",
  "POST /api/lineup/preview",
  "POST /api/lineup/edit",
  "POST /api/lineup/save",
  "POST /api/lineup/updates/answer",
];
/** A project's setup rows: the onboarding group answers them once it has the onboarding and the project. */
const SETUP_ROWS: readonly RouteId[] = [
  "GET /api/setup",
  "POST /api/setup",
  "GET /api/setup/defaults",
  "POST /api/setup/validate",
  "POST /api/setup/tracker/test",
  "POST /api/setup/tracker/save",
  "POST /api/setup/tracker/remove",
  "POST /api/setup/secrets/test",
];
/** The top-level onboarding rows the group answers with the onboarding alone; the project list is the projects group's. */
const ADD_PROJECT_ROWS: readonly RouteId[] = [
  "POST /api/projects",
  "POST /api/projects/pick-folder",
  "GET /api/github/repos",
  "GET /api/projects/sources",
];
/** The project's repositories (#926): the adding, removing and labelling are the harness CLI's. */
const REPOS_ROWS: readonly RouteId[] = ["GET /api/repos", "POST /api/repos", "POST /api/repos/clone"];
const AUTOMATIONS_ROWS: readonly RouteId[] = [
  "GET /api/automations",
  "POST /api/automations",
  "POST /api/automations/remove",
  "POST /api/automations/enabled",
  "POST /api/automations/run",
];
/** The lifecycle rows, not served without a lifecycle factory; Stop now also needs an interrupt factory. */
const LIFECYCLE_ROWS: readonly RouteId[] = [
  "POST /api/start",
  "POST /api/restart",
  "POST /api/stop-now",
  "POST /api/resume-work",
  "GET /api/loops/<loop>/checkout",
];

const pulls: PullDetailAdapter = {
  view: async () => ({}) as PullDetailView,
  diff: async () => ({}) as PullDiffView,
};

// Never called: the test only asks how each row is decided.
const chat = {} as ChatGroupDeps;

// Never called: the onboarding and automations rows' handlers are only looked at.
const onboarding = { onboarding: {}, project: { id: "acme-shop", path: "/work/acme-shop", addedAt: "x", source: "local" } } as OnboardingGroupDeps;
const automations = { automations: {} } as AutomationsGroupDeps;
const projectRepos = { ...onboarding, repos: {} } as ProjectReposGroupDeps;

// No handler is called here: the fakes only make the control row a handler.
const control: ControlGroupDeps = {
  controls: () => {
    throw new Error("no control adapter in this test");
  },
  dashboard: async () => {
    throw new Error("no runtime read in this test");
  },
};

// Never called: the test only asks how each row is decided.
const small = {
  ticketDetail: {},
  ticketOpen: {},
  jav: {},
  projectSleep: {},
  claudeAccounts: {},
  connectors: {},
  learningsFile: {},
  doctor: {},
} as Required<Pick<LocalWorldDeps, "ticketDetail" | "ticketOpen" | "jav" | "projectSleep" | "claudeAccounts" | "connectors" | "learningsFile" | "doctor">>;

// Never called: the fakes only make the read rows handlers.
const reads = {
  dashboard: {} as DashboardGroupDeps,
  controlView: {} as ControlViewGroupDeps,
  usage: {} as UsageGroupDeps,
  stream: {} as StreamGroupDeps,
  output: {} as OutputGroupDeps,
};

// No handler is called here either: the fakes only make the lifecycle rows handlers.
const lifecycle: LifecycleGroupDeps = {
  lifecycle: () => {
    throw new Error("no lifecycle adapter in this test");
  },
  interrupt: () => {
    throw new Error("no interrupt adapter in this test");
  },
  dashboard: async () => {
    throw new Error("no runtime read in this test");
  },
};
const { interrupt: _interrupt, ...lifecycleWithoutInterrupt } = lifecycle;

const RUNS = { runs: [] } as unknown as EvalsView;
const CASE = { id: "fix-login" } as unknown as EvalSetCaseDetail;

/** The adapter calls the evals group's tests make: the reads, and the one write they post. */
const evals = {
  stop: async (run: string) => ({ ok: true, run }),
  runs: async () => RUNS,
  patches: async (): Promise<EvalPatchesView> => {
    throw new ControlRouteError(409, "EvalsBusy", "the harness is busy");
  },
  patch: async (run: string, ticket: string, arm: string) =>
    run === "r1" ? { ok: true as const, text: `diff ${ticket} ${arm}` } : { ok: false as const, why: `no run ${run}` },
  setCase: async (id: string) => (id === "fix-login" ? { ok: true as const, case: CASE } : { ok: false as const, why: `no case ${id}` }),
  set: async () => {
    throw new Error("disk on fire");
  },
} as unknown as EvalsAdapter;

// Never called: the fake only makes the records rows handlers.
const records = {} as RecordsGroupDeps;

// Never called: the fake only makes the projects' rows handlers.
const projects = {} as ProjectsGroupDeps;

// Never called: the host fakes only make the host rows handlers.
const host: Required<Pick<LocalWorldDeps, "hostSettings" | "push" | "harnessVersion" | "intake" | "lineup">> = {
  hostSettings: {},
  push: {} as Required<LocalWorldDeps>["push"],
  harnessVersion: {} as Required<LocalWorldDeps>["harnessVersion"],
  intake: {
    tickets: async () => {
      throw new Error("no intake read in this test");
    },
    metrics: async () => {
      throw new Error("no intake read in this test");
    },
  },
  lineup: async () => new Response(null),
};

// Never called. `Required`, so a dependency added to the world has to be given here too.
const everything: Required<LocalWorldDeps> = {
  pullDetail: pulls,
  pullsOf: () => pulls,
  chat,
  control,
  ...small,
  ...reads,
  lifecycle,
  evals,
  agentsRoster: { agents: () => ({}) as AgentsDeps, lifecycle: lifecycle.lifecycle },
  projectRemoval: {} as ProjectRemovalDeps,
  records,
  projects,
  settings: {
    agents: () => ({}) as AgentsDeps,
    gates: {} as GateRunner,
    registry: { setWorktrees: () => ({}), checkWorktrees: () => ({ problem: null, willCreate: false }) },
  },
  ...host,
  onboarding,
  projectRepos,
  automations,
};

/** The groups that need no dependency; the groups that hold handlers are functions of their deps. */
const GROUPS: Record<string, object> = {
  remoteOnlyGroup,
};

describe("the local world", () => {
  it("decides every row of the table", () => {
    for (const world of [localWorld({}), localWorld({ pullDetail: pulls, evals }), localWorld({ chat }), localWorld({ pullDetail: pulls, evals, chat })]) {
      for (const entry of ROUTE_TABLE) expect(world[routeIdOf(entry)], routeIdOf(entry)).toBeDefined();
      expect(Object.keys(world).sort()).toEqual(ROUTE_TABLE.map(routeIdOf).sort());
    }
  });

  it("serves no row bare", () => {
    const bare = localWorld({});
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      expect(bare[id], id).toBe(NOT_SERVED);
    }
  });

  it("makes the eight small features' rows handlers once their adapters are given, and nothing else", () => {
    const served = localWorld(small);
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (SMALL_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(NOT_SERVED);
    }
  });

  it("makes the host settings, intake and lineup rows handlers once their dependencies are given, and nothing else", () => {
    const served = localWorld(host);
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (HOST_ROWS.includes(id) || LINEUP_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(NOT_SERVED);
    }
  });

  it("makes the onboarding rows handlers once the onboarding is given, the setup rows only with a project, and leaves the project list to the projects group", () => {
    const top = localWorld({ onboarding: { onboarding: onboarding.onboarding } });
    const scoped = localWorld({ onboarding });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (ADD_PROJECT_ROWS.includes(id)) {
        expect(typeof top[id], id).toBe("function");
        expect(typeof scoped[id], id).toBe("function");
      } else if (SETUP_ROWS.includes(id)) {
        expect(top[id], id).toBe(NOT_SERVED);
        expect(typeof scoped[id], id).toBe("function");
      } else {
        expect(top[id], id).toBe(NOT_SERVED);
        expect(scoped[id], id).toBe(NOT_SERVED);
      }
    }
  });

  it("makes the repositories' rows handlers once the project's are given, and nothing else", () => {
    const served = localWorld({ projectRepos });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (REPOS_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(NOT_SERVED);
    }
  });

  it("makes the automations rows handlers once the adapter is given, and nothing else", () => {
    const served = localWorld({ automations });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (AUTOMATIONS_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(NOT_SERVED);
    }
  });

  it("makes the PR rows and the eval rows handlers once their adapters are given, and nothing else", () => {
    const served = localWorld({ pullDetail: pulls, evals });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (PULL_ROWS.includes(id) || EVALS_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(NOT_SERVED);
    }
  });

  it("makes the control row a handler once controls are given, and nothing else", () => {
    const served = localWorld({ control });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (CONTROL_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(NOT_SERVED);
    }
    const all = localWorld({ pullDetail: pulls, chat, control, lifecycle });
    for (const id of [...PULL_ROWS, ...CHAT_ROWS, ...CONTROL_ROWS, ...LIFECYCLE_ROWS]) expect(typeof all[id], id).toBe("function");
  });

  it("makes the lifecycle rows handlers once a lifecycle factory is given, and nothing else", () => {
    const served = localWorld({ lifecycle });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (LIFECYCLE_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(NOT_SERVED);
    }
  });

  it("leaves Stop now not served without an interrupt factory, and the other lifecycle rows handlers", () => {
    const served = localWorld({ lifecycle: lifecycleWithoutInterrupt });
    for (const id of LIFECYCLE_ROWS) {
      if (id === "POST /api/stop-now") expect(served[id], id).toBe(NOT_SERVED);
      else expect(typeof served[id], id).toBe("function");
    }
  });

  it("makes every chat row a handler once the chat is given, and nothing else", () => {
    const served = localWorld({ chat });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (CHAT_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(NOT_SERVED);
    }
    const both = localWorld({ pullDetail: pulls, evals, chat });
    for (const id of [...PULL_ROWS, ...EVALS_ROWS, ...CHAT_ROWS]) expect(typeof both[id], id).toBe("function");
  });

  it("makes every read row a handler once its read is given, and nothing else", () => {
    const served = localWorld(reads);
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (READ_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(NOT_SERVED);
    }
  });

  it("makes the records rows handlers once the records are given, and nothing else", () => {
    const served = localWorld({ records });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (RECORDS_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(NOT_SERVED);
    }
  });

  it("makes the projects' two reads handlers once the registry's reads are given, and nothing else", () => {
    const served = localWorld({ projects });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (PROJECTS_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(NOT_SERVED);
    }
  });

  it("with every dependency given, leaves exactly the remote-only group's rows not served", () => {
    const full = localWorld(everything);
    const unserved = ROUTE_TABLE.map(routeIdOf).filter((id) => full[id] === NOT_SERVED);
    expect(unserved.sort()).toEqual(Object.keys(remoteOnlyGroup).sort());
  });

  it("gives each row to one group", () => {
    const keys = [
      ...Object.values(GROUPS).flatMap((group) => Object.keys(group)),
      ...Object.keys(pullDetailGroup(pulls)),
      ...Object.keys(chatGroup(chat)),
      ...Object.keys(controlGroup(control)),
      ...Object.keys(ticketDetailGroup(small.ticketDetail)),
      ...Object.keys(ticketOpenGroup(small.ticketOpen, small.ticketDetail)),
      ...Object.keys(javGroup(small.jav)),
      ...Object.keys(projectSleepGroup(small.projectSleep)),
      ...Object.keys(claudeAccountsGroup(small.claudeAccounts)),
      ...Object.keys(connectorsGroup(small.connectors)),
      ...Object.keys(learningsFileGroup(small.learningsFile)),
      ...Object.keys(doctorGroup(small.doctor)),
      ...Object.keys(dashboardGroup(reads.dashboard)),
      ...Object.keys(controlViewGroup(reads.controlView)),
      ...Object.keys(usageGroup(reads.usage)),
      ...Object.keys(streamGroup(reads.stream)),
      ...Object.keys(outputGroup(reads.output)),
      ...Object.keys(lifecycleGroup(lifecycle)),
      ...Object.keys(evalsGroup(evals)),
      ...Object.keys(agentsRosterGroup(undefined, undefined)),
      ...Object.keys(recordsGroup(records)),
      ...Object.keys(projectsGroup(projects)),
      ...Object.keys(projectReposGroup(projectRepos)),
      ...Object.keys(settingsGroup(undefined)),
      ...Object.keys(hostSettingsGroup(host.hostSettings)),
      ...Object.keys(pushGroup(host.push)),
      ...Object.keys(harnessVersionGroup(host.harnessVersion)),
      ...Object.keys(intakeGroup(host.intake)),
      ...Object.keys(lineupGroup(host.lineup)),
      ...Object.keys(onboardingGroup(onboarding)),
      ...Object.keys(automationsGroup(automations)),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.sort()).toEqual(ROUTE_TABLE.map(routeIdOf).sort());
  });
});

describe("the Settings group (#360)", () => {
  const agents = () => ({}) as AgentsDeps;
  const GATE_ROWS = ["GET /api/settings/gates/run", "POST /api/settings/gates/run", "POST /api/settings/gates/stop"];
  const FOLDER_ROWS = ["POST /api/settings/worktrees", "GET /api/settings/worktrees/check"];

  it("serves no row without the agents adapter", () => {
    for (const decision of Object.values(settingsGroup(undefined))) expect(decision).toBe(NOT_SERVED);
  });

  it("serves the gate rows only with a gate runner, and the worktrees folder rows only with a registry", () => {
    const bare = settingsGroup({ agents });
    for (const [id, decision] of Object.entries(bare)) {
      if ([...GATE_ROWS, ...FOLDER_ROWS].includes(id)) expect(decision, id).toBe(NOT_SERVED);
      else expect(typeof decision, id).toBe("function");
    }
    const full = settingsGroup({ agents, gates: {} as GateRunner, registry: { setWorktrees: () => ({}), checkWorktrees: () => ({ problem: null, willCreate: false }) } });
    for (const [id, decision] of Object.entries(full)) expect(typeof decision, id).toBe("function");
  });
});

describe("the evals group", () => {
  const world = localWorld({ evals });
  const get = (path: string, search = "") =>
    dispatchRoute(world, { method: "GET", unscopedPath: path, scope: "project", search: new URLSearchParams(search), context: { request: new Request("http://127.0.0.1/") } });

  it("answers the adapter's view as the row's body", async () => {
    expect(await get("/api/evals")).toEqual({ kind: "answer", status: 200, headers: {}, body: RUNS });
    expect(await get("/api/evals/set/case", "id=fix-login")).toEqual({ kind: "answer", status: 200, headers: {}, body: CASE });
  });

  it("answers a trial's patch as a diff, and a patch the host lacks as a 404 NoPatch", async () => {
    expect(await get("/api/evals/patch", "run=r1&case=c-1&arm=a.b")).toEqual({
      kind: "answer",
      status: 200,
      headers: { "content-type": "text/x-diff; charset=utf-8", "cache-control": "no-store" },
      body: "diff c-1 a.b",
    });
    expect(await get("/api/evals/patch", "run=r2&case=c&arm=a")).toEqual({
      kind: "answer",
      status: 404,
      headers: {},
      body: { error: "NoPatch", message: "no run r2" },
    });
  });

  it("refuses a patch query value that is not one path segment", async () => {
    for (const [search, name] of [["case=c&arm=a", "run"], ["run=r1&case=..&arm=a", "case"], ["run=r1&case=c&arm=a/b", "arm"]]) {
      expect(await get("/api/evals/patch", search), search).toEqual({
        kind: "answer",
        status: 400,
        headers: {},
        body: { error: "ControlRequestError", message: `'${name}' is required: one path segment` },
      });
    }
  });

  it("refuses a case id out of shape, and answers a case the set lacks as a 404 NoCase", async () => {
    expect(await get("/api/evals/set/case", "id=Not_Kebab")).toEqual({
      kind: "answer",
      status: 400,
      headers: {},
      body: { error: "ControlRequestError", message: "'id' is required: a case id in lowercase kebab-case" },
    });
    expect(await get("/api/evals/set/case", "id=gone")).toEqual({
      kind: "answer",
      status: 404,
      headers: {},
      body: { error: "NoCase", message: "no case gone" },
    });
  });

  it("answers a ControlRouteError an adapter read throws as its refusal, and lets any other error through", async () => {
    expect(await get("/api/evals/patches")).toEqual({
      kind: "answer",
      status: 409,
      headers: {},
      body: { error: "EvalsBusy", message: "the harness is busy" },
    });
    await expect(get("/api/evals/set")).rejects.toThrow("disk on fire");
  });

  it("answers a write with the adapter's result, and a body out of shape as its refusal", async () => {
    const post = (path: string, body: string) =>
      dispatchRoute(world, {
        method: "POST",
        unscopedPath: path,
        scope: "project",
        search: new URLSearchParams(),
        context: { request: new Request("http://127.0.0.1/", { method: "POST", body }) },
      });
    expect(await post("/api/evals/stop", JSON.stringify({ run: "eval-9" }))).toEqual({ kind: "answer", status: 200, headers: {}, body: { ok: true, run: "eval-9" } });
    const refused = await post("/api/evals/stop", JSON.stringify({ run: "../x" }));
    expect(refused).toMatchObject({ kind: "answer", status: 400, body: { error: "ControlRequestError" } });
    expect(await post("/api/evals/start", "{not json")).toMatchObject({ kind: "answer", status: 400, body: { error: "ControlRequestError" } });
  });
});

describe("the local world at compile time", () => {
  it("refuses the real mapping without one of its rows", () => {
    const { "GET /api/ticket": _dropped, ...missing } = localWorld({});
    // @ts-expect-error -- "GET /api/ticket" has no decision
    const incomplete: RouteWorld = missing;
    expect([_dropped, incomplete]).toHaveLength(2);
  });
});
