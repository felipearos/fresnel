/**
 * The broker's Postgres explainer (#346): runs one `EXPLAIN (ANALYZE,
 * BUFFERS)` in a read-only transaction under a statement timeout and returns
 * the plan text. It is the only code that holds the connection URL, and it
 * scrubs that URL out of every error it hands back, since the error reaches a
 * loop.
 */
import postgres from "postgres";

import { STATEMENT_TIMEOUT_MS, type Explainer, type ExplainOutcome, type JsonScalar } from "./broker";

// How long past the server-side timeout the client waits before it cancels
// the query itself: a dead connection must not hang the broker (house rule 1).
const CLIENT_GRACE_MS = 5_000;

const POSTGRES_URL = /postgres(?:ql)?:\/\/\S+/gi;

function scrub(message: string, url: string): string {
  let clean = message.split(url).join("[redacted]").replace(POSTGRES_URL, "[redacted]");
  try {
    const password = decodeURIComponent(new URL(url).password);
    if (password.length >= 4) clean = clean.split(password).join("[redacted]");
  } catch {
    // Not a parseable URL: the literal and pattern scrubs above still ran.
  }
  return clean;
}

export function postgresExplainer(url: string, options: { timeoutMs?: number } = {}): Explainer & { close(): Promise<void> } {
  const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? STATEMENT_TIMEOUT_MS));
  const sql = postgres(url, {
    max: 1,
    idle_timeout: 60,
    connect_timeout: 10,
    prepare: false,
    connection: { application_name: "ralph-prod-explain", statement_timeout: timeoutMs },
    onnotice: () => {},
  });

  async function explain(explainSqlText: string, params: JsonScalar[]): Promise<ExplainOutcome> {
    let query: { cancel(): unknown } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // postgres.js 3.4.7 sends `begin read only` for this option string, so
    // the transaction itself refuses a write whatever the statement guard let by.
    const work = sql
      .begin("read only", async (tx) => {
        await tx.unsafe(`SET LOCAL statement_timeout = ${timeoutMs}`);
        const pending = tx.unsafe(explainSqlText, params as postgres.ParameterOrJSON<never>[]);
        query = pending;
        return await pending;
      })
      .then((rows): ExplainOutcome => {
        const text = rows.map((row) => String((row as Record<string, unknown>)["QUERY PLAN"] ?? "")).join("\n");
        return { kind: "plan", text };
      })
      .catch((error: unknown): ExplainOutcome => {
        const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
        if (code === "57014") return { kind: "timeout" };
        const message = error instanceof Error ? error.message : String(error);
        return { kind: "error", message: scrub(message, url) };
      });
    const guard = new Promise<ExplainOutcome>((resolve) => {
      timer = setTimeout(() => {
        try {
          (query as { cancel(): unknown } | null)?.cancel();
        } catch {
          // A cancel that fails leaves the server-side timeout to end it.
        }
        resolve({ kind: "timeout" });
      }, timeoutMs + CLIENT_GRACE_MS);
    });
    try {
      return await Promise.race([work, guard]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    explain,
    async close(): Promise<void> {
      await sql.end({ timeout: 5 });
    },
  };
}
