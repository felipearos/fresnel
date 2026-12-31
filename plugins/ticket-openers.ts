#!/usr/bin/env bun
/**
 * Opening a ticket in another app, through the plugin for that app.
 *
 * A plugin may answer one more command beside its hooks and `doctor`:
 * `open-ticket`. Asked `{mode: "probe"}` it says how it names its app,
 * the app's mark if it has one, and whether the app is on this host; asked `{mode: "open", ticket}` it shows the
 * ticket there. A plugin without it answers "unknown hook" and is left out.
 *
 * Every installed plugin is asked, not only the project's enabled ones:
 * enabling one is about what the loops tell it, and this is the operator
 * opening their own app. No loop runs this, and nothing here reads or writes
 * a loop's records.
 *
 * Usage:
 *   ticket-openers.ts list
 *   ticket-openers.ts open --plugin <name>   {"ref","title","url"} on stdin
 *
 * Prints one JSON document and always exits 0: a refusal is its `problem`.
 */
import { readFileSync } from "node:fs";

import { projectRoot } from "../loop/paths";
import { availablePlugins, pluginsDir, runPlugin } from "./plugins";

type Env = Record<string, string | undefined>;

export const OPEN_TICKET_COMMAND = "open-ticket";

const PROBE_TIMEOUT_MS = 5_000;
/** A new workspace may fetch the repository first. */
const OPEN_TIMEOUT_MS = 150_000;

export interface TicketRef {
  /** As the tracker spells it: `#12`, `ENG-12`. */
  ref: string;
  title: string;
  url: string;
}

/** An app's icon as one SVG path, drawn in the menu's own colour. */
export interface OpenerMark {
  viewBox: string;
  path: string;
}

export interface TicketOpener {
  id: string;
  title: string;
  mark: OpenerMark | null;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

export function markOf(value: unknown): OpenerMark | null {
  const { viewBox, path } = (value ?? {}) as Record<string, unknown>;
  const box = text(viewBox);
  const drawn = text(path);
  return box === null || drawn === null ? null : { viewBox: box, path: drawn };
}

/** The plugins that can open a ticket on this host, by name. */
export function listOpeners(root: string, env: Env = process.env): TicketOpener[] {
  return availablePlugins(pluginsDir(env)).flatMap((id): TicketOpener[] => {
    const { ok, value } = runPlugin(root, id, OPEN_TICKET_COMMAND, { mode: "probe" }, env, PROBE_TIMEOUT_MS);
    return ok && value?.available === true ? [{ id, title: text(value.title) ?? id, mark: markOf(value.mark) }] : [];
  });
}

/** Only a web address reaches a plugin: it becomes an argument of the app's own command. */
export function parseTicket(raw: string): TicketRef | null {
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    const url = text(value?.url);
    if (url === null || !/^https?:$/.test(new URL(url).protocol)) return null;
    return { ref: text(value?.ref) ?? "", title: text(value?.title) ?? "", url };
  } catch {
    return null;
  }
}

/** Null when it opened, else why it did not. */
export function openTicket(root: string, id: string, ticket: TicketRef, env: Env = process.env): string | null {
  if (!availablePlugins(pluginsDir(env)).includes(id)) return `no plugin '${id}' is installed`;
  const ran = runPlugin(root, id, OPEN_TICKET_COMMAND, { mode: "open", ticket }, env, OPEN_TIMEOUT_MS);
  return ran.ok ? null : ran.why;
}

function main(argv: string[]): unknown {
  const root = process.env.RALPH_STATE_ROOT ?? projectRoot();
  if (argv[0] === "list") return { version: 1, openers: listOpeners(root), problem: null };
  if (argv[0] !== "open") return { version: 1, problem: "usage: ticket-openers.ts list | open --plugin <name>" };
  const at = argv.indexOf("--plugin");
  const id = at === -1 ? undefined : argv[at + 1];
  if (id === undefined) return { version: 1, problem: "open names its plugin with --plugin" };
  const ticket = parseTicket(readFileSync(0, "utf8"));
  if (ticket === null) return { version: 1, problem: "the ticket has no web address to open" };
  return { version: 1, problem: openTicket(root, id, ticket) };
}

if (import.meta.main) {
  let output: unknown;
  try {
    output = main(process.argv.slice(2));
  } catch (error) {
    output = { version: 1, problem: error instanceof Error ? error.message : String(error) };
  }
  console.log(JSON.stringify(output));
}
