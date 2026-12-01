import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { brokenLinks, hook, reminders } from "./docs-sync";
import { scratchDir } from "./test-scratch";

const docs = (texts: Record<string, string>) => (path: string) => texts[path] ?? "";
const AGENTS = "- `ralph.sh` — the supervisor\n- `dashboard/` — the operator page\n";

describe("reminders", () => {
  it("asks for the area's doc when its code changed and the doc did not", () => {
    const found = reminders([{ path: "dashboard/server.ts", added: false }], [], docs({ "AGENTS.md": AGENTS }));
    expect(found).toEqual(["the dashboard changed (`dashboard/server.ts`) but `dashboard/README.md` did not"]);
  });

  it("is satisfied when any of the area's docs changed too", () => {
    const changes = [
      { path: "roles.ts", added: false },
      { path: "adding-an-agent.md", added: false },
    ];
    expect(reminders(changes, [], docs({ "AGENTS.md": AGENTS }))).toEqual([]);
  });

  it("ignores tests, fixtures and records", () => {
    const changes = [
      { path: "dashboard/server.test.ts", added: false },
      { path: "fixtures/loggd/.ralph/prompt.md", added: false },
      { path: "journal/loggd/x.md", added: true },
    ];
    expect(reminders(changes, [], docs({ "AGENTS.md": AGENTS }))).toEqual([]);
  });

  it("names a new source file AGENTS.md does not list", () => {
    const found = reminders([{ path: "widget.ts", added: true }], [], docs({ "AGENTS.md": AGENTS }));
    expect(found).toEqual(['new file `widget.ts` is not in AGENTS.md "Where things live"']);
  });

  it("accepts a new file under a directory AGENTS.md lists", () => {
    expect(reminders([{ path: "dashboard/new-panel.ts", added: true }, { path: "dashboard/README.md", added: false }], [], docs({ "AGENTS.md": AGENTS }))).toEqual([]);
  });

  it("names a RALPH_ setting the manual does not describe", () => {
    const found = reminders([], ['+const x = env.RALPH_NEW_KNOB ?? "1";', "+env.RALPH_OLD"], docs({ "AGENTS.md": AGENTS, "docs/operations.md": "`RALPH_OLD` does a thing" }));
    expect(found).toEqual(["setting `RALPH_NEW_KNOB` is not described in docs/operations.md"]);
  });
});

describe("hook", () => {
  it("stays silent in a loop, a bypassed session, and a stop it already blocked", () => {
    expect(hook({}, { RALPH_LOOP_NAME: "ralph" })).toBeNull();
    expect(hook({ permission_mode: "bypassPermissions" }, {})).toBeNull();
    expect(hook({ stop_hook_active: true }, {})).toBeNull();
  });
});

describe("brokenLinks", () => {
  it("finds a relative link to a missing file and skips URLs, anchors and code", () => {
    const root = scratchDir("docs-sync-");
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "here.md"), "x");
    writeFileSync(
      join(root, "docs", "a.md"),
      "[ok](../here.md#part) [web](https://example.com) [self](#top) [gone](missing.md)\n```\n[code](nope.md)\n```\n",
    );
    expect(brokenLinks(root)).toEqual(["docs/a.md → missing.md"]);
  });

  it("finds none in this repository's docs", () => {
    expect(brokenLinks(import.meta.dirname)).toEqual([]);
  });
});
