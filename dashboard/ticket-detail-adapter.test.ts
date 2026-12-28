import { describe, expect, it } from "vitest";

import { createHarness } from "./cli-read";
import { createRecordingExecutor, type Answer } from "./recording-executor";
import { createTicketDetailAdapter, narrowTicketDetail } from "./ticket-detail-adapter";

const ISSUE = {
  number: 160,
  ref: "#160",
  title: "Add-connector modal",
  body: "## What to build",
  state: "closed",
  status: "CLOSED",
  labels: ["remi-done"],
  assignees: [],
  author: "felipe",
  url: "https://github.com/o/r/issues/160",
  closedAt: "2026-12-02T18:08:12Z",
  closedAs: "completed",
  pullRequests: ["https://github.com/o/r/pull/226"],
  comments: [{ body: "starting", createdAt: "2026-12-02T15:47:13Z", author: "felipe" }, { body: "no author" }, "junk"],
};

const over = (answer: Answer, now: () => number = () => 0) => {
  const recorder = createRecordingExecutor({ fallback: answer });
  const harness = createHarness({ cliDir: "/harness", bunPath: "/bin/bun", exec: recorder.exec, env: {} });
  return { adapter: createTicketDetailAdapter({ harness, project: { id: "sf", root: "/repo" }, now }), calls: recorder.calls };
};

describe("the ticket tab's adapter", () => {
  it("runs only tracker.ts view --json --history with the number, under the project's checkout and id", async () => {
    // The clock moves while the command runs, so `readAt` shows which moment it names.
    let now = 0;
    const { adapter, calls } = over(() => {
      now = 5_000;
      return { status: 0, stdout: JSON.stringify(ISSUE), stderr: "" };
    }, () => now);
    const view = await adapter.view(160);
    // In the harness checkout, and with no `RALPH_STATE_ROOT`.
    expect(calls.map(({ invocation }) => invocation)).toEqual([
      {
        command: "/bin/bun",
        args: ["/harness/tracker/tracker.ts", "view", "--json", "--history", "160"],
        cwd: "/harness",
        env: { RALPH_PROJECT: "/repo", RALPH_PROJECT_ID: "sf" },
        timeoutMs: 30_000,
      },
    ]);
    expect(view).toMatchObject({ readAt: "1970-01-01T00:00:05.000Z" });
    expect(view).toMatchObject({ number: 160, state: "closed", closedAs: "completed", labels: ["remi-done"], pullRequests: ["https://github.com/o/r/pull/226"] });
    if (!("comments" in view)) throw new Error("no view");
    expect(view.comments).toEqual([
      { author: "felipe", body: "starting", at: "2026-12-02T15:47:13Z" },
      { author: null, body: "no author", at: null },
    ]);
  });

  it("answers the tracker's own reason when it fails, and asks again next time", async () => {
    const { adapter, calls } = over({ status: 1, stdout: "", stderr: "reading\ntracker: issue 999 not found\n" });
    expect(await adapter.view(999)).toEqual({ problem: "issue 999 not found" });
    await adapter.view(999);
    expect(calls).toHaveLength(2);
  });

  it("keeps a ticket it read for the next view", async () => {
    const { adapter, calls } = over({ status: 0, stdout: JSON.stringify(ISSUE), stderr: "" });
    expect(await adapter.view(160)).toEqual(await adapter.view(160));
    expect(calls).toHaveLength(1);
  });

  it("keeps the label edits it can read, and none at all when the tracker sent none", () => {
    const view = narrowTicketDetail({
      number: 7,
      labelEvents: [
        { label: "ralph-wip", action: "added", actor: "acme-bot", at: "2026-12-15T04:06:40Z" },
        { label: "ralph-wip", action: "moved", at: "2026-12-15T04:07:00Z" },
        { action: "removed", at: "2026-12-15T04:08:00Z" },
      ],
    });
    expect(view.labelEvents).toEqual([{ label: "ralph-wip", action: "added", actor: "acme-bot", at: "2026-12-15T04:06:40Z" }]);
    expect(narrowTicketDetail({ number: 7 }).labelEvents).toBeNull();
    expect(narrowTicketDetail({ number: 7, labelEvents: null }).labelEvents).toBeNull();
  });

  it("refuses what is not a ticket", async () => {
    const problem = "tracker.ts view answered something other than a ticket";
    for (const value of [{ title: "no number" }, null]) {
      expect(await over({ status: 0, stdout: JSON.stringify(value), stderr: "" }).adapter.view(7)).toEqual({ problem });
    }
  });
});
