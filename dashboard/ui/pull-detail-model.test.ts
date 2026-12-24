import { describe, expect, it } from "vitest";

import type { PullThreadView } from "../contracts";
import { checkDuration, checksLine, displayLogin, foldsAt, headerTitle, labelStyle, parseDiff, pullHeaderStatus, pullNumbersOf, pullsNamed, splitPath, unquote, tallyChecks, threadsByLine, visibleText } from "./pull-detail-model";

const PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 111..222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,4 @@ export function a() {",
  " one",
  "-two",
  "+two!",
  "+three",
  " four",
  "\\ No newline at end of file",
  "diff --git a/new.md b/new.md",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/new.md",
  "@@ -0,0 +1 @@",
  "+hello",
  "diff --git a/gone.txt b/gone.txt",
  "deleted file mode 100644",
  "--- a/gone.txt",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-bye",
  "diff --git a/old/name.ts b/new/name.ts",
  "similarity index 100%",
  "rename from old/name.ts",
  "rename to new/name.ts",
  "diff --git a/logo.png b/logo.png",
  "Binary files a/logo.png and b/logo.png differ",
  "",
].join("\n");

describe("pullHeaderStatus", () => {
  it("names what the full read says, over the row", () => {
    expect(pullHeaderStatus({ status: "merged", draft: false }, { draft: false })).toBe("merged");
    expect(pullHeaderStatus({ status: "closed", draft: true }, { draft: true })).toBe("closed");
    expect(pullHeaderStatus({ status: "open", draft: true }, { draft: false })).toBe("draft");
    expect(pullHeaderStatus({ status: "open", draft: false }, { draft: true })).toBe("open");
  });

  it("goes by the open list's row until the full read lands", () => {
    expect(pullHeaderStatus(null, { draft: false })).toBe("open");
    expect(pullHeaderStatus(null, { draft: true })).toBe("draft");
  });

  it("claims nothing when nothing was read", () => {
    expect(pullHeaderStatus(null, null)).toBeNull();
  });
});

describe("headerTitle", () => {
  it("is the known title, whether or not the read is still out", () => {
    expect(headerTitle("Fix it", true, "#12")).toBe("Fix it");
    expect(headerTitle("Fix it", false, "#12")).toBe("Fix it");
  });

  it("waits only while the first read is out, then falls back to the number", () => {
    expect(headerTitle(null, true, "#12")).toBeNull();
    expect(headerTitle(null, false, "ENG-12")).toBe("ENG-12");
    expect(headerTitle("", false, "#12")).toBe("#12");
  });
});

describe("parseDiff", () => {
  const files = parseDiff(PATCH);

  it("cuts the patch into its files, with each one's status and counts", () => {
    expect(files.map((file) => [file.path, file.status, file.additions, file.deletions, file.binary])).toEqual([
      ["src/a.ts", "modified", 2, 1, false],
      ["new.md", "added", 1, 0, false],
      ["gone.txt", "deleted", 0, 1, false],
      ["new/name.ts", "renamed", 0, 0, false],
      ["logo.png", "modified", 0, 0, true],
    ]);
    expect(files[3]!.from).toBe("old/name.ts");
  });

  it("numbers each line in the old and new file", () => {
    const [hunk] = files[0]!.hunks;
    expect(hunk!.header).toBe("@@ -1,3 +1,4 @@ export function a() {");
    expect(hunk!.lines).toEqual([
      { kind: "context", text: "one", old: 1, new: 1 },
      { kind: "del", text: "two", old: 2, new: null },
      { kind: "add", text: "two!", old: null, new: 2 },
      { kind: "add", text: "three", old: null, new: 3 },
      { kind: "context", text: "four", old: 3, new: 4 },
      { kind: "note", text: "No newline at end of file", old: null, new: null },
    ]);
  });

  it("decodes git's quoted paths, so a non-ASCII file meets its review threads", () => {
    const patch = ['diff --git "a/caf\\303\\251 x.ts" "b/caf\\303\\251 x.ts"', "--- a/x", "+++ b/x", "@@ -1 +1 @@", "-a", "+b", ""].join("\n");
    expect(parseDiff(patch).map((file) => file.path)).toEqual(["café x.ts"]);
    expect(unquote('"tab\\there \\"q\\""')).toBe('tab\there "q"');
    expect(unquote("plain/path.ts")).toBe("plain/path.ts");
  });

  it("answers nothing for an empty or foreign patch, never throws", () => {
    expect(parseDiff("")).toEqual([]);
    expect(parseDiff("not a diff\n@@ nonsense")).toEqual([]);
  });
});

describe("threadsByLine", () => {
  const thread = (id: string, path: string, line: number | null, outdated = false, side: "left" | "right" = "right"): PullThreadView => ({ id, path, line, side, hunk: null, outdated, comments: [] });

  it("places a file's current threads on their side's line and keeps outdated ones apart", () => {
    const { placed, loose } = threadsByLine(
      [thread("1", "a.ts", 4), thread("2", "a.ts", 4), thread("6", "a.ts", 4, false, "left"), thread("3", "a.ts", 9, true), thread("4", "b.ts", 1), thread("5", "a.ts", null)],
      "a.ts",
    );
    expect([...placed.entries()].map(([slot, list]) => [slot, list.map((each) => each.id)])).toEqual([
      ["right:4", ["1", "2"]],
      ["left:4", ["6"]],
    ]);
    expect(loose.map((each) => each.id)).toEqual(["3", "5"]);
  });
});

describe("checks", () => {
  it("tallies and words them, what failed first", () => {
    const tally = tallyChecks([
      { name: "a", workflow: null, result: "pass", url: null, startedAt: null, completedAt: null },
      { name: "b", workflow: null, result: "fail", url: null, startedAt: null, completedAt: null },
      { name: "c", workflow: null, result: "pending", url: null, startedAt: null, completedAt: null },
      { name: "d", workflow: null, result: "skipped", url: null, startedAt: null, completedAt: null },
    ]);
    expect(tally).toEqual({ pass: 1, fail: 1, pending: 1, other: 1 });
    expect(checksLine(tally)).toBe("1 failing, 1 running, 1 passed, 1 skipped");
    expect(checksLine({ pass: 0, fail: 0, pending: 0, other: 0 })).toBe("No checks reported");
  });

  it("says how long a finished check took", () => {
    expect(checkDuration({ startedAt: "2026-12-01T10:00:00Z", completedAt: "2026-12-01T10:01:20Z" })).toBe("1m 20s");
    expect(checkDuration({ startedAt: "2026-12-01T10:00:00Z", completedAt: "2026-12-01T10:00:09Z" })).toBe("9s");
    expect(checkDuration({ startedAt: "2026-12-01T10:00:00Z", completedAt: null })).toBeNull();
  });
});

describe("looks", () => {
  it("tints a label from its hex and ignores a malformed one", () => {
    expect(labelStyle("cbaa88")?.backgroundColor).toBe("rgb(203 170 136 / 0.18)");
    expect(labelStyle(null)).toBeNull();
    expect(labelStyle("#fff")).toBeNull();
  });

  it("splits a path, names a bot as people do, and folds long bodies", () => {
    expect(splitPath("dashboard/ui/app.tsx")).toEqual({ dir: "dashboard/ui/", name: "app.tsx" });
    expect(splitPath("README.md")).toEqual({ dir: "", name: "README.md" });
    expect(displayLogin("mergify[bot]")).toBe("mergify");
    expect(foldsAt("short")).toBe(false);
    expect(foldsAt("x".repeat(700))).toBe(true);
    expect(foldsAt(Array.from({ length: 20 }, () => "line").join("\n"))).toBe(true);
  });
});

describe("pullNumbersOf", () => {
  it("keeps this repository's PR links and drops the rest", () => {
    const urls = ["https://github.com/o/r/pull/12", "https://github.com/O/R/pull/13/files", "https://github.com/x/y/pull/9", "https://linear.app/t/issue/ENG-1"];
    expect(pullNumbersOf(urls, "https://github.com/o/r")).toEqual([12, 13]);
    expect(pullNumbersOf(urls, null)).toEqual([12, 13, 9]);
  });

  it("finds the project's other repositories' too, each under its own key (#925)", () => {
    const repo = (key: string, home: boolean) => ({ key, slug: `o/${key}`, home, url: `https://github.com/o/${key}` });
    const urls = ["https://github.com/o/api/pull/12", "https://github.com/o/web/pull/12", "https://github.com/x/y/pull/9"];
    const both = [repo("api", true), repo("web", false)];
    expect(pullsNamed(urls, "https://github.com/o/api", both)).toEqual([{ number: 12 }, { number: 12, repo: "web" }]);
    expect(pullsNamed(urls, null, both)).toEqual([{ number: 12, repo: "web" }]);
    expect(pullsNamed(urls, "https://github.com/o/api", [])).toEqual([{ number: 12 }]);
  });
});

describe("visibleText", () => {
  it("drops the loops' hidden markers and keeps what a reader sees", () => {
    expect(visibleText("<!-- ralph:triage attempt=1 -->\n<!-- ralph:triage-op id=release-1 -->")).toBe("");
    expect(visibleText("Ready.\n<!-- ralph:x -->")).toBe("Ready.");
    expect(visibleText("a <!-- one\nline two --> b")).toBe("a  b");
  });
});
