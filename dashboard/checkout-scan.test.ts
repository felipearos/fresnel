// @vitest-environment node
/**
 * The Add project dialog's "Found on this machine" list and the clone
 * folder's default: which folders count as checkouts, how far the scan looks,
 * and where a GitHub clone lands when the operator changes nothing.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defaultCloneParent, expandHome, scanCheckouts } from "./checkout-scan";

let home: string;
const repo = (path: string): string => {
  mkdirSync(join(home, path, ".git"), { recursive: true });
  return join(home, path);
};

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ralph-scan-")));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("scanCheckouts", () => {
  it("finds main checkouts up to three folders down, sorted", async () => {
    const widget = repo("Projects/Personal/widget");
    const notes = repo("notes");
    repo("a/b/c/too-deep");
    expect(await scanCheckouts([home])).toEqual([notes, widget]);
  });

  it("skips linked worktrees, hidden folders and dependency trees", async () => {
    mkdirSync(join(home, "worktree"), { recursive: true });
    writeFileSync(join(home, "worktree", ".git"), "gitdir: /elsewhere\n");
    repo(".cache/hidden");
    repo("app/node_modules/pkg");
    const app = repo("lib");
    expect(await scanCheckouts([home])).toEqual([app]);
  });

  it("does not descend into a checkout, and lists a folder reached twice once", async () => {
    const outer = repo("outer");
    repo("outer/vendored");
    expect(await scanCheckouts([home, join(home, "outer"), home])).toEqual([outer]);
  });

  it("looks three levels below each root, even one the walk from home already passed", async () => {
    const deep = repo("Projects/Personal/usagebar/sync-server");
    expect(await scanCheckouts([home])).toEqual([]);
    expect(await scanCheckouts([home, join(home, "Projects/Personal/usagebar")])).toEqual([deep]);
  });

  it("stops at its folder budget and its checkout cap", async () => {
    for (const name of ["a", "b", "c", "d"]) repo(name);
    expect(await scanCheckouts([home], { max: 2 })).toHaveLength(2);
    expect(await scanCheckouts([home], { budget: 1 })).toEqual([]);
  });

  it("answers nothing for a root that does not exist", async () => {
    expect(await scanCheckouts([join(home, "gone")])).toEqual([]);
  });
});

describe("defaultCloneParent", () => {
  it("is the folder most projects sit in", () => {
    expect(defaultCloneParent(["/h/P/a", "/h/P/b", "/h/c"], "/h")).toBe("/h/P");
  });

  it("is the only project's folder when there is one", () => {
    expect(defaultCloneParent(["/h/P/a"], "/h")).toBe("/h/P");
  });

  it("is home with no projects, or when every project sits alone", () => {
    expect(defaultCloneParent([], "/h")).toBe("/h");
    expect(defaultCloneParent(["/h/P/a", "/h/Q/b"], "/h")).toBe("/h");
  });
});

describe("expandHome", () => {
  it("expands ~ and ~/ only", () => {
    expect(expandHome("~", "/home/op")).toBe("/home/op");
    expect(expandHome("~/Projects/widget", "/home/op")).toBe("/home/op/Projects/widget");
    expect(expandHome("/abs/~x", "/home/op")).toBe("/abs/~x");
    expect(expandHome("~other/x", "/home/op")).toBe("~other/x");
  });
});
