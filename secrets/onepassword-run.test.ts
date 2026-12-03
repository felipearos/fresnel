/** `secrets/onepassword-run.sh`, driven as `ralph.sh` runs it, against a fake `op` (#166). */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { FIXTURE_VALUE, writeFakeOp } from "./onepassword-fixture";

subprocessSuite("bash, bun and a fake op");

const BUN = execFileSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).trim();
const RUN = join(import.meta.dirname, "onepassword-run.sh");
const SECRET = "tok_must_not_leak";

/** An `op` that fails the read, saying something without any value in it. */
const failingOp = (): string => {
  const dir = scratchDir("ralph-failing-op-");
  const script = join(dir, "op");
  writeFileSync(script, "#!/usr/bin/env bash\necho '[ERROR] 2026/12/02 10:00:00 You are not currently signed in.' >&2\nexit 1\n");
  chmodSync(script, 0o755);
  return dir;
};

describe("bash secrets/onepassword-run.sh", () => {
  /** The wrapper with `opDir` first on PATH, then bun, then the host's PATH, and `env` besides. */
  const run = (args: string[], opDir: string, env: Record<string, string> = {}) =>
    spawnSync("bash", [RUN, ...args], {
      encoding: "utf8",
      env: { PATH: `${opDir}:${join(BUN, "..")}:${process.env.PATH ?? ""}`, ...env },
      timeout: 25_000,
    });
  const fakeOp = () => writeFakeOp(scratchDir("ralph-fake-op-"));

  it("runs the command with the item's fields, the first of a repeated label winning", () => {
    const out = run(["Acme Vault", "acme-secrets", "--", "bash", "-c", 'printf "%s|%s" "$STORED" "$API_TOKEN"'], fakeOp());
    expect(out.status).toBe(0);
    expect(out.stdout).toBe(`${FIXTURE_VALUE}|tok_api`);
  });

  it("overrides a variable already set, and exports no field whose label is not an env name", () => {
    const out = run(
      ["Acme Vault", "acme-secrets", "--", "bash", "-c", 'printf "%s|%s|%s" "$API_TOKEN" "${KEEP:-}" "$(env | grep -c "^not an env name=" || true)"'],
      fakeOp(),
      { API_TOKEN: "from_env", KEEP: "kept" },
    );
    expect(out.status).toBe(0);
    expect(out.stdout).toBe("tok_api|kept|0");
  });

  it("exits 4 and runs nothing when the item is unreadable, with one stderr line and no value", () => {
    const dir = scratchDir("ralph-onepassword-run-");
    const marker = join(dir, "ran");
    const out = run(["Acme Vault", "acme-secrets", "--", "bash", "-c", `touch ${marker}; echo ${SECRET}`], failingOp(), {
      STORED: SECRET,
    });
    expect(out.status).toBe(4);
    expect(out.stdout).toBe("");
    expect(out.stderr.trimEnd().split("\n")).toHaveLength(1);
    expect(out.stderr).toContain("Acme Vault/acme-secrets");
    expect(out.stderr.includes(SECRET)).toBe(false);
    expect(out.stderr.includes(FIXTURE_VALUE)).toBe(false);
    expect(spawnSync("test", ["-e", marker]).status).not.toBe(0);
  });

  it("exits 2 on a usage error", () => {
    const op = fakeOp();
    expect(run([], op).status).toBe(2);
    expect(run(["vault", "item", "bash"], op).status).toBe(2);
    expect(run(["vault", "item", "--"], op).status).toBe(2);
    expect(run(["vault", "--", "bash"], op).status).toBe(2);
    expect(run(["", "item", "--", "bash"], op).status).toBe(2);
  });
});
