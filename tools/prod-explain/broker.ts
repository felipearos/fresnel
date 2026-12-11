/**
 * The prod-explain broker (#346): the one process that holds the read-only
 * production database URL. The operator starts it outside any loop; a loop's
 * client reaches it over a unix socket and sends only
 * `{ loop, ticket, statement, params }`, never a credential, and gets back a
 * plan or a refusal.
 *
 * This file is the library: the request handler (shape check, statement
 * guard, per-loop rate limit, one plan at a time, the audit line), the
 * unix-socket server and the paths both ends agree on. The URL never passes
 * through here: the `Explainer` the caller hands in holds it.
 */
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { checkStatement, explainSql, statementHash } from "./statement";

export type JsonScalar = string | number | boolean | null;

export type ExplainRequest = { loop: string; ticket: string | null; statement: string; params: unknown[] };

export type ExplainResponse =
  | { ok: true; plan: string }
  | { ok: false; kind: "refused" | "rate-limited" | "timeout" | "error"; message: string };

export type ExplainOutcome = { kind: "plan"; text: string } | { kind: "timeout" } | { kind: "error"; message: string };

export interface Explainer {
  explain(sql: string, params: JsonScalar[]): Promise<ExplainOutcome>;
}

/** How long one plan may run in production before Postgres cancels it. */
export const STATEMENT_TIMEOUT_MS = 10_000;

const HOUR_MS = 60 * 60 * 1000;
const MAX_STATEMENT_CHARS = 20_000;
const MAX_PARAMS = 100;
const LOOP_NAME = /^[a-z][a-z0-9-]{0,63}$/;
// A GitHub issue number or a Linear/Jira key (ABC-123).
const TICKET = /^(?:\d{1,12}|[A-Z][A-Z0-9]{0,9}-\d{1,9})$/;

type AuditOutcome = "plan" | "refused" | "rate-limited" | "timeout" | "error";

type AuditLine = {
  at: string;
  loop: string | null;
  ticket: string | null;
  statementHash: string | null;
  params: unknown;
  outcome: AuditOutcome;
  reason?: string;
  ms: number;
};

type Parsed = { ok: true; request: ExplainRequest & { params: JsonScalar[] } } | { ok: false; reason: string };

function isScalar(value: unknown): value is JsonScalar {
  return value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
}

function parseRequest(raw: unknown): Parsed {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, reason: "request is not a JSON object" };
  const body = raw as Record<string, unknown>;
  if (typeof body.loop !== "string" || !LOOP_NAME.test(body.loop)) {
    return { ok: false, reason: "loop must be a loop name ([a-z][a-z0-9-]*)" };
  }
  const ticket = body.ticket ?? null;
  if (ticket !== null && (typeof ticket !== "string" || !TICKET.test(ticket))) {
    return { ok: false, reason: "ticket must be null, an issue number or a key like ABC-123" };
  }
  if (typeof body.statement !== "string") return { ok: false, reason: "statement must be a string" };
  if (body.statement.length > MAX_STATEMENT_CHARS) {
    return { ok: false, reason: `statement is longer than ${MAX_STATEMENT_CHARS} characters` };
  }
  const params = body.params ?? [];
  if (!Array.isArray(params)) return { ok: false, reason: "params must be an array" };
  if (params.length > MAX_PARAMS) return { ok: false, reason: `more than ${MAX_PARAMS} params` };
  if (!params.every(isScalar)) return { ok: false, reason: "each param must be a string, number, boolean or null" };
  return { ok: true, request: { loop: body.loop, ticket, statement: body.statement, params } };
}

// What the audit may say about a request it could not parse: the fields that
// are of the right type, nothing else.
function auditFields(raw: unknown): Pick<AuditLine, "loop" | "ticket" | "statementHash" | "params"> {
  const body = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  return {
    loop: typeof body.loop === "string" ? body.loop.slice(0, 64) : null,
    ticket: typeof body.ticket === "string" ? body.ticket.slice(0, 32) : null,
    statementHash: typeof body.statement === "string" ? statementHash(body.statement) : null,
    params: Array.isArray(body.params) && body.params.length <= MAX_PARAMS && body.params.every(isScalar) ? body.params : null,
  };
}

function appendAudit(auditFile: string, line: AuditLine): void {
  try {
    mkdirSync(dirname(auditFile), { recursive: true, mode: 0o700 });
    appendFileSync(auditFile, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch (error) {
    // House rule 1: a full disk or a read-only state dir must not stop the
    // broker answering; the operator sees it on the broker's stderr.
    console.error(`prod-explain: could not write the audit line to ${auditFile}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function createBroker(deps: {
  explainer: Explainer;
  plansPerHour: number;
  auditFile: string;
  now?: () => number;
}): { handle(raw: unknown): Promise<ExplainResponse> } {
  const now = deps.now ?? Date.now;
  // Plan start times per loop, oldest first, within the last hour.
  const plans = new Map<string, number[]>();
  // One plan at a time: production is not ours to load, so each request
  // waits for the one before it.
  let queue: Promise<unknown> = Promise.resolve();

  async function run(raw: unknown, startedAt: number): Promise<ExplainResponse> {
    const finish = (response: ExplainResponse, outcome: AuditOutcome, fields: ReturnType<typeof auditFields>, reason?: string): ExplainResponse => {
      appendAudit(deps.auditFile, {
        at: new Date(now()).toISOString(),
        ...fields,
        outcome,
        ...(reason === undefined ? {} : { reason }),
        ms: Math.max(0, now() - startedAt),
      });
      return response;
    };

    const parsed = parseRequest(raw);
    if (!parsed.ok) {
      return finish({ ok: false, kind: "refused", message: parsed.reason }, "refused", auditFields(raw), parsed.reason);
    }
    const request = parsed.request;
    const fields = {
      loop: request.loop,
      ticket: request.ticket,
      statementHash: statementHash(request.statement),
      params: request.params,
    };

    const verdict = checkStatement(request.statement);
    if (!verdict.ok) {
      return finish({ ok: false, kind: "refused", message: verdict.reason }, "refused", fields, verdict.reason);
    }

    const at = now();
    const recent = (plans.get(request.loop) ?? []).filter((time) => time > at - HOUR_MS);
    plans.set(request.loop, recent);
    if (recent.length >= deps.plansPerHour) {
      const oldest = recent[0];
      const nextAt = new Date((oldest ?? at) + HOUR_MS).toISOString();
      const message = `loop ${request.loop} has used its ${deps.plansPerHour} plans this hour; the next is allowed at ${nextAt}`;
      return finish({ ok: false, kind: "rate-limited", message }, "rate-limited", fields, message);
    }
    recent.push(at);

    const outcome = await deps.explainer.explain(explainSql(verdict.statement), request.params);
    if (outcome.kind === "plan") return finish({ ok: true, plan: outcome.text }, "plan", fields);
    if (outcome.kind === "timeout") {
      const message = `the plan did not finish within the statement timeout`;
      return finish({ ok: false, kind: "timeout", message }, "timeout", fields, message);
    }
    return finish({ ok: false, kind: "error", message: outcome.message }, "error", fields, outcome.message);
  }

  return {
    handle(raw: unknown): Promise<ExplainResponse> {
      const startedAt = now();
      const result = queue.then(() => run(raw, startedAt)).catch((error: unknown): ExplainResponse => {
        const message = error instanceof Error ? error.message : String(error);
        try {
          appendAudit(deps.auditFile, { at: new Date().toISOString(), ...auditFields(raw), outcome: "error", reason: message, ms: 0 });
        } catch {
          // appendAudit already swallows; this guards auditFields on a hostile object.
        }
        return { ok: false, kind: "error", message };
      });
      queue = result;
      return result;
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export async function serveBroker(
  socketPath: string,
  broker: { handle(raw: unknown): Promise<ExplainResponse> },
): Promise<{ close(): Promise<void> }> {
  const dir = dirname(socketPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  if (existsSync(socketPath)) {
    // Only a leftover socket is ours to remove; anything else at the path is
    // the operator's and stays.
    if (!lstatSync(socketPath).isSocket()) throw new Error(`${socketPath} exists and is not a socket`);
    unlinkSync(socketPath);
  }

  const server = Bun.serve({
    unix: socketPath,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method !== "POST" || url.pathname !== "/explain") return json({ error: "not found" }, 404);
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ ok: false, kind: "refused", message: "body is not JSON" } satisfies ExplainResponse, 400);
      }
      return json(await broker.handle(body));
    },
  });
  chmodSync(socketPath, 0o600);

  return {
    async close(): Promise<void> {
      await server.stop(true);
      try {
        unlinkSync(socketPath);
      } catch {
        // Already gone: nothing to clean.
      }
    },
  };
}

function stateHome(env: Record<string, string | undefined>): string {
  return env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state");
}

// A unix socket path is limited to ~104 bytes, so a long project id is cut
// and hashed rather than spelled out.
function safeProjectId(projectId: string): string {
  const clean = projectId.replace(/[^A-Za-z0-9._-]/g, "_");
  if (clean.length <= 40 && clean !== "" && clean !== "." && clean !== "..") return clean;
  const hash = createHash("sha256").update(projectId).digest("hex").slice(0, 12);
  return `${clean.slice(0, 24)}-${hash}`;
}

export function brokerSocketPath(projectId: string, env: Record<string, string | undefined> = process.env): string {
  const dir = env.XDG_RUNTIME_DIR ? join(env.XDG_RUNTIME_DIR, "ralph") : join(stateHome(env), "ralph", "run");
  return join(dir, `prod-explain-${safeProjectId(projectId)}.sock`);
}

export function auditFilePath(projectId: string, env: Record<string, string | undefined> = process.env): string {
  return join(stateHome(env), "ralph", "prod-explain", `${safeProjectId(projectId)}.jsonl`);
}
