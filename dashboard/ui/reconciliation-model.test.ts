// @vitest-environment node
/**
 * The Reconciliation page's decisions on a phone. `.tsx` has no tests, so the
 * grouping, the split of a path and every text are pinned here.
 */
import { describe, expect, it } from "vitest";

import type { UnattributedWorktree } from "../contracts";
import {
  countLine,
  findLeftover,
  leftoverGroups,
  prunableCount,
  type ReconciliationView,
  rowFact,
  splitPath,
  unattributedReason,
  whatToDo,
} from "./reconciliation-model";

const record = (worktree: string, fields: Partial<UnattributedWorktree> = {}): UnattributedWorktree => ({
  worktree,
  owner: null,
  loopStatus: "unknown",
  stateProblem: null,
  ...fields,
});

const view = (
  orphaned: string[] = [],
  prunable: string[] = [],
  unattributed: UnattributedWorktree[] = [],
): ReconciliationView => ({ reconciliation: { orphaned, prunable }, unattributed });

const entriesOf = (from: ReconciliationView) => leftoverGroups(from).flatMap((group) => group.entries);

describe("leftoverGroups", () => {
  it("puts orphaned, prunable and unattributed in that order, each in the order read", () => {
    const groups = leftoverGroups(view(["/wt/z", "/wt/a"], ["/wt/p"], [record("/wt/u")]));
    expect(groups.map(({ kind, line, entries }) => [kind, line, entries.map((entry) => entry.name)])).toEqual([
      ["orphaned", "Folder gone, Git keeps the entry.", ["z", "a"]],
      ["prunable", "Folder gone, safe to clean up.", ["p"]],
      ["unattributed", "A record no roster loop owns.", ["u"]],
    ]);
  });

  it("leaves out an empty group", () => {
    expect(leftoverGroups(view(["/wt/a"], [], [record("/wt/u")])).map((group) => group.kind)).toEqual([
      "orphaned",
      "unattributed",
    ]);
    expect(leftoverGroups(view())).toEqual([]);
  });

  it("keeps the path as it was read, trailing slash and all", () => {
    expect(entriesOf(view(["/wt/a/"]))[0]).toMatchObject({ path: "/wt/a/", name: "a", parent: "/wt" });
  });

  it("tells two folders of the same name apart by their parents", () => {
    const entries = entriesOf(view(["/one/ralph", "/two/ralph"]));
    expect(entries.map((entry) => entry.name)).toEqual(["ralph", "ralph"]);
    expect(entries.map(rowFact)).toEqual(["/one", "/two"]);
    expect(new Set(entries.map((entry) => entry.key)).size).toBe(2);
  });

  it("gives the same path in two kinds two keys", () => {
    const from = view([], ["/wt/a"], [record("/wt/a")]);
    const entries = entriesOf(from);
    expect(new Set(entries.map((entry) => entry.key)).size).toBe(2);
    expect(entries.map((entry) => findLeftover(from, entry.key)?.kind)).toEqual(["prunable", "unattributed"]);
  });

  it("carries the reason and the loop status of an unattributed record", () => {
    const [entry] = entriesOf(view([], [], [record("/wt/u", { owner: "zed", loopStatus: "stale" })]));
    expect(entry).toMatchObject({ kind: "unattributed", reason: "record owned by zed", loopStatus: "stale" });
  });
});

describe("splitPath", () => {
  it.each([
    ["/home/op/wt", "wt", "/home/op"],
    ["/home/op/wt/", "wt", "/home/op"],
    ["/home/op/wt///", "wt", "/home/op"],
    ["/home/op//wt", "wt", "/home/op"],
    ["/x", "x", "/"],
    ["/", "/", null],
    ["//", "/", null],
    ["wt", "wt", null],
    ["wt/", "wt", null],
  ])("splits %s", (path, name, parent) => {
    expect(splitPath(path)).toEqual({ name, parent });
  });
});

describe("unattributedReason", () => {
  it("names the owner first, then the record's problem, then that nothing is known", () => {
    expect(unattributedReason(record("/wt/u", { owner: "zed", stateProblem: "foreign" }))).toBe("record owned by zed");
    expect(unattributedReason(record("/wt/u", { stateProblem: "unreadable" }))).toBe("record unreadable");
    expect(unattributedReason(record("/wt/u", { stateProblem: "missing" }))).toBe("record missing");
    expect(unattributedReason(record("/wt/u", { stateProblem: "foreign" }))).toBe("record foreign");
    expect(unattributedReason(record("/wt/u"))).toBe("owner unknown");
  });
});

describe("rowFact", () => {
  it("is the parent of a folder that is gone, and the reason of a record", () => {
    expect(entriesOf(view(["/wt/a"], ["bare"], [record("/wt/u")])).map(rowFact)).toEqual([
      "/wt",
      null,
      "owner unknown",
    ]);
  });
});

describe("countLine", () => {
  it("counts one and many", () => {
    expect(countLine(1)).toBe("1 leftover, not a roster loop");
    expect(countLine(4)).toBe("4 leftovers, none is a roster loop");
  });
});

describe("prunableCount", () => {
  it("counts only what Clean up can remove", () => {
    expect(prunableCount(leftoverGroups(view(["/wt/a"], ["/wt/p", "/wt/q"], [record("/wt/u")])))).toBe(2);
  });

  it("is zero with none, with nothing left over, and before the first read", () => {
    expect(prunableCount(leftoverGroups(view(["/wt/a"], [], [record("/wt/u")])))).toBe(0);
    expect(prunableCount([])).toBe(0);
    expect(prunableCount(null)).toBe(0);
  });
});

describe("whatToDo", () => {
  it("says what to do about each kind", () => {
    expect(whatToDo("orphaned")).toBe(
      "Git does not offer to remove it: it may be locked, or on a drive that is not mounted. Check it on the host.",
    );
    expect(whatToDo("prunable")).toBe(
      "Clean up in Settings removes only Git's entry. If the folder is on a drive that is not mounted, lock the worktree first to keep it.",
    );
    expect(whatToDo("unattributed")).toBe(
      "A copied or moved record, or a loop that left the roster. Check the folder on the host before you delete anything.",
    );
  });
});

describe("findLeftover", () => {
  it("finds the entry in the latest data, and null once it is gone", () => {
    const [entry] = entriesOf(view(["/wt/a"]));
    expect(findLeftover(view(["/wt/b", "/wt/a"]), entry!.key)).toEqual(entry);
    expect(findLeftover(view(["/wt/b"], ["/wt/a"]), entry!.key)).toBeNull();
  });
});
