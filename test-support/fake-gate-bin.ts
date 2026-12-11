/**
 * A scratch bin directory of fake `gh`, `bun` and `git` for running the
 * frontier gate (`frontier/frontier-gate.ts`, and `triage/gate.ts` over it) as
 * a process with no network, as the shared gate contract (`loop/gate-contract.ts`,
 * #315) does. Put it first on the gate's PATH: every poll then answers
 * "nothing to do".
 *
 * - `gh` answers `[]` to every list (pull requests, claims, census).
 * - `bun` answers an empty frontier pick (no ticket, not claimed, nothing
 *   obstructed) to `frontier/next.ts`, and hands any other call to the real
 *   binary: a `bun` on PATH may be a wrapper that execs the next `bun` on
 *   PATH, which would be this fake, so the gate itself must not land here.
 * - `git` answers a clean checkout that is not ahead, and refuses
 *   `show origin/…`, so the gate reads its plan from the working tree. Every
 *   other call goes to the real git, so the claim stores still find the
 *   scratch project's common directory.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FakeGateBin {
  /** The directory holding the fakes: put it first on PATH. */
  dir: string;
  /** Remove the directory. */
  cleanup: () => void;
}

const EMPTY_PICK = JSON.stringify({ ticket: null, title: null, claimed: false, obstructed: [] });

export function fakeGateBin(): FakeGateBin {
  // Both resolved before the fakes exist, so neither fake ever execs itself.
  // The binary itself, asked of bun rather than PATH: `command -v bun` may name a wrapper.
  const realBun =
    spawnSync("bun", ["-e", "console.log(process.execPath)"], { encoding: "utf8" }).stdout?.trim() || "bun";
  const realGit = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim() || "/usr/bin/git";
  const dir = mkdtempSync(join(tmpdir(), "ralph-fake-gate-bin-"));
  const writeFake = (name: string, lines: string[]): void => {
    const path = join(dir, name);
    writeFileSync(path, ["#!/bin/sh", ...lines, ""].join("\n"));
    chmodSync(path, 0o755);
  };
  writeFake("gh", ["printf '%s\\n' '[]'", "exit 0"]);
  writeFake("bun", [
    `case "$*" in *"frontier/next.ts"*) ;; *) exec "${realBun}" "$@";; esac`,
    `printf '%s\\n' '${EMPTY_PICK}'`,
    "exit 0",
  ]);
  writeFake("git", [
    'if [ "$1 $2" = "status --porcelain" ]; then exit 0; fi',
    'if [ "$1 $2" = "branch --show-current" ]; then exit 0; fi',
    'if [ "$1 $2" = "rev-list --count" ]; then echo 0; exit 0; fi',
    'case "$1 $2" in "show origin/"*) exit 1;; esac',
    `exec "${realGit}" "$@"`,
  ]);
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
