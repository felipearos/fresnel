import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import {
  blindLimitSeconds,
  blindStorePath,
  emptyStore,
  notePoll,
  notePollInFile,
  readStore,
  THROTTLED_CAUSE,
  UNNAMED_SOURCE,
  type Alert,
  type Poll,
  type Store,
  type Unread,
} from "./gate-blind";
import { blindAlertText, runGate, type GateWorld, type PollAnswer } from "./gate-runner";

const START = Date.parse("2026-12-11T17:25:00Z");
const MINUTE = 60_000;
const LIMIT = 3600;

const DOWN: Unread = { source: "GitHub", detail: "error connecting to api.github.com" };
const TIMED_OUT: Unread = { source: "GitHub", detail: "Post \"https://api.github.com/graphql\": dial tcp: i/o timeout" };
const LOGIN: Unread = { source: "GitHub", detail: "HTTP 401: Bad credentials (https://api.github.com/graphql)" };
const BUILDKITE: Unread = { source: "Buildkite", detail: "Buildkite 503 on /organizations" };
const throttled = (retryAfterSeconds: number | null): Unread => ({ source: "GitHub", detail: "rate limit", throttled: { retryAfterSeconds } });

/** One store and one clock; a poll is made at a minute of it. */
function host() {
  const store: Store = emptyStore();
  const at = (minute: number, loop: string, unread: Poll["unread"], over: Partial<Poll> = {}): Alert | null =>
    notePoll(store, {
      id: `/work/${loop}`, loop, project: "acme", unread, now: START + minute * MINUTE, waitSeconds: 300, limitSeconds: LIMIT, ...over,
    });
  /** A poll every five minutes over [from, to]; the minutes that alerted. */
  const every5 = (from: number, to: number, loop: string, unread: (minute: number) => Poll["unread"], over: Partial<Poll> = {}): number[] => {
    const alerted: number[] = [];
    for (let minute = from; minute <= to; minute += 5) if (at(minute, loop, unread(minute), over) !== null) alerted.push(minute);
    return alerted;
  };
  return { store, at, every5 };
}

describe("one loop", () => {
  it("is told once, when its polls have all been unreadable for the limit", () => {
    const { at, every5 } = host();
    expect(every5(0, 55, "cira", () => BUILDKITE)).toEqual([]);
    expect(at(60, "cira", BUILDKITE)).toEqual({
      key: "Buildkite|it answered with a server error", source: "Buildkite", cause: "it answered with a server error", since: START, loops: ["cira"],
    });
    // Ten more hours of the same.
    expect(every5(65, 660, "cira", () => BUILDKITE)).toEqual([]);
  });

  it("never counts a poll that read its source and found nothing", () => {
    const { store, every5 } = host();
    expect(every5(0, 600, "cira", () => null)).toEqual([]);
    expect(store.loops).toEqual({});
    // One readable poll in the hour starts it again.
    expect(every5(605, 1200, "cira", (minute) => (minute % 55 === 0 ? null : DOWN))).toEqual([]);
  });

  it("can be told again after a readable poll ended the episode", () => {
    const { at, every5 } = host();
    expect(every5(0, 60, "cira", () => DOWN)).toEqual([60]);
    expect(at(65, "cira", null)).toBeNull();
    expect(every5(70, 200, "cira", () => DOWN)).toEqual([130]);
  });

  it("is told once about an outage whose cause alternates", () => {
    const { every5 } = host();
    expect(every5(0, 600, "cira", (minute) => (minute % 10 === 0 ? DOWN : LOGIN))).toEqual([60]);
  });

  it("is told of a new cause once that cause has itself held for the limit", () => {
    const { every5 } = host();
    expect(every5(0, 600, "cira", (minute) => (minute < 90 ? DOWN : LOGIN))).toEqual([60, 150]);
  });

  it("counts each source from its own first failure, and forgets one it got past", () => {
    const { at, every5 } = host();
    // Buildkite for 55 minutes, then GitHub: the doctor reads Buildkite first.
    expect(every5(0, 115, "cira", (minute) => (minute < 60 ? BUILDKITE : DOWN))).toEqual([]);
    expect(at(120, "cira", DOWN)).toMatchObject({ source: "GitHub", since: START + 60 * MINUTE });
    // Told about GitHub, it moves to Buildkite: a later GitHub outage of another loop is news.
    expect(at(125, "cira", BUILDKITE)).toBeNull();
    expect(every5(126, 186, "rafa", () => DOWN)).toEqual([186]);
  });

  it("knows a service its reader says could not be reached, whatever the runtime said", () => {
    const { at, every5 } = host();
    const sentry: Unread = { source: "Sentry", detail: "Sentry could not be reached for the issue list: something new" };
    every5(0, 55, "cira", () => sentry);
    expect(at(60, "cira", sentry)?.cause).toBe("it could not be reached");
  });

  it("knows a read the gate cut off, in the words the probe runner gives it (#633)", () => {
    const { at, every5 } = host();
    const hung: Unread = { source: "GitHub", detail: "gh timed out after 60s" };
    every5(0, 55, "cira", () => hung);
    expect(at(60, "cira", hung)?.cause).toBe("it could not be reached");
  });

  it("keeps the count over polls that hang to their limit before they answer", () => {
    const { at } = host();
    const hung: Unread = { source: "GitHub", detail: "bun timed out after 1260s" };
    // 21 minutes of polling, then the gate's own five.
    expect([0, 26, 52].map((minute) => at(minute, "cira", hung))).toEqual([null, null, null]);
    expect(at(78, "cira", hung)?.since).toBe(START);
  });

  it("does not count the hours in which it did not poll", () => {
    const { at, every5 } = host();
    expect(at(0, "cira", DOWN)).toBeNull();
    // The host slept eight hours; the network is not back at the first poll.
    expect(every5(480, 535, "cira", () => DOWN)).toEqual([]);
    expect(at(540, "cira", DOWN)?.since).toBe(START + 480 * MINUTE);
  });

  it("keeps the count over polls that asked nothing, which neither count nor end it", () => {
    const { at, every5 } = host();
    expect(every5(0, 120, "cira", (minute) => (minute < 20 ? DOWN : "not-asked"))).toEqual([]);
    expect(at(125, "cira", DOWN)?.since).toBe(START);
    expect(host().every5(0, 600, "cira", () => "not-asked")).toEqual([]);
  });
});

describe("a throttled read", () => {
  it("does not count until the reset it named has passed, and counts from then on", () => {
    const { at, every5 } = host();
    // GitHub names a reset 50 minutes away and still refuses after it.
    expect(at(0, "cira", throttled(3000))).toBeNull();
    expect(every5(5, 105, "cira", () => throttled(300))).toEqual([]);
    expect(at(110, "cira", throttled(300))).toMatchObject({ cause: THROTTLED_CAUSE, since: START + 50 * MINUTE });
  });

  it("holds a throttle that names no time to the gate's own wait", () => {
    const { every5 } = host();
    expect(every5(0, 200, "cira", () => throttled(null))).toEqual([65]);
  });

  it("is left out of an outage around it, and does not end it", () => {
    const { every5 } = host();
    // Twenty throttled minutes in the middle: due at 80, not 60.
    expect(every5(0, 200, "cira", (minute) => (minute === 30 ? throttled(1200) : minute > 30 && minute < 50 ? throttled(300) : DOWN))).toEqual([80]);
  });

  it("gives back the part of its window a different failure cut short", () => {
    const { at, every5 } = host();
    expect(at(0, "cira", throttled(3000))).toBeNull();
    expect(every5(5, 200, "cira", () => DOWN)).toEqual([65]);
  });

  it("is not dropped for a wait longer than usual", () => {
    const { at, every5 } = host();
    every5(0, 30, "cira", () => DOWN);
    expect(at(35, "cira", throttled(3600), { waitSeconds: 3600 })).toBeNull();
    expect(at(96, "cira", DOWN)).toBeNull();
    expect(every5(100, 130, "cira", () => DOWN)).toEqual([120]);
  });
});

describe("several loops of one host", () => {
  it("send one alert for one source and cause, however each one's error is worded", () => {
    const { at, every5 } = host();
    every5(0, 55, "cira", () => DOWN);
    every5(1, 56, "rafa", () => TIMED_OUT, { project: "other" });
    expect(at(60, "cira", DOWN)?.loops).toEqual(["cira", "rafa"]);
    expect(every5(61, 300, "rafa", () => TIMED_OUT, { project: "other" })).toEqual([]);
    // One that goes blind later is covered too.
    expect(every5(302, 600, "rosa", () => DOWN)).toEqual([]);
  });

  it("send no second one when the loop that raised it recovers first", () => {
    const { at, every5 } = host();
    every5(0, 55, "cira", () => DOWN);
    every5(1, 56, "rafa", () => DOWN);
    expect(at(60, "cira", DOWN)).not.toBeNull();
    at(62, "cira", null);
    expect(every5(61, 300, "rafa", () => DOWN)).toEqual([]);
  });

  it("each get their own for another source or another cause", () => {
    const { at, every5 } = host();
    every5(0, 55, "cira", () => BUILDKITE);
    every5(1, 56, "rafa", () => DOWN);
    every5(2, 57, "rosa", () => LOGIN);
    expect(at(60, "cira", BUILDKITE)?.loops).toEqual(["cira"]);
    expect(at(61, "rafa", DOWN)?.loops).toEqual(["rafa"]);
    expect(at(62, "rosa", LOGIN)?.loops).toEqual(["rosa"]);
  });

  it("share a refused GitHub login across projects, but not a project's own credential", () => {
    const token: Unread = { source: "Buildkite", detail: "Buildkite 401 on /organizations (the token is missing, wrong or revoked)" };
    for (const [unread, alerts] of [[LOGIN, 1], [token, 2]] as const) {
      const { at, every5 } = host();
      every5(0, 55, "cira", () => unread);
      every5(1, 56, "vero", () => unread, { project: "other" });
      const told = [at(60, "cira", unread), at(61, "vero", unread, { project: "other" })].filter((alert) => alert !== null);
      expect(told).toHaveLength(alerts);
    }
  });

  it("are told of a new outage while another loop is still blind for a different reason", () => {
    const { at, every5 } = host();
    // cira is told of the outage, then stays blind on a refused login.
    expect(every5(0, 60, "cira", () => DOWN)).toEqual([60]);
    every5(65, 300, "cira", () => LOGIN);
    at(70, "rafa", null);
    const told: number[] = [];
    for (let minute = 305; minute <= 400; minute += 5) {
      at(minute, "cira", LOGIN);
      if (at(minute, "rafa", DOWN) !== null) told.push(minute);
    }
    expect(told).toEqual([365]);
  });

  it("do not share what a login may not see, nor an error nothing recognised, across projects", () => {
    for (const detail of ["gh: Resource not accessible by integration (HTTP 403)", "ticket #9 has a section nobody can parse"]) {
      const { at, every5 } = host();
      const unread: Unread = { source: "GitHub", detail };
      every5(0, 55, "cira", () => unread);
      every5(0, 55, "vero", () => unread, { project: "other" });
      expect(at(60, "cira", unread)).not.toBeNull();
      expect(at(60, "vero", unread, { project: "other" })).not.toBeNull();
    }
  });

  it("do not share a failure nothing could name the source of", () => {
    const { at, every5 } = host();
    const local: Unread = { source: UNNAMED_SOURCE, detail: "the store is locked" };
    every5(0, 55, "cira", () => local);
    every5(1, 56, "rafa", () => local);
    expect(at(60, "cira", local)).not.toBeNull();
    expect(at(61, "rafa", local)).not.toBeNull();
  });
});

describe("the setting", () => {
  it("is an hour unless it is a positive whole number", () => {
    expect(blindLimitSeconds("900")).toBe(900);
    for (const raw of [undefined, "", "0", "-5", "1.5", "later"]) expect(blindLimitSeconds(raw)).toBe(3600);
  });
});

describe("the file", () => {
  const poll = (loop: string, unread: Poll["unread"], minute: number): Poll => ({
    id: `/work/${loop}`, loop, project: "acme", unread, now: START + minute * MINUTE, waitSeconds: 300, limitSeconds: LIMIT,
  });

  it("is not created by a gate that reads its source", async () => {
    const path = join(scratchDir("ralph-blind-"), "state", "gate-blind.json");
    expect(await notePollInFile(path, poll("cira", null, 0))).toBeNull();
    expect(await notePollInFile(path, poll("cira", "not-asked", 0))).toBeNull();
    expect(existsSync(dirname(path))).toBe(false);
  });

  it("gives one alert to loops that pass the limit at the same moment", async () => {
    const path = join(scratchDir("ralph-blind-"), "gate-blind.json");
    const loops = ["cira", "rafa", "rosa", "remi"];
    for (let minute = 0; minute < 60; minute += 10) await Promise.all(loops.map((loop) => notePollInFile(path, poll(loop, DOWN, minute))));
    const told = await Promise.all(loops.map((loop) => notePollInFile(path, poll(loop, DOWN, 60))));
    expect(told.filter((alert) => alert !== null)).toHaveLength(1);
    expect(existsSync(`${path}.lock`)).toBe(false);
  });

  it("starts the count again from a damaged file or record", async () => {
    const path = join(scratchDir("ralph-blind-"), "gate-blind.json");
    for (const text of ["{not json", '{"version":1,"loops":{"/work/cira":{"loop":"cira","since":"x"}}}']) {
      writeFileSync(path, text);
      expect(readStore(path)).toEqual(emptyStore());
      expect(await notePollInFile(path, poll("cira", DOWN, 0))).toBeNull();
      expect(readStore(path).loops["/work/cira"]?.since).toBe(START);
    }
  });

  it("is one per host, under the state directory", () => {
    expect(blindStorePath({ XDG_STATE_HOME: "/s" })).toBe("/s/ralph/gate-blind.json");
    expect(blindStorePath({ HOME: "/home/op" })).toBe("/home/op/.local/state/ralph/gate-blind.json");
  });
});

describe("the gate runner", () => {
  const ENV = { RALPH_PROJECT: "/work/cira", RALPH_LOOP_NAME: "cira", RALPH_RUN_ID: "run", RALPH_SUPERVISOR_PID: "7" };
  const SECRET = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  const blind: PollAnswer = { kind: "idle", reason: "unread", unread: { source: "GitHub", detail: `HTTP 401 for example-org/private-name with ${SECRET}` } };

  async function run(script: (poll: number) => PollAnswer | Error, over: { env?: NodeJS.ProcessEnv; argv?: string[]; notePoll?: GateWorld["notePoll"] } = {}) {
    let clock = START;
    const store = emptyStore();
    const out: string[] = [];
    const told: Alert[] = [];
    let polls = 0;
    const outcome = await runGate(
      { name: "ci-doctor-gate", defaultPollSeconds: 300, poll: async () => {
        polls += 1;
        const answer = script(polls);
        if (answer instanceof Error) throw answer;
        return answer;
      } },
      over.argv ?? [],
      {
        now: () => new Date(clock), nap: async (seconds) => void (clock += seconds * 1000),
        controlPending: () => false, supervisorGone: () => false, env: over.env ?? ENV, ppid: 1,
        out: (line) => out.push(line), err: () => {},
        notePoll: over.notePoll ?? (async (poll) => notePoll(store, poll)),
        tellBlind: (_gate, alert) => told.push(alert),
      },
    );
    return { outcome, out, told, polls, store };
  }
  const work: PollAnswer = { kind: "work", case: "a case" };

  it("tells the operator once and keeps waiting, then ends the episode on work", async () => {
    const { outcome, out, told, polls, store } = await run((poll) => (poll < 40 ? blind : work));
    expect(outcome).toEqual({ kind: "work", case: "a case" });
    expect(polls).toBe(40);
    expect(told).toHaveLength(1);
    expect(out.filter((line) => line.includes("telling the operator"))).toEqual([
      "ci-doctor-gate: GitHub unreadable since 2026-12-11T17:25:00Z — it refused the login; telling the operator, and still waiting",
    ]);
    expect(store.loops).toEqual({});
  });

  it("counts a poll that throws", async () => {
    expect((await run((poll) => (poll < 20 ? new Error("fetch failed") : work))).told).toHaveLength(1);
  });

  it("takes its limit from RALPH_GATE_BLIND_ALERT_SECONDS", async () => {
    const script = (poll: number) => (poll < 5 ? blind : work);
    expect((await run(script, { env: { ...ENV, RALPH_GATE_BLIND_ALERT_SECONDS: "600" } })).told).toHaveLength(1);
    expect((await run(script, { env: { ...ENV, RALPH_GATE_BLIND_ALERT_SECONDS: "soon" } })).told).toEqual([]);
  });

  it("records nothing for a single ask or a gate run by hand", async () => {
    expect((await run(() => blind, { argv: ["--once"] })).store.loops).toEqual({});
    expect((await run((poll) => (poll < 40 ? blind : work), { env: {} })).told).toEqual([]);
  });

  it("waits on when the record cannot be kept", async () => {
    const { outcome, out } = await run((poll) => (poll < 3 ? blind : work), { notePoll: async () => { throw new Error("EROFS: read-only"); } });
    expect(outcome.kind).toBe("work");
    expect(out).toContain("ci-doctor-gate: could not record that poll for the blind-gate alert: EROFS: read-only");
  });

  it("says what, why and since when, with nothing of the error's own text", async () => {
    const { told, store } = await run((poll) => (poll < 14 ? blind : work));
    const text = blindAlertText("ci-doctor-gate", { ...told[0]!, loops: ["cira", "rafa"] }, 3600);
    expect(text).toEqual({
      occurrence: expect.stringMatching(/^gate-blind:[0-9a-f]{12}:2026-12-11T17:25:00Z$/),
      subject: "cira cannot read GitHub",
      body: "ci-doctor-gate has not been able to read GitHub since 2026-12-11T17:25:00Z, over 1h00m: it refused the login. "
        + "The loop finds no work until it can; it keeps waiting and asking. Blind for the same reason: rafa. "
        + "This is the one alert for this source and cause on this host until it can be read again.",
    });
    expect(JSON.stringify([text, told, store])).not.toMatch(/ghp_|private-name/);
  });
});
