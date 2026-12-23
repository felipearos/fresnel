/** `phone.css` reaches phones only: a desktop draws as if the file were not there (#863). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** The declarations' at-rule chains: for each `property: value`, the media queries around it. */
function mediaAround(css: string): { rule: string; media: string[] }[] {
  const found: { rule: string; media: string[] }[] = [];
  const open: string[] = [];
  for (const [, prelude, end] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]*)([{};])/g)) {
    if (end === "{") open.push(prelude!.trim().replace(/\s+/g, " "));
    else {
      if (prelude!.trim() !== "") found.push({ rule: `${open.at(-1)} { ${prelude!.trim()} }`, media: open.filter((entry) => entry.startsWith("@media")) });
      if (end === "}") open.pop();
    }
  }
  return found;
}

/** Narrower than the breakpoint of `hooks/use-mobile.ts`, or a touch screen too low for anything but a phone on its side. */
const PHONES = ["@media (width < 48rem)", "@media (width < 48rem), ((pointer: coarse) and (height < 32rem))"];

const outsidePhones = (css: string): string[] =>
  mediaAround(css)
    .filter(({ media }) => !media.some((query) => PHONES.includes(query)))
    .map(({ rule }) => rule);

describe("phone.css", () => {
  it("has no rule that applies above the phone breakpoint", () => {
    const css = readFileSync(join(import.meta.dirname, "phone.css"), "utf8");
    expect(mediaAround(css).length).toBeGreaterThan(20);
    expect(outsidePhones(css)).toEqual([]);
  });

  it("would be caught with one", () => {
    expect(outsidePhones("a { color: red } @media (width < 48rem) { b { color: red; } }")).toEqual(["a { color: red }"]);
    expect(outsidePhones("@media (width < 90rem) { a { color: red } }")).toEqual(["a { color: red }"]);
  });
});
