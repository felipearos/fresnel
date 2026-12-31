#!/usr/bin/env bun
/**
 * The work open in other apps on this machine, and the tickets it is about,
 * for the dashboard's Backlog.
 *
 * A plugin may answer one more command beside `open-ticket`: `ticket-work`.
 * It names its app and lists what is open there: `{title, mark, work: [{name,
 * state, at, issues, pulls}]}`, where `state` is "working" while an agent runs
 * and "waiting" otherwise, and `issues` and `pulls` are web addresses. A plugin
 * without it answers "unknown hook" and is left out.
 *
 * It only reports. No loop runs this, and nothing here claims a ticket or
 * reads a loop's records. Every installed plugin is asked, as `open-ticket`'s are.
 *
 * Usage: ticket-work.ts list
 *
 * Prints one JSON document and always exits 0: an app that could not be read
 * is named in `problem`, and the others are still listed.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { projectRoot } from "../loop/paths";
import { availablePlugins, pluginsDir, runPlugin } from "./plugins";
import { markOf, type OpenerMark } from "./ticket-openers";

type Env = Record<string, string | undefined>;

export const TICKET_WORK_COMMAND = "ticket-work";
const TIMEOUT_MS = 5_000;

/** One thread or workspace, as a plugin lists it. */
export interface PluginWork {
  name: string;
  state: "working" | "waiting";
  /** When something last happened in it, ISO; null when the app does not say. */
  at: string | null;
  issues: string[];
  pulls: string[];
}

export interface TicketWork extends PluginWork {
  app: { id: string; title: string; mark: OpenerMark | null };
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const addresses = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === "string" && /^https?:\/\//.test(one)) : []);

/** A plugin's row, or null when it names no ticket and no pull request. */
function workOf(value: unknown): PluginWork | null {
  if (!isRecord(value)) return null;
  const issues = addresses(value.issues);
  const pulls = addresses(value.pulls);
  if (issues.length + pulls.length === 0) return null;
  return { name: text(value.name) ?? "Untitled", state: value.state === "working" ? "working" : "waiting", at: text(value.at), issues, pulls };
}

export function listTicketWork(root: string, env: Env = process.env): { work: TicketWork[]; problem: string | null } {
  const problems: string[] = [];
  const work = availablePlugins(pluginsDir(env)).flatMap((id): TicketWork[] => {
    const { ok, value, why } = runPlugin(root, id, TICKET_WORK_COMMAND, {}, env, TIMEOUT_MS);
    if (!ok) {
      if (!/unknown hook/.test(why ?? "")) problems.push(`${id}: ${why}`);
      return [];
    }
    const app = { id, title: text(value?.title) ?? id, mark: markOf(value?.mark) };
    const rows = Array.isArray(value?.work) ? value.work : [];
    return rows.map(workOf).filter((row) => row !== null).map((row) => ({ app, ...row }));
  });
  return { work, problem: problems.length === 0 ? null : problems.join("; ") };
}

/** `https://github.com/acme/shop` of a git remote, whichever way it is written; null when it is not a web host's. */
export function repoAddress(remote: string): string | null {
  const found = /^(?:https?:\/\/(?:[^@/]*@)?|ssh:\/\/(?:[^@/]*@)?|[^@/:]+@)([^/:]+)(?::\d+(?=\/))?[/:](.+?)(?:\.git)?\/?$/.exec(remote.trim());
  return found === null ? null : `https://${found[1]}/${found[2]}`;
}

/** The `origin` of the checkout at `folder`, a linked worktree too, read off git's files: this runs once per workspace. */
export function originOf(folder: string): string | null {
  try {
    const dot = join(folder, ".git");
    let gitDir = dot;
    if (!existsSync(join(dot, "config"))) {
      const link = /^gitdir:\s*(.+)$/m.exec(readFileSync(dot, "utf8"));
      if (link === null) return null;
      gitDir = resolve(folder, link[1]!);
      const common = join(gitDir, "commondir");
      gitDir = existsSync(common) ? resolve(gitDir, readFileSync(common, "utf8").trim()) : dirname(dirname(gitDir));
    }
    const origin = /\[remote "origin"\]([^[]*)/.exec(readFileSync(join(gitDir, "config"), "utf8"));
    const url = origin === null ? null : /^\s*url\s*=\s*(.+)$/m.exec(origin[1]!);
    return url === null ? null : repoAddress(url[1]!);
  } catch {
    return null;
  }
}

/** `#12` where a name writes a ticket: first, in brackets, or after a word like "fix"; not a colour or a count in the middle. */
const NUMBER_IN_NAME = /(?:^|[([]|\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?|implement|issue|ticket)\s+)#(\d{1,7})\b/gi;
/** A branch part that starts with the number, `issue-` before it or not. One digit (`2-factor`) and a date (`2026-12-cleanup`) are not a ticket's. */
const NUMBER_IN_BRANCH = /(?:^|\/)(?:issue-(\d{1,7})(?![\w.])|(\d{2,7})-(?!\d{1,2}(?:-|$)))/g;

/**
 * The tickets a name or a branch spells: `(#12)`, `12-fix-it`,
 * `someone/issue-12`. The weakest evidence there is, so a plugin uses it only
 * where neither a ticket nor a pull request is linked.
 */
export function namedIssues(repo: string | null, name: string, branch: string | null): string[] {
  if (repo === null) return [];
  const numbers = [...name.matchAll(NUMBER_IN_NAME), ...(branch ?? "").matchAll(NUMBER_IN_BRANCH)].map((found) => Number(found[1] ?? found[2]));
  return [...new Set(numbers)].filter((number) => number > 0).map((number) => `${repo}/issues/${number}`);
}

function main(argv: string[]): unknown {
  if (argv[0] !== "list") return { version: 1, work: [], problem: "usage: ticket-work.ts list" };
  return { version: 1, ...listTicketWork(process.env.RALPH_STATE_ROOT ?? projectRoot()) };
}

if (import.meta.main) {
  let output: unknown;
  try {
    output = main(process.argv.slice(2));
  } catch (error) {
    output = { version: 1, work: [], problem: error instanceof Error ? error.message : String(error) };
  }
  console.log(JSON.stringify(output));
}
