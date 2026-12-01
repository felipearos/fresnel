import { describe, expect, it } from "vitest";

import { keepLineupDraft, lineupDraft } from "./lineup-drafts";

describe("lineup drafts", () => {
  it("keeps a loop's draft until it is forgotten, and keeps loops apart", () => {
    const draft = { base: "{}", config: { night: { executor: { runner: "claude", model: "m" } } }, changes: 2 };
    keepLineupDraft("night", draft);
    expect(lineupDraft("night")).toEqual(draft);
    expect(lineupDraft("day")).toBeUndefined();
    keepLineupDraft("night", null);
    expect(lineupDraft("night")).toBeUndefined();
  });

  it("replaces a kept draft with a newer one", () => {
    keepLineupDraft("night", { base: "{}", config: {}, changes: 1 });
    keepLineupDraft("night", { base: "{}", config: { a: 1 }, changes: 3 });
    expect(lineupDraft("night")?.changes).toBe(3);
    keepLineupDraft("night", null);
  });
});
