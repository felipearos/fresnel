import { describe, expect, it } from "vitest";

import { matchesQuery, pageOf, paginate } from "./pager-model";

const list = Array.from({ length: 23 }, (_, index) => index + 1);

describe("paginate", () => {
  it("cuts the list into pages and says where the page sits", () => {
    expect(paginate(list, 0, 10)).toEqual({ rows: list.slice(0, 10), page: 0, pages: 3, from: 1, to: 10, total: 23 });
    expect(paginate(list, 2, 10)).toMatchObject({ rows: [21, 22, 23], page: 2, from: 21, to: 23 });
  });

  it("clamps a page past the end to the last one, and a negative one to the first", () => {
    expect(paginate(list, 9, 10).page).toBe(2);
    expect(paginate(list, -1, 10).page).toBe(0);
  });

  it("draws an empty list as one empty page", () => {
    expect(paginate([], 3, 10)).toEqual({ rows: [], page: 0, pages: 1, from: 0, to: 0, total: 0 });
  });

  it("never divides by a zero size", () => {
    expect(paginate(list, 0, 0).rows).toEqual([1]);
  });
});

describe("pageOf", () => {
  it("finds the page an index sits on", () => {
    expect(pageOf(0, 10)).toBe(0);
    expect(pageOf(9, 10)).toBe(0);
    expect(pageOf(10, 10)).toBe(1);
  });
});

describe("matchesQuery", () => {
  it("matches every word in any order, case-folded", () => {
    expect(matchesQuery("flaky TEST", "a test that is flaky")).toBe(true);
    expect(matchesQuery("flaky missing", "a test that is flaky")).toBe(false);
  });

  it("finds an issue by its number with or without the hash", () => {
    expect(matchesQuery("#123", 123, "title")).toBe(true);
    expect(matchesQuery("123", 123)).toBe(true);
  });

  it("matches everything on an empty query and skips missing fields", () => {
    expect(matchesQuery("  ", null)).toBe(true);
    expect(matchesQuery("x", null, undefined)).toBe(false);
  });
});
