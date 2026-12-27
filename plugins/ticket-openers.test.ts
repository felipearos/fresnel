// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { subprocessSuite } from "../test-support/test-timeouts";
import { listOpeners, openTicket, parseTicket } from "./ticket-openers";

subprocessSuite("runs fake plugins through bun");

const root = mkdtempSync(join(tmpdir(), "ralph-ticket-openers-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const plugin = (name: string, body: string): void => {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, "plugin.ts"), `const input = JSON.parse(await Bun.stdin.text());\nconst say = (a: unknown) => console.log(JSON.stringify(a));\n${body}\n`);
};
plugin("board", `if (process.argv[2] !== "open-ticket") say({ ok: false, why: "unknown hook" });
else if (input.mode === "probe") say({ ok: true, title: "Board", mark: { viewBox: "0 0 24 24", path: "M0 0h24" }, available: true });
else say(input.ticket.url.endsWith("/1") ? { ok: true } : { ok: false, why: "no room for " + input.ticket.ref });`);
plugin("plain", `say({ ok: true, title: "Plain", mark: { path: 7 }, available: true });`);
plugin("absent", `say({ ok: true, title: "Absent", available: false });`);
plugin("pager", `say({ ok: false, why: "unknown hook 'open-ticket'" });`);

const env = { ...process.env, RALPH_PLUGINS_DIR: root };
const ticket = (n: number) => ({ ref: `#${n}`, title: "A ticket", url: `https://example.com/issues/${n}` });

describe("the apps a ticket opens in", () => {
  it("lists only the plugins whose app is on this machine", () => {
    expect(listOpeners(root, env)).toEqual([
      { id: "board", title: "Board", mark: { viewBox: "0 0 24 24", path: "M0 0h24" } },
      { id: "plain", title: "Plain", mark: null },
    ]);
  });

  it("opens in the plugin named, and carries its refusal", () => {
    expect(openTicket(root, "board", ticket(1), env)).toBeNull();
    expect(openTicket(root, "board", ticket(2), env)).toBe("no room for #2");
    expect(openTicket(root, "../board", ticket(1), env)).toMatch(/no plugin/);
  });

  it("takes only a ticket with a web address", () => {
    expect(parseTicket(JSON.stringify(ticket(1)))).toEqual(ticket(1));
    for (const raw of ["", "null", "{}", '{"url":"--agent"}', '{"url":"file:///etc/passwd"}']) expect(parseTicket(raw), raw).toBeNull();
  });
});
