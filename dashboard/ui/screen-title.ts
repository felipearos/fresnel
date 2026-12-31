/**
 * What each screen is called: in the chrome's header (`screenTitle`) and in
 * the browser tab (`documentTitle`), from one list, so several open tabs can be
 * told apart (#618). A Settings tab leads with its section, and the landing,
 * which has no header, is named here for the tab alone. `App` is the only place that writes `document.title`.
 *
 * Pure, no React: the titles are tested in node, where app.tsx does not load.
 */
import type { OverviewPageId, Screen } from "./route-tree";
import { factorySection, projectSection } from "./settings-sections";

/** The titles of the sidebar's pages, and of Project, which is a phone's list of them. A page the route tree gains without a title here fails the typecheck. */
export const PAGE_TITLES: Record<"agents" | OverviewPageId, string> = {
  agents: "Agents",
  project: "Project",
  notifications: "Notifications",
  usage: "Usage",
  backlog: "Backlog",
  ci: "CI health",
  learnings: "Learnings",
  evals: "Evals",
  ownership: "Ownership",
  reconciliation: "Reconciliation",
  labels: "Labels",
};

/** The Settings pages of both scopes, in the sidebar, the crumb and the bare shell. */
export const SETTINGS_TITLE = "Settings";

/** The intake surface speaks to the channel's reporters, in Spanish; its headings use the same strings. */
export const INTAKE_TITLE = "Intake de reportes";
export const INTAKE_NOT_FOUND_TITLE = "Página no encontrada";

const DASHBOARD = "Ralph dashboard";

/** The screen's own title, as the header draws it. No default: a new kind of screen with no title must fail the typecheck. */
export function screenTitle(screen: Screen): string {
  switch (screen.page) {
    case "loop":
      return screen.name;
    case "states":
      return "States";
    case "factory":
      return "All projects";
    case "settings":
    case "host-settings":
      return SETTINGS_TITLE;
    case "landing":
      return "Open a project";
    case "intake":
      return INTAKE_TITLE;
    case "agents":
    case "project":
    case "notifications":
    case "usage":
    case "backlog":
    case "ci":
    case "learnings":
    case "evals":
    case "ownership":
    case "reconciliation":
    case "labels":
      return PAGE_TITLES[screen.page];
  }
}

/** The browser title: the most specific part first, since a narrow tab cuts the end. */
export function documentTitle(screen: Screen, project: string | null): string {
  switch (screen.page) {
    // The intake page stands outside the dashboard, so it does not carry its name.
    case "intake":
      return INTAKE_TITLE;
    // These belong to no project, whatever project the caller still remembers.
    case "factory":
    case "landing":
      return joined(screenTitle(screen));
    case "host-settings":
      return joined(factorySection(screen.section).title, "Factory settings");
    case "settings":
      return joined(projectSectionTitle(screen.section), project);
    default:
      return joined(screenTitle(screen), project);
  }
}

/** A section named like a page (Agents) says it is the settings one, or the two tabs would read the same. */
function projectSectionTitle(id: string): string {
  const { title } = projectSection(id);
  return Object.values(PAGE_TITLES).includes(title) ? `${title} settings` : title;
}

const joined = (...parts: (string | null)[]): string => [...parts, DASHBOARD].filter((part) => part !== null).join(" · ");
