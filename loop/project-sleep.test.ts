// @vitest-environment node
/**
 * A project's sleep: one marker every worktree of the repository shares, read
 * as awake whenever it cannot be read at all.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { parseSleep, readSleep, sleep, sleepPathFor, sleepReason, viewOf, wake, SLEEP_FILE_NAME } from "./project-sleep";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs git and the project-sleep CLI through bun");

const scratch: string[] = [];
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** The bun running this suite, by absolute path, as `loop/controls.test.ts` finds it. */
const BUN = process.env.RALPH_TEST_BUN ?? ((): string => {
  try {
    return execFileSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).trim();
  } catch {
    return process.execPath;
  }
})();
const CLI = join(dirname(__dirname), "loop/project-sleep.ts");

function scratchDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `ralph-sleep-${label}-`));
  scratch.push(dir);
  return dir;
}

/** A repository and one loop worktree of it: two checkouts, one project. */
function project(label: string): { main: string; loop: string } {
  const dir = scratchDir(label);
  const main = join(dir, "main");
  const loop = join(dir, "loop");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
  execFileSync("git", ["init", "-q", "-b", "main", main], { stdio: "ignore" });
  git(main, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "root");
  git(main, "worktree", "add", "-q", "-b", "loop", loop);
  return { main, loop };
}

const cli = (cwd: string, ...args: string[]) => cliIn(cwd, {}, ...args);

/** The CLI with `extra` over the suite's environment: an XDG_CONFIG_HOME or a TZ of the test's own. */
const cliIn = (cwd: string, extra: Record<string, string>, ...args: string[]) =>
  spawnSync(BUN, [CLI, ...args], { cwd, encoding: "utf8", env: { ...process.env, RALPH_STATE_ROOT: cwd, ...extra } });

/** An XDG_CONFIG_HOME whose host settings carry `timeZone`, or none at all when it is null. */
function configHome(label: string, timeZone: string | null): string {
  const dir = scratchDir(label);
  if (timeZone !== null) {
    mkdirSync(join(dir, "ralph"), { recursive: true });
    writeFileSync(join(dir, "ralph", "host-settings.json"), JSON.stringify({ version: 1, timeZone }));
  }
  return dir;
}

describe("the marker", () => {
  it("is kept as it was by a second sleep, and gone after a wake that is safe to repeat", () => {
    const path = join(scratchDir("marker"), SLEEP_FILE_NAME);
    const first = sleep(path, { why: "bedtime", by: "dashboard", now: new Date("2026-11-05T23:00:00Z") });
    expect(first).toEqual({ since: "2026-11-05T23:00:00.000Z", why: "bedtime", by: "dashboard", until: null });
    expect(sleep(path, { why: "again", now: new Date("2026-11-06T01:00:00Z") })).toEqual(first);
    expect(readSleep(path)).toEqual(first);
    wake(path);
    expect(readSleep(path)).toBeNull();
    expect(() => wake(path)).not.toThrow();
  });

  it("reads anything it cannot make sense of as awake", () => {
    expect(parseSleep("{ half")).toBeNull();
    expect(parseSleep("[]")).toBeNull();
    expect(parseSleep(JSON.stringify({ version: 2, since: "2026-11-05T23:00:00Z" }))).toBeNull();
    expect(parseSleep(JSON.stringify({ version: 1, since: "yesterday-ish" }))).toBeNull();
    expect(parseSleep(JSON.stringify({ version: 1, since: "2026-11-05T23:00:00Z", why: "  " }))).toEqual({
      since: "2026-11-05T23:00:00Z",
      why: null,
      by: null,
      until: null,
    });
  });

  it("reads a marker whose wake time has come, or cannot be read, as awake", () => {
    const raw = JSON.stringify({ version: 1, since: "2026-12-06T23:00:00.000Z", until: "2026-12-07T11:00:00.000Z" });
    expect(parseSleep(raw, new Date("2026-12-07T10:59:59.999Z"))).toMatchObject({ until: "2026-12-07T11:00:00.000Z" });
    expect(parseSleep(raw, new Date("2026-12-07T11:00:00.000Z"))).toBeNull();
    expect(parseSleep(raw, new Date("2026-12-08T00:00:00.000Z"))).toBeNull();
    // Fail-open: a wake time nobody can read is not an open-ended sleep.
    const at = (until: unknown) => JSON.stringify({ version: 1, since: "2026-12-06T23:00:00.000Z", until });
    expect(parseSleep(at("tomorrow morning"), new Date("2026-12-07T00:00:00Z"))).toBeNull();
    expect(parseSleep(at(1765105200000), new Date("2026-12-07T00:00:00Z"))).toBeNull();
    expect(parseSleep(at(null), new Date("2026-12-07T00:00:00Z"))).toMatchObject({ until: null });
  });

  it("writes a wake time as a UTC instant, and a sleep over an ended one starts afresh", () => {
    const path = join(scratchDir("until"), SLEEP_FILE_NAME);
    const first = sleep(path, { why: "night", until: new Date("2026-12-07T08:00:00-03:00"), now: new Date("2026-12-06T23:00:00Z") });
    expect(first.until).toBe("2026-12-07T11:00:00.000Z");
    expect(readSleep(path, new Date("2026-12-07T10:00:00Z"))).toEqual(first);
    // Already asleep: a new wake time does not rewrite it.
    expect(sleep(path, { until: null, now: new Date("2026-12-07T01:00:00Z") })).toEqual(first);
    // An open-ended caller (a scheduled sleep) drops the wake time and keeps the rest.
    expect(sleep(path, { why: "weekend", openEnded: true, now: new Date("2026-12-07T02:00:00Z") })).toEqual({ ...first, until: null });
    expect(readSleep(path, new Date("2026-12-08T00:00:00Z"))).toEqual({ ...first, until: null });
    wake(path);
    const again = sleep(path, { why: "nap", now: new Date("2026-12-07T12:00:00Z") });
    expect(again).toEqual({ since: "2026-12-07T12:00:00.000Z", why: "nap", by: null, until: null });
  });

  it("says how to wake it in the reason a loop shows", () => {
    expect(sleepReason({ since: "2026-11-05T23:00:00Z", why: "bedtime", by: "dashboard", until: null })).toBe(
      "the project is asleep since 2026-11-05T23:00:00Z by dashboard — bedtime; wake it to go on",
    );
    expect(
      sleepReason(
        { since: "2026-12-06T23:00:00Z", why: "bedtime", by: "dashboard", until: "2026-12-07T11:00:00.000Z" },
        "America/Santiago",
      ),
    ).toBe(
      "the project is asleep since 2026-12-06T23:00:00Z by dashboard — bedtime — wakes 2026-12-07 08:00 -03; wake it to go on",
    );
    expect(viewOf(null)).toEqual({ version: 1, asleep: false, since: null, why: null, by: null, until: null });
  });
});

describe("the CLI", () => {
  it("puts every worktree of the project to sleep at once, and wakes them all", () => {
    const { main, loop } = project("shared");
    expect(sleepPathFor(loop)).toBe(sleepPathFor(main));
    expect(JSON.parse(cli(main, "status", "--json").stdout)).toMatchObject({ asleep: false });

    const slept = cli(main, "sleep", "--why", "bedtime", "--by", "dashboard", "--json");
    expect(slept.status).toBe(0);
    expect(JSON.parse(slept.stdout)).toMatchObject({ version: 1, asleep: true, why: "bedtime", by: "dashboard" });
    // The loop's worktree sees the sleep its main checkout took.
    expect(JSON.parse(cli(loop, "status", "--json").stdout)).toMatchObject({ asleep: true, why: "bedtime" });

    expect(JSON.parse(cli(loop, "wake", "--json").stdout)).toMatchObject({ asleep: false });
    expect(JSON.parse(cli(main, "status", "--json").stdout)).toMatchObject({ asleep: false });
  });

  it("says a marker it ignores is there, rather than hiding it", () => {
    const { main } = project("garbled");
    writeFileSync(sleepPathFor(main), "{ half");
    const status = cli(main, "status");
    expect(status.status).toBe(0);
    expect(status.stdout).toContain("unreadable");
  });

  it("refuses a subcommand it does not know", () => {
    const { main } = project("usage");
    expect(cli(main, "snooze").status).toBe(64);
  });

  it("sleeps until a wake time with an offset, written as a UTC instant", () => {
    const { main } = project("until-offset");
    const slept = cliIn(main, { XDG_CONFIG_HOME: configHome("until-offset-cfg", null) }, "sleep", "--until", "2999-12-07T08:00-03:00", "--json");
    expect(slept.status).toBe(0);
    expect(JSON.parse(slept.stdout)).toMatchObject({ asleep: true, until: "2999-12-07T11:00:00.000Z" });
  });

  it("reads a bare --until in the global Time zone setting", () => {
    const { main } = project("until-setting");
    const env = { XDG_CONFIG_HOME: configHome("until-setting-cfg", "America/Santiago"), TZ: "Asia/Tokyo" };
    const slept = cliIn(main, env, "sleep", "--until", "2999-12-07T08:00", "--json");
    expect(slept.status).toBe(0);
    expect(JSON.parse(slept.stdout)).toMatchObject({ until: "2999-12-07T11:00:00.000Z" });
    // The human line shows it on the same clock it was read on.
    expect(cliIn(main, env, "status").stdout).toContain("wakes 2999-12-07 08:00 -03");
  });

  it("reads a bare --until in the host's TZ when there is no setting", () => {
    const { main } = project("until-tz");
    const env = { XDG_CONFIG_HOME: configHome("until-tz-cfg", null), TZ: "Asia/Tokyo" };
    const slept = cliIn(main, env, "sleep", "--until", "2999-12-07T08:00", "--json");
    expect(slept.status).toBe(0);
    expect(JSON.parse(slept.stdout)).toMatchObject({ until: "2999-12-06T23:00:00.000Z" });
  });

  it("sleeps for a duration from now", () => {
    const { main } = project("for");
    const before = Date.now();
    const slept = cli(main, "sleep", "--for", "4h", "--json");
    expect(slept.status).toBe(0);
    const until = Date.parse(JSON.parse(slept.stdout).until);
    // A floor, never an exact figure: the CLI read its clock after ours.
    expect(until - before).toBeGreaterThanOrEqual(4 * 3_600_000);
  });

  it("refuses a past wake time, both flags, or a missing or unparseable value, writing nothing", () => {
    const { main } = project("until-refused");
    const refusals = [
      ["--until", "2020-01-01T08:00Z"],
      ["--until", "2999-12-07T08:00Z", "--for", "4h"],
      ["--until"],
      ["--for", "soon"],
      ["--until", "next tuesday"],
    ];
    for (const args of refusals) {
      const refused = cli(main, "sleep", ...args);
      expect(refused.status).toBe(64);
      expect(refused.stderr.trim().split("\n")).toHaveLength(1);
      expect(existsSync(sleepPathFor(main))).toBe(false);
    }
  });

  it("says a sleep whose wake time has passed is over, and clears its marker", () => {
    const { main } = project("ended");
    const ended = (): void =>
      writeFileSync(
        sleepPathFor(main),
        JSON.stringify({ version: 1, since: "2019-12-31T23:00:00.000Z", until: "2020-01-01T00:00:00.000Z" }),
      );
    ended();
    expect(JSON.parse(cli(main, "status", "--json").stdout)).toMatchObject({ asleep: false, until: null });
    // Gone, so ralph.sh's existence test stops running this CLI every poll slice.
    expect(existsSync(sleepPathFor(main))).toBe(false);
    ended();
    expect(cli(main, "status").stdout).toContain("the sleep ended");
    ended();
    // And a sleep over it is a new one.
    expect(JSON.parse(cli(main, "sleep", "--json").stdout)).toMatchObject({ asleep: true, until: null });
  });

  it("keeps a marker that is not over: unended, untimed, or unreadable", () => {
    const { main } = project("kept");
    for (const body of [
      { version: 1, since: "2019-12-31T23:00:00.000Z", until: "2999-01-01T00:00:00.000Z" },
      { version: 1, since: "2019-12-31T23:00:00.000Z" },
      { version: 1, since: "2019-12-31T23:00:00.000Z", until: "not a time" },
    ]) {
      writeFileSync(sleepPathFor(main), JSON.stringify(body));
      expect(cli(main, "status", "--json").status).toBe(0);
      expect(existsSync(sleepPathFor(main))).toBe(true);
    }
  });

  it("says when a sleep keeps a wake time other than the one asked for", () => {
    const { main } = project("kept-until");
    expect(cli(main, "sleep", "--until", "2999-12-07T08:00Z").status).toBe(0);
    const again = cli(main, "sleep", "--json");
    expect(again.status).toBe(0);
    expect(JSON.parse(again.stdout)).toMatchObject({ asleep: true, until: "2999-12-07T08:00:00.000Z" });
    expect(again.stderr).toContain("already asleep until 2999-12-07");
  });

  it("reads a reason that looks like a flag as a reason", () => {
    const { main } = project("why-flag");
    const slept = cli(main, "sleep", "--why", "--for", "--by", "dashboard", "--json");
    expect(slept.status).toBe(0);
    expect(JSON.parse(slept.stdout)).toMatchObject({ asleep: true, why: "--for", by: "dashboard", until: null });
  });

  it("refuses a duration past the end of time with 64, not a crash", () => {
    const { main } = project("for-huge");
    const refused = cli(main, "sleep", "--for", "200000000d");
    expect(refused.status).toBe(64);
    expect(existsSync(sleepPathFor(main))).toBe(false);
  });
});
