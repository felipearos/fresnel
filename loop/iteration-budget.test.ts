// @vitest-environment node
/**
 * The cap is only as good as its count and its aim: count each API message
 * once, and stop the session it serves — nothing else on the machine.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { TokenTally, sessionPids } from "./iteration-budget";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs the iteration-budget CLI through bash and bun");

const SCRIPT = join(dirname(import.meta.dirname), "loop/iteration-budget.ts");
const BUN = execFileSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).trim();

const assistant = (session: string, id: string, usage: Record<string, number>, text = "x"): string =>
  JSON.stringify({
    type: "assistant",
    session_id: session,
    message: { id, content: [{ type: "text", text }], usage },
  });

describe("counting", () => {
  it("counts a message once however many content blocks repeat its usage", () => {
    const tally = new TokenTally();
    const usage = { input_tokens: 1, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 1000 };
    tally.feed(`${assistant("s", "m1", usage)}\n${assistant("s", "m1", { ...usage, output_tokens: 20 })}\n`);
    expect(tally.total).toBe(1 + 20 + 100 + 1000);
  });

  it("waits for a partial line, and ignores what is not an assistant message", () => {
    const tally = new TokenTally();
    const line = assistant("s", "m1", { input_tokens: 5 });
    tally.feed(line.slice(0, 20));
    expect(tally.total).toBe(0);
    tally.feed(`${line.slice(20)}\n{"type":"result","usage":{"input_tokens":999}}\nnot json\n`);
    expect(tally.total).toBe(5);
  });

  it("can count one session of a shared iteration file", () => {
    const tally = new TokenTally("b");
    tally.feed(`${assistant("a", "m1", { input_tokens: 7 })}\n${assistant("b", "m2", { input_tokens: 3 })}\n`);
    expect(tally.total).toBe(3);
  });
});

describe("aiming", () => {
  it("finds the session's claude by --session-id or --resume, never itself or a neighbour", () => {
    const ps = [
      "  100 claude -p prompt --model claude-opus-5 --session-id aaaa-1 --verbose",
      "  101 claude -p prompt --resume aaaa-1 --verbose",
      "  102 claude -p prompt --session-id aaaa-10 --verbose",
      "  103 bun iteration-budget.ts watch --session aaaa-1",
      "  104 doppler run -- nice -n 5 claude -p x --session-id aaaa-1",
    ].join("\n");
    expect(sessionPids("aaaa-1", ps, 103)).toEqual([100, 101, 104]);
  });
});

describe("watching", () => {
  /** Killed when the test ends, passed or not: a watcher left behind would go on signalling. */
  const reaped = <T extends ChildProcess>(child: T): T => {
    onTestFinished(() => void child.kill("SIGKILL"));
    return child;
  };

  /** A watcher already past its cap, whose `ps` is `script`. */
  const watchWithPs = (dir: string, session: string, script: string) => {
    const ps = join(dir, "ps");
    writeFileSync(ps, `#!/bin/sh\n${script}\n`);
    chmodSync(ps, 0o755);
    const events = join(dir, "iter.events.jsonl");
    const marker = join(dir, "budget.json");
    writeFileSync(events, `${assistant(session, "m1", { cache_read_input_tokens: 120 })}\n`);
    const watcher = reaped(
      spawn(
        BUN,
        [SCRIPT, "watch", "--events", events, "--limit", "100", "--session", session, "--marker", marker, "--interval", "0.1"],
        { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` } },
      ),
    );
    return { watcher, marker };
  };

  it("stops the session when the process list is longer than spawnSync's default buffer", async () => {
    const dir = scratchDir("ralph-budget-");
    // Only the fake list names the session, so only reading all of it finds the victim.
    const victim = reaped(spawn("sleep", ["60"], { stdio: "ignore" }));
    const victimExit = new Promise<string | null>((resolve) => victim.on("exit", (_code, sig) => resolve(sig)));
    // Pid 0 matches no session, and the filler is twice the 1 MB default.
    const filler = `      0 filler ${"x".repeat(1000)}\n`.repeat(2100);
    const list = join(dir, "processes.txt");
    writeFileSync(list, `${filler}${victim.pid} claude -p prompt --session-id sess-long --verbose\n`);
    const { watcher, marker } = watchWithPs(dir, "sess-long", `exec cat '${list}'`);
    watcher.stderr.resume();

    // The watcher's own end is in the race so that a miss fails here, not at the suite's timeout.
    const missed = new Promise<string>((resolve) => watcher.on("exit", () => resolve("the watcher ended first")));
    expect(await Promise.race([victimExit, missed])).toBe("SIGTERM");
    expect(JSON.parse(readFileSync(marker, "utf8"))).toMatchObject({ session: "sess-long", used: 120, limit: 100 });
  });

  it("names a ps that failed, both times it asks, and still ends as a tripped cap", async () => {
    const dir = scratchDir("ralph-budget-");
    const { watcher, marker } = watchWithPs(dir, "sess-blind", "echo 'ps: no /proc here' >&2\nexit 1");
    let stderr = "";
    watcher.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    // `close`, not `exit`: only then has all of stderr been read.
    const code = await new Promise<number | null>((resolve) => watcher.on("close", resolve));

    expect(code).toBe(3);
    expect(stderr.match(/^iteration-budget: ps failed.*exit 1: ps: no \/proc here.*$/gm)).toHaveLength(2);
    expect(JSON.parse(readFileSync(marker, "utf8"))).toMatchObject({ session: "sess-blind", used: 120 });
  });

  it("stops the session and leaves a marker once the cap is passed", async () => {
    const dir = scratchDir("ralph-budget-");
    const events = join(dir, "iter.events.jsonl");
    const marker = join(dir, "budget.json");
    writeFileSync(events, "");
    // A stand-in for `claude`: a process whose command line names the session.
    const victim = spawn("bash", ["-c", "sleep 60; true", "claude", "--session-id", "sess-1"], { stdio: "ignore" });
    const bystander = spawn("bash", ["-c", "sleep 60; true", "claude", "--session-id", "sess-2"], { stdio: "ignore" });
    const watcher = spawn(
      BUN,
      [SCRIPT, "watch", "--events", events, "--limit", "100", "--session", "sess-1", "--marker", marker, "--interval", "0.1"],
      { stdio: "ignore" },
    );
    const victimExit = new Promise<string | null>((resolve) => victim.on("exit", (_code, sig) => resolve(sig)));
    appendFileSync(events, `${assistant("sess-1", "m1", { cache_read_input_tokens: 60 })}\n`);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(existsSync(marker)).toBe(false);
    appendFileSync(events, `${assistant("sess-1", "m2", { cache_read_input_tokens: 60 })}\n`);

    expect(await victimExit).toBe("SIGTERM");
    expect(JSON.parse(readFileSync(marker, "utf8"))).toMatchObject({ session: "sess-1", used: 120, limit: 100 });
    expect(bystander.exitCode).toBeNull();
    bystander.kill();
    watcher.kill();
  });

  it("prints the count for a finished iteration", () => {
    const dir = scratchDir("ralph-budget-");
    const events = join(dir, "iter.events.jsonl");
    writeFileSync(events, `${assistant("a", "m1", { input_tokens: 4 })}\n${assistant("b", "m2", { output_tokens: 6 })}`);
    const all = spawnSync(BUN, [SCRIPT, "count", "--events", events], { encoding: "utf8" });
    const one = spawnSync(BUN, [SCRIPT, "count", "--events", events, "--session", "b"], { encoding: "utf8" });
    expect(all.stdout.trim()).toBe("10");
    expect(one.stdout.trim()).toBe("6");
  });
});
