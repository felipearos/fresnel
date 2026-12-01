import { afterEach, describe, expect, it } from "vitest";

import { keepLineupDraft, lineupDraft, lineupDraftKey } from "./lineup-drafts";
import { resetScreenProjectForTests, setScreenProject } from "./screen-project";

describe("lineup drafts", () => {
  // The store is module-wide: a failed assertion must not leave a draft for the next test.
  afterEach(() => keepLineupDraft("acme/night", null));

  it("keeps a loop's draft until it is forgotten, and keeps loops apart", () => {
    const draft = { base: "{}", config: { night: { executor: { runner: "claude", model: "m" } } }, changes: 2 };
    keepLineupDraft("acme/night", draft);
    expect(lineupDraft("acme/night")).toEqual(draft);
    expect(lineupDraft("acme/day")).toBeUndefined();
    keepLineupDraft("acme/night", null);
    expect(lineupDraft("acme/night")).toBeUndefined();
  });

  it("replaces a kept draft with a newer one", () => {
    keepLineupDraft("acme/night", { base: "{}", config: {}, changes: 1 });
    keepLineupDraft("acme/night", { base: "{}", config: { a: 1 }, changes: 3 });
    expect(lineupDraft("acme/night")?.changes).toBe(3);
  });
});

describe("lineupDraftKey", () => {
  afterEach(() => resetScreenProjectForTests());

  it("keeps same-named loops of two projects apart", () => {
    setScreenProject("acme");
    const acme = lineupDraftKey("night");
    setScreenProject("example-org");
    expect(lineupDraftKey("night")).not.toBe(acme);
  });
});
