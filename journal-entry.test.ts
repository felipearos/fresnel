import { describe, expect, it } from "vitest";

import { commitSubject, JOURNAL_SIGNATURE, subjectLoop } from "./journal-entry";

describe("who wrote a journal entry", () => {
  it("reads back the loop a publish commit names", () => {
    expect(subjectLoop(commitSubject("rulo", "Acme", "12"))).toBe("rulo");
    expect(subjectLoop(`${commitSubject("remo", "Acme", "none")} [skip ci]`)).toBe("remo");
    expect(subjectLoop("chore(remo): learning acme a-slug")).toBeNull();
    expect(subjectLoop("Sync with upstream")).toBeNull();
  });

  it("reads the signature, not a look-alike", () => {
    expect(JOURNAL_SIGNATURE.exec("**Outcome: merged.** Loop: **remo** (worktree x)")?.[1]).toBe("remo");
    expect(JOURNAL_SIGNATURE.test("- **Loop:** remo")).toBe(false);
  });
});
