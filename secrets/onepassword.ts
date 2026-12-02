/**
 * 1Password as a project's secrets runner (`secrets.runner: "1password"`,
 * with `vault` and `item`): a project's named secrets are the fields of ONE
 * 1Password item, the secret `NAME` being the field labelled `NAME`. Read
 * through the host's own `op` CLI sign-in; no token is ever handed to it.
 *
 * Two doors onto that item:
 * - `onePasswordSource(...)`, the `SecretSource` a named-secret read goes
 *   through, one `op read` per name;
 * - `bun secrets/onepassword.ts export <vault> <item>`, every field at once
 *   as the NUL-separated `KEY=value` records `bun secrets/dotenv.ts export`
 *   prints, for the wrapper that puts them into a child's environment.
 *
 * No error, reason or log line here ever carries a value from the item.
 */
import { MAX_WHY_CHARS, runProcess, type ProcessRunner, type RunResult, type SecretSource } from "./source";

/** An environment variable name: the only labels a field is read or exported by. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** `op`'s answer for a label the item does not hold — the one error that means absent. */
const NOT_A_FIELD = /isn't a field/i;

/** The `[ERROR] 2026/12/02 10:00:00 ` every `op` error opens with: noise before the message. */
const ERROR_PREFIX = /^\[ERROR\]\s+\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}\s+/;

const DEFAULT_TIMEOUT_MS = 30_000;

/** One line, bounded, with `op`'s `[ERROR] <date> <time>` prefix dropped so it reads as the message. */
const reason = (text: string): string =>
  text.trim().replace(ERROR_PREFIX, "").replace(/\n/g, " ").slice(0, MAX_WHY_CHARS);

export interface OnePasswordSourceOptions {
  vault: string;
  item: string;
  run?: ProcessRunner;
  timeoutMs?: number;
}

/**
 * 1Password, read one field at a time with `op read --no-newline`.
 *
 * Classification — each answer is handled differently by the supervisor, so a
 * wrong one either drops a token for the run or re-reads forever:
 * - a name that is not an environment variable name is absent, and nothing
 *   runs: a `/` or `?` in it would change what the `op://` reference means.
 * - exit 0: the value is stdout ONLY, verbatim. `--no-newline` means there is
 *   no newline of `op`'s to strip, so any edge whitespace is the value's own;
 *   an empty value is absent.
 * - a timeout is unread.
 * - "isn't a field" is absent: the one error that means "not stored".
 *   "isn't an item" or "isn't a vault" is NOT: the configured item or vault
 *   is missing, a setup fault every name shares, so it is unread and the
 *   supervisor waits and says why rather than running without secrets.
 * - signed out ("You are not currently signed in", "session expired") is
 *   unread with that line, as is any other error text.
 * - a silent failure (non-zero, nothing on stderr) has no evidence of an
 *   outage and stays absent, as Doppler's does.
 * - a CLI that cannot be started at all is unread: the item may hold it.
 */
export function onePasswordSource(options: OnePasswordSourceOptions): SecretSource {
  const run = options.run ?? runProcess;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    kind: "1password",
    async read(name) {
      if (!ENV_NAME.test(name)) return { kind: "absent" };
      let result: RunResult;
      try {
        result = await run(["op", "read", "--no-newline", `op://${options.vault}/${options.item}/${name}`], timeoutMs);
      } catch (error) {
        return { kind: "unread", why: reason(error instanceof Error ? error.message : String(error)) };
      }
      if (result.timedOut) return { kind: "unread", why: "the read timed out" };
      if (result.code === 0) return result.stdout === "" ? { kind: "absent" } : { kind: "value", value: result.stdout };
      if (NOT_A_FIELD.test(result.stderr)) return { kind: "absent" };
      const why = reason(result.stderr);
      if (why === "") return { kind: "absent" };
      return { kind: "unread", why };
    },
  };
}

/**
 * The `KEY=value` records of an item, from `op item get --format json`:
 * every field whose label is an environment variable name and whose value a
 * non-empty string, the first of a repeated label winning. Other fields are
 * skipped silently (a note, a password field's built-in label), as is a value
 * holding a NUL, which would split its record in two. Null when `json` is not
 * an object with a `fields` array.
 */
export function exportRecords(json: string): string | null {
  let item: unknown;
  try {
    item = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
  const fields = (item as { fields?: unknown }).fields;
  if (!Array.isArray(fields)) return null;
  const vars = new Map<string, string>();
  for (const field of fields) {
    if (typeof field !== "object" || field === null) continue;
    const { label, value } = field as { label?: unknown; value?: unknown };
    if (typeof label !== "string" || !ENV_NAME.test(label) || vars.has(label)) continue;
    if (typeof value !== "string" || value === "" || value.includes("\0")) continue;
    vars.set(label, value);
  }
  let records = "";
  for (const [key, value] of vars) records += `${key}=${value}\0`;
  return records;
}

export const EXIT_USAGE = 2;
export const EXIT_UNREADABLE = 4;

/**
 * `bun secrets/onepassword.ts export <vault> <item>`: the item's fields on
 * stdout as NUL-separated `KEY=value` records, exactly as
 * `bun secrets/dotenv.ts export` prints them. On failure one stderr line
 * naming the vault and item and the reason, nothing on stdout.
 */
export async function main(
  argv: string[],
  out: { stdout: (text: string) => void; stderr: (text: string) => void } = {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  },
  run: ProcessRunner = runProcess,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<number> {
  const [command, vault, item, ...rest] = argv;
  if (command !== "export" || !vault || !item || rest.length > 0) {
    out.stderr("usage: bun secrets/onepassword.ts export <vault> <item>\n");
    return EXIT_USAGE;
  }
  const failed = (why: string): number => {
    out.stderr(`1password: ${vault}/${item}: unreadable (${why})\n`);
    return EXIT_UNREADABLE;
  };
  let result: RunResult;
  try {
    result = await run(["op", "item", "get", item, "--vault", vault, "--format", "json", "--reveal"], timeoutMs);
  } catch (error) {
    return failed(reason(error instanceof Error ? error.message : String(error)));
  }
  if (result.timedOut) return failed("the read timed out");
  if (result.code !== 0) return failed(reason(result.stderr) || `op exited ${result.code ?? "abnormally"}`);
  // stdout holds every value: on bad JSON say only that, never a slice of it.
  const records = exportRecords(result.stdout);
  if (records === null) return failed("op did not answer with an item");
  out.stdout(records);
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`1password: ${(error instanceof Error ? error.message : String(error)).replace(/\n/g, " ")}\n`);
      process.exitCode = EXIT_UNREADABLE;
    },
  );
}
