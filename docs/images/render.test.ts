import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { CARDS, type Snapshot } from "./render";

const data = JSON.parse(readFileSync(join(import.meta.dirname, "data.json"), "utf8")) as Snapshot;

describe("README cards", () => {
  it("has a committed PNG for every card the README can show", () => {
    for (const name of Object.keys(CARDS)) {
      expect(() => readFileSync(join(import.meta.dirname, `${name}.png`)), `${name}.png`).not.toThrow();
    }
  });

  it("keeps the snapshot's totals consistent", () => {
    const byMonth = data.months.reduce((a, m) => a + m.merged, 0) + data.current.merged;
    expect(byMonth).toBe(data.total);
    expect(data.projects.reduce((a, p) => a + p.merged, 0)).toBe(data.total);
    expect(data.coders.reduce((a, c) => a + c.merged, 0)).toBe(data.total);
    expect(data.hours.merged.reduce((a, h) => a + h, 0)).toBe(data.total);
    expect(data.hours.merged).toHaveLength(24);
    expect(data.qodo.categories.reduce((a, c) => a + c.count, 0)).toBe(data.qodo.findings);
  });

  it("draws the snapshot's numbers, not hard-coded ones", () => {
    expect(CARDS.numbers!(data)).toContain("1,298");
    expect(CARDS.numbers!({ ...data, total: 4321 })).toContain("4,321");
    expect(CARDS.qodo!(data)).toContain(`${data.qodo.fixed} of ${data.qodo.findings}`);
  });

  it("scales the projected month against the tallest bar", () => {
    const html = CARDS.numbers!({ ...data, current: { ...data.current, projected: 250 } });
    expect(html).toContain('class="bar projbar" style="height:48.9%"');
  });

  it("shrinks the coder rows past six so a long roster stays on the card", () => {
    const six = { ...data, coders: data.coders.slice(0, 6) };
    expect(CARDS.coders!(six)).toContain("height:44px");
    expect(CARDS.coders!({ ...six, coders: [...six.coders, { name: "extra", merged: 1 }] })).toContain("height:28px");
  });
});
