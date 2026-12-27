// @vitest-environment node
/** The ticket tab's Open in: the adapter's one script, the group's two rows and the T3 Code link. */
import { describe, expect, it, vi } from "vitest";

import type { ExecResult, Invocation } from "./executor";
import type { LocalContext } from "./local-world";
import type { TicketDetailAdapter } from "./ticket-detail-adapter";
import { createTicketOpenAdapter } from "./ticket-open-adapter";
import { parseTicketOpenRequest, ticketOpenGroup } from "./ticket-open-group";
import { t3Link } from "./ui/open-ticket-in-model";

const TICKET = { ref: "#72", title: "Publish & ship", url: "https://github.com/acme/shop/issues/72" };

describe("the adapter", () => {
  const over = (result: Partial<ExecResult>) => {
    const calls: Invocation[] = [];
    const adapter = createTicketOpenAdapter({
      cliDir: "/harness",
      root: "/repo",
      bunPath: "bun",
      env: {},
      exec: async (call) => {
        calls.push(call);
        return { status: 0, stdout: "", stderr: "", ...result } as ExecResult;
      },
    });
    return { adapter, calls };
  };

  it("hands the ticket over on stdin, in the project's checkout", async () => {
    const { adapter, calls } = over({ stdout: '{"version":1,"problem":null}' });
    expect(await adapter.open("board", TICKET)).toEqual({ problem: null });
    expect(calls[0]).toMatchObject({ args: ["/harness/plugins/ticket-openers.ts", "open", "--plugin", "board"], cwd: "/repo", input: JSON.stringify(TICKET) });
    expect(calls[0]!.env!.RALPH_STATE_ROOT).toBe("/repo");
  });

  it("reads the list, and says what went wrong instead of throwing", async () => {
    expect(await over({ stdout: '{"version":1,"openers":[{"id":"board","title":"Board","mark":{"viewBox":"0 0 24 24","path":"M0 0h24"}},{"id":"plain","mark":{"path":7}},{}],"problem":null}' }).adapter.list()).toEqual({
      openers: [
        { id: "board", title: "Board", mark: { viewBox: "0 0 24 24", path: "M0 0h24" } },
        { id: "plain", title: "plain", mark: null },
      ],
      problem: null,
    });
    expect(await over({ status: 1, stderr: "x\nboom" }).adapter.list()).toEqual({ openers: [], problem: "boom" });
    expect((await over({ status: null }).adapter.open("board", TICKET)).problem).toMatch(/did not finish/);
  });
});

describe("the routes", () => {
  const post = (body: unknown) => ({ context: { request: new Request("http://x/", { method: "POST", body: JSON.stringify(body) }) } as unknown as LocalContext });
  const open = vi.fn(async () => ({ problem: null }));
  const world = (view: unknown) =>
    ticketOpenGroup({ list: async () => ({ openers: [], problem: null }), open }, { view: async () => view } as unknown as TicketDetailAdapter)["POST /api/ticket/open"] as unknown as (
      input: ReturnType<typeof post>,
    ) => Promise<Record<string, unknown>>;

  it("opens the address the tracker gives, never one from the page", async () => {
    expect(await world(TICKET)(post({ number: 72, opener: "board", url: "https://evil.example" }))).toEqual({ body: { problem: null } });
    expect(open).toHaveBeenLastCalledWith("board", TICKET);
  });

  it("says why when the ticket has no address or could not be read", async () => {
    open.mockClear();
    expect(await world({ ...TICKET, url: null })(post({ number: 72, opener: "board" }))).toEqual({ body: { problem: "#72 has no web address to open" } });
    expect(await world({ problem: "no issue" })(post({ number: 72, opener: "board" }))).toEqual({ status: 502, error: "no issue" });
    expect(await world(TICKET)(post({ number: 0, opener: "board" }))).toMatchObject({ status: 400 });
    expect(open).not.toHaveBeenCalled();
  });

  it("refuses an opener that is not a plugin's name", () => {
    for (const opener of ["", "../x", "--agent", 3]) expect(() => parseTicketOpenRequest({ number: 1, opener })).toThrow();
  });
});

describe("the T3 Code link", () => {
  it("carries the ticket and its repository, encoded", () => {
    const url = new URL(t3Link(TICKET, "https://github.com/acme/shop"));
    expect([url.protocol, url.host]).toEqual(["t3code:", "new"]);
    expect(url.searchParams.get("prompt")).toContain("Work on #72 Publish & ship\nhttps://github.com/acme/shop/issues/72");
    expect(url.searchParams.get("repo")).toBe("https://github.com/acme/shop");
    expect(t3Link(TICKET, null)).not.toContain("repo=");
  });
});
