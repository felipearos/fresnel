// @vitest-environment node
/**
 * The hand-off and its sweep against a fake GitHub that keeps state: labels,
 * comments and the tracker's own labels change as the commands write them, so
 * each test asserts where the pull request and its ticket end up, and a second
 * sweep starts from what the first left.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { RATE_LIMITED_EXIT } from "../frontier/github-rate-limit";
import { FAKE_GH_BIN } from "../fake-gh/fake-gh";
import { ghFailed, ghOk, ghUnknown } from "../test-support/gh-run";
import { fixtureGitEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import type { GhRun } from "../tracker/command";
import { waitMarker } from "../pr-medic/waiting";
import {
  ENQUEUE_GRACE_MS,
  MAX_RESCUES,
  RESCUE_CLAIM_MS,
  REFUSED_EXIT,
  STALE_MS,
  handOff,
  judge,
  mark,
  markersOf,
  parseHandedOff,
  parseHandoffArgs,
  runningIn,
  spawnSweep,
  sweep,
  sweepOnce,
  type HandoffDeps,
  type Ran,
} from "./merge-handoff";

subprocessSuite("runs the CLI under bun");

const T0 = Date.parse("2026-12-20T12:00:00.000Z");
const HEAD = "a".repeat(40);
const NEXT = "b".repeat(40);
const CHECK = "ci/required";
const check = (state: string) => [{ __typename: "StatusContext", context: CHECK, state, targetUrl: null }];

const scratch = mkdtempSync(join(tmpdir(), "merge-handoff-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

interface Pull {
  number: number;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  headRefName: string;
  headRefOid: string;
  mergeable: string;
  mergeStateStatus: string;
  labels: string[];
  statusCheckRollup: unknown[];
  comments: { body: string; createdAt: string; viewerDidAuthor: boolean; author?: { login: string } }[];
  closedAt?: string;
}

const pull = (over: Partial<Pull> = {}): Pull => ({
  number: 70, state: "OPEN", isDraft: false, headRefName: "ralph/7-thing", headRefOid: HEAD,
  mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", labels: [], statusCheckRollup: check("SUCCESS"), comments: [], ...over,
});
/** A pull request already handed over at `T0`, as `handoff` leaves it. */
const handed = (over: Partial<Pull> = {}): Pull =>
  pull({ labels: ["merge-handoff", "queued"], comments: [said(mark("enqueued", HEAD))], ...over });
const said = (body: string, atMs = T0): Pull["comments"][number] => ({ body, createdAt: new Date(atMs).toISOString(), viewerDidAuthor: true });

/** GitHub, the tracker and the supervisors, as far as these commands see them. */
function world(pulls: Pull[], over: Partial<HandoffDeps> = {}) {
  // The tables below are shared between tests, and the writes land in these.
  for (const pr of pulls) Object.assign(pr, { labels: [...pr.labels], comments: [...pr.comments] });
  const state = {
    now: T0,
    /** Tickets: open with their labels; `closed` once the tracker closed them. */
    tickets: new Map<number, { closed: boolean; labels: Set<string>; comments?: { body: string }[] }>([[7, { closed: false, labels: new Set(["ralph-wip", "ready-for-agent"]) }]]),
    alive: new Map<string, boolean | null>([["ralph", true], ["medi", true]]),
    leases: new Map<number, string>(),
    /** The lease store cannot be read. */
    leasesBroken: false,
    threads: 0,
    /** A call whose joined argv contains this fails, with this stderr. */
    fail: null as null | { on: string; stderr: string },
    did: [] as string[],
    pushes: [] as string[],
    log: [] as string[],
    released: [] as number[],
    /** What the gate was told has closed. */
    closed: [] as string[],
  };
  const good = (stdout = ""): Ran => ({ status: 0, stdout, stderr: "" });
  const failing = (line: string): string | null => (state.fail !== null && line.includes(state.fail.on) ? state.fail.stderr : null);
  const json = (pr: Pull) => ({ ...pr, url: `https://github.com/acme/app/pull/${pr.number}`, labels: pr.labels.map((name) => ({ name })) });
  const deps: HandoffDeps = {
    gh: (args) => {
      const line = args.join(" ");
      const failed = failing(line);
      if (failed !== null) return ghFailed(failed);
      const [noun, verb, n] = args;
      if (noun === "label") return ghFailed("already exists");
      if (noun !== "pr") return ghFailed(`unexpected gh ${line}`);
      if (verb === "list") {
        const open = args[args.indexOf("--state") + 1] === "open";
        const label = args[args.indexOf("--label") + 1]!;
        return ghOk(JSON.stringify(pulls.filter((pr) => pr.labels.includes(label) && (!open || pr.state === "OPEN")).map(json)));
      }
      const pr = pulls.find((one) => String(one.number) === n);
      if (pr === undefined) return ghFailed(`no pull request ${n}`);
      if (verb === "view") return ghOk(JSON.stringify(json(pr)));
      if (verb === "comment") {
        const body = args[args.indexOf("--body") + 1]!;
        pr.comments.push(said(body, state.now));
        state.did.push(body.startsWith("@") ? `${body.split(" ")[1]} #${n}` : `comment #${n}`);
        return ghOk("");
      }
      if (verb === "merge") return void state.did.push(`gh pr merge #${n}`), ghOk("");
      if (verb === "edit") {
        args.forEach((arg, index) => {
          const label = args[index + 1]!;
          if (arg === "--add-label" && !pr.labels.includes(label)) pr.labels.push(label);
          if (arg === "--remove-label") pr.labels = pr.labels.filter((one) => one !== label);
        });
        state.did.push(`label #${n}`);
        return ghOk("");
      }
      return ghFailed(`unexpected gh ${line}`);
    },
    harness: (script, args, loop) => {
      const failed = failing(`${script} ${args.join(" ")}`);
      if (failed !== null) return { status: 1, stdout: "", stderr: failed };
      if (script === "review/review-threads.ts") return { status: state.threads, stdout: "", stderr: "" };
      if (script === "records/publish-journal.ts") return void state.did.push(`retire ${args[1]} ${args.at(-1)}`), good();
      const [verb, ...rest] = args;
      const ticket = state.tickets.get(Number(verb === "label" ? rest[1] : rest[0]))!;
      if (verb === "view") return good(JSON.stringify({ state: ticket.closed ? "closed" : "open", comments: ticket.comments ?? [] }));
      if (verb === "comment") (ticket.comments ??= []).push({ body: args[args.indexOf("--body") + 1]! });
      if (verb === "label" && rest[0] === "add") ticket.labels.add(rest[2]!);
      if (verb === "label" && rest[0] === "remove") ticket.labels.delete(rest[2]!);
      if (verb === "handoff") {
        ticket.labels = new Set([...ticket.labels].filter((label) => label !== "ralph-wip" && label !== "ready-for-agent").concat("ralph-done"));
      }
      if (verb === "done") {
        ticket.closed = true;
        ticket.labels = new Set([...ticket.labels].filter((label) => !label.endsWith("-wip")).concat(`${loop}-done`));
      }
      if (verb === "blocked") ticket.labels.add(`${loop}-blocked`);
      state.did.push(`ticket ${verb}`);
      return good();
    },
    notify: (argv) => void state.pushes.push(`${argv[2]} ${argv[argv.indexOf("--subject") + 1]}`),
    nowMs: () => state.now,
    log: (line) => void state.log.push(line),
    method: "mergify",
    required: [CHECK],
    coders: ["ralph", "rafa"],
    medics: ["medi"],
    running: (loop) => (state.alive.has(loop) ? state.alive.get(loop)! : false),
    holds: (loop, ticket) => (state.leasesBroken ? null : state.leases.get(ticket) === loop),
    releaseLease: (ticket) => void state.released.push(ticket),
    rememberClosed: async (pr, _head, wait) => void state.closed.push(`#${pr} on #${wait.on}`),
    withClaimLock: (critical) => critical(),
    ...over,
  };
  const labels = (n = 7) => [...state.tickets.get(n)!.labels].sort();
  return { deps, state, labels };
}

const request = { pr: 70, issue: 7, loop: "ralph", retire: [], max: 2 };

/** The ticket as the hand-off leaves it. */
const released = (w: ReturnType<typeof world>) => void w.state.tickets.set(7, { closed: false, labels: new Set(["ralph-done"]) });

describe("handoff", () => {
  it("releases the ticket without closing it, so no loop can claim it and what it blocks stays blocked", () => {
    const pr = pull({ labels: ["queued"] });
    const w = world([pr]);
    expect(handOff(w.deps, request)).toBe(0);
    // Open, with no claim and no `ready-for-agent`: `frontier/next-tasks.ts`
    // offers only a ready ticket, and counts a blocker only once it is closed.
    expect(w.state.tickets.get(7)!.closed).toBe(false);
    expect(w.labels()).toEqual(["ralph-done"]);
    expect(w.state.released).toEqual([7]);
    expect(pr.labels).toContain("merge-handoff");
    expect(markersOf(pr.comments)).toMatchObject([{ kind: "enqueued", detail: HEAD }]);
  });

  it("puts the label that starts the sweep on last, so a failure before it leaves an ordinary pull request", () => {
    const pr = pull();
    const w = world([pr]);
    handOff(w.deps, request);
    expect(w.state.did).toEqual(["comment #70", "ticket handoff", "label #70"]);
    for (const on of ["pr comment", "tracker/tracker.ts handoff", "pr edit"]) {
      const broken = pull();
      const b = world([broken]);
      b.state.fail = { on, stderr: "HTTP 502" };
      expect(handOff(b.deps, request)).toBe(1);
      expect(broken.labels).toEqual([]);
      // Run again once it works, it finishes without saying it twice.
      b.state.fail = null;
      expect(handOff(b.deps, request)).toBe(0);
      expect(broken.labels).toEqual(["merge-handoff"]);
      expect(broken.comments).toHaveLength(1);
    }
  });

  /** A label write GitHub answers with a 502; `landed` says whether it took it, and the later calls answer from `then`. */
  const ambiguous = (landed: boolean, then: (args: string[]) => GhRun | null) => {
    const pr = pull();
    const w = world([pr]);
    let written = false;
    const gh: HandoffDeps["gh"] = (args) => {
      if (written) return then(args) ?? w.deps.gh(args);
      if (args[1] !== "edit") return w.deps.gh(args);
      written = true;
      if (landed) w.deps.gh(args);
      return ghFailed("HTTP 502");
    };
    return { pr, w, exit: handOff({ ...w.deps, gh }, request) };
  };
  const down: GhRun = ghFailed("HTTP 502");

  it("hands over once after a comment that timed out: at once when it is there, else on the next run", () => {
    for (const landed of [true, false]) {
      const pr = pull();
      const w = world([pr]);
      let sent = 0;
      const gh: HandoffDeps["gh"] = (args) => {
        if (args[1] !== "comment") return w.deps.gh(args);
        sent += 1;
        if (landed) w.deps.gh(args);
        return ghUnknown("gh pr comment failed: timed out");
      };
      expect(handOff({ ...w.deps, gh }, request)).toBe(landed ? 0 : 1);
      expect(sent).toBe(1);
      expect(pr.labels).toEqual(landed ? ["merge-handoff"] : []);
      if (!landed) expect(w.state.log.join()).toContain("looked again and did not find it");
    }
  });

  it("counts as handed over when GitHub took the label it answered with an error, so its loop does not wait beside the sweep", () => {
    const took = ambiguous(true, () => null);
    expect(took.exit).toBe(0);
    expect(took.pr.labels).toEqual(["merge-handoff"]);
    const refused = ambiguous(false, () => null);
    expect(refused.exit).toBe(1);
    expect(refused.pr.labels).toEqual([]);
  });

  it.each([["fails", down], ["says nothing usable", ghOk("{}")]])("takes the label off again when the re-read %s, and keeps the pull request", (_how, answer) => {
    const { pr, exit } = ambiguous(true, (args) => (args[1] === "view" ? answer : null));
    expect(exit).toBe(1);
    expect(pr.labels).toEqual([]);
  });

  it("lets go when the label can neither be read nor taken off: one owner whichever way it went", async () => {
    const { pr, w, exit } = ambiguous(true, () => down);
    expect(exit).toBe(0);
    expect(w.state.log.join()).toContain("could not be read or undone");
    // On it, the sweep has it. Not on it, the loop's own gate offers it, and the
    // hand-off is run again.
    pr.state = "MERGED";
    await sweep(w.deps);
    expect(w.state.tickets.get(7)!.closed).toBe(true);
    const gone = ambiguous(false, () => down);
    expect(gone.exit).toBe(0);
    expect(handOff(gone.w.deps, request)).toBe(0);
    expect(gone.pr.labels).toEqual(["merge-handoff"]);
  });

  it("refuses when whether it is queued could not be read", () => {
    const w = world([pull()], { method: "github-queue" });
    const gh: HandoffDeps["gh"] = (args) => (args[0] === "api" ? down : w.deps.gh(args));
    expect(handOff({ ...w.deps, gh }, request)).toBe(REFUSED_EXIT);
    expect(w.state.log.join()).toContain("whether it is queued could not be read");
    expect(w.state.did).toEqual([]);
  });

  it("is harmless to run twice", () => {
    const pr = pull();
    const w = world([pr]);
    expect([handOff(w.deps, request), handOff(w.deps, request)]).toEqual([0, 0]);
    expect(pr.comments).toHaveLength(1);
    expect(w.labels()).toEqual(["ralph-done"]);
  });

  const cases: [string, Partial<Pull>, Partial<typeof request> | { max: null }, string][] = [
    ["the project has not opted in", {}, { max: null }, "no mergeHandoff"],
    ["the bound is 0, which drains", {}, { max: 0 }, "maxOpen is 0"],
    ["the loop is no coder", {}, { loop: "medi" }, "medi is no coder"],
    ["the branch is another ticket's", {}, { issue: 8 }, "its branch is not ralph/8-"],
    ["the branch is another loop's", { headRefName: "rafa/7-thing" }, {}, "its branch is not ralph/7-"],
    ["it merged already", { state: "MERGED" }, {}, "it is merged"],
    ["it is a draft", { isDraft: true }, {}, "it is a draft"],
    ["a person holds it", { labels: ["hold"] }, {}, "it carries hold"],
    ["another loop has it", { labels: ["medi-wip"] }, {}, "it carries medi-wip"],
    ["it conflicts", { mergeStateStatus: "DIRTY" }, {}, "it conflicts"],
    ["a check is red", { statusCheckRollup: check("FAILURE") }, {}, `its checks are red: ${CHECK}`],
    ["a check is running", { statusCheckRollup: check("PENDING") }, {}, "have not all passed"],
    ["a check never reported", { statusCheckRollup: [] }, {}, "have not all passed"],
    ["it came back from a hand-off before", { comments: [said(mark("returned", HEAD))] }, {}, "came back"],
  ];
  it.each(cases)("refuses when %s, and writes nothing", (_name, over, ask, why) => {
    const w = world([pull(over)]);
    expect(handOff(w.deps, { ...request, ...ask })).toBe(REFUSED_EXIT);
    expect(w.state.log.join()).toContain(why);
    expect(w.state.log.join()).toContain("AWAIT_PR 70 merge");
    expect(w.state.did).toEqual([]);
    expect(w.labels()).toEqual(["ralph-wip", "ready-for-agent"]);
  });

  it.each([[1, "it has open review threads"], [5, "could not be read"]])("refuses when the review threads read exits %i", (status, why) => {
    const w = world([pull()]);
    w.state.threads = status;
    expect(handOff(w.deps, request)).toBe(REFUSED_EXIT);
    expect(w.state.log.join()).toContain(why);
    expect(w.state.did).toEqual([]);
  });

  it("bounds one loop's open hand-offs, counting neither merged ones nor other loops'", () => {
    const other = handed({ number: 71, headRefName: "ralph/8-other" });
    const merged = handed({ number: 72, headRefName: "ralph/9-old", state: "MERGED" });
    const rafas = handed({ number: 73, headRefName: "rafa/10-x" });
    expect(handOff(world([pull(), other, merged, rafas]).deps, request)).toBe(0);
    const full = world([pull(), other, merged, rafas]);
    expect(handOff(full.deps, { ...request, max: 1 })).toBe(REFUSED_EXIT);
    expect(full.state.log.join()).toContain("ralph already has 1 handed-over pull request open");
  });

  it("answers a throttled GitHub with 75 and an unreadable answer without throwing", () => {
    const w = world([pull()]);
    w.state.fail = { on: "pr view", stderr: "API rate limit exceeded" };
    expect(handOff(w.deps, request)).toBe(RATE_LIMITED_EXIT);
    for (const stdout of ["", "null", "[]", '{"number":70}']) {
      const odd = world([]);
      expect(handOff({ ...odd.deps, gh: () => ghOk(stdout) }, request)).not.toBe(0);
    }
  });
});

describe("sweep: the merge", () => {
  it("finishes the ticket as the coder's last step did, retires its learnings and says so once", async () => {
    const pr = pull();
    const w = world([pr]);
    handOff(w.deps, { ...request, retire: ["flaky-thing:project"] });
    pr.state = "MERGED";
    pr.labels.push("merge-rescue");
    w.state.did.length = 0;
    await sweep(w.deps);
    expect(w.state.tickets.get(7)).toEqual({ closed: true, labels: new Set(["ralph-done"]) });
    // The pull request's labels last: while one of them stands the next sweep
    // does all of this again, so nothing after a failure is lost.
    expect(w.state.did).toEqual(["ticket done", "retire flaky-thing project", "label #70"]);
    expect(pr.labels).toEqual(["ralph-done"]);
    expect(w.state.pushes).toEqual(["pr-merged PR #70 merged for #7"]);
    await sweep(w.deps);
    expect(w.state.pushes).toHaveLength(1);
  });

  it("tries again on the next sweep when the ticket could not be closed, and goes on to the others", async () => {
    const first = handed({ state: "MERGED" });
    const second = handed({ number: 71, headRefName: "ralph/8-other", state: "MERGED" });
    const w = world([first, second]);
    w.state.tickets.set(8, { closed: false, labels: new Set(["ralph-done"]) });
    w.state.fail = { on: "tracker/tracker.ts done 7", stderr: "HTTP 502" };
    await sweep(w.deps);
    expect(first.labels).toContain("merge-handoff");
    expect(w.state.tickets.get(8)!.closed).toBe(true);
    w.state.fail = null;
    await sweep(w.deps);
    expect(w.state.tickets.get(7)!.closed).toBe(true);
    expect(first.labels).not.toContain("merge-handoff");
  });
});

describe("sweep: closed without merging", () => {
  it("is a person's: the ticket is blocked with the reason, and somebody is told", async () => {
    const pr = handed({ state: "CLOSED" });
    const w = world([pr]);
    released(w);
    await sweep(w.deps);
    expect(w.labels()).toEqual(["ralph-blocked"]);
    expect(w.state.did).toEqual(["ticket blocked", "ticket label", "ticket comment", "label #70"]);
    expect(pr.labels).not.toContain("merge-handoff");
    expect(w.state.pushes).toEqual(["ticket-blocked PR #70 was closed without merging"]);
  });

  it("says it once per closing, even when the labels will not come off, and leaves a ticket somebody freed alone", async () => {
    const pr = handed({ state: "CLOSED", closedAt: "2026-12-20T13:00:00Z" });
    const w = world([pr]);
    released(w);
    w.state.fail = { on: "pr edit", stderr: "HTTP 502" };
    await sweep(w.deps);
    await sweep(w.deps);
    const ticket = w.state.tickets.get(7)!;
    expect(ticket.comments).toHaveLength(1);
    // Told although the label is still on, or a label that never comes off would hide it.
    expect(w.state.pushes).toEqual(["ticket-blocked PR #70 was closed without merging"]);
    ticket.labels = new Set(["ready-for-agent"]);
    await sweep(w.deps);
    expect(w.labels()).toEqual(["ready-for-agent"]);
    // Reopened and closed again is another closing.
    pr.closedAt = "2026-12-21T13:00:00Z";
    w.state.fail = null;
    await sweep(w.deps);
    expect(ticket.comments).toHaveLength(2);
    expect(w.labels()).toContain("ralph-blocked");
  });

  it("leaves a ticket closed along with it alone", async () => {
    const pr = handed({ state: "CLOSED" });
    const w = world([pr]);
    w.state.tickets.set(7, { closed: true, labels: new Set(["ralph-done"]) });
    await sweep(w.deps);
    expect(w.state.did).toEqual(["label #70"]);
    expect(w.state.pushes).toEqual([]);
  });
});

/** Everything the queue can send back, as the pull request then reads. */
const TROUBLE: [string, Partial<Pull>, string][] = [
  ["red", { labels: ["merge-handoff"], statusCheckRollup: check("FAILURE") }, `red: ${CHECK}`],
  ["conflicting", { labels: ["merge-handoff"], mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }, "conflicting"],
  ["dequeued", { labels: ["merge-handoff", "dequeued"] }, "dequeued"],
];
const LATER = T0 + ENQUEUE_GRACE_MS + 1;

describe.each(TROUBLE)("sweep: a %s pull request", (_name, over, reason) => {
  const trouble = (medic: boolean | null) => {
    const pr = handed({ ...over });
    const w = world([pr]);
    released(w);
    w.state.now = LATER;
    w.state.alive.set("medi", medic);
    return { pr, w };
  };

  it("goes to a running pr-medic, and the ticket stays unclaimable meanwhile", async () => {
    const { pr, w } = trouble(true);
    await sweep(w.deps);
    expect(pr.labels).toEqual(expect.arrayContaining(["merge-handoff", "merge-rescue"]));
    expect(pr.comments.at(-1)!.body).toContain(reason);
    expect(w.labels()).toEqual(["ralph-done"]);
    // Asked once: the next sweeps wait for it.
    await sweep(w.deps);
    expect(pr.comments).toHaveLength(2);
  });

  const back = (pr: Pull, w: ReturnType<typeof world>) => {
    expect(pr.labels.filter((label) => label.startsWith("merge-"))).toEqual([]);
    expect(pr.comments.at(-1)!.body).toContain("goes back to **ralph**");
    // Ready but unclaimed: its loop may hold another ticket by now, and two
    // claims stop a loop. The open pull request keeps the other loops off.
    expect(w.labels()).toEqual(["ready-for-agent"]);
  };

  it.each([["stopped", false], ["unreadable", null]])("goes back to its own loop when the medic is %s", async (_state, alive) => {
    const { pr, w } = trouble(alive);
    await sweep(w.deps);
    back(pr, w);
    expect(w.state.pushes).toEqual([]);
  });

  it("goes back to its own loop on a project with no pr-medic", async () => {
    const { pr, w } = trouble(true);
    await sweep({ ...w.deps, medics: [] });
    back(pr, w);
  });

  it("goes back when the medic stops, or does not come within the hour", async () => {
    for (const change of [(w: ReturnType<typeof world>) => w.state.alive.set("medi", false), (w: ReturnType<typeof world>) => void (w.state.now += RESCUE_CLAIM_MS + 1)]) {
      const { pr, w } = trouble(true);
      await sweep(w.deps);
      change(w);
      await sweep(w.deps);
      back(pr, w);
    }
  });

  it("goes back after the last rescue rather than round again", async () => {
    const { pr, w } = trouble(true);
    for (let n = 0; n < MAX_RESCUES; n += 1) pr.comments.push(said(mark("rescue", HEAD), T0 + 1));
    await sweep(w.deps);
    back(pr, w);
    expect(handOff(w.deps, request)).toBe(REFUSED_EXIT);
  });

  it("tells a person when neither a medic nor its own loop is running", async () => {
    const { pr, w } = trouble(false);
    w.state.alive.set("ralph", false);
    await sweep(w.deps);
    back(pr, w);
    expect(w.state.pushes).toEqual(["ticket-blocked PR #70 needs ralph, which is not running"]);
  });
});

describe("sweep: a pull request a medic put down to wait on another (waits-on-pr)", () => {
  const MIN = 60_000;
  const PUT = T0 + 50 * MIN;
  const iso = (at: number): string => new Date(at).toISOString();
  const started = (state: string, at: number) => [{ ...check(state)[0], startedAt: iso(at) }];
  /** Asked for at T0, put down at PUT on #71, which is open. */
  const waiting = (over: Partial<Pull> = {}, other: Partial<Pull> = {}) => {
    const pr = handed({
      labels: ["merge-handoff", "merge-rescue", "waits-on-pr"], statusCheckRollup: check("FAILURE"),
      comments: [said(mark("rescue", HEAD)), said(`waits\n\n${waitMarker("medi", HEAD, 71, PUT)}`, PUT)], ...over,
    });
    const blocker = pull({ number: 71, headRefName: "rafa/8-x", ...other });
    const w = world([pr, blocker]);
    released(w);
    const at = async (now: number) => {
      w.state.now = now;
      await sweep(w.deps);
    };
    const kept = () => pr.labels.includes("merge-handoff");
    return { pr, blocker, w, at, kept };
  };
  const gone = (pr: Pull) => expect(pr.labels.filter((label) => label.startsWith("merge-") || label === "waits-on-pr")).toEqual([]);

  it("is waited for past the hour a medic has to take it", async () => {
    const { w, at } = waiting();
    await at(PUT + RESCUE_CLAIM_MS + 1);
    await at(PUT + STALE_MS);
    expect(w.state.did).toEqual([]);
    expect(w.state.log.at(-1)).toContain("#70 waits for #71");
  });

  it("tells a person once after 3 hours, naming both, and again only for another head", async () => {
    const { pr, w, at } = waiting();
    await at(PUT + STALE_MS + 1);
    await at(PUT + STALE_MS * 3);
    expect(w.state.pushes).toEqual(["ticket-blocked PR #70 needs you"]);
    expect(pr.comments.at(-1)!.body).toContain("#70 waits for #71");
    expect(pr.labels).toEqual(["merge-handoff", "merge-rescue", "waits-on-pr"]);
    pr.headRefOid = NEXT;
    const again = w.state.now + 1;
    pr.comments.push(said(waitMarker("medi", NEXT, 71, again), again));
    await at(again + STALE_MS + 1);
    expect(w.state.pushes).toHaveLength(2);
  });

  it.each(["MERGED", "CLOSED"] as const)("gives a medic a full hour once the other is %s, then goes back to its loop", async (state) => {
    const { pr, blocker, at, kept } = waiting();
    const closed = PUT + 5 * RESCUE_CLAIM_MS;
    Object.assign(blocker, { state, closedAt: iso(closed) });
    await at(closed + RESCUE_CLAIM_MS);
    expect(kept()).toBe(true);
    await at(closed + RESCUE_CLAIM_MS + 1);
    gone(pr);
    expect(pr.comments.at(-1)!.body).toContain("no pr-medic took it within an hour");
  });

  it("gives a medic a full hour from the new head's checks when a push ended the wait, also once they are red", async () => {
    const pushed = PUT + 4 * RESCUE_CLAIM_MS;
    const { pr, at, kept } = waiting({ headRefOid: NEXT, statusCheckRollup: started("PENDING", pushed) });
    await at(pushed + 10 * MIN);
    expect(kept()).toBe(true);
    pr.statusCheckRollup = started("FAILURE", pushed);
    await at(pushed + RESCUE_CLAIM_MS);
    expect(kept()).toBe(true);
    await at(pushed + RESCUE_CLAIM_MS + 1);
    gone(pr);
  });

  it.each([
    ["the label was taken off by hand", (pr: Pull) => void (pr.labels = pr.labels.filter((label) => label !== "waits-on-pr"))],
    ["a push started no check", (pr: Pull) => void Object.assign(pr, { headRefOid: NEXT, mergeStateStatus: "DIRTY", statusCheckRollup: [] })],
    ["a push has no check yet", (pr: Pull) => void Object.assign(pr, { headRefOid: NEXT, statusCheckRollup: [] })],
  ])("gives a medic a full hour from when it saw that %s", async (_how, end) => {
    const { pr, w, at, kept } = waiting();
    end(pr);
    const seen = PUT + STALE_MS * 2;
    await at(seen);
    expect(pr.comments.at(-1)!.body).toContain("no longer waits for #71");
    await at(seen + RESCUE_CLAIM_MS);
    expect(kept()).toBe(true);
    expect(pr.comments).toHaveLength(3);
    pr.statusCheckRollup = check("FAILURE");
    await at(seen + RESCUE_CLAIM_MS + 1);
    gone(pr);
    expect(w.state.pushes).toEqual([]);
  });

  it("is not taken for one whose checks never finished while GitHub works out whether it conflicts", async () => {
    const unknown = { mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN", statusCheckRollup: check("SUCCESS") };
    const standing = waiting(unknown);
    await standing.at(PUT + STALE_MS * 2);
    await standing.at(PUT + STALE_MS * 5);
    expect(standing.kept()).toBe(true);
    // The other one's own merge is what makes it unknown.
    const closed = PUT + STALE_MS * 2;
    const over = waiting(unknown, { state: "MERGED", closedAt: iso(closed) });
    await over.at(closed + MIN);
    expect(over.kept()).toBe(true);
    // Checks that did start, and never finish, still send it back.
    const stuck = waiting({ statusCheckRollup: started("PENDING", PUT) });
    await stuck.at(PUT + STALE_MS + 1);
    gone(stuck.pr);
  });

  it("tells the medics' gate once the other has closed, and not before or after a push", async () => {
    const { pr, blocker, w, at } = waiting();
    await at(PUT + MIN);
    expect(w.state.closed).toEqual([]);
    Object.assign(blocker, { state: "MERGED", closedAt: iso(PUT + MIN) });
    await at(PUT + 2 * MIN);
    expect(w.state.closed).toEqual(["#70 on #71"]);
    pr.headRefOid = NEXT;
    await at(PUT + 3 * MIN);
    expect(w.state.closed).toHaveLength(1);
  });

  it("counts the hour from a rescue asked for after the wait, as without one", async () => {
    const { pr, at, kept } = waiting({}, { state: "MERGED", closedAt: iso(PUT + 9 * RESCUE_CLAIM_MS) });
    pr.comments.push(said(mark("rescue", HEAD), PUT + MIN));
    await at(PUT + MIN + RESCUE_CLAIM_MS);
    expect(kept()).toBe(true);
    await at(PUT + MIN + RESCUE_CLAIM_MS + 1);
    gone(pr);
  });

  it("does not wait on a label no marker of ours explains", async () => {
    for (const comments of [[said(mark("rescue", HEAD))], [said(mark("rescue", HEAD)), { ...said(waitMarker("medi", HEAD, 71, PUT), PUT), viewerDidAuthor: false }]]) {
      const { pr, at } = waiting({ comments });
      await at(T0 + RESCUE_CLAIM_MS + 1);
      gone(pr);
    }
  });

  it("waits for the next sweep when the other cannot be read", async () => {
    const { w, at } = waiting();
    w.state.fail = { on: "pr view 71", stderr: "HTTP 502" };
    await at(PUT + STALE_MS * 2);
    expect(w.state.did).toEqual([]);
    expect(w.state.log.at(-1)).toContain("could not be read");
  });

  it("goes back at once when no medic is running", async () => {
    const { pr, w, at } = waiting();
    w.state.alive.set("medi", false);
    await at(PUT + MIN);
    gone(pr);
  });

  it("loses the label with the rescue once the queue has it again, and once it merged or closed", async () => {
    for (const over of [{ labels: ["merge-handoff", "merge-rescue", "waits-on-pr", "queued"] }, { labels: ["merge-handoff", "waits-on-pr", "queued"] }, { state: "MERGED" as const }, { state: "CLOSED" as const }]) {
      const { pr, at } = waiting(over);
      await at(PUT + MIN);
      expect(pr.labels).not.toContain("waits-on-pr");
      expect(pr.labels).not.toContain("merge-rescue");
    }
  });

  it("is not given back when a medic put it down while the sweep waited for the lock", async () => {
    const { pr, w, at } = waiting({ labels: ["merge-handoff", "merge-rescue"], comments: [said(mark("rescue", HEAD))] });
    w.deps.withClaimLock = (critical) => {
      pr.labels.push("waits-on-pr");
      return critical();
    };
    await at(T0 + RESCUE_CLAIM_MS + 1);
    expect(pr.labels).toEqual(["merge-handoff", "merge-rescue", "waits-on-pr"]);
    expect(w.state.log.at(-1)).toContain("not returned");
  });
});

describe("sweep: never two loops on one branch", () => {
  const taken = (over: Partial<Pull> = {}) => {
    const pr = handed({ labels: ["merge-handoff", "merge-rescue", "medi-wip"], statusCheckRollup: check("FAILURE"), ...over });
    const w = world([pr]);
    released(w);
    w.state.now = T0 + STALE_MS * 2;
    return { pr, w };
  };

  it("leaves a pull request its medic is working on alone, however long it takes", async () => {
    for (const alive of [true, null]) {
      const { pr, w } = taken();
      w.state.alive.set("medi", alive);
      await sweep(w.deps);
      expect(pr.labels).toContain("medi-wip");
      expect(w.state.did).toEqual([]);
    }
  });

  // The guard under the lock answers the same for an unreadable medic, so what
  // `judge` says is asserted on its own too.
  it("never calls a medic it cannot see stopped, neither when it judges nor under the lock", async () => {
    const pr = parseHandedOff({ ...pull(), labels: [{ name: "merge-handoff" }, { name: "medi-wip" }] }, [CHECK])!;
    const context = { nowMs: T0 + STALE_MS * 2, queued: false, holds: () => false, openThreads: () => false, blocker: () => null };
    expect(judge(pr, { ...context, medics: [{ name: "medi", running: null }] }).do).toBe("wait");
    expect(judge(pr, { ...context, medics: [{ name: "medi", running: false }] }).do).toBe("return");

    const { pr: live, w } = taken();
    w.state.alive.set("medi", false);
    await sweep({ ...w.deps, withClaimLock: (critical) => (w.state.alive.set("medi", null), critical()) });
    expect(live.labels).toContain("medi-wip");
    expect(w.labels()).toEqual(["ralph-done"]);
  });

  it("tells a person once when a stopped medic's lease cannot be read, and goes on once it can", async () => {
    const { pr, w } = taken();
    w.state.alive.set("medi", false);
    w.state.leasesBroken = true;
    await sweep(w.deps);
    await sweep(w.deps);
    expect(pr.labels).toContain("medi-wip");
    expect(w.state.pushes).toEqual(["ticket-blocked PR #70 needs you"]);
    expect(pr.comments.at(-1)!.body).toContain("repair the lease store");
    w.state.leasesBroken = false;
    await sweep(w.deps);
    expect(pr.labels).toEqual([]);
  });

  it("writes nothing on a stale list: a pull request given back is its owner's", async () => {
    const pr = handed({ labels: [], headRefOid: NEXT });
    const w = world([pr]);
    const gh: HandoffDeps["gh"] = (args) =>
      args[1] === "list"
        ? ghOk(JSON.stringify([{ ...pr, url: "u", labels: [{ name: "merge-handoff" }] }]))
        : w.deps.gh(args);
    w.state.now = LATER;
    await sweep({ ...w.deps, gh });
    expect(w.state.did).toEqual([]);
    expect(w.state.log.join()).toContain("#70: no longer handed over");
  });

  it("finishes a return that failed half way at once, without saying it again", async () => {
    const pr = handed({ labels: ["merge-handoff"], statusCheckRollup: check("PENDING") });
    const w = world([pr]);
    released(w);
    w.state.now = T0 + STALE_MS + 1;
    w.state.fail = { on: "tracker/tracker.ts label add", stderr: "HTTP 502" };
    await sweep(w.deps);
    expect(pr.labels).toEqual(["merge-handoff"]);
    w.state.fail = null;
    w.state.now += 1;
    await sweep(w.deps);
    expect(pr.labels).toEqual([]);
    expect(w.labels()).toEqual(["ready-for-agent"]);
    expect(pr.comments.filter((one) => one.body.includes("merge-handoff:returned"))).toHaveLength(1);
  });

  it("takes it from a stopped medic only once that medic's lease has lapsed", async () => {
    const { pr, w } = taken();
    w.state.alive.set("medi", false);
    w.state.leases.set(7, "medi");
    await sweep(w.deps);
    expect(w.state.did).toEqual([]);
    w.state.leases.clear();
    await sweep(w.deps);
    expect(pr.labels).toEqual([]);
    expect(w.labels()).toEqual(["ready-for-agent"]);
  });

  it("does not give it back when a medic claimed it, or came back, since the list was read", async () => {
    const pr = handed({ labels: ["merge-handoff", "merge-rescue"], statusCheckRollup: check("FAILURE"), comments: [said(mark("rescue", HEAD))] });
    const w = world([pr], { withClaimLock: (critical) => (pr.labels.push("medi-wip"), critical()) });
    released(w);
    w.state.now = T0 + RESCUE_CLAIM_MS + 1;
    await sweep(w.deps);
    expect(pr.labels).toEqual(["merge-handoff", "merge-rescue", "medi-wip"]);
    expect(w.labels()).toEqual(["ralph-done"]);

    const back = taken();
    back.w.state.alive.set("medi", false);
    await sweep({ ...back.w.deps, withClaimLock: (critical) => (back.w.state.alive.set("medi", true), critical()) });
    expect(back.pr.labels).toContain("medi-wip");
  });
});

describe("sweep: the waits", () => {
  it.each<[string, Partial<Pull>, number]>([
    ["in the queue", {}, T0 + 1],
    ["just enqueued, the queue silent", { labels: ["merge-handoff"] }, T0 + 1],
    ["its checks are running", { labels: ["merge-handoff"], statusCheckRollup: check("PENDING") }, LATER],
    ["mergeability not computed yet", { labels: ["merge-handoff"], mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" }, LATER],
    ["held by a person", { labels: ["merge-handoff", "hold"], statusCheckRollup: check("FAILURE") }, LATER],
  ])("writes nothing while it is %s", async (_name, over, now) => {
    const w = world([handed(over)]);
    w.state.now = now;
    await sweep(w.deps);
    expect(w.state.did).toEqual([]);
    expect(w.state.pushes).toEqual([]);
  });

  it("takes the rescue off again when the queue has it back", async () => {
    const pr = handed({ labels: ["merge-handoff", "merge-rescue", "queued"] });
    await sweep(world([pr]).deps);
    expect(pr.labels).toEqual(["merge-handoff", "queued"]);
  });

  it("enqueues a head the medic pushed, once, and calls it dequeued if the queue will not have it", async () => {
    const pr = handed({ labels: ["merge-handoff", "medi-done"], headRefOid: NEXT });
    const w = world([pr]);
    w.state.now = LATER;
    await sweep(w.deps);
    expect(w.state.did).toEqual(["comment #70", "queue #70"]);
    await sweep(w.deps);
    expect(w.state.did).toHaveLength(2);
    w.state.now += ENQUEUE_GRACE_MS + 1;
    await sweep(w.deps);
    expect(pr.labels).toContain("merge-rescue");
  });

  /** Mergify's status comment as it leaves one, cut to the payload. */
  const left = (code: string, atMs: number, login = "mergify"): Pull["comments"][number] => ({
    body: `<!---\nDO NOT EDIT\n-*- Mergify Payload -*-\n${JSON.stringify({ version: 1, state: "dequeued", left_at: new Date(atMs).toISOString().replace("Z", "066+00:00"), dequeue_reason: { code, label: "x" } })}\n-*- Mergify Payload End -*-\n--->\n`,
    createdAt: new Date(atMs).toISOString(), viewerDidAuthor: false, author: { login },
  });

  it("requeues a head the queue ran out of time on, once, and asks a medic when it comes back again", async () => {
    const pr = handed({ labels: ["merge-handoff", "dequeued"], comments: [said(mark("enqueued", HEAD)), left("CHECKS_TIMEOUT", T0 + 3_600_000)] });
    const w = world([pr]);
    w.state.now = T0 + 3_600_001;
    await sweep(w.deps);
    expect(w.state.did).toEqual(["comment #70", "requeue #70"]);
    expect(pr.labels).not.toContain("merge-rescue");
    await sweep(w.deps);
    expect(w.state.did).toHaveLength(2);
    pr.comments.push(left("CHECKS_TIMEOUT", w.state.now + 3_600_000));
    w.state.now += 3_600_001;
    await sweep(w.deps);
    expect(pr.labels).toContain("merge-rescue");
    // Asked, so no second go beside the medic.
    await sweep(w.deps);
    expect(w.state.did.filter((one) => one.startsWith("requeue"))).toHaveLength(1);
  });

  it.each<[string, Pull["comments"]]>([
    ["failed its build", [left("CHECKS_FAILED", T0 + 2)]],
    ["timed out first and then failed", [left("CHECKS_TIMEOUT", T0 + 1), left("CHECKS_FAILED", T0 + 2)]],
    ["timed out before this head went in", [left("CHECKS_TIMEOUT", T0 - 1)]],
    ["is only said to have timed out by somebody else", [left("CHECKS_TIMEOUT", T0 + 2, "mallory")]],
    ["left a payload nobody can read", [{ ...left("CHECKS_TIMEOUT", T0 + 2), body: "-*- Mergify Payload -*-\n{nope}\n-*- Mergify Payload End -*-" }]],
  ])("goes to a medic as before when the queue's build %s", async (_name, comments) => {
    const pr = handed({ labels: ["merge-handoff", "dequeued"], comments: [said(mark("enqueued", HEAD)), ...comments] });
    const w = world([pr]);
    w.state.now = LATER;
    await sweep(w.deps);
    expect(pr.labels).toContain("merge-rescue");
    expect(w.state.did).toEqual(["comment #70", "label #70"]);
  });

  it("starts its three hours when a medic let go or the checks began, not when a long rescue was asked for", async () => {
    const asked = [said(mark("enqueued", HEAD)), said(mark("rescue", HEAD))];
    const later = T0 + STALE_MS + 1;
    const queuedAgain = handed({ comments: [...asked, said("fixed\n\n<!-- pr-medic:done medi x -->", later)] });
    const running = handed({ labels: ["merge-handoff"], comments: asked, statusCheckRollup: [{ ...check("PENDING")[0], startedAt: new Date(later).toISOString() }] });
    for (const pr of [queuedAgain, running]) {
      const w = world([pr]);
      released(w);
      w.state.now = later + 1;
      await sweep(w.deps);
      expect(w.state.did).toEqual([]);
      // Still bounded.
      w.state.now = later + STALE_MS + 1;
      await sweep(w.deps);
      expect(w.state.did).not.toEqual([]);
    }
  });

  it.each<[string, Partial<Pull>, (w: ReturnType<typeof world>) => Partial<HandoffDeps>, string]>([
    ["whether it is queued", {}, (w) => ({ method: "github-queue", gh: (args) => (args[0] === "api" ? ghFailed("HTTP 502") : w.deps.gh(args)) }), "whether it is queued could not be read"],
    ["its review threads", { headRefOid: NEXT }, (w) => (void (w.state.threads = 5), {}), "review threads could not be read"],
  ])("writes nothing while %s cannot be read", async (_name, over, broken, why) => {
    const w = world([handed({ labels: ["merge-handoff"], ...over })]);
    w.state.now = LATER;
    await sweep({ ...w.deps, ...broken(w) });
    expect(w.state.did).toEqual([]);
    expect(w.state.log.join()).toContain(why);
  });

  it("stops at a throttle, and only at a throttle, rather than spend the rest of the list on it", async () => {
    for (const [stderr, settled] of [["API rate limit exceeded", false], ["HTTP 502", true]] as const) {
      const second = handed({ number: 71, headRefName: "ralph/8-other", state: "MERGED" });
      const w = world([handed({ state: "MERGED" }), second]);
      w.state.tickets.set(8, { closed: false, labels: new Set(["ralph-done"]) });
      w.state.fail = { on: "tracker/tracker.ts done 7", stderr };
      await sweep(w.deps);
      expect(w.state.tickets.get(8)!.closed).toBe(settled);
    }
  });

  it("enqueues through GitHub's queue where that is the project's method, and reads it there", async () => {
    const pr = handed({ labels: ["merge-handoff"], headRefOid: NEXT });
    const w = world([pr], { method: "github-queue" });
    const inQueue = { value: false };
    const gh: HandoffDeps["gh"] = (args) =>
      args[0] === "api"
        ? ghOk(JSON.stringify({ data: { repository: { pullRequest: { isInMergeQueue: inQueue.value, autoMergeRequest: null } } } }))
        : w.deps.gh(args);
    await sweep({ ...w.deps, gh });
    expect(w.state.did).toEqual(["comment #70", "gh pr merge #70"]);
    inQueue.value = true;
    w.state.now = LATER;
    await sweep({ ...w.deps, gh });
    expect(w.state.did).toHaveLength(2);
    expect(pr.labels).toEqual(["merge-handoff"]);
  });

  /**
   * The sweep's GitHub with one write ended by this side; `landed` says whether
   * GitHub took it, and `look` answers what is read after it.
   */
  const ended = (w: ReturnType<typeof world>, on: (args: string[]) => boolean, landed: boolean, look?: (args: string[]) => GhRun | null) => {
    const sent: string[] = [];
    const gh: HandoffDeps["gh"] = (args) => {
      if (sent.length > 0) {
        const answer = look?.(args);
        if (answer) return answer;
      }
      if (!on(args)) return w.deps.gh(args);
      sent.push(args.join(" "));
      if (landed) w.deps.gh(args);
      return ghUnknown(`gh ${args[0]} ${args[1]} failed: timed out`);
    };
    return { gh, sent };
  };
  const throttledLook = (args: string[]): GhRun | null => (args[1] === "view" ? ghFailed("API rate limit exceeded") : null);
  const saying = (start: string) => (args: string[]): boolean => args[1] === "comment" && args[args.indexOf("--body") + 1]!.startsWith(start);

  it.each([["marker comment", "Back in"], ["queue command", "@mergifyio"]])("goes on when the %s that timed out is there, sent once", async (_name, start) => {
    const pr = handed({ labels: ["merge-handoff"], headRefOid: NEXT });
    const w = world([pr]);
    const { gh, sent } = ended(w, saying(start), true);
    await sweep({ ...w.deps, gh });
    expect(sent).toHaveLength(1);
    expect(w.state.did).toEqual(["comment #70", "queue #70"]);
    expect(w.state.log.join()).toContain("green again; enqueued");
  });

  /** A second hand-off behind the first: a throttle would have ended the sweep before it. */
  const behind = (w: ReturnType<typeof world>) => w.state.tickets.set(8, { closed: false, labels: new Set(["ralph-done"]) });
  const merged = () => handed({ number: 71, headRefName: "ralph/8-other", state: "MERGED" });

  it.each<[string, string, ((args: string[]) => GhRun | null) | undefined, string]>([
    ["marker comment is not there", "Back in", undefined, "commenting on #70: gh pr comment failed: timed out; looked again and did not find it"],
    ["marker comment cannot be read back", "Back in", throttledLook, "commenting on #70: gh pr comment failed: timed out; it could not be read back"],
    ["queue command is not there", "@mergifyio", undefined, "enqueueing #70: gh pr comment failed: timed out; looked again and did not find it"],
  ])("leaves it for the next sweep when the %s, which is no throttle", async (_name, start, look, why) => {
    const w = world([handed({ labels: ["merge-handoff"], headRefOid: NEXT }), merged()]);
    behind(w);
    // Only the first pull request's look fails, so the second shows the sweep went on.
    const { gh, sent } = ended(w, saying(start), false, (args) => (args[2] === "70" ? (look?.(args) ?? null) : null));
    await sweep({ ...w.deps, gh });
    expect(sent).toHaveLength(1);
    expect(w.state.log.join()).toContain(why);
    expect(w.state.tickets.get(8)!.closed).toBe(true);
  });

  it.each<[string, { queued?: boolean; merged?: boolean; unread?: boolean }, string]>([
    ["is in the queue", { queued: true }, "green again; enqueued"],
    ["merged already", { merged: true }, "green again; enqueued"],
    ["is not in the queue", {}, "enqueueing #70: gh pr merge failed: timed out; looked again and did not find it"],
    ["cannot be read back", { unread: true }, "enqueueing #70: gh pr merge failed: timed out; it could not be read back"],
  ])("asks GitHub's queue once after an enqueue that timed out: it %s", async (_name, after, says) => {
    const pr = handed({ labels: ["merge-handoff"], headRefOid: NEXT });
    const w = world([pr, merged()], { method: "github-queue" });
    behind(w);
    const { gh, sent } = ended(w, (args) => args[1] === "merge", false, (args) => {
      if (after.merged) pr.state = "MERGED";
      return after.unread && args[2] === "70" ? throttledLook(args) : null;
    });
    const isInMergeQueue = () => sent.length > 0 && after.queued === true;
    await sweep({
      ...w.deps,
      gh: (args) => (args[0] === "api" ? ghOk(JSON.stringify({ data: { repository: { pullRequest: { isInMergeQueue: isInMergeQueue(), autoMergeRequest: null } } } })) : gh(args)),
    });
    expect(sent).toEqual(["pr merge 70"]);
    expect(w.state.log.join()).toContain(`#70: ${says.startsWith("green") ? "" : "left for the next sweep: "}${says}`);
    expect(w.state.tickets.get(8)!.closed).toBe(true);
  });

  it("sends open review threads back to the loop that wrote the change", async () => {
    const pr = handed({ labels: ["merge-handoff"] });
    const w = world([pr]);
    released(w);
    w.state.threads = 1;
    await sweep(w.deps);
    expect(pr.labels).toEqual([]);
    expect(pr.comments.at(-1)!.body).toContain("open review threads");
  });

  it("does not wait on CI for ever", async () => {
    const pr = handed({ labels: ["merge-handoff"], statusCheckRollup: check("PENDING") });
    const w = world([pr]);
    released(w);
    w.state.now = T0 + STALE_MS + 1;
    await sweep(w.deps);
    expect(pr.labels).toEqual([]);
  });

  it.each<[string, Partial<Pull>]>([
    ["a medic is blocked on it", { labels: ["merge-handoff", "medi-blocked"], statusCheckRollup: check("FAILURE") }],
    ["somebody made it a draft", { labels: ["merge-handoff"], isDraft: true }],
    ["the queue has had it for hours", {}],
  ])("tells a person once when %s", async (_name, over) => {
    const w = world([handed(over)]);
    w.state.now = T0 + STALE_MS + 1;
    await sweep(w.deps);
    w.state.now += 1;
    await sweep(w.deps);
    expect(w.state.pushes).toEqual(["ticket-blocked PR #70 needs you"]);
  });
});

describe("what the sweep does not trust", () => {
  it("reads no marker from somebody else's comment", async () => {
    const forged = [mark("returned", HEAD), mark("rescue", HEAD), mark("enqueued", NEXT)].map((body) => ({ ...said(body), viewerDidAuthor: false }));
    expect(markersOf(forged)).toEqual([]);
    expect(handOff(world([pull({ comments: forged })]).deps, request)).toBe(0);
  });

  it("reads markers past the hundred comments a list returns", async () => {
    const noise = Array.from({ length: 100 }, () => said("chatter"));
    const pr = handed({ labels: ["merge-handoff"], headRefOid: NEXT, comments: [...noise, said(mark("enqueued", NEXT))] });
    const w = world([pr]);
    const gh: HandoffDeps["gh"] = (args) => {
      const ran = w.deps.gh(args);
      return args[1] !== "list" ? ran : { ...ran, stdout: JSON.stringify((JSON.parse(ran.stdout) as Pull[]).map((one) => ({ ...one, comments: one.comments.slice(0, 100) }))) };
    };
    await sweep({ ...w.deps, gh });
    expect(w.state.did).toEqual([]);
  });

  it.each([["no comments at all", null], ["odd comments", [null, 3, { body: 4 }]]])("survives %s", (_name, comments) => {
    expect(markersOf(comments)).toEqual([]);
  });

  it("skips a pull request it cannot read and settles the next", async () => {
    const pr = handed({ state: "MERGED" });
    const w = world([pr]);
    const gh: HandoffDeps["gh"] = (args) => {
      const ran = w.deps.gh(args);
      return args[1] !== "list" ? ran : { ...ran, stdout: JSON.stringify([null, { number: 3 }, ...(JSON.parse(ran.stdout) as unknown[])]) };
    };
    await sweep({ ...w.deps, gh });
    expect(w.state.tickets.get(7)!.closed).toBe(true);
  });
});

describe("whose supervisor runs", () => {
  const report = (loop: string | null, supervisor: "alive" | "dead" | "unknown") =>
    ({ state: loop === null ? null : { owner: { loop } }, supervisor }) as unknown as Parameters<typeof runningIn>[0][number];

  it("is known, or said not to be", () => {
    expect(runningIn([report("medi", "dead"), report("medi", "alive")], "medi")).toBe(true);
    expect(runningIn([report("medi", "dead"), report("ralph", "alive")], "medi")).toBe(false);
    expect(runningIn([], "medi")).toBe(false);
    expect(runningIn([report("medi", "unknown")], "medi")).toBeNull();
    // A live supervisor with no record yet could be the medic's.
    expect(runningIn([report("medi", "dead"), report(null, "alive")], "medi")).toBeNull();
  });
});

describe("the whole chain, through the real tracker CLI", () => {
  it("hands over, leaves the ticket unclaimable, and closes it on the first sweep after the merge", () => {
    const root = mkdtempSync(join(scratch, "chain-"));
    const [origin, work, tickets, state, pushes] = ["origin.git", "work", "tickets.json", "gh.json", "pushes"].map((name) => join(root, name)) as [string, string, string, string, string];
    writeFileSync(join(root, "push.ts"), `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(pushes)}, process.argv[4] + "\\n");\n`);
    const env: NodeJS.ProcessEnv = {
      ...fixtureGitEnv(),
      GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
      PATH: `${FAKE_GH_BIN}:${process.env.PATH ?? ""}`, HOME: root,
      FAKE_GH_STATE: state, FAKE_GH_HOOKS_SYNC: "1", FAKE_GH_CHECKS_CMD: `echo '[{"name":"${CHECK}","conclusion":"SUCCESS"}]'`,
      RALPH_PROJECT: work, RALPH_LOOP_NAME: "ralph", RALPH_MERGE_HANDOFF_SWEEP_SECONDS: "0", RALPH_PUSH_CLI: join(root, "push.ts"),
    };
    delete env.RALPH_MERGE_HANDOFF_MAX;
    const run = (command: string, ...args: string[]) => {
      const ran = spawnSync(command, args, { cwd: existsSync(work) ? work : root, env, encoding: "utf8" });
      if (ran.status !== 0) throw new Error(`${command} ${args.join(" ")}: ${ran.status} ${ran.stdout}${ran.stderr}`);
      return ran.stdout;
    };
    const cli = (...args: string[]) => run("bun", join(__dirname, "merge-handoff.ts"), ...args);
    const ticket = () => (JSON.parse(readFileSync(tickets, "utf8")) as { issues: { state: string; labels: string[] }[] }).issues[0]!;

    run("git", "init", "--quiet", "--bare", "--initial-branch=main", origin);
    run("git", "clone", "--quiet", origin, work);
    mkdirSync(join(work, ".ralph"));
    const { hostLease: _h, ciDoctor: _c, prMedic: _m, sentinel: _s, reviewer: _r, ...fixture } = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "loggd", ".ralph", "config.json"), "utf8"));
    writeFileSync(join(work, ".ralph", "config.json"), JSON.stringify({
      ...fixture, loops: ["ralph", "rafa"], requiredChecks: [CHECK], tracker: { kind: "local", key: "LOC", file: tickets }, mergeHandoff: {},
    }));
    writeFileSync(tickets, JSON.stringify({
      version: 1, key: "LOC", labels: ["ralph-wip", "ralph-done", "ready-for-agent"],
      issues: [{ number: 7, title: "thing", state: "open", labels: ["ralph-wip", "ready-for-agent"] }],
    }));
    run("git", "symbolic-ref", "HEAD", "refs/heads/main");
    run("git", "add", ".");
    run("git", "commit", "--quiet", "-m", "initial");
    run("git", "push", "--quiet", "origin", "main");
    run("git", "switch", "--quiet", "-c", "ralph/7-thing");
    run("git", "commit", "--quiet", "--allow-empty", "-m", "thing");
    run("git", "push", "--quiet", "origin", "ralph/7-thing");
    run("gh", "pr", "create", "--title", "thing", "--body", "thing", "--base", "main", "--head", "ralph/7-thing");

    expect(cli("handoff", "1", "--issue", "7")).toContain("#1 is handed over");
    expect(ticket()).toMatchObject({ state: "open", labels: ["ralph-done"] });
    const github = JSON.parse(readFileSync(state, "utf8"));
    expect(github.prs[0].labels).toEqual(["merge-handoff"]);

    github.prs[0].state = "MERGED";
    writeFileSync(state, JSON.stringify(github));
    expect(cli("sweep")).toContain("#1: merged; its ticket is closed");
    expect(ticket()).toMatchObject({ state: "closed", labels: ["ralph-done"] });
    expect(JSON.parse(readFileSync(state, "utf8")).prs[0].labels).toEqual(["ralph-done"]);
    expect(readFileSync(pushes, "utf8")).toBe("pr-merged\n");
    expect(cli("sweep")).toBe("");
  });
});

describe("one sweep per host and interval", () => {
  it("runs once per interval, even when it fails, and again after it", async () => {
    const path = join(scratch, "swept");
    let runs = 0;
    const run = async () => void (runs += 1);
    expect(await sweepOnce(path, 120, T0, run)).toBe("swept");
    expect(await sweepOnce(path, 120, T0 + 119_000, run)).toBe("fresh");
    await expect(sweepOnce(path, 120, T0 + 120_000, async () => { throw new Error("gh 502"); })).rejects.toThrow("gh 502");
    expect(await sweepOnce(path, 120, T0 + 121_000, run)).toBe("fresh");
    expect(runs).toBe(1);
    // A clock that ran ahead, or a file nobody can read, never stops it.
    writeFileSync(path, `${T0 * 2}`);
    expect(await sweepOnce(path, 120, T0, run)).toBe("swept");
    writeFileSync(path, "not a time");
    expect(await sweepOnce(path, 120, T0, run)).toBe("swept");
  });

  it("leaves at once while another process sweeps", async () => {
    const path = join(scratch, "busy");
    let second: unknown;
    await sweepOnce(path, 0, T0, async () => { second = await sweepOnce(path, 0, T0 + 1, async () => {}); });
    expect(second).toBe("busy");
    expect(existsSync(`${path}.lock`)).toBe(false);
  });
});

describe("the sweep a gate starts", () => {
  const spawned = (result: object, env: NodeJS.ProcessEnv) => {
    const calls: string[][] = [];
    const lines: string[] = [];
    spawnSweep(env, "/work", (line) => void lines.push(line), ((_command: string, args: string[]) => (calls.push(args), result)) as unknown as typeof spawnSync);
    return { calls, lines };
  };

  it("runs only for a project that opted in, and never throws", () => {
    expect(spawned({ status: 0 }, { RALPH_MERGE_HANDOFF_MAX: "" }).calls).toEqual([]);
    expect(spawned({ status: 0 }, { RALPH_MERGE_HANDOFF_MAX: "many" }).calls).toEqual([]);
    const on = spawned({ status: 0, stdout: "merge-handoff: #70: in the merge queue\n" }, { RALPH_MERGE_HANDOFF_MAX: "0" });
    expect(on.calls[0]!.at(-1)).toBe("sweep");
    expect(on.lines).toEqual(["merge-handoff: #70: in the merge queue"]);
    expect(spawned({ status: 3 }, { RALPH_MERGE_HANDOFF_MAX: "2" }).lines[0]).toContain("exited 3");
    expect(spawned({ error: new Error("ETIMEDOUT") }, { RALPH_MERGE_HANDOFF_MAX: "2" }).lines[0]).toContain("ETIMEDOUT");
  });
});

describe("the command line", () => {
  it("parses a hand-off and refuses anything malformed", () => {
    expect(parseHandoffArgs(["70", "--issue", "7", "--retire", "a-b:harness"])).toEqual({ pr: 70, issue: 7, retire: ["a-b:harness"] });
    for (const bad of [[], ["70"], ["--issue", "7"], ["x", "--issue", "7"], ["70", "--issue"], ["70", "71", "--issue", "7"], ["70", "--issue", "7", "--retire", "a-b"], ["70", "--issue", "7", "--retire", "A --> x:project"]]) {
      expect(parseHandoffArgs(bad)).toBeNull();
    }
  });

  it("refuses without asking GitHub, and sweeps nothing, on a project that has not opted in", () => {
    const cli = fileURLToPath(new URL("./merge-handoff.ts", import.meta.url));
    const run = (args: string[], max: string) =>
      spawnSync("bun", [cli, ...args], {
        cwd: scratch,
        encoding: "utf8",
        env: { ...process.env, RALPH_PROJECT: join(__dirname, "..", "fixtures", "loggd"), RALPH_MERGE_HANDOFF_MAX: max, RALPH_LOOP_NAME: "ralph", GH_HOST: "invalid.localhost", GH_TOKEN: "none" },
      });
    const refused = run(["handoff", "70", "--issue", "7"], "");
    expect([refused.status, refused.stdout]).toEqual([REFUSED_EXIT, expect.stringContaining("no mergeHandoff")]);
    expect(run(["sweep"], "")).toMatchObject({ status: 0, stdout: "" });
    expect(run(["sweep", "now"], "2").status).toBe(64);
  });
});
