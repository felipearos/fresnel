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

// SQLSTATE classes whose message is safe to hand a loop: class 42 (syntax,
// undefined column or table, insufficient privilege) names the statement's
// own text and the schema, and 25006 is the read-only transaction's refusal.
// Every other message can quote a production value (`invalid input syntax for
// type integer: "<an email>"`), so it is withheld.
const CLASS_NAMES: Record<string, string> = {
  "22": "data exception",
  "23": "integrity constraint violation",
  "53": "insufficient resources",
  "54": "program limit exceeded",
  "08": "connection exception",
  "57": "operator intervention",
  XX: "internal error",
};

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

/**
 * What a loop may be told about a failed plan. Only the Postgres `message` of
 * a class 42 or 25006 error passes (URL-scrubbed, never `detail`, `where` or
 * `hint`); any other SQLSTATE is named by its class, and an error with no
 * SQLSTATE (a connection failure) only by its name, since its message can
 * carry host details.
 */
export function describeError(error: unknown, url: string): ExplainOutcome {
  const fields = typeof error === "object" && error !== null ? (error as { code?: unknown; message?: unknown; name?: unknown }) : {};
  const code = typeof fields.code === "string" ? fields.code : "";
  if (code === "57014") return { kind: "timeout" };
  if (!/^[0-9A-Z]{5}$/.test(code)) {
    const name = typeof fields.name === "string" && /^[A-Za-z_][\w.]{0,63}$/.test(fields.name) ? fields.name : "error";
    return { kind: "error", message: `could not reach the database (${name})` };
  }
  if (code.startsWith("42") || code === "25006") {
    const message = typeof fields.message === "string" ? fields.message : "";
    return { kind: "error", message: scrub(message, url) };
  }
  const className = CLASS_NAMES[code.slice(0, 2)] ?? "error";
  return { kind: "error", message: `Postgres error ${code} (${className}); the message is withheld because it can carry row values` };
}

export function postgresExplainer(
  url: string,
  options: { timeoutMs?: number; graceMs?: number } = {},
): Explainer & { close(): Promise<void> } {
  const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? STATEMENT_TIMEOUT_MS));
  const graceMs = Math.max(0, Math.floor(options.graceMs ?? CLIENT_GRACE_MS));
  const connect = () =>
    postgres(url, {
      max: 1,
      idle_timeout: 60,
      connect_timeout: 10,
      prepare: false,
      connection: { application_name: "ralph-prod-explain", statement_timeout: timeoutMs },
      onnotice: () => {},
    });
  let sql = connect();

  async function explain(explainSqlText: string, params: JsonScalar[]): Promise<ExplainOutcome> {
    const pool = sql;
    let query: { cancel(): unknown } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // postgres.js 3.4.7 sends `begin read only` for this option string, so
    // the transaction itself refuses a write whatever the statement guard let by.
    const work = pool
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
      .catch((error: unknown): ExplainOutcome => describeError(error, url));
    const guard = new Promise<ExplainOutcome>((resolve) => {
      timer = setTimeout(() => {
        const issued = query as { cancel(): unknown } | null;
        if (issued !== null) {
          try {
            // A cancel that rejects or throws leaves the server-side timeout
            // to end it; it must never surface as an unhandled rejection.
            Promise.resolve(issued.cancel()).catch(() => {});
          } catch {
            // As above.
          }
        } else {
          // Nothing to cancel yet (still connecting, in BEGIN or SET LOCAL,
          // or queued behind a stuck query on the one connection): drop the
          // pool so the late work dies with its connection instead of running
          // a plan after the caller was told "timeout", and start a fresh one.
          if (sql === pool) sql = connect();
          try {
            Promise.resolve(pool.end({ timeout: 0 })).catch(() => {});
          } catch {
            // The pool is unreachable either way.
          }
        }
        resolve({ kind: "timeout" });
      }, timeoutMs + graceMs);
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
