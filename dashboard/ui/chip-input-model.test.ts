// @vitest-environment node
import { describe, expect, it } from "vitest";

import { chipsAfterCommit } from "./chip-input-model";

describe("chipsAfterCommit", () => {
  it("adds the typed text as one entry, commas and all", () => {
    expect(chipsAfterCommit(["ci / lint"], "test (linux, node20)")).toEqual(["ci / lint", "test (linux, node20)"]);
    expect(chipsAfterCommit([], "a,b, c")).toEqual(["a,b, c"]);
  });

  it("trims the entry, and adds nothing for blank text or a repeat", () => {
    expect(chipsAfterCommit([], "  .env.local ")).toEqual([".env.local"]);
    expect(chipsAfterCommit(["x"], "   ")).toEqual(["x"]);
    expect(chipsAfterCommit(["x"], "x")).toEqual(["x"]);
  });
});
