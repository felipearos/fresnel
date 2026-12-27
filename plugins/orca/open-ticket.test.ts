// @vitest-environment node
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { Called } from "./cli";
import { findCli, openTicketInOrca, workspaceName, type OpenTicketVerb } from "./open-ticket";

const scratch = mkdtempSync(join(tmpdir(), "ralph-open-ticket-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const TICKET = { ref: "#72", title: "Publish the thing", url: "https://github.com/acme/shop/issues/72" };
const ok = (result: Record<string, unknown> = {}): Called => ({ ok: true, result, why: "", kind: null, code: null });
const no = (why: string): Called => ({ ok: false, result: null, why, kind: "refused", code: null });

function orca(answers: Partial<Record<OpenTicketVerb, Called>>) {
  const calls: [string, string[]][] = [];
  const call = (verb: OpenTicketVerb, args: string[]): Called => {
    calls.push([verb, args]);
    return answers[verb] ?? ok();
  };
  return { calls, call };
}

describe("opening a ticket in Orca", () => {
  it("brings up the workspace that already carries the ticket, and makes no other", () => {
    const { calls, call } = orca({
      "reference find": ok({ matches: [{ workspace: { id: "folder", kind: "folder" } }, { workspace: { id: "repo-1::/ws/72", kind: "worktree" } }] }),
    });
    expect(openTicketInOrca("/work/shop", TICKET, call)).toEqual({ ok: true });
    expect(calls).toEqual([
      ["open", []],
      ["reference find", [TICKET.url]],
      ["worktree activate", ["--worktree", "id:repo-1::/ws/72"]],
    ]);
  });

  it("makes a linked workspace in the project Orca knows, with no agent", () => {
    const { calls, call } = orca({ "reference find": ok({ matches: [] }), "repo list": ok({ repos: [{ id: "r1", path: "/work/shop" }] }) });
    expect(openTicketInOrca("/work/shop", TICKET, call)).toEqual({ ok: true });
    expect(calls.map(([verb]) => verb)).not.toContain("repo add");
    expect(calls.at(-1)).toEqual([
      "worktree create",
      ["--repo", "id:r1", "--name", "72-publish-the-thing", "--reference", TICKET.url, "--no-parent", "--activate"],
    ]);
  });

  it("adds a project Orca does not know first", () => {
    const { calls, call } = orca({ "repo list": ok({ repos: [{ id: "r1", path: "/work/other" }] }) });
    expect(openTicketInOrca("/work/shop", TICKET, call)).toEqual({ ok: true });
    expect(calls).toContainEqual(["repo add", ["--path", "/work/shop"]]);
    expect(calls.at(-1)![1].slice(0, 2)).toEqual(["--repo", "path:/work/shop"]);
  });

  it.each(["open", "reference find", "repo list", "repo add", "worktree create"] as const)("stops at a refused '%s' and says why", (verb) => {
    const { calls, call } = orca({ [verb]: no("not now") });
    expect(openTicketInOrca("/work/shop", TICKET, call)).toEqual({ ok: false, why: "not now" });
    expect(calls.at(-1)![0]).toBe(verb);
  });

  it("names a workspace in plain characters", () => {
    expect(workspaceName({ ref: "ENG-9", title: "Señal / pérdida: --force" })).toBe("eng-9-senal-perdida-force");
    expect(workspaceName({ ref: "", title: "…" })).toBe("ticket");
    expect(workspaceName({ ref: "#1", title: "word ".repeat(40) }).length).toBeLessThanOrEqual(50);
  });

  it("never takes Linux's bare `orca`, the screen reader, for the CLI", () => {
    const put = (name: string) => {
      writeFileSync(join(scratch, name), "#!/bin/sh\n");
      chmodSync(join(scratch, name), 0o755);
    };
    put("orca");
    const env = { PATH: scratch } as unknown as NodeJS.ProcessEnv;
    expect(findCli(env, "linux")).toBeNull();
    expect(findCli(env, "darwin")).toBe(join(scratch, "orca"));
    put("orca-ide");
    expect(findCli(env, "linux")).toBe(join(scratch, "orca-ide"));
    expect(findCli({ ...env, RALPH_ORCA_CLI: "/nonexistent/cli" }, "linux")).toBeNull();
  });
});
