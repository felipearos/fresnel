/**
 * `bun tools/prod-explain.ts` — the production EXPLAIN broker and its client
 * (#346). Both run from a project worktree.
 *
 * `serve` is the operator's: run in their own shell (or a systemd user unit),
 * never by a loop. It reads the project's `prodExplain.secret` in-process
 * from the project's secrets manager, holds it only in memory, and answers
 * plans on a unix socket (`tools/prod-explain/broker.ts`).
 *
 * The default mode is the loop's client:
 *   bun tools/prod-explain.ts --statement <file|-> [--params '<json array>' | --params @<file>] [--ticket <n>]
 * It checks the statement locally, sends `{ loop, ticket, statement, params }`
 * to the broker and prints the plan. It never sees a credential.
 *
 * Exit codes:
 *   0  the plan on stdout (client), or a clean stop on SIGINT/SIGTERM (serve)
 *   1  the broker answered an error
 *   2  usage error, or `serve` started inside a loop
 *   3  prod-explain is not enabled for this project
 *   4  the broker is not running (client), or the secret could not be read (serve)
 *   5  the statement was refused
 *   6  this loop's hourly plans are spent
 *   7  the plan timed out
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { harnessPath, projectRoot } from "../loop/paths";
import { loadProjectConfig, type ProjectConfig } from "../loop/project-config";
import { projectIdFor } from "../loop/project-id";
import { secretSourceFor } from "../secrets/source";
import { auditFilePath, brokerSocketCandidates, brokerSocketPath, createBroker, serveBroker, type ExplainResponse } from "./prod-explain/broker";
import { postgresExplainer } from "./prod-explain/explainer";
import { checkStatement } from "./prod-explain/statement";

export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;
export const EXIT_NOT_ENABLED = 3;
export const EXIT_UNAVAILABLE = 4;
export const EXIT_REFUSED = 5;
export const EXIT_RATE_LIMITED = 6;
export const EXIT_TIMEOUT = 7;

// Long enough for a queued plan behind another loop's, plus its own 10s.
const CLIENT_TIMEOUT_MS = 120_000;

const USAGE =
  "usage: bun tools/prod-explain.ts --statement <file|-> [--params '<json array>' | --params @<file>] [--ticket <n>]\n" +
  "       bun tools/prod-explain.ts serve\n";

export const NOT_ENABLED =
  'prod-explain is not enabled for this project: its .ralph/config.json has no prodExplain block (docs/operations.md, "Production plans").';

type Env = Record<string, string | undefined>;
export type Io = { stdout: (text: string) => void; stderr: (text: string) => void; stdin?: () => Promise<string> };

const defaultIo: Io = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  stdin: () => Bun.stdin.text(),
};

const oneLine = (text: string): string => text.replace(/\s*\n\s*/g, " ").trim();

/**
 * The env the project's secrets source reads its location from, built from
 * the config rather than inherited: the operator's shell has no `RALPH_*`
 * exports, and `prodExplain.config` must replace the loops' Doppler config.
 */
function sourceEnv(config: ProjectConfig, root: string, env: Env): Env {
  const secrets = config.secrets;
  if (secrets.runner === "doppler") {
    return { ...env, RALPH_SECRETS_PROJECT: secrets.project, RALPH_SECRETS_CONFIG: config.prodExplain?.config ?? secrets.config };
  }
  if (secrets.runner === "dotenv") return { ...env, RALPH_SECRETS_FILE: resolve(root, secrets.file) };
  if (secrets.runner === "1password") return { ...env, RALPH_SECRETS_VAULT: secrets.vault, RALPH_SECRETS_ITEM: secrets.item };
  return env;
}

function sourceName(config: ProjectConfig, root: string): string {
  const secrets = config.secrets;
  if (secrets.runner === "doppler") return `doppler ${secrets.project}/${config.prodExplain?.config ?? secrets.config}`;
  if (secrets.runner === "dotenv") return `dotenv file ${resolve(root, secrets.file)}`;
  if (secrets.runner === "1password") return `1password ${secrets.vault}/${secrets.item}`;
  return "the process environment";
}

/**
 * The project id both ends key the socket and the audit on: the checkout's
 * own, never `RALPH_PROJECT_ID`, which a dashboard-started loop carries and
 * the operator's shell lacks, so the two would look for different sockets.
 */
function projectId(root: string): string {
  return projectIdFor(root).id;
}

async function serve(root: string, config: ProjectConfig, env: Env, io: Io): Promise<number> {
  const block = config.prodExplain;
  if (block === null) {
    io.stderr(`${NOT_ENABLED}\n`);
    return EXIT_NOT_ENABLED;
  }
  const id = projectId(root);
  // The URL lives in this local and in the explainer's closure, nowhere else:
  // not in process.env, not in a file, not in any line printed.
  const read = await secretSourceFor(config.secrets.runner, sourceEnv(config, root, env)).read(block.secret);
  if (read.kind !== "value") {
    const why = read.kind === "unread" ? `could not be read (${oneLine(read.why)})` : "is not stored there";
    io.stderr(`prod-explain: the secret ${block.secret} ${why} in ${sourceName(config, root)}\n`);
    return EXIT_UNAVAILABLE;
  }
  const explainer = postgresExplainer(read.value);
  const auditFile = auditFilePath(id, env);
  const socketPath = brokerSocketPath(id, env);
  const broker = createBroker({ explainer, plansPerHour: block.plansPerHour, auditFile, loops: config.loops });
  let server: { close(): Promise<void> };
  try {
    server = await serveBroker(socketPath, broker);
  } catch (error) {
    await explainer.close();
    io.stderr(`prod-explain: could not listen on ${socketPath}: ${oneLine(error instanceof Error ? error.message : String(error))}\n`);
    return EXIT_ERROR;
  }
  // A stray rejection (a driver callback, a late cancel) must not take the
  // broker down overnight: say it once on stderr and keep serving.
  process.on("unhandledRejection", (reason: unknown) => {
    io.stderr(`prod-explain: unhandled rejection: ${oneLine(reason instanceof Error ? reason.message : String(reason))}\n`);
  });
  io.stdout(`prod-explain: serving ${id} on ${socketPath}; audit at ${auditFile}\n`);
  await new Promise<void>((done) => {
    process.once("SIGINT", () => done());
    process.once("SIGTERM", () => done());
  });
  await server.close();
  await explainer.close();
  return 0;
}

type ClientArgs = { statement: string; params: string | null; ticket: string | null };

function parseClientArgs(argv: string[]): ClientArgs | string {
  let statement: string | null = null;
  let params: string | null = null;
  let ticket: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag !== "--statement" && flag !== "--params" && flag !== "--ticket") return `unknown argument '${flag}'`;
    if (value === undefined) return `${flag} needs a value`;
    i++;
    if (flag === "--statement") statement = value;
    else if (flag === "--params") params = value;
    else ticket = value;
  }
  if (statement === null) return "--statement is required";
  return { statement, params, ticket };
}

// The ticket a loop's branch names: `<loop>/<n>-…`. Off a branch (detached,
// no git), there is none, and the audit records null.
function ticketFromBranch(root: string): string | null {
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    }).trim();
    return /^[^/]+\/(\d+)-/.exec(branch)?.[1] ?? null;
  } catch {
    return null;
  }
}

const EXIT_FOR: Record<Exclude<ExplainResponse, { ok: true }>["kind"], number> = {
  refused: EXIT_REFUSED,
  "rate-limited": EXIT_RATE_LIMITED,
  timeout: EXIT_TIMEOUT,
  error: EXIT_ERROR,
};

async function client(argv: string[], root: string, config: ProjectConfig, env: Env, io: Io): Promise<number> {
  const args = parseClientArgs(argv);
  if (typeof args === "string") {
    io.stderr(`prod-explain: ${args}\n${USAGE}`);
    return EXIT_USAGE;
  }
  if (config.prodExplain === null) {
    io.stderr(`${NOT_ENABLED}\n`);
    return EXIT_NOT_ENABLED;
  }

  let statement: string;
  let params: unknown[] = [];
  try {
    statement = args.statement === "-" ? await (io.stdin ?? defaultIo.stdin!)() : readFileSync(args.statement, "utf8");
    if (args.params !== null) {
      const text = args.params.startsWith("@") ? readFileSync(args.params.slice(1), "utf8") : args.params;
      const parsed: unknown = JSON.parse(text);
      if (!Array.isArray(parsed)) throw new Error("--params must be a JSON array");
      params = parsed;
    }
  } catch (error) {
    io.stderr(`prod-explain: ${oneLine(error instanceof Error ? error.message : String(error))}\n${USAGE}`);
    return EXIT_USAGE;
  }

  // The same guard the broker runs: an obviously bad statement is refused
  // here, without a round-trip or an audit line.
  const verdict = checkStatement(statement);
  if (!verdict.ok) {
    io.stderr(`prod-explain: refused: ${verdict.reason}\n`);
    return EXIT_REFUSED;
  }

  const id = projectId(root);
  const candidates = brokerSocketCandidates(id, env);
  const socketPath = candidates.find((path) => existsSync(path));
  const notRunning = (): number => {
    io.stderr(
      `prod-explain: the broker for ${id} is not running at ${candidates[0]}; ` +
        `the operator starts it with: cd ${root} && bun ${harnessPath("tools", "prod-explain.ts")} serve\n`,
    );
    return EXIT_UNAVAILABLE;
  };
  if (socketPath === undefined) return notRunning();

  const body = JSON.stringify({
    loop: env.RALPH_LOOP_NAME?.trim() || "operator",
    ticket: args.ticket ?? ticketFromBranch(root),
    statement,
    params,
  });
  let response: ExplainResponse;
  try {
    const reply = await fetch("http://localhost/explain", {
      unix: socketPath,
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS),
    });
    response = (await reply.json()) as ExplainResponse;
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      io.stderr(`prod-explain: no answer from the broker within ${CLIENT_TIMEOUT_MS / 1000}s\n`);
      return EXIT_TIMEOUT;
    }
    // A leftover socket file with nothing listening: the broker is down.
    return notRunning();
  }
  if (response.ok) {
    io.stdout(response.plan.endsWith("\n") ? response.plan : `${response.plan}\n`);
    return 0;
  }
  io.stderr(`prod-explain: ${response.kind}: ${oneLine(String(response.message))}\n`);
  return EXIT_FOR[response.kind] ?? EXIT_ERROR;
}

export async function main(argv: string[], env: Env = process.env, io: Io = defaultIo): Promise<number> {
  const isServe = argv[0] === "serve";
  if (isServe && argv.length > 1) {
    io.stderr(USAGE);
    return EXIT_USAGE;
  }
  if (isServe && env.RALPH_LOOP_NAME?.trim()) {
    io.stderr(
      `prod-explain serve runs outside any loop: RALPH_LOOP_NAME is set (${env.RALPH_LOOP_NAME.trim()}), and a loop must never hold the production URL; start it from the operator's own shell\n`,
    );
    return EXIT_USAGE;
  }
  if (!isServe && (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h")) {
    io.stderr(USAGE);
    return EXIT_USAGE;
  }
  const root = projectRoot(process.cwd(), env);
  let config: ProjectConfig;
  try {
    config = loadProjectConfig(root);
  } catch (error) {
    io.stderr(`prod-explain: ${oneLine(error instanceof Error ? error.message : String(error))}\n`);
    return EXIT_NOT_ENABLED;
  }
  return isServe ? serve(root, config, env, io) : client(argv, root, config, env, io);
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      // The serve mode's postgres pool or a lingering timer must not keep the process up.
      process.exit(code);
    },
    (error: unknown) => {
      process.stderr.write(`prod-explain: ${(error instanceof Error ? error.message : String(error)).replace(/\n/g, " ")}\n`);
      process.exit(EXIT_ERROR);
    },
  );
}
