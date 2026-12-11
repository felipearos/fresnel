import { describe, expect, it } from "vitest";
import type { PullDetailView, PullDiffView } from "./contracts";
import { localWorld } from "./local-world";
import type { PullDetailAdapter } from "./pull-detail-adapter";
import { pullDetailGroup } from "./pull-detail-group";
import { agentsGroup } from "./agents-group";
import { automationsGroup } from "./automations-group";
import { chatGroup, type ChatGroupDeps } from "./chat-group";
import { claudeAccountsGroup } from "./claude-accounts-group";
import { connectorsGroup } from "./connectors-group";
import { controlGroup, type ControlGroupDeps } from "./control-group";
import { doctorGroup } from "./doctor-group";
import { evalsGroup } from "./evals-group";
import { hostSettingsGroup } from "./host-settings-group";
import { intakeGroup } from "./intake-group";
import { javGroup } from "./jav-group";
import { learningsFileGroup } from "./learnings-file-group";
import { lifecycleGroup } from "./lifecycle-group";
import { lineupGroup } from "./lineup-group";
import { onboardingGroup } from "./onboarding-group";
import { projectSleepGroup } from "./project-sleep-group";
import { recordsGroup } from "./records-group";
import { remoteOnlyGroup } from "./remote-only-group";
import { serverGroup } from "./server-group";
import { ticketDetailGroup } from "./ticket-detail-group";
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
];
/** The chat's rows still on the chain, configured or not. */
const CHAT_CHAIN_ROWS: readonly RouteId[] = ["POST /api/chat/<id>/stop-and-fix", "POST /api/chat/<id>/handback"];
const CONTROL_ROWS: readonly RouteId[] = ["POST /api/control"];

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

/** Every static group; the PR, chat and control rows' groups are functions of their deps. */
const GROUPS: Record<string, object> = {
  javGroup,
  intakeGroup,
  ticketDetailGroup,
  projectSleepGroup,
  claudeAccountsGroup,
  connectorsGroup,
  learningsFileGroup,
  evalsGroup,
  onboardingGroup,
  agentsGroup,
  lifecycleGroup,
  doctorGroup,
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

  it("falls through on every row but the PR and chat rows; bare, the chat's six are not served and the PR rows fall through", () => {
    const bare = localWorld({});
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      expect(bare[id], id).toBe(CHAT_ROWS.includes(id) ? NOT_SERVED : FALL_THROUGH);
    }
    for (const id of CHAT_CHAIN_ROWS) expect(bare[id], id).toBe(FALL_THROUGH);
  });

  it("makes the PR rows handlers once an adapter is given, and nothing else", () => {
    const served = localWorld({ pullDetail: pulls });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (PULL_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(CHAT_ROWS.includes(id) ? NOT_SERVED : FALL_THROUGH);
    }
  });

  it("makes the control row a handler once controls are given, and nothing else", () => {
    const served = localWorld({ control });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (CONTROL_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(CHAT_ROWS.includes(id) ? NOT_SERVED : FALL_THROUGH);
    }
    const all = localWorld({ pullDetail: pulls, chat, control });
    for (const id of [...PULL_ROWS, ...CHAT_ROWS, ...CONTROL_ROWS]) expect(typeof all[id], id).toBe("function");
  });

  it("makes the chat's six rows handlers once the chat is given, and leaves Stop & fix and the handback on the chain", () => {
    const served = localWorld({ chat });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      if (CHAT_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(FALL_THROUGH);
    }
    for (const id of CHAT_CHAIN_ROWS) expect(served[id], id).toBe(FALL_THROUGH);
    const both = localWorld({ pullDetail: pulls, chat });
    for (const id of [...PULL_ROWS, ...CHAT_ROWS]) expect(typeof both[id], id).toBe("function");
  });

  it("leaves NOT_SERVED to remote-only rows and to a group's rows whose dependency is not configured (today: the chat's six)", () => {
    for (const world of [localWorld({}), localWorld({ pullDetail: pulls }), localWorld({ chat }), localWorld({ pullDetail: pulls, chat })]) {
      for (const entry of ROUTE_TABLE) {
        const id = routeIdOf(entry);
        if (world[id] === NOT_SERVED) expect(entry.kind === "remote-only" || CHAT_ROWS.includes(id), id).toBe(true);
      }
    }
    expect(Object.values(localWorld({ chat }))).not.toContain(NOT_SERVED);
  });

  it("gives each row to one group", () => {
    const keys = [
      ...Object.values(GROUPS).flatMap((group) => Object.keys(group)),
      ...Object.keys(pullDetailGroup(pulls)),
      ...Object.keys(chatGroup(chat)),
      ...Object.keys(controlGroup(control)),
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
