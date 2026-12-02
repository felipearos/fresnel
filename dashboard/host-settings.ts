/**
 * The host's dashboard settings: values that belong to the machine rather than
 * to one project, such as the time zone every page shows times in.
 *
 * They live at `ralph/host-settings.json` under the XDG config home (`~/.config`
 * by default) as `{ "version": 1, "timeZone": … }`. A read fails open: a
 * missing, unreadable or malformed file, or a zone this runtime does not know,
 * reads as Automatic, because a bad settings file must never take the page
 * down. A write is a temp file in the same directory and an atomic rename, so
 * a reader never sees half a file.
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Env, HostSettingsRequest, HostSettingsView } from "./contracts";

/** A setting the write refused: the route answers it 400. */
export class HostSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostSettingsError";
  }
}

const AUTOMATIC: HostSettingsView = { version: 1, timeZone: null };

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

/** The stored settings, or Automatic for anything missing or malformed. Never throws. */
export function readHostSettings(env: Env): HostSettingsView {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(hostSettingsFile(env), "utf8")) as unknown;
  } catch {
    return { ...AUTOMATIC };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ...AUTOMATIC };
  const fields = parsed as Record<string, unknown>;
  if (fields.version !== 1) return { ...AUTOMATIC };
  return { version: 1, timeZone: canonicalTimeZone(fields.timeZone) };
}

/**
 * Store the settings and return what a read now answers. Throws
 * `HostSettingsError` for a zone this runtime does not know, leaving the file
 * as it was; an fs failure throws as itself.
 */
export function writeHostSettings(env: Env, request: HostSettingsRequest): HostSettingsView {
  let timeZone: string | null = null;
  if (request.timeZone !== null) {
    timeZone = canonicalTimeZone(request.timeZone);
    if (timeZone === null) throw new HostSettingsError(`'${String(request.timeZone)}' is not a known time zone`);
  }
  const view: HostSettingsView = { version: 1, timeZone };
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
