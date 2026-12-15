import { describe, expect, it } from "vitest";

import type { ExecResult, Invocation } from "./executor";
import { createTicketDetailAdapter, narrowTicketDetail, TICKET_DETAIL_SURFACE } from "./ticket-detail-adapter";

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

describe("the ticket tab's adapter", () => {
  it("runs only tracker.ts view --json --history with the number, under the project's checkout and id", async () => {
    const calls: Invocation[] = [];
    const exec = async (invocation: Invocation): Promise<ExecResult> => {
      calls.push(invocation);
      return { status: 0, stdout: JSON.stringify(ISSUE), stderr: "" };
    };
    const adapter = createTicketDetailAdapter({ cliDir: "/harness", bunPath: "/bin/bun", project: { id: "sf", root: "/repo" }, exec, env: {}, now: () => 0 });
    const view = await adapter.view(160);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.command).toBe("/bin/bun");
    expect(calls[0]!.args).toEqual(["/harness/tracker/tracker.ts", ...TICKET_DETAIL_SURFACE.view.args, "160"]);
    expect(calls[0]!.env).toMatchObject({ RALPH_PROJECT: "/repo", RALPH_PROJECT_ID: "sf" });
    expect(view).toMatchObject({ number: 160, state: "closed", closedAs: "completed", labels: ["remi-done"], pullRequests: ["https://github.com/o/r/pull/226"] });
    if (!("comments" in view)) throw new Error("no view");
    expect(view.comments).toEqual([
      { author: "felipe", body: "starting", at: "2026-12-02T15:47:13Z" },
      { author: null, body: "no author", at: null },
    ]);
  });

  it("answers the tracker's last stderr line when it fails, and asks again next time", async () => {
    let calls = 0;
    const exec = async (): Promise<ExecResult> => {
      calls++;
      return { status: 1, stdout: "", stderr: "tracker: reading\nissue 999 not found" };
    };
    const adapter = createTicketDetailAdapter({ cliDir: "/h", bunPath: "bun", project: { id: "p", root: "/r" }, exec, env: {} });
    expect(await adapter.view(999)).toEqual({ problem: "issue 999 not found" });
    await adapter.view(999);
    expect(calls).toBe(2);
  });

  it("keeps the label edits it can read, and none at all when the tracker sent none", () => {
    const view = narrowTicketDetail(
      {
        number: 7,
        labelEvents: [
          { label: "ralph-wip", action: "added", actor: "acme-bot", at: "2026-12-15T04:06:40Z" },
          { label: "ralph-wip", action: "moved", at: "2026-12-15T04:07:00Z" },
          { action: "removed", at: "2026-12-15T04:08:00Z" },
        ],
      },
      "t",
    );
    expect(view!.labelEvents).toEqual([{ label: "ralph-wip", action: "added", actor: "acme-bot", at: "2026-12-15T04:06:40Z" }]);
    expect(narrowTicketDetail({ number: 7 }, "t")!.labelEvents).toBeNull();
    expect(narrowTicketDetail({ number: 7, labelEvents: null }, "t")!.labelEvents).toBeNull();
  });

  it("refuses what is not a ticket", () => {
    expect(narrowTicketDetail({ title: "no number" }, "t")).toBeNull();
    expect(narrowTicketDetail(null, "t")).toBeNull();
  });
});
