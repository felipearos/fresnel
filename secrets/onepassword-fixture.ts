/**
 * A stand-in `op` executable for the tests that run the real process path
 * (`onepassword.test.ts`, `read.test.ts`). It answers `op read` by the field
 * name, the reference's last path segment, and `op item get` with one fixed
 * item, so one script covers every outcome the classification knows. Like the
 * real `op`, a reference without a section misses a field inside one.
 */
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { SecretArrangement } from "./contract";
import { FIXTURE_VALUE } from "./doppler-fixture";

export { FIXTURE_VALUE };

/** A field inside a custom section: `op read op://V/I/<label>` misses it, as the real CLI's reference needs the section. */
export const SECTION_FIELD = { label: "IN_SECTION", value: "tok_section" };

/** The item `op item get` answers with: what the export CLI is tested against. */
export const FIXTURE_ITEM = {
  id: "abc123",
  title: "acme-secrets",
  fields: [
    { id: "f1", label: "STORED", type: "CONCEALED", value: FIXTURE_VALUE },
    { id: "f2", label: "API_TOKEN", type: "CONCEALED", value: "tok_api" },
    { id: "f3", label: "not an env name", type: "STRING", value: "skipped" },
    { id: "f4", label: "EMPTY", type: "CONCEALED", value: "" },
    { id: "f5", label: "API_TOKEN", type: "CONCEALED", value: "tok_second" },
    { id: "f6", section: { id: "s1", label: "API" }, type: "CONCEALED", ...SECTION_FIELD },
  ],
};

/**
 * Writes `op` into `dir` and returns `dir`, ready to prepend to PATH.
 *
 * `op read --no-newline op://V/I/<NAME>`:
 * - STORED: the value on stdout, no trailing newline, exit 0.
 * - LOCKED: the signed-out error, exit 1.
 * - SILENT: exit 1 with nothing said.
 * - HANG: a child that outlives any deadline. Not exec'd, so the shell keeps
 *   a grandchild holding the pipes — what the runner's group kill is for.
 * - anything else, IN_SECTION too: `op`'s "isn't a field" error.
 *
 * `op item get ... --format json --reveal`: {@link FIXTURE_ITEM}.
 */
export function writeFakeOp(dir: string): string {
  const script = join(dir, "op");
  writeFileSync(
    script,
    [
      "#!/usr/bin/env bash",
      'if [[ "$1" == "item" && "$2" == "get" ]]; then',
      `  printf '%s' '${JSON.stringify(FIXTURE_ITEM).replace(/'/g, "'\\''")}'`,
      "  exit 0",
      "fi",
      'if [[ "$1" != "read" ]]; then echo "[ERROR] 2026/12/02 10:00:00 unknown command \\"$1\\"" >&2; exit 1; fi',
      "ref=$3",
      "item_ref=${ref%/*}",
      "item=${item_ref##*/}",
      'case "${ref##*/}" in',
      `  STORED) printf '%s' '${FIXTURE_VALUE}'; exit 0 ;;`,
      "  LOCKED) echo '[ERROR] 2026/12/02 10:00:00 You are not currently signed in. Please run `op signin --help` for instructions' >&2; exit 1 ;;",
      "  SILENT) exit 1 ;;",
      "  HANG) sleep 60; exit 0 ;;",
      `  *) echo "[ERROR] 2026/12/02 10:00:00 could not read secret '$ref': error initializing client: \\"\${ref##*/}\\" isn't a field in the \\"$item\\" item" >&2; exit 1 ;;`,
      "esac",
      "",
    ].join("\n"),
  );
  chmodSync(script, 0o755);
  return dir;
}

/**
 * Writes an `op` into `dir` that answers `op read --no-newline
 * op://V/I/<NAME>` from `arrangement`, kept beside it as `store.json`, and
 * returns `dir`, ready to prepend to PATH: the contract run through the real
 * process path.
 * - a stored name: its value on stdout verbatim, no trailing newline, exit 0.
 * - an unread name: the signed-out error, exit 1.
 * - anything else: `op`'s "isn't a field" error, exit 1.
 *
 * `op item get ... --format json --reveal` answers with the stored names as
 * the item's fields, so a name the reference misses is still found absent.
 *
 * The store is looked up by the JavaScript runtime running the tests
 * (`process.execPath -e`), which writes the value itself so no shell
 * substitution trims its edges; it answers by exit code (0 stored, 3 unread,
 * 4 missing) and the script turns that into `op`'s words.
 */
export function writeStoreOp(dir: string, arrangement: SecretArrangement): string {
  const store = join(dir, "store.json");
  writeFileSync(store, JSON.stringify(arrangement));
  const lookup = [
    "const fs = require('node:fs');",
    "const { stored, unread } = JSON.parse(fs.readFileSync(process.env.OP_STORE, 'utf8'));",
    "const name = process.env.OP_NAME;",
    "if (Object.hasOwn(stored, name)) { fs.writeSync(1, stored[name]); process.exit(0); }",
    "process.exit(unread.includes(name) ? 3 : 4);",
  ].join(" ");
  const itemLookup = [
    "const fs = require('node:fs');",
    "const { stored } = JSON.parse(fs.readFileSync(process.env.OP_STORE, 'utf8'));",
    "const fields = Object.entries(stored).map(([label, value], i) => ({ id: 'f' + i, label, type: 'CONCEALED', value }));",
    "fs.writeSync(1, JSON.stringify({ id: 'abc123', fields }));",
  ].join(" ");
  const script = join(dir, "op");
  writeFileSync(
    script,
    [
      "#!/usr/bin/env bash",
      'if [[ "$1" == "item" && "$2" == "get" ]]; then',
      `  OP_STORE=${JSON.stringify(store)} exec ${JSON.stringify(process.execPath)} -e ${JSON.stringify(itemLookup)}`,
      "fi",
      'if [[ "$1" != "read" || "$2" != "--no-newline" ]]; then echo "[ERROR] 2026/12/02 10:00:00 unexpected op $*" >&2; exit 1; fi',
      "ref=$3",
      "item_ref=${ref%/*}",
      "item=${item_ref##*/}",
      `OP_STORE=${JSON.stringify(store)} OP_NAME="\${ref##*/}" ${JSON.stringify(process.execPath)} -e ${JSON.stringify(lookup)}`,
      "case $? in",
      "  0) exit 0 ;;",
      "  3) echo '[ERROR] 2026/12/02 10:00:00 You are not currently signed in. Please run `op signin --help` for instructions' >&2; exit 1 ;;",
      `  *) echo "[ERROR] 2026/12/02 10:00:00 could not read secret '$ref': error initializing client: \\"\${ref##*/}\\" isn't a field in the \\"$item\\" item" >&2; exit 1 ;;`,
      "esac",
      "",
    ].join("\n"),
  );
  chmodSync(script, 0o755);
  return dir;
}
