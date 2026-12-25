/**
 * What the menu of Settings pages on a phone lists (#1038), without drawing
 * it: the scope of the page on screen first, the other one after it, and the
 * projects that are one step further away.
 */
import type { ProjectView } from "../contracts";
import type { SectionChanges } from "./settings-changes";
import { pagePath, projectName } from "./project-model";
import { FACTORY_SECTIONS, factorySection, PROJECT_SECTIONS, projectSection, type FactorySectionId, type ProjectSectionId } from "./settings-sections";

/** Where the page on screen sits: a Factory section, or a section of one project. */
export type SettingsPlace = { scope: "factory"; section: string } | { scope: "project"; project: string; section: string };

export interface SettingsMenuRow {
  id: FactorySectionId | ProjectSectionId;
  title: string;
  href: string;
  current: boolean;
  /** Edits of this section that were not sent; 0 for none. */
  unsent: number;
  danger: boolean;
}

export interface SettingsMenuScope {
  kind: "factory" | "project";
  title: string;
  rows: SettingsMenuRow[];
}

export interface SettingsMenu {
  /** The scope of the page on screen first. */
  scopes: SettingsMenuScope[];
  /** Every project but the one in `scopes`. */
  others: { id: string; name: string; href: string }[];
}

export interface SettingsMenuInput {
  place: SettingsPlace;
  /** The open project, or on a Factory page the one used last; null when there is none. */
  project: string | null;
  /** Null while the list is not read. */
  projects: readonly ProjectView[] | null;
  changes: SectionChanges;
}

const sectionPath = (project: string, section: ProjectSectionId): string => pagePath(project, `/settings/${section}`);

/** The two parts of the page's title: its scope and its section. */
export function settingsPlaceTitle(place: SettingsPlace, projects: readonly ProjectView[] | null): { scope: string; section: string } {
  return place.scope === "factory"
    ? { scope: "Factory", section: factorySection(place.section).title }
    : { scope: projectName(projects, place.project), section: projectSection(place.section).title };
}

export function settingsMenu({ place, project, projects, changes }: SettingsMenuInput): SettingsMenu {
  const factory: SettingsMenuScope = {
    kind: "factory",
    title: "Factory, all projects",
    rows: FACTORY_SECTIONS.map(({ id, title }) => ({
      id,
      title,
      href: `/settings/${id}`,
      current: place.scope === "factory" && factorySection(place.section).id === id,
      unsent: 0,
      danger: false,
    })),
  };
  const shown = place.scope === "project" ? place.project : project;
  if (shown === null) return { scopes: [factory], others: [] };

  // Only a project page holds a project's draft: from a Factory page there is none to count.
  const open = place.scope === "project";
  const section = projectSection(place.section).id;
  const own: SettingsMenuScope = {
    kind: "project",
    title: projectName(projects, shown),
    rows: PROJECT_SECTIONS.map(({ id, title }) => ({
      id,
      title,
      href: sectionPath(shown, id),
      current: open && section === id,
      unsent: open ? (changes[id] ?? 0) : 0,
      danger: id === "danger",
    })),
  };
  return {
    scopes: open ? [own, factory] : [factory, own],
    // The same section there; a Factory section no project has falls back to General.
    others: (projects ?? []).filter(({ id }) => id !== shown).map(({ id }) => ({ id, name: projectName(projects, id), href: sectionPath(id, section) })),
  };
}
