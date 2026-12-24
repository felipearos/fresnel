// @vitest-environment node
/** The fake is a file several `gh` processes share, so what is under test is what each kind of call does to it. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

import { fakeIssue, type FakeIssues } from "./fake-issues";
import { subprocessSuite } from "./test-timeouts";

subprocessSuite("runs the stand-in for gh");

const REPO = "example-org/acme-api";
const dir = mkdtempSync(join(tmpdir(), "ralph-fake-issues-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("replaces its file on a write only, so reads at once cannot fail each other or undo a write", () => {
  const file = join(dir, "issues.json");
  writeFileSync(file, JSON.stringify({ [REPO]: [fakeIssue(12)] }));
  const gh = (...args: string[]) => {
    const ran = spawnSync(process.env.RALPH_TEST_BUN ?? "bun", [join(__dirname, "fake-issues.ts"), REPO, ...args], { encoding: "utf8", env: { ...process.env, FAKE_ISSUES: file } });
    expect(ran.status, ran.stderr).toBe(0);
  };
  // A replaced file is a new inode, even when its text is the same.
  const before = statSync(file).ino;
  gh("issue", "list", "--json", "number");
  gh("issue", "view", "12", "--json", "labels");
  gh("label", "list");
  gh("api", "graphql", "-F", "owner=example-org", "-F", "name=acme-api", "-f", "query=issues(states: OPEN)");
  expect(statSync(file).ino).toBe(before);
  gh("issue", "edit", "12", "--add-label", "ralph-wip");
  expect(statSync(file).ino).not.toBe(before);
  expect((JSON.parse(readFileSync(file, "utf8")) as FakeIssues)[REPO]![0]!.labels).toEqual(["ralph-wip"]);
});
