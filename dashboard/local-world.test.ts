import { describe, expect, it } from "vitest";
import type { PullDetailView, PullDiffView } from "./contracts";
import { localWorld } from "./local-world";
import type { PullDetailAdapter } from "./pull-detail-adapter";
import { pullDetailGroup } from "./pull-detail-group";
import { agentsGroup } from "./agents-group";
import { automationsGroup } from "./automations-group";
import { chatGroup } from "./chat-group";
import { claudeAccountsGroup } from "./claude-accounts-group";
import { connectorsGroup } from "./connectors-group";
import { controlGroup } from "./control-group";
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

const pulls: PullDetailAdapter = {
  view: async () => ({}) as PullDetailView,
  diff: async () => ({}) as PullDiffView,
};

/** Every static group; the PR rows' group is a function of its adapter. */
const GROUPS: Record<string, object> = {
  javGroup,
  intakeGroup,
  ticketDetailGroup,
  projectSleepGroup,
  claudeAccountsGroup,
  connectorsGroup,
  learningsFileGroup,
  evalsGroup,
  controlGroup,
  onboardingGroup,
  agentsGroup,
  lifecycleGroup,
  doctorGroup,
  chatGroup,
  recordsGroup,
  lineupGroup,
  hostSettingsGroup,
  automationsGroup,
  serverGroup,
  remoteOnlyGroup,
};

describe("the local world", () => {
  it("decides every row of the table", () => {
    for (const world of [localWorld({}), localWorld({ pullDetail: pulls })]) {
      for (const entry of ROUTE_TABLE) expect(world[routeIdOf(entry)], routeIdOf(entry)).toBeDefined();
      expect(Object.keys(world).sort()).toEqual(ROUTE_TABLE.map(routeIdOf).sort());
    }
  });

  it("falls through on every row but the PR rows, which are handlers once an adapter is given", () => {
    const bare = localWorld({});
    const served = localWorld({ pullDetail: pulls });
    for (const entry of ROUTE_TABLE) {
      const id = routeIdOf(entry);
      expect(bare[id], id).toBe(FALL_THROUGH);
      if (PULL_ROWS.includes(id)) expect(typeof served[id], id).toBe("function");
      else expect(served[id], id).toBe(FALL_THROUGH);
    }
  });

  it("leaves NOT_SERVED to remote-only rows (today: nowhere)", () => {
    for (const world of [localWorld({}), localWorld({ pullDetail: pulls })]) {
      for (const entry of ROUTE_TABLE) {
        if (world[routeIdOf(entry)] === NOT_SERVED) expect(entry.kind, routeIdOf(entry)).toBe("remote-only");
      }
      expect(Object.values(world)).not.toContain(NOT_SERVED);
    }
  });

  it("gives each row to one group", () => {
    const keys = [...Object.values(GROUPS).flatMap((group) => Object.keys(group)), ...Object.keys(pullDetailGroup(pulls))];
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
