import { describe, expect, it } from "vitest";
import type { ProjectHealthView, ProjectsHealthView, ProjectsView } from "./contracts";
import { projectsGroup, type ProjectHealthRead } from "./projects-group";
import { NOT_SERVED, ROUTE_TABLE, routeIdOf, type RouteAnswer, type RouteRow } from "./route-table";

const rowOf = (id: string): RouteRow => ROUTE_TABLE.find((entry) => routeIdOf(entry) === id)!;

const healthy = (project: string): ProjectHealthView => ({
  project,
  readAt: "2026-12-11T00:00:00.000Z",
  health: "idle",
  needsYou: 0,
  needs: [],
  loops: 0,
  running: 0,
  problem: null,
});

const project = (id: string) => ({ id, path: `/${id}`, addedAt: "", source: "local" as const });

function group(reads: readonly ProjectHealthRead[]) {
  return projectsGroup({ projects: () => reads.map((read) => project(read.id)), health: () => reads });
}

async function healthBody(reads: readonly ProjectHealthRead[], query: string): Promise<ProjectsHealthView> {
  const handler = group(reads)["GET /api/projects/health"];
  if (typeof handler !== "function") throw new Error("the health row is not a handler");
  const search = new URLSearchParams(query);
  const answer = (await handler({ row: rowOf("GET /api/projects/health"), params: {}, loop: "", search, context: { request: new Request("http://127.0.0.1/") } })) as RouteAnswer<ProjectsHealthView>;
  return answer.body;
}

describe("the projects group", () => {
  it("does not serve its rows without the registry's reads", () => {
    const unconfigured = projectsGroup(undefined);
    expect(unconfigured["GET /api/projects"]).toBe(NOT_SERVED);
    expect(unconfigured["GET /api/projects/health"]).toBe(NOT_SERVED);
  });

  it("lists the registered projects in registration order", async () => {
    const handler = group([{ id: "alpha" }, { id: "beta" }])["GET /api/projects"];
    if (typeof handler !== "function") throw new Error("the list row is not a handler");
    const answer = (await handler({ row: rowOf("GET /api/projects"), params: {}, loop: "", search: new URLSearchParams(), context: { request: new Request("http://127.0.0.1/") } })) as RouteAnswer<ProjectsView>;
    expect(answer.body.projects.map((entry) => entry.id)).toEqual(["alpha", "beta"]);
  });

  it("leaves out the selected project and a project with no health read", async () => {
    const body = await healthBody(
      [{ id: "alpha", health: async () => healthy("alpha") }, { id: "beta", health: async () => healthy("beta") }, { id: "gamma" }],
      "selected=alpha",
    );
    expect(body.selected).toBe("alpha");
    expect(body.projects.map((view) => view.project)).toEqual(["beta"]);
  });

  it("answers a failing health read as that project's unknown health", async () => {
    const body = await healthBody([{ id: "alpha", health: () => Promise.reject(new Error("config.json is invalid")) }], "");
    expect(body.selected).toBeNull();
    expect(body.projects).toHaveLength(1);
    expect(body.projects[0]).toMatchObject({ project: "alpha", health: "unknown", problem: "config.json is invalid" });
  });
});
