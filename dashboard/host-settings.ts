/**
 * The host's dashboard settings: values that belong to the machine rather than
 * to one project: the time zone every page shows times in, the memory
 * limit all of its loops share, and whether the Backlog marks the tickets open
 * in other apps.
 *
 * They live at `ralph/host-settings.json` under the XDG config home (`~/.config`
 * by default) as `{ "version": 1, "timeZone": …, "loopMemory": …, "ticketApps": … }`. A read
 * fails open: a missing, unreadable or malformed file reads as the defaults,
 * because a bad settings file must never take the page down, and each field
 * falls back on its own, so one bad value does not lose the other. A write
 * changes only the fields it is asked to and keeps what a read gives for the
 * rest. It is a temp file in the same directory and an atomic rename, so a
 * reader never sees half a file.
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Env, HostSettingsRequest, HostSettingsView } from "./contracts";
import { loopMemoryProblems, readLoopMemory } from "./loop-memory";

/** A setting the write refused: the route answers it 400. */
export class HostSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostSettingsError";
  }
}

const DEFAULTS: HostSettingsView = { version: 1, timeZone: null, loopMemory: null, ticketApps: true };

/** `$XDG_CONFIG_HOME/ralph/host-settings.json`, else `~/.config/ralph/host-settings.json`. */
export function hostSettingsFile(env: Env): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg ? xdg : join(env.HOME?.trim() || "/", ".config");
  return join(base, "ralph", "host-settings.json");
}

/**
 * The runtime's spelling of an IANA zone, or null when it is not one. Intl is
 * the judge because it is what the pages format with: a zone it accepts here
 * is one the browser can render.
 */
export function canonicalTimeZone(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** The stored settings, or the default for each one missing or malformed. Never throws. */
export function readHostSettings(env: Env): HostSettingsView {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(hostSettingsFile(env), "utf8")) as unknown;
  } catch {
    return { ...DEFAULTS };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ...DEFAULTS };
  const fields = parsed as Record<string, unknown>;
  if (fields.version !== 1) return { ...DEFAULTS };
  return { version: 1, timeZone: canonicalTimeZone(fields.timeZone), loopMemory: readLoopMemory(fields.loopMemory), ticketApps: fields.ticketApps !== false };
}

/**
 * `current` with the fields `request` carries changed. Throws
 * `HostSettingsError` for a zone this runtime does not know or a memory limit
 * out of range. Pure, so the design preview merges and refuses as the store does.
 */
export function mergeHostSettings(current: HostSettingsView, request: HostSettingsRequest): HostSettingsView {
  const merged = { ...current };
  if (request.timeZone !== undefined) {
    merged.timeZone = request.timeZone === null ? null : canonicalTimeZone(request.timeZone);
    if (request.timeZone !== null && merged.timeZone === null) {
      throw new HostSettingsError(`'${String(request.timeZone)}' is not a known time zone`);
    }
  }
  if (request.loopMemory !== undefined) {
    if (request.loopMemory !== null && request.loopMemory !== "off") {
      const problems = loopMemoryProblems(request.loopMemory);
      if (problems.length > 0) throw new HostSettingsError(problems.join(" "));
    }
    merged.loopMemory = readLoopMemory(request.loopMemory);
  }
  if (request.ticketApps !== undefined) merged.ticketApps = request.ticketApps;
  return merged;
}

/**
 * Store the fields `request` carries and return what a read now answers.
 * Throws `HostSettingsError` for a value `mergeHostSettings` refuses, leaving
 * the file as it was; an fs failure throws as itself.
 */
export function writeHostSettings(env: Env, request: HostSettingsRequest): HostSettingsView {
  const view = mergeHostSettings(readHostSettings(env), request);
  const file = hostSettingsFile(env);
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(view, null, 2)}\n`);
    renameSync(temp, file);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // The temp file never landed; nothing to clean.
    }
    throw error;
  }
  return view;
}
