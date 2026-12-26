import { describe, expect, it } from "vitest";

import { draftRowIds } from "./draft-row-ids";

describe("draftRowIds", () => {
  const named = (...names: string[]) => names.map((name) => ({ name, command: "x" }));
  /** The ids after each list in turn, as the page carries them from one render to the next. */
  const through = (...lists: string[][]): string[][] => {
    let last: Parameters<typeof draftRowIds>[0] = null;
    return lists.map((names) => {
      const rows = named(...names);
      const ids = draftRowIds(last, rows);
      last = { rows, ids };
      return ids;
    });
  };

  it("starts from the names, made unique", () => {
    expect(through(["lint", "test", "", "lint", "lint"])).toEqual([["lint", "test", "row-2", "lint~2", "lint~3"]]);
    expect(through(["", "row-0"])).toEqual([["row-0", "row-0~2"]]);
  });

  it("keeps the id through a rename that passes another row's name", () => {
    const earlier = through(["tes", "test"], ["test", "test"], ["tests", "test"], ["", "test"]);
    expect(earlier).toEqual(earlier.map(() => ["tes", "test"]));
    const later = through(["test", "tes"], ["test", "test"], ["test", "tests"], ["test", ""]);
    expect(later).toEqual(later.map(() => ["test", "tes"]));
  });

  it("keeps the others when a row goes, and does not give its id away", () => {
    expect(through(["a", "b", "c"], ["a", "c"], ["a", "c", ""])).toEqual([["a", "b", "c"], ["a", "c"], ["a", "c", "row-2"]]);
  });

  it("gives each blank row its own id", () => {
    expect(through(["a"], ["a", ""], ["a", "", ""]).at(-1)).toEqual(["a", "row-1", "row-2"]);
    // The renamed row still holds the id the new blank row would get.
    expect(through(["a", ""], ["a", "b"], ["b"], ["b", ""]).at(-1)).toEqual(["row-1", "row-1~2"]);
  });

  it("follows the names in a reorder", () => {
    expect(through(["a", "b", "c"], ["ax", "b", "c"], ["c", "ax", "b"]).at(-1)).toEqual(["c", "a", "b"]);
  });

  it("is back at the first ids after a reset", () => {
    const first = ["a", "b", "c"];
    expect(through(first, ["a", "bx", "c"], first).at(-1)).toEqual(first);
    expect(through(first, ["a", "c"], ["a", "c", ""], first).at(-1)).toEqual(first);
    expect(through(first, ["c", "a", "b"], first).at(-1)).toEqual(first);
  });

  it("finds the saved rows by the draft's ids, for a page locked over an unsaved draft", () => {
    const [, , ids] = through(["lint", "test"], ["lint", "tests"], ["lint", "tests", ""]);
    expect(ids).toEqual(["lint", "test", "row-2"]);
    const draft = { rows: named("lint", "tests", "linty"), ids: ids! };
    expect(draftRowIds(draft, named("lint", "test"))[0]).toBe("lint");
    // The draft's own ids are asked of the draft, so the lock changes none of them.
    expect(draftRowIds(draft, draft.rows)).toEqual(ids);
  });

  it("gives the same ids for the same input", () => {
    const last = { rows: named("a", "b"), ids: ["a", "b"] };
    expect(draftRowIds(last, named("b", "", "c"))).toEqual(draftRowIds(last, named("b", "", "c")));
    expect(last.ids).toEqual(["a", "b"]);
  });

  it("keeps a moved row's id, also when another row takes its name", () => {
    const [a, b, c] = [{ name: "a" }, { name: "b" }, { name: "c" }] as const;
    const last = { rows: [a, b, c], ids: ["1", "2", "3"] };
    expect(draftRowIds(last, [c, a, b])).toEqual(["3", "1", "2"]);
    // The first row equals `a` in place and name, but `a` itself is still in the list.
    expect(draftRowIds(last, [{ name: "a" }, a, c])).toEqual(["a", "1", "3"]);
  });

  it("tells two unnamed rows apart when one moves past the other", () => {
    const [first, second] = [{ name: "" }, { name: "" }] as const;
    const ids = draftRowIds(null, [first, second]);
    expect(ids).toEqual(["row-0", "row-1"]);
    expect(draftRowIds({ rows: [first, second], ids }, [second, first])).toEqual(["row-1", "row-0"]);
  });

  it("claims each id once when the same object is in the list twice", () => {
    const row = { name: "a" };
    const ids = draftRowIds({ rows: [row], ids: ["a"] }, [row, row]);
    expect(ids).toEqual(["a", "a~2"]);
    expect(draftRowIds({ rows: [row, row], ids }, [row, row])).toEqual(ids);
  });
});
