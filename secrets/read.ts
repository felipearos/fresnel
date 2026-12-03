/**
 * `bun secrets/read.ts <NAME>` — one named secret, read through the loop's
 * configured `SecretSource`, for `ralph.sh` (felipearos/ralph#759).
 *
 * The runner is `RALPH_NAMED_SECRETS_RUNNER`, falling back to
 * `RALPH_SECRETS_RUNNER`, then to none. `doppler` reads Doppler, `dotenv`
 * reads the file named by `RALPH_SECRETS_FILE`, `1password` reads the item
 * `RALPH_SECRETS_ITEM` in the vault `RALPH_SECRETS_VAULT`, and any other
 * runner reads the environment.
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
import type { StorableConnector, StoredTokenReading } from "../connectors/store";
import { secretSourceFor, type SecretsRunner } from "./source";

export const EXIT_ABSENT = 3;
export const EXIT_UNREAD = 4;
export const EXIT_USAGE = 2;

type Env = Record<string, string | undefined>;

export interface ReadDeps {
  /** The connector and field whose stored secret stands in for `name`, or null; may throw. */
  connectorFor: (name: string) => Promise<{ connector: StorableConnector; field: string } | null>;
  /** The project the store is read for; may throw. */
  projectId: (env: Env) => Promise<string>;
  /** The stored secret for env name `name` (the field that stands in for it, #162). */
  readStored: (projectId: string, name: string, env: Env) => Promise<StoredTokenReading>;
}

// Loaded only once a read came back absent, and inside the fallback's
// try: every secret read pays nothing for the store, and a harness copy
// without `connectors/` (or one that fails to load it) reads as before #160.
export const defaultReadDeps: ReadDeps = {
  connectorFor: async (name) => (await import("../connectors/store")).connectorForSecret(name),
  projectId: async (env) => {
    const named = env.RALPH_PROJECT_ID?.trim();
    if (named) return named;
    const [{ currentProjectId }, { projectRoot }] = await Promise.all([import("../loop/project-id"), import("../loop/paths")]);
    return currentProjectId(projectRoot(process.cwd(), env), env);
  },
  readStored: async (projectId, name, env) => (await import("../connectors/store")).readStoredSecret(projectId, name, env),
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
  const runner: SecretsRunner =
    configured === "doppler" || configured === "dotenv" || configured === "1password" ? configured : "none";
  const read = await secretSourceFor(runner, env).read(name);
  if (read.kind === "value") {
    out.stdout(read.value);
    return 0;
  }
  if (read.kind === "unread") {
    out.stderr(`${read.why.replace(/\n/g, " ")}\n`);
    return EXIT_UNREAD;
  }
  let target: { connector: StorableConnector; field: string } | null;
  let stored: StoredTokenReading;
  try {
    target = await deps.connectorFor(name);
    if (target === null) return EXIT_ABSENT;
    stored = await deps.readStored(await deps.projectId(env), name, env);
  } catch {
    // No store module, no project id, or no store to read: the secret is
    // absent, as before #160.
    return EXIT_ABSENT;
  }
  if (stored.kind === "ok") {
    out.stdout(stored.token);
    return 0;
  }
  if (stored.kind === "invalid") {
    out.stderr(`the ${target.connector} token stored on this host is refused: ${stored.why.replace(/\n/g, " ")}\n`);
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
