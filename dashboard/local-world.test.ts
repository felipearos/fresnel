import { describe, expect, it } from "vitest";
import type { PullDetailView, PullDiffView } from "./contracts";
import { localWorld, type LocalWorldDeps } from "./local-world";
import type { PullDetailAdapter } from "./pull-detail-adapter";
import { pullDetailGroup } from "./pull-detail-group";
import { agentsGroup } from "./agents-group";
import { automationsGroup } from "./automations-group";
import { chatGroup, type ChatGroupDeps } from "./chat-group";
import { claudeAccountsGroup } from "./claude-accounts-group";
import { connectorsGroup } from "./connectors-group";
import { controlGroup, type ControlGroupDeps } from "./control-group";
import { controlViewGroup, type ControlViewGroupDeps } from "./control-view-group";
import { dashboardGroup, type DashboardGroupDeps } from "./dashboard-group";
import { doctorGroup } from "./doctor-group";
import { evalsGroup } from "./evals-group";
import { hostSettingsGroup } from "./host-settings-group";
import { intakeGroup } from "./intake-group";
import { javGroup } from "./jav-group";
import { learningsFileGroup } from "./learnings-file-group";
import { lifecycleGroup, type LifecycleGroupDeps } from "./lifecycle-group";
import { lineupGroup } from "./lineup-group";
import { onboardingGroup } from "./onboarding-group";
import { outputGroup, type OutputGroupDeps } from "./output-group";
import { projectSleepGroup } from "./project-sleep-group";
import { recordsGroup } from "./records-group";
import { remoteOnlyGroup } from "./remote-only-group";
import { serverGroup } from "./server-group";
import { streamGroup, type StreamGroupDeps } from "./stream-group";
import { ticketDetailGroup } from "./ticket-detail-group";
import { usageGroup, type UsageGroupDeps } from "./usage-group";
import { FALL_THROUGH, NOT_SERVED, ROUTE_TABLE, routeIdOf, type RouteId, type RouteWorld } from "./route-table";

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
/** The seven small per-project features' rows (#351): handlers once their adapter is given, not served without it. */
const SMALL_ROWS: readonly RouteId[] = [
  "GET /api/ticket",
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
/** The project's reads the chain answered inline (#354), handlers once their reads are given. */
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
/** What a world with none of their dependencies decides NOT_SERVED. */
const UNSERVED_BARE: readonly RouteId[] = [...CHAT_ROWS, ...SMALL_ROWS, ...READ_ROWS];
/** A bare world's decision for a row: not served for a group missing its dependency, else on the chain. */
const bareDecision = (id: RouteId) => (UNSERVED_BARE.includes(id) ? NOT_SERVED : FALL_THROUGH);
/** The lifecycle rows, on the chain without a lifecycle factory; Stop now also needs an interrupt factory. */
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
  jav: {},
  projectSleep: {},
  claudeAccounts: {},
  connectors: {},
  learningsFile: {},
  doctor: {},
} as Required<Pick<LocalWorldDeps, "ticketDetail" | "jav" | "projectSleep" | "claudeAccounts" | "connectors" | "learningsFile" | "doctor">>;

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

/** Every static group; the PR, chat, control and lifecycle rows' groups are functions of their deps. */
const GROUPS: Record<string, object> = {
  intakeGroup,
  evalsGroup,
  onboardingGroup,
  agentsGroup,
  recordsGroup,
  lineupGroup,
  hostSettingsGroup,
  automationsGroup,
  serverGroup,
  remoteOnlyGroup,
};

describe("the local world", () => {
  it("decides every row of the table", () => {
    for (const world of [localWorld({}), localWorld({ pullDetail: pulls }), localWorld({ chat }), localWorld({ pullDetail: pulls, chat })]) {
      for (const entry of ROUTE_TABLE) expect(world[routeIdOf(entry)], routeIdOf(entry)).toBeDefined();
      expect(Object.keys(world).sort()).toEqual(ROUTE_TABLE.map(routeIdOf).sort());
    }
  });

  it("bare, the chat's and the seven small features' rows are not served, and every other row falls through", () => {
    const bare = localWorld({});
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      expect(bare[id], id).toBe(bareDecision(id));
    }
  });

  it("makes the seven small features' rows handlers once their adapters are given, and nothing else", () => {
    const served = localWorld(small);
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (SMALL_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(bareDecision(id));
    }
  });

  it("makes the PR rows handlers once an adapter is given, and nothing else", () => {
    const served = localWorld({ pullDetail: pulls });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (PULL_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(bareDecision(id));
    }
  });

  it("makes the control row a handler once controls are given, and nothing else", () => {
    const served = localWorld({ control });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (CONTROL_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(bareDecision(id));
    }
    const all = localWorld({ pullDetail: pulls, chat, control, lifecycle });
    for (const id of [...PULL_ROWS, ...CHAT_ROWS, ...CONTROL_ROWS, ...LIFECYCLE_ROWS]) expect(typeof all[id], id).toBe("function");
  });

  it("makes the lifecycle rows handlers once a lifecycle factory is given, and nothing else", () => {
    const served = localWorld({ lifecycle });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (LIFECYCLE_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(bareDecision(id));
    }
  });

  it("leaves Stop now on the chain without an interrupt factory, and the other lifecycle rows handlers", () => {
    const served = localWorld({ lifecycle: lifecycleWithoutInterrupt });
    for (const id of LIFECYCLE_ROWS) {
      if (id === "POST /api/stop-now") expect(served[id], id).toBe(FALL_THROUGH);
      else expect(typeof served[id], id).toBe("function");
    }
  });

  it("makes every chat row a handler once the chat is given, and leaves none on the chain", () => {
    const served = localWorld({ chat });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (CHAT_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe([...SMALL_ROWS, ...READ_ROWS].includes(id) ? NOT_SERVED : FALL_THROUGH);
    }
    const both = localWorld({ pullDetail: pulls, chat });
    for (const id of [...PULL_ROWS, ...CHAT_ROWS]) expect(typeof both[id], id).toBe("function");
  });

  it("makes every read row a handler once its read is given, and nothing else", () => {
    const served = localWorld(reads);
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (READ_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(bareDecision(id));
    }
  });

  it("leaves NOT_SERVED to remote-only rows and to a group's rows whose dependency is not configured (the chat's, the seven small features' and the reads' rows)", () => {
    for (const world of [localWorld({}), localWorld({ pullDetail: pulls }), localWorld({ chat }), localWorld({ pullDetail: pulls, chat })]) {
      for (const entry of ROUTE_TABLE) {
        const id = routeIdOf(entry);
        if (world[id] === NOT_SERVED) expect(entry.kind === "remote-only" || UNSERVED_BARE.includes(id), id).toBe(true);
      }
    }
    // With every dependency given, only the remote-only rows are not served.
    for (const [id, decision] of Object.entries(localWorld({ chat, ...small, ...reads }))) {
      if (decision === NOT_SERVED) expect(ROUTE_TABLE.find((entry) => routeIdOf(entry) === id)?.kind, id).toBe("remote-only");
    }
  });

  it("gives each row to one group", () => {
    const keys = [
      ...Object.values(GROUPS).flatMap((group) => Object.keys(group)),
      ...Object.keys(pullDetailGroup(pulls)),
      ...Object.keys(chatGroup(chat)),
      ...Object.keys(controlGroup(control)),
      ...Object.keys(ticketDetailGroup(small.ticketDetail)),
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
    ];
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.sort()).toEqual(ROUTE_TABLE.map(routeIdOf).sort());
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
