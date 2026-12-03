/**
 * 1Password as a project's secrets runner (`secrets.runner: "1password"`,
 * with `vault` and `item`): a project's named secrets are the fields of ONE
 * 1Password item, the secret `NAME` being the field labelled `NAME`. Read
 * through the host's own `op` CLI sign-in; no token is ever handed to it.
 *
 * Two doors onto that item:
 * - `onePasswordSource(...)`, the `SecretSource` a named-secret read goes
 *   through, one `op read` per name (and, for a name that reference misses,
 *   the whole item, so a field inside a custom section is found too);
 * - `bun secrets/onepassword.ts export <vault> <item>`, every field at once
 *   as the NUL-separated `KEY=value` records `bun secrets/dotenv.ts export`
 *   prints, for the wrapper that puts them into a child's environment.
 *
 * No error, reason or log line here ever carries a value from the item.
 */
import { MAX_WHY_CHARS, runProcess, type ProcessRunner, type RunResult, type SecretRead, type SecretSource } from "./source";

/** An environment variable name: the only labels a field is read or exported by. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The labels `op` gives an item's built-in fields: a Login's username and
 * password, a Secure Note's text. `op read op://v/i/<label>` resolves them by
 * label like any custom field, and they are an item's own, never a project's
 * secret, so neither door hands one out: the exporter skips a built-in field
 * (`exportRecords`) and `read` answers absent for these names without running
 * anything, so the two doors agree on what the item holds.
 */
export const BUILT_IN_LABELS: ReadonlySet<string> = new Set(["username", "password", "notesPlain"]);

/** `op`'s answer for a label the item does not hold — the one error that means absent. */
const NOT_A_FIELD = /isn't a field/i;

/** The `[ERROR] 2026/12/02 10:00:00 ` every `op` error opens with: noise before the message. */
const ERROR_PREFIX = /^\[ERROR\]\s+\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}\s+/;

const DEFAULT_TIMEOUT_MS = 30_000;

/** `op item get`'s argv for the whole item, every value revealed: what the exporter and a missed reference read. */
const itemGetArgv = (vault: string, item: string): string[] =>
  ["op", "item", "get", item, "--vault", vault, "--format", "json", "--reveal"];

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
 *   So is a built-in field's label (`BUILT_IN_LABELS`), which the exporter
 *   never exports either.
 * - exit 0: the value is stdout ONLY, verbatim. `--no-newline` means there is
 *   no newline of `op`'s to strip, so any edge whitespace is the value's own;
 *   an empty value is absent.
 * - a timeout is unread.
 * - "isn't a field" means `op://vault/item/NAME` missed it, which it does
 *   for a field inside a custom section (its reference needs the section).
 *   The whole item is then read as the exporter reads it (`itemFields`): the
 *   field's value if the item holds it, absent if not, and unread, as above,
 *   if that read fails. So the two doors agree on what the item holds.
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
  const attempt = async (argv: string[]): Promise<RunResult | { why: string }> => {
    try {
      const result = await run(argv, timeoutMs);
      return result.timedOut ? { why: "the read timed out" } : result;
    } catch (error) {
      return { why: reason(error instanceof Error ? error.message : String(error)) };
    }
  };
  /** A failed run's answer: unread with op's line, or absent when op said nothing. */
  const failure = (result: RunResult): SecretRead => {
    const why = reason(result.stderr);
    return why === "" ? { kind: "absent" } : { kind: "unread", why };
  };
  /** The field from the whole item, after `op read`'s reference missed it. */
  const fromItem = async (name: string): Promise<SecretRead> => {
    const result = await attempt(itemGetArgv(options.vault, options.item));
    if ("why" in result) return { kind: "unread", why: result.why };
    if (result.code !== 0) return failure(result);
    // stdout holds every value: on bad JSON say only that, never a slice of it.
    const fields = itemFields(result.stdout);
    if (fields === null) return { kind: "unread", why: "op did not answer with an item" };
    const value = fields.get(name);
    return value === undefined ? { kind: "absent" } : { kind: "value", value };
  };
  return {
    kind: "1password",
    async read(name) {
      if (!ENV_NAME.test(name) || BUILT_IN_LABELS.has(name)) return { kind: "absent" };
      const result = await attempt(["op", "read", "--no-newline", `op://${options.vault}/${options.item}/${name}`]);
      if ("why" in result) return { kind: "unread", why: result.why };
      if (result.code === 0) return result.stdout === "" ? { kind: "absent" } : { kind: "value", value: result.stdout };
      if (NOT_A_FIELD.test(result.stderr)) return fromItem(name);
      return failure(result);
    },
  };
}

/**
 * The fields an item holds as a project's secrets, label to value, from
 * `op item get --format json`: every custom field, in any section, whose
 * label is an environment variable name and whose value a non-empty string,
 * the first of a repeated label winning. A built-in field is never one: one
 * whose `purpose` is a non-empty string (`op` sets USERNAME, PASSWORD or NOTES
 * on a Login's or a Secure Note's own fields) or whose `id` is `notesPlain`.
 * Other fields are skipped silently too, as is a value holding a NUL, which
 * would split its exported record in two. Null when `json` is not an object
 * with a `fields` array.
 */
export function itemFields(json: string): Map<string, string> | null {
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
    const { label, value, purpose, id } = field as { label?: unknown; value?: unknown; purpose?: unknown; id?: unknown };
    if ((typeof purpose === "string" && purpose !== "") || id === "notesPlain") continue;
    if (typeof label !== "string" || !ENV_NAME.test(label) || vars.has(label)) continue;
    if (typeof value !== "string" || value === "" || value.includes("\0")) continue;
    vars.set(label, value);
  }
  return vars;
}

/** The `KEY=value\0` records of an item's fields (`itemFields`), or null when `json` is not an item. */
export function exportRecords(json: string): string | null {
  const vars = itemFields(json);
  if (vars === null) return null;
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
    result = await run(itemGetArgv(vault, item), timeoutMs);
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
