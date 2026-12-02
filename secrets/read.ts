/**
 * `bun secrets/read.ts <NAME>` — one named secret, read through the loop's
 * configured `SecretSource`, for `ralph.sh` (felipearos/ralph#759).
 *
 * The runner is `RALPH_NAMED_SECRETS_RUNNER`, falling back to
 * `RALPH_SECRETS_RUNNER`, then to none. `doppler` reads Doppler, `dotenv`
 * reads the file named by `RALPH_SECRETS_FILE`, and any other runner reads
 * the environment.
 *
 * Exit codes, which bash branches on:
 *   0  the value on stdout, with NO trailing newline (`$(...)` would strip
 *      one, but a value must not depend on that)
 *   2  usage error
 *   3  absent; nothing printed
 *   4  unread; the reason on stderr, one line
 *
 * When the configured source answers absent and the name is a Connector's
 * role secret (`connectors/store.ts`), the token saved in the host connector
 * store for this project is handed over instead (#160): the dashboard can
 * connect a Connector without a secrets manager. A manager's value still
 * wins, and an unread stays unread, so the store is read only on absent. A
 * stored token that is refused (a loose mode, no token) is absent with one
 * stderr line, not unread: a loose file will not fix itself while the
 * supervisor waits, and absent is the loop's existing no-token path.
 *
 * The value goes to stdout and nowhere else: never into an error or a log.
 */
import { connectorForSecret, readStoredToken, type StorableConnector, type StoredTokenReading } from "../connectors/store";
import { projectRoot } from "../loop/paths";
import { currentProjectId } from "../loop/project-id";
import { secretSourceFor, type SecretsRunner } from "./source";

export const EXIT_ABSENT = 3;
export const EXIT_UNREAD = 4;
export const EXIT_USAGE = 2;

type Env = Record<string, string | undefined>;

export interface ReadDeps {
  /** The project the store is read for; may throw. */
  projectId: (env: Env) => string;
  readStored: (projectId: string, connector: StorableConnector) => StoredTokenReading;
}

export const defaultReadDeps: ReadDeps = {
  projectId: (env) => {
    const named = env.RALPH_PROJECT_ID?.trim();
    return named ? named : currentProjectId(projectRoot(process.cwd(), env), env);
  },
  readStored: (projectId, connector) => readStoredToken(projectId, connector),
};

export async function main(
  argv: string[],
  env: Env = process.env,
  out: { stdout: (text: string) => void; stderr: (text: string) => void } = {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  },
  deps: ReadDeps = defaultReadDeps,
): Promise<number> {
  const [name, ...rest] = argv;
  if (name === undefined || name === "" || rest.length > 0) {
    out.stderr("usage: bun secrets/read.ts <NAME>\n");
    return EXIT_USAGE;
  }
  const configured = env.RALPH_NAMED_SECRETS_RUNNER || env.RALPH_SECRETS_RUNNER || "none";
  const runner: SecretsRunner = configured === "doppler" || configured === "dotenv" ? configured : "none";
  const read = await secretSourceFor(runner, env).read(name);
  if (read.kind === "value") {
    out.stdout(read.value);
    return 0;
  }
  if (read.kind === "unread") {
    out.stderr(`${read.why.replace(/\n/g, " ")}\n`);
    return EXIT_UNREAD;
  }
  const connector = connectorForSecret(name);
  if (connector === null) return EXIT_ABSENT;
  let stored: StoredTokenReading;
  try {
    stored = deps.readStored(deps.projectId(env), connector);
  } catch {
    // No project id, or no store to read: the secret is absent, as before #160.
    return EXIT_ABSENT;
  }
  if (stored.kind === "ok") {
    out.stdout(stored.token);
    return 0;
  }
  if (stored.kind === "invalid") {
    out.stderr(`the ${connector} token stored on this host is refused: ${stored.why.replace(/\n/g, " ")}\n`);
  }
  return EXIT_ABSENT;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      // A source rejecting is a read that did not happen: unread, so the
      // supervisor waits rather than treating the secret as never stored.
      process.stderr.write(`${(error instanceof Error ? error.message : String(error)).replace(/\n/g, " ")}\n`);
      process.exitCode = EXIT_UNREAD;
    },
  );
}
