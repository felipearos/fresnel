// @vitest-environment node
import { describe, expect, it } from "vitest";

import { firstWords } from "./first-words";

describe("firstWords", () => {
  it.each<[string, string, string]>([
    ["hidden markers", "<!-- ralph:x -->\nHello", "Hello"],
    ["a marker longer than the cut", `<!-- ${"x".repeat(2000)} -->Hello`, "Hello"],
    ["a code span", "Use `foo_bar_` and `**kwargs`", "Use foo_bar_ and **kwargs"],
    ["a code span with ticks in it", "Use `` a`b ``", "Use a`b"],
    ["a suggestion", "Try:\n```suggestion\nconst a = **b**;\n# not a heading\n```\nthen *go*", "Try: const a = **b**; # not a heading then go"],
    ["a quoted fence", "> ~~~ts\n> a_b_\n> ~~~\n> **after**", "a_b_ after"],
    ["a fence never closed", "```\n*a*", "*a*"],
    ["bold, italic and strike", "**a** *b* __c__ _d_ ~~e~~ ***f***", "a b c d e f"],
    ["nested emphasis", "**a *b* _c_** and **2 * 3** and **`x`**, *a **b***", "a b c and 2 * 3 and x, a b"],
    ["headings", "## Title ##\nText\n\nOther\n===", "Title Text Other"],
    ["quotes and lists", "> quoted\n> > deeper\n- one\n* two\n  + three\n1. four\n- [x] five\n\n---", "quoted deeper one two three four five"],
    ["links and images", "See [the **docs**](https://example.com/a_(b) \"title\") ![a shot](x.png) [![badge](b.svg)](https://example.com) <https://example.com/_x_>", "See the docs a shot badge https://example.com/_x_"],
    ["escaped marks", "\\*not italic\\*", "*not italic*"],
    ["HTML tags", "**<sub><sub>![P1 Badge](https://example.com/p1.svg)</sub></sub>  Keep the gate**", "P1 Badge Keep the gate"],
    ["an HTML image and entities", '<img src="a_b_c.png" alt="A shot"> <b>1 &lt; 2</b><br/>&amp; `<T>`', "A shot 1 < 2& <T>"],
    ["a quoted fence its quote ends", "> ```\n> *x*\n\nThe **fix** is `y`", "*x* The fix is y"],
    ["a table", "Sizes:\n\n| Page | Before |\n| :--- | ---: |\n| **Members** | 1 \\| 2 |\n| Reports | |\n\nDone", "Sizes: Page · Before Members · 1 | 2 Reports Done"],
    ["whitespace", "a\r\n\r\n  b\t c", "a b c"],
  ])("reads %s as plain text", (_, body, expected) => {
    expect(firstWords(body)).toBe(expected);
  });

  it.each(["snake_case_name", "2 * 3 * 4", "2*3*4", "a < b", "a < b and c > d", "имя_файла_тут", "array[0]", "m[0][1]", "f(*args, **kwargs)", "src/**/*.ts and test/**/*.ts", "#1017 is next", "~5 or ~6", "a | b", "|| a ||", "|delta| > |limit|"])(
    "leaves ordinary text alone: %s",
    (body) => {
      expect(firstWords(body)).toBe(body);
    },
  );

  it("is empty when nothing visible is left", () => {
    expect(firstWords("")).toBe("");
    expect(firstWords("<!-- ralph:x -->")).toBe("");
    expect(firstWords("```\n```")).toBe("");
  });

  it("works on the start of a huge comment only", () => {
    expect(firstWords("a".repeat(100_000))).toBe("a".repeat(1000));
  });
});
