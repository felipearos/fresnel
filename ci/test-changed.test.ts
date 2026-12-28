/**
 * `ci/test-changed.sh` in a scratch checkout, with a `bun` that answers for the
 * selector and records what else it was asked to run.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs ci/test-changed.sh with bash and a stub bun");

/** Runs the script where the selector prints `scope` and the host carries `load`. */
function gate(scope: string, { load = "0.00", selector = 0, tests = 0 } = {}) {
  const root = scratchDir("test-changed-");
  const bin = join(root, "bin");
  const log = join(root, "ran");
  mkdirSync(bin);
  mkdirSync(join(root, "ci"));
  copyFileSync(join(import.meta.dirname, "test-changed.sh"), join(root, "ci/test-changed.sh"));
  writeFileSync(join(root, "scope"), scope);
  writeFileSync(
    join(bin, "bun"),
    `#!/usr/bin/env bash
if [ "$1" = ci/test-scope.ts ]; then echo "selector $*" >>"${log}"; cat "${root}/scope"; exit ${selector}; fi
echo "$*" >>"${log}"
exit ${tests}
`,
  );
  chmodSync(join(bin, "bun"), 0o755);
  const out = spawnSync("bash", [join(root, "ci/test-changed.sh"), "some-base"], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FRESNEL_TEST_LOAD1: load },
  });
  const ran = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { status: out.status, stdout: out.stdout, stderr: out.stderr, asked: ran[0], ran: ran.slice(1) };
}

describe("ci/test-changed.sh", () => {
  it("runs what the change reaches, uncommitted work included, however busy the host", () => {
    const run = gate("affected\nloop/speed.ts\nloop/guard.test.ts\n", { load: "900.00" });
    expect(run.asked).toBe("selector ci/test-scope.ts --worktree some-base");
    expect(run.ran).toEqual(["x vitest related --run loop/speed.ts loop/guard.test.ts"]);
    expect(run.status).toBe(0);
  });

  it("fails when a selected test fails", () => {
    expect(gate("affected\nloop/speed.ts\n", { tests: 1 }).status).toBe(1);
  });

  it("runs the whole suite on a host with room", () => {
    const run = gate("full\nralph.sh is not TypeScript or Markdown\n");
    expect(run.ran).toEqual(["run test"]);
    expect(run.status).toBe(0);
  });

  it("leaves the whole suite to CI on a busy host, and does not call that a pass", () => {
    const run = gate("full\nralph.sh is not TypeScript or Markdown\n", { load: "900.00" });
    expect(run.ran).toEqual([]);
    expect(run.stdout).toContain("NOT TESTED");
    expect(run.status).toBe(3);
  });

  it("leaves out the suites the selector names when the change needs most of the suite", () => {
    const most = "most\nloop/phase.ts is reached by ralph.sh\n--exclude=a.e2e.test.ts\n--exclude=b.e2e.test.ts\n";
    const run = gate(most);
    expect(run.ran).toEqual(["run test --exclude=a.e2e.test.ts --exclude=b.e2e.test.ts"]);
    expect(run.status).toBe(0);
    const busy = gate(most, { load: "900.00" });
    expect(busy.ran).toEqual([]);
    expect(busy.status).toBe(3);
  });

  it("fails when the selector fails or says nothing it knows", () => {
    expect(gate("", { selector: 2 }).status).toBe(2);
    expect(gate("affected\n").status).toBe(1);
    expect(gate("most\na reason\n").status).toBe(1);
    expect(gate("").status).toBe(1);
  });
});
