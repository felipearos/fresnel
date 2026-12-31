/**
 * T3 Code's open threads and the tickets they are about.
 *
 * T3 Code's own CLI refuses to run beside an app of another version, so its
 * database is read instead, and only read. The tables are T3 Code's to change:
 * a version that moves them makes the query fail, which the caller reports, and
 * the dashboard then shows no thread.
 */
import { join } from "node:path";

import { namedIssues, originOf, type PluginWork } from "../ticket-work";

/** One open thread, as `OPEN_THREADS` selects it. */
export interface ThreadRow {
  title: string;
  /** The thread's JSON arrays, as text; null when it has none. */
  issues: string | null;
  pulls: string | null;
  branch: string | null;
  folder: string | null;
  working: number;
  at: string | null;
}

/** Threads the operator started and has not put away: not archived, settled, snoozed or a subagent's. `?1` is now. */
export const OPEN_THREADS = `
  SELECT t.title AS title,
         json_extract(t.payload_json, '$.issues') AS issues,
         json_extract(t.payload_json, '$.pullRequests') AS pulls,
         json_extract(t.payload_json, '$.branch') AS branch,
         coalesce(json_extract(t.payload_json, '$.worktreePath'), p.workspace_root) AS folder,
         EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r
                 WHERE r.thread_id = t.thread_id AND r.status IN ('queued', 'preparing', 'starting', 'running')) AS working,
         (SELECT max(coalesce(r.completed_at, r.requested_at)) FROM orchestration_v2_projection_runs r
          WHERE r.thread_id = t.thread_id) AS at
  FROM orchestration_v2_projection_threads t
  LEFT JOIN projection_projects p ON p.project_id = t.project_id
  WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
    AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL
    AND json_extract(t.payload_json, '$.settledAt') IS NULL
    AND coalesce(json_extract(t.payload_json, '$.snoozedUntil'), '') <= ?1`;

export const databasePath = (env: NodeJS.ProcessEnv = process.env): string =>
  join(env.T3CODE_HOME?.trim() || join(env.HOME ?? "/", ".t3"), "userdata", "statev2.sqlite");

const urls = (raw: string | null): string[] => {
  try {
    const rows: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(rows) ? rows.flatMap((row: { url?: unknown } | null) => (typeof row?.url === "string" ? [row.url] : [])) : [];
  } catch {
    return [];
  }
};

export function workOfThreads(rows: readonly ThreadRow[], origin: (folder: string) => string | null = originOf): PluginWork[] {
  return rows.map((row) => {
    const linked = urls(row.issues);
    const pulls = urls(row.pulls);
    const issues = linked.length + pulls.length > 0 ? linked : namedIssues(row.folder === null ? null : origin(row.folder), row.title, row.branch);
    return { name: row.title, state: row.working ? "working" : "waiting", at: row.at, issues, pulls };
  });
}
