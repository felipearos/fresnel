/**
 * The two top-level reads of the registered projects as registry decisions (#355).
 *
 *   GET /api/projects                     every registered project, in registration order.
 *   GET /api/projects/health?selected=<id> every other project's health for the switcher.
 *
 * Both rows are global: `server.ts` dispatches them with the global scope
 * after it has read the registry, before any project is chosen. The selected
 * project is left out of the health (the page already polls its full
 * snapshot), as is a project with no health read; a health read that fails is
 * that project's unknown health, never an error. Without the deps both rows
 * are not served.
 */
import type { ProjectHealthView, ProjectsHealthView, ProjectsView, ProjectView } from "./contracts";
import { unknownHealth } from "./health";
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteWorld } from "./route-table";

/** One registered project's health read, as the switcher polls it. */
export interface ProjectHealthRead {
  id: string;
  /** Absent, the project is left out of the health. */
  health?: () => Promise<ProjectHealthView>;
}

export interface ProjectsGroupDeps {
  /** The registered projects, in registration order. */
  projects: () => readonly ProjectView[];
  /** Each registered project's health read, in registration order. */
  health: () => readonly ProjectHealthRead[];
}

type ProjectsRows = Pick<RouteWorld<LocalContext>, "GET /api/projects" | "GET /api/projects/health">;

export function projectsGroup(deps: ProjectsGroupDeps | undefined): ProjectsRows {
  if (deps === undefined) {
    return {
      "GET /api/projects": NOT_SERVED,
      "GET /api/projects/health": NOT_SERVED,
    };
  }
  const { projects, health } = deps;
  return {
    "GET /api/projects": () => ({ body: { projects: [...projects()] } satisfies ProjectsView }),
    "GET /api/projects/health": async ({ search }) => {
      const selected = search.get("selected");
      const others = health().filter((entry) => entry.id !== selected && entry.health !== undefined);
      const views = await Promise.all(
        others.map((entry) =>
          entry.health!().catch((error: unknown) =>
            unknownHealth(entry.id, new Date().toISOString(), error instanceof Error ? error.message : String(error)),
          ),
        ),
      );
      return { body: { selected, projects: views } satisfies ProjectsHealthView };
    },
  };
}
