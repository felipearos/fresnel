// @vitest-environment node
/**
 * The Setup step presets' env files, read through the real adapter over a real
 * git repository: git lists the untracked top-level `.env*` files, so a file
 * the branch commits is never offered to be copied over.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { createAgentsAdapter } from "./agents-adapter";
import { createProcessExecutor } from "./executor";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs git ls-files in a scratch repository");

const scratch: string[] = [];
afterAll(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe("untrackedEnvFiles over git", () => {
  it("lists the untracked top-level env files, ignored or not, and never a tracked one", async () => {
    const root = mkdtempSync(join(tmpdir(), "settings-env-files-"));
    scratch.push(root);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
    git("init", "--quiet");
    writeFileSync(join(root, ".gitignore"), ".env.local\n");
    writeFileSync(join(root, ".env"), "COMMITTED=1\n");
    git("add", ".gitignore", ".env");
    git("-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "--quiet", "-m", "init");
    writeFileSync(join(root, ".env.local"), "IGNORED=1\n");
    writeFileSync(join(root, ".env.test"), "UNTRACKED=1\n");
    writeFileSync(join(root, ".envrc"), "use nix\n");
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "sub", ".env"), "NESTED=1\n");

    const agents = createAgentsAdapter({ cliDir: root, root, project: "proj", workspaces: join(root, "ws"), exec: createProcessExecutor() });
    const listed = await agents.untrackedEnvFiles();
    expect(listed.ok && [...listed.value].sort()).toEqual([".env.local", ".env.test"]);
  });
});
