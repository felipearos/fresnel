/**
 * A stand-in `op` executable for the tests that run the real process path
 * (`onepassword.test.ts`, `read.test.ts`). It answers `op read` by the field
 * name, the reference's last path segment, and `op item get` with one fixed
 * item, so one script covers every outcome the classification knows.
 */
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { FIXTURE_VALUE } from "./doppler-fixture";

export { FIXTURE_VALUE };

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
 * - anything else: `op`'s "isn't a field" error.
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
