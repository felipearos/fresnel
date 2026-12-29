import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import {
  FULL_EVERY_MS,
  ORDER_ENV,
  backlogKey,
  backlogOrder,
  codeStamp,
  loadBacklog,
  parseMark,
  saveBacklog,
  type BacklogFacts,
} from "./shared-backlog";

const NOW = Date.parse("2026-12-28T10:00:00Z");
const FACTS: BacklogFacts = {
  open: [{ issue: { number: 7, title: "Seven", body: "text\nwith a second line — and é", labels: [{ name: "ready-for-agent" }] }, blockers: [], foreignBlockers: [] }],
  closed: [{ number: 3, title: "Three", body: "" }],
  openPrs: [{ number: 9, closingIssuesReferences: [{ number: 7 }] }],
  foreignStates: [["example-org/other#1", { state: "open" }]],
  openCut: false,
  pulls: [{ number: 9, isDraft: false, body: null, labels: [], headRefName: "ralph/7" }],
};

function record() {
  const path = join(scratchDir("shared-backlog-"), "ralph-shared-backlog.0123456789abcdef.json");
  const ticket = { path, key: "key", mark: "7@2026-12-28T09:00:00Z" };
  return {
    path,
    ticket,
    save: (over: { facts?: BacklogFacts; mark?: string } = {}): void =>
      saveBacklog({ ...ticket, mark: over.mark ?? ticket.mark }, over.facts ?? FACTS, { readAt: NOW, reader: "code" }),
    load: (over: object = {}, options: { now?: number; reader?: string } = {}) =>
      loadBacklog({ ...ticket, ...over }, { now: NOW + 1000, reader: "code", ...options }),
  };
}

describe("a shared reading", () => {
  it("comes back as it was kept, for its owner's eyes only", () => {
    const { path, save, load } = record();
    save();
    expect(load()).toEqual(FACTS);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(dirname(path))).toHaveLength(1);
  });

  it("is refused under another mark, key or version of the code, and once it is old", () => {
    const { save, load } = record();
    save();
    expect(load({ mark: "8@2026-12-28T09:30:00Z" })).toBeNull();
    expect(load({ key: "another project" })).toBeNull();
    expect(load({}, { reader: "other code" })).toBeNull();
    expect(load({}, { now: NOW + FULL_EVERY_MS - 1 })).not.toBeNull();
    expect(load({}, { now: NOW + FULL_EVERY_MS })).toBeNull();
    // Written before the clock moved back: it would never grow old.
    expect(load({}, { now: NOW - 1 })).toBeNull();
  });

  it("is refused when missing, cut short, damaged or no file", () => {
    const { path, save, load } = record();
    expect(load()).toBeNull();
    save();
    const whole = readFileSync(path, "utf8");
    for (const at of [0, 10, whole.indexOf("\n"), whole.indexOf("\n") + 1, whole.length - 1]) {
      writeFileSync(path, whole.slice(0, at));
      expect(load(), `cut at ${at}`).toBeNull();
    }
    // Still JSON, and no longer what was read.
    writeFileSync(path, whole.replace("Seven", "Eight"));
    expect(load()).toBeNull();
    writeFileSync(path, "null\nnull");
    expect(load()).toBeNull();
    save();
    expect(load()).toEqual(FACTS);
  });

  it("that cannot be written costs nothing but the sharing", () => {
    const { path, save, load } = record();
    mkdirSync(path);
    save();
    expect(load()).toBeNull();
    // The half-made file does not stay behind.
    expect(readdirSync(dirname(path))).toEqual(["ralph-shared-backlog.0123456789abcdef.json"]);
    saveBacklog({ path: "/nonexistent/folder/file.json", key: "key", mark: "" }, FACTS, { readAt: NOW, reader: "code" });
  });

  it("saved late by a slow loop carries its own older mark", () => {
    const { save, load } = record();
    save({ mark: "newer" });
    save();
    expect(load({ mark: "newer" })).toBeNull();
  });

  it("is not kept when a blocker elsewhere could not be read, or its ticket would wait ten minutes for a blip", () => {
    const { path, save } = record();
    save({ facts: { ...FACTS, foreignStates: [["example-org/other#1", { state: "unreadable", reason: "read failed" }]] } });
    expect(existsSync(path)).toBe(false);
    save({ facts: { ...FACTS, foreignStates: [["example-org/other#1", { state: "unreadable", reason: "not found or no access" }]] } });
    expect(existsSync(path)).toBe(true);
  });

  it("clears away what no loop has used for a day, and nothing else", () => {
    const { path, save } = record();
    const beside = (name: string, ageHours: number): void => {
      writeFileSync(join(dirname(path), name), "x");
      utimesSync(join(dirname(path), name), NOW / 1000 - ageHours * 3600, NOW / 1000 - ageHours * 3600);
    };
    beside("ralph-shared-backlog.old.json", 25);
    beside("ralph-shared-backlog.0123456789abcdef.json.42.tmp", 25);
    beside("ralph-shared-backlog.other-version.json", 1);
    beside("ralph-closed-census.json", 25);
    save();
    expect(readdirSync(dirname(path)).sort()).toEqual([
      "ralph-closed-census.json", "ralph-shared-backlog.0123456789abcdef.json", "ralph-shared-backlog.other-version.json",
    ]);
  });
});

describe("the mark", () => {
  const answer = (rows: unknown, date = "Mon, 28 Dec 2026 10:00:00 GMT"): string => `HTTP/2.0 200 OK\r\nDate: ${date}\r\n\r\n${JSON.stringify(rows)}`;
  const row = (number: number, time: string) => ({ number, updated_at: `2026-12-28T${time}Z`, title: "never kept" });

  it("names what changed last, and settles ten seconds after it on GitHub's clock", () => {
    expect(parseMark(answer([row(7, "09:59:50"), row(3, "09:00:00")]))).toEqual({ mark: "7@2026-12-28T09:59:50Z 3@2026-12-28T09:00:00Z", settled: true });
    expect(parseMark(answer([row(7, "09:59:51")]))).toMatchObject({ settled: false });
  });

  it("differs for a second change in the same second as the first", () => {
    const first = parseMark(answer([row(7, "09:59:00"), row(3, "09:00:00")]));
    expect(parseMark(answer([row(7, "09:59:00"), row(3, "09:59:00")]))?.mark).not.toBe(first?.mark);
  });

  it("is settled for a repository with no issue at all, and never without GitHub's own time", () => {
    expect(parseMark(answer([]))).toEqual({ mark: "", settled: true });
    expect(parseMark("[]")).toEqual({ mark: "", settled: false });
    expect(parseMark(answer([], "soon"))).toMatchObject({ settled: false });
  });

  it("is null for anything else", () => {
    for (const text of ["", "HTTP/2.0 200 OK", answer({}), answer([null]), answer([{ number: 7 }]), answer([{ number: "7", updated_at: "2026-12-28T09:00:00Z" }]), answer([{ number: 7, updated_at: "x" }]), answer([row(7, "09:00:00")]).slice(0, -5)]) {
      expect(parseMark(text), text).toBeNull();
    }
  });
});

describe("whose reading it is", () => {
  const home = scratchDir("shared-backlog-home-", afterAll);
  const base = { env: { HOME: home }, repo: "example-org/app", identity: { kind: "github" as const, repository: "example-org/app" }, code: "one" };
  const key = (over: Partial<typeof base> & { env?: NodeJS.ProcessEnv } = {}): string => backlogKey({ ...base, ...over });

  it("changes with the project, the account and the code", () => {
    const keys = [
      key(),
      key({ repo: "example-org/web" }),
      key({ code: "two" }),
      key({ env: { HOME: home, GH_TOKEN: "placeholder-a" } }),
      key({ env: { HOME: home, GH_TOKEN: "placeholder-b" } }),
      key({ env: { HOME: home, GITHUB_TOKEN: "placeholder-a" } }),
      key({ env: { HOME: home, GH_REPO: "example-org/web" } }),
      key({ env: { HOME: home, GH_CONFIG_DIR: "/elsewhere" } }),
    ];
    // `gh auth switch` changes the account without a change in the environment.
    mkdirSync(join(home, ".config", "gh"), { recursive: true });
    writeFileSync(join(home, ".config", "gh", "hosts.yml"), "github.com:\n    user: someone\n");
    keys.push(key());
    expect(new Set(keys).size).toBe(keys.length);
    expect(key()).toBe(key());
    expect(key({ env: { HOME: home, GH_TOKEN: "placeholder-a" } })).not.toContain("placeholder");
  });

  it("follows every source of the frontier and the tracker, tests aside", () => {
    const code = scratchDir("shared-backlog-code-");
    for (const folder of ["frontier", "tracker"]) mkdirSync(join(code, folder));
    writeFileSync(join(code, "frontier", "next-tasks.ts"), "1");
    const before = codeStamp(code);
    writeFileSync(join(code, "frontier", "next-tasks.test.ts"), "1");
    expect(codeStamp(code)).toBe(before);
    writeFileSync(join(code, "tracker", "github.ts"), "1");
    expect(codeStamp(code)).not.toBe(before);
    expect(() => codeStamp(join(code, "missing"))).toThrow();
  });
});

describe("the order to a dry run", () => {
  it("is read whole or not at all", () => {
    const order = { path: "/p", key: "k", mark: "m", do: "use", askedAt: 1 };
    expect(backlogOrder({ [ORDER_ENV]: JSON.stringify(order) })).toEqual(order);
    for (const bad of [undefined, "", "{", "null", "[]", JSON.stringify({ ...order, do: "claim" }), JSON.stringify({ ...order, mark: 1 }), JSON.stringify({ ...order, askedAt: null })]) {
      expect(backlogOrder(bad === undefined ? {} : { [ORDER_ENV]: bad })).toBeNull();
    }
  });
});
