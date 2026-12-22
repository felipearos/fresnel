// The merge queue must outlast the CI it waits for. Mergify counts
// `checks_timeout` from the moment it opens the batch, not from the moment its
// test job starts, and the Buildkite fallback runs one test job at a time: a
// batch may first wait for a whole job ahead of it. At 30 min a green pull
// request left the queue with CHECKS_TIMEOUT and no failed job (#788).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

/**
 * The minutes on the one line of `file` that `setting` matches. Read as text:
 * the suite runs on Node, which has no YAML parser. More or fewer than one
 * match fails, so a renamed key or a second queue rule cannot pass unread.
 */
function minutes(file: string, setting: RegExp): number {
  const found = [...readFileSync(join(ROOT, file), "utf8").matchAll(setting)];
  expect(found, `${file}: lines matching ${setting}`).toHaveLength(1);
  return Number(found[0]![1]);
}

describe("the merge queue's checks_timeout", () => {
  it("covers a full test job ahead of the batch and the batch's own", () => {
    const queue = minutes(".mergify.yml", /^\s*checks_timeout:\s*(\d+) min\s*$/gm);
    const job = minutes(".buildkite/pipeline.yml", /^\s*timeout_in_minutes:\s*(\d+)\s*$/gm);
    expect(queue).toBeGreaterThanOrEqual(2 * job);
  });
});
