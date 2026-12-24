import { describe, expect, it } from "vitest";

import type { ClaimView, LoopSupervisorView } from "../contracts";
import { anyLive, downBeside, missingCheckouts, namesOf, supervisorLines } from "./crew-model";

const at = (repo: string, over: Partial<LoopSupervisorView> = {}): LoopSupervisorView => ({
  repo, worktree: `/ws/acme/${repo}/ralph-loop`, supervisor: "alive", loopStatus: "running", run: `run-${repo}`, stopReason: null, ...over,
});
const none = (repo: string) => at(repo, { worktree: null, supervisor: "none", loopStatus: "unknown", run: null });
const entry = (supervisors: LoopSupervisorView[], over: { repo?: string; stage?: "gate" | "iteration"; claims?: ClaimView[] } = {}) => ({
  repo: "api", stage: "gate" as const, claims: [], supervisors, ...over,
});
const said = (of: Parameters<typeof supervisorLines>[0]) => supervisorLines(of).map(({ repo, state }) => `${repo}: ${state}`);

describe("an agent's supervisors on its card", () => {
  it("are not listed in a project of one repository", () => {
    expect(supervisorLines({ stage: "iteration", claims: [] })).toEqual([]);
  });

  it("say where it works, and that the others wait their turn", () => {
    expect(said(entry([at("api"), at("web")], { repo: "web", stage: "iteration" }))).toEqual(["api: waiting its turn", "web: working here"]);
  });

  it("all wait for a ticket when none has one", () => {
    expect(said(entry([at("api"), at("web")]))).toEqual(["api: waiting for a ticket", "web: waiting for a ticket"]);
  });

  it("say which one is down, stopped on an error, unseen, or has no checkout", () => {
    const dead = { supervisor: "dead", loopStatus: "completed" } as const;
    expect(said(entry([at("api"), at("web", dead), at("docs", { ...dead, loopStatus: "failed" }), at("ops", { supervisor: "unknown" }), none("infra")]))).toEqual([
      "api: waiting for a ticket", "web: not running", "docs: failed", "ops: cannot be seen", "infra: no checkout",
    ]);
  });

  it("do not make the others wait for a turn that a crashed one holds", () => {
    const crashed = at("web", { supervisor: "dead", loopStatus: "stale" });
    expect(said(entry([at("api"), crashed], { repo: "web", stage: "iteration" }))).toEqual(["api: waiting for a ticket", "web: not running"]);
  });
});

describe("what is left to do about them", () => {
  it("names the repositories with no checkout", () => {
    expect(missingCheckouts(entry([at("api"), none("web")]))).toEqual(["web"]);
    expect(missingCheckouts({})).toEqual([]);
  });

  it("offers a start only where it is down while it runs in another", () => {
    const dead = { supervisor: "dead", loopStatus: "completed" } as const;
    expect(downBeside(entry([at("api"), at("web", dead)]))).toEqual(["web"]);
    expect(downBeside(entry([at("api", dead), at("web", dead)]))).toEqual([]);
  });

  it("counts it as running while any of them runs or cannot be seen", () => {
    const dead = { supervisor: "dead" } as const;
    expect(anyLive({ supervisor: "dead", ...entry([at("api", dead), at("web")]) })).toBe(true);
    expect(anyLive({ supervisor: "dead", ...entry([at("api", dead), at("web", { supervisor: "unknown" })]) })).toBe(true);
    expect(anyLive({ supervisor: "dead", ...entry([at("api", dead), none("web")]) })).toBe(false);
    // One repository: its own supervisor, as before.
    expect([anyLive({ supervisor: "alive" }), anyLive({ supervisor: "unknown" }), anyLive({ supervisor: "dead" })]).toEqual([true, true, false]);
  });

  it("reads a list of names aloud", () => {
    expect([[], ["api"], ["api", "web"], ["api", "web", "docs"]].map(namesOf)).toEqual(["", "api", "api and web", "api, web and docs"]);
  });
});
