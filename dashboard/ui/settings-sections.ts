/**
 * The Settings pages, in two scopes: the Factory's, set once for this machine
 * and every project on it (`/settings/<section>`), and each project's own
 * (`/p/<project>/settings/<section>`). The Settings sidebar lists both, so
 * which scope a change lands in is always on screen.
 *
 * Plain data, no React: the route tree, the sidebar and the pages read the
 * same list, and a section id the list does not know falls back to the
 * scope's first page rather than to a blank one (an old or mistyped link).
 */

export type FactorySectionId = "general" | "accounts" | "automations";
export type ProjectSectionId = "general" | "gates" | "worktrees" | "agents" | "connectors" | "prompts" | "danger";

export interface SettingsSection<Id extends string> {
  id: Id;
  title: string;
  /** One line under the page title: what the page sets. */
  blurb: string;
}

export const FACTORY_SECTIONS: readonly SettingsSection<FactorySectionId>[] = [
  { id: "general", title: "General", blurb: "Set once for this machine: every project and every browser on it reads it." },
  { id: "accounts", title: "Claude accounts", blurb: "The Claude logins this machine has. Each project picks from them on its Agents page." },
  { id: "automations", title: "Automations", blurb: "Scheduled loop actions and agent prompts. Each one reaches one project or every one." },
];

export const PROJECT_SECTIONS: readonly SettingsSection<ProjectSectionId>[] = [
  { id: "general", title: "General", blurb: "Its name, repository and base branch." },
  { id: "gates", title: "Gates", blurb: "Commands a loop runs to check its own work before it hands it off." },
  { id: "worktrees", title: "Worktrees", blurb: "Where agents work, and how a new worktree is set up." },
  { id: "agents", title: "Agents", blurb: "Which Claude account each agent runs on. Unset rows follow the project, and the project follows the machine login." },
  { id: "connectors", title: "Connectors", blurb: "The tracker, error monitoring, deploys, CI, chat, secrets and code review this project uses." },
  { id: "prompts", title: "Prompts", blurb: "What an agent of this project reads. Read only: a fragment changes by a PR to the project's .ralph folder." },
  { id: "danger", title: "Danger zone", blurb: "Removes the project from this dashboard." },
];

export const DEFAULT_SECTION = "general";

const pick = <Id extends string>(list: readonly SettingsSection<Id>[], id: string | undefined): SettingsSection<Id> =>
  list.find((section) => section.id === id) ?? list[0]!;

/** The Factory page a section id names; an unknown id is General. */
export const factorySection = (id: string | undefined): SettingsSection<FactorySectionId> => pick(FACTORY_SECTIONS, id);

/** The project page a section id names; an unknown id is General. */
export const projectSection = (id: string | undefined): SettingsSection<ProjectSectionId> => pick(PROJECT_SECTIONS, id);

/** Where a Factory section lives. */
export const factorySettingsPath = (section: FactorySectionId = "general"): string => `/settings/${section}`;

/** Where a project's section lives, below `/p/<project>`. */
export const projectSettingsRest = (section: ProjectSectionId = "general"): string => `/settings/${section}`;
