/**
 * What one device is sent (#873): which kinds of alert, and of which projects.
 *
 * A device keeps only what it changed. A kind it never touched follows the
 * catalogue (`push/kinds.ts`), so a kind added later has its own default on
 * every device, and with no project list it hears of every project, the ones
 * added later included.
 *
 * A stored choice is read tolerantly: what cannot be understood counts as the
 * default, because a device that falls silent over a broken field is worse
 * than one alert too many. A request is read strictly.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { NotificationKind } from "../loop/push-notification";
import { PROJECT_ID, currentProjectId, projectIdFor } from "../loop/project-id";
import { membershipOf } from "../projects/project-file";
import { ALERT_KINDS, HOST_KINDS } from "./kinds";

export interface Choices {
  /** Only the kinds that differ from their default. */
  kinds: Partial<Record<NotificationKind, boolean>>;
  /** Null for every project, new ones included. */
  projects: string[] | null;
}

/** A change to the choices: what it does not name stays as it is. */
export type ChoicesChange = Partial<Choices>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isAlertKind = (kind: string): kind is NotificationKind => Object.hasOwn(ALERT_KINDS, kind);

const isProjectId = (value: unknown): value is string => typeof value === "string" && PROJECT_ID.test(value);

/** The kinds that differ from their default, out of `kinds`. */
const changedKinds = (kinds: Choices["kinds"]): Choices["kinds"] =>
  Object.fromEntries(Object.entries(kinds).filter(([kind, on]) => isAlertKind(kind) && ALERT_KINDS[kind].on !== on));

/** The choices a device's file holds. Never throws. */
export function storedChoices(value: unknown): Choices {
  const { kinds, projects } = isRecord(value) ? value : {};
  const readable = isRecord(kinds) ? Object.entries(kinds).filter(([, on]) => typeof on === "boolean") : [];
  const ids = Array.isArray(projects) ? [...new Set(projects.filter(isProjectId))] : [];
  return { kinds: changedKinds(Object.fromEntries(readable)), projects: ids.length === 0 ? null : ids };
}

/** What a change asks for, or why it is refused. No refusal quotes a value: it may be one pasted in the wrong place. */
export function parseChange(value: unknown, hostProjects: readonly string[] | null): ChoicesChange | { problem: string } {
  if (!isRecord(value)) return { problem: "a choice must be a JSON object" };
  if (Object.keys(value).some((key) => key !== "kinds" && key !== "projects")) return { problem: "a choice takes only 'kinds' and 'projects'" };
  const { kinds, projects } = value;
  if (kinds === undefined && projects === undefined) return { problem: "a choice needs 'kinds' or 'projects'" };
  const change: ChoicesChange = {};
  if (kinds !== undefined) {
    if (!isRecord(kinds) || Object.values(kinds).some((on) => typeof on !== "boolean")) return { problem: "'kinds' must give true or false for each kind" };
    if (!Object.keys(kinds).every(isAlertKind)) return { problem: "'kinds' names a kind of alert that does not exist" };
    change.kinds = kinds as Choices["kinds"];
  }
  if (projects === null) change.projects = null;
  else if (projects !== undefined) {
    if (!Array.isArray(projects) || projects.length === 0) return { problem: "'projects' must be a list with at least one project, or null for all of them" };
    if (hostProjects === null) return { problem: "the host's project list cannot be read, so no project can be chosen" };
    if (!projects.every((id) => hostProjects.includes(id))) return { problem: "'projects' names a project this host does not have" };
    change.projects = [...new Set(projects as string[])];
  }
  return change;
}

export const changed = (choices: Choices, change: ChoicesChange): Choices => ({
  kinds: changedKinds({ ...choices.kinds, ...change.kinds }),
  projects: change.projects === undefined ? choices.projects : change.projects,
});

/** Whether a device gets an alert of this kind from this project. */
export const wants = ({ kinds, projects }: Choices, kind: NotificationKind, project: string): boolean =>
  (kinds[kind] ?? ALERT_KINDS[kind].on) && (projects === null || HOST_KINDS.has(kind) || projects.includes(project));

interface HostProject {
  id: string;
  path: unknown;
}

/**
 * The projects on this host, as the dashboard's registry
 * (`dashboard/projects.ts`) keeps them, or null when it cannot be read.
 */
function registry(env: Record<string, string | undefined>): HostProject[] | null {
  try {
    const config = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
    const entries: unknown = JSON.parse(readFileSync(join(config, "ralph", "projects.json"), "utf8"));
    return Array.isArray(entries) ? entries.flatMap((entry) => (isRecord(entry) && isProjectId(entry.id) ? [{ id: entry.id, path: entry.path }] : [])) : null;
  } catch {
    return null;
  }
}

/** Their ids, or null when the registry cannot be read. */
export const hostProjects = (env: Record<string, string | undefined> = process.env): string[] | null => registry(env)?.map(({ id }) => id) ?? null;

/**
 * The id a checkout's project has in the registry, which is what a device
 * chose. A loop the dashboard started was told it. One started by hand or by an
 * automation was not, and its folder's name is another project's id when two
 * repositories share that name.
 */
export function registeredProject(root: string, env: Record<string, string | undefined> = process.env): string {
  // A clone that is one of a project's repositories is that project, whatever its folder is called (#922).
  const membership = membershipOf(root, env);
  if (membership.kind !== "none" && membership.marker !== null) return membership.marker.project;
  if (env.RALPH_PROJECT_ID?.trim()) return currentProjectId(root, env);
  const { id, path } = projectIdFor(root);
  return registry(env)?.find((entry) => entry.path === path)?.id ?? id;
}
