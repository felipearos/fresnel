// @vitest-environment node
/**
 * Ralph is itself a Ralph project. Its fragments are spliced into every
 * iteration's prompt, so they must name this repository's real commands and
 * the entry doc they point at must exist (#298).
 */
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { describe, expect, it } from "vitest";

import { parsePlanFences } from "../frontier/next-tasks";

const ROOT = dirname(import.meta.dirname);
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

describe("ralph's own fragments", () => {
  it("point at an entry doc that exists", () => {
    expect(existsSync(join(ROOT, "AGENTS.md"))).toBe(true);
    // CLAUDE.md is only the import, so a loop that reads it by hand finds nothing else.
    expect(read("CLAUDE.md").trim()).toBe("@AGENTS.md");
    expect(read(".ralph/prompt.md")).toContain("AGENTS.md");
    expect(read(".ralph/coder.md")).toContain("AGENTS.md");
  });

  it("name bun gates, never npm", () => {
    for (const fragment of [".ralph/prompt.md", ".ralph/coder.md"]) {
      expect(read(fragment)).not.toMatch(/\bnpm\b/);
      expect(read(fragment)).toContain("bun run typecheck");
    }
    expect(read(".ralph/prompt.md")).toContain("bun run test");
    expect(read(".ralph/prompt.md")).toContain("bun run lint");
  });
});

describe("ralph's own merge gate", () => {
  // Qodo's review of the head was a merge condition here until its trial
  // ended; its CODEX section and review/qodo-review.ts are gone. The generic
  // prompt's §5 step 6 (required checks, no conflict, no open review thread)
  // is the whole gate now, so nothing may send a loop to wait on a reviewer
  // that no longer answers.
  it("adds no reviewer wait to §5 step 6", () => {
    const prompt = read(".ralph/prompt.md");
    expect(prompt).not.toContain("<!-- ralph:section CODEX -->");
    expect(prompt).not.toMatch(/qodo/i);
  });
});

describe("ralph's own plan", () => {
  // The fences are machine-read, and `readReferences` matches `#<n>`
  // against the section's raw text — an HTML comment included. So a note
  // recording that a hold ENDED re-fences every number it names, which is the
  // defect #299 shipped and then fixed. Asserting the live file, because the
  // parser's own behaviour is already pinned in `frontier/frontier-gate.test.ts` and
  // the thing that keeps breaking is this plan.
  it("fences nothing it only mentions inside a comment", () => {
    const plan = read(".ralph/plan.md");
    const fences = parsePlanFences(plan, { kind: "github", repository: null });
    const inComments = new Set(
      (plan.match(/<!--[\s\S]*?-->/g) ?? []).flatMap((comment) =>
        (comment.match(/#(\d+)/g) ?? []).map((ref) => Number(ref.slice(1))),
      ),
    );
    expect(
      [...fences.outOfScope, ...fences.closureParents].filter((n) => inComments.has(n)),
    ).toEqual([]);
    // …and the heading still parses, so the assertion above cannot pass by
    // matching nothing at all.
    expect(fences.outOfScope).toContain(1);
    expect(fences.closureParents.length).toBeGreaterThan(0);
  });
});
