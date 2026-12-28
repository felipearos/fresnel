// @vitest-environment node
/**
 * The control records kept while their files are still (`control-status-cache.ts`).
 *
 * Most cases count the reads of a scripted reader; the last block runs the
 * real `loop/controls.ts` and holds the cached answer against an uncached one
 * through every change a record can go through.
 */
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { createRalphControlAdapter, parseControlStatus, type ControlStatusRead } from "./control-adapter";
import { CONTROL_STATUS_TTL_MS, createControlStatusCache, SETTLED_MS } from "./control-status-cache";
import { createProcessExecutor } from "./executor";
import { CONTROL_STATE_RELATIVE_PATH, LEGACY_CONTROL_STATE_RELATIVE_PATH } from "../loop/controls";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("bun loop/controls.ts");

const REPO = resolve(import.meta.dirname, "..");
const NONE: ControlStatusRead = { kind: "none" };

const recordText = (why: string): string =>
  JSON.stringify({ version: 1, ralphRun: "run-1", loop: "ralph", hold: { kind: "pause", why, since: "2026-12-01T00:00:00.000Z" } });

/** Replace a file as the loop does: a temp name beside it, renamed into place. */
function replace(path: string, text: string): void {
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
}

/** A harness checkout with a CLI file, and a loop checkout, with a reader that counts and parses the record itself. */
function world() {
  const cliDir = scratchDir("ralph-control-cache-cli-");
  mkdirSync(join(cliDir, "loop"));
  writeFileSync(join(cliDir, "loop", "controls.ts"), "// v1\n");
  const checkout = (label: string): string => {
    const root = scratchDir(`ralph-control-cache-${label}-`);
    mkdirSync(join(root, ".ralph", "logs"), { recursive: true });
    return root;
  };
  const worktree = checkout("wt");
  const reads: string[] = [];
  const state = { ahead: SETTLED_MS * 5, answer: null as ControlStatusRead | null, gate: Promise.resolve() };
  const read = async (root: string): Promise<ControlStatusRead> => {
    reads.push(root);
    if (state.answer !== null) return state.answer;
    let stdout = "null";
    try {
      stdout = readFileSync(join(root, CONTROL_STATE_RELATIVE_PATH), "utf8");
    } catch {
      // No record yet.
    }
    await state.gate;
    return parseControlStatus({ status: 0, stdout, stderr: "" });
  };
  // A clock ahead of the files', so what was just written counts as settled.
  const now = (): number => Date.now() + state.ahead;
  return { cliDir, worktree, checkout, reads, state, read, now, record: join(worktree, CONTROL_STATE_RELATIVE_PATH), status: createControlStatusCache({ cliDir, read, now }) };
}

const why = (status: ControlStatusRead): string | null => (status.kind === "record" ? (status.record.hold?.why ?? null) : status.kind);

describe("the control status cache", () => {
  it("reads an unmoved record once, and a loop with none once", async () => {
    const { status, reads, record, worktree, checkout } = world();
    const bare = checkout("bare");
    writeFileSync(record, recordText("one"));
    for (let i = 0; i < 5; i += 1) {
      expect(why(await status(worktree))).toBe("one");
      expect(await status(bare)).toEqual(NONE);
    }
    expect(reads).toEqual([worktree, bare]);
  });

  it("reads again the moment the record moves: created, replaced, rewritten in place, removed", async () => {
    const { status, reads, record, worktree } = world();
    expect(await status(worktree)).toEqual(NONE);
    writeFileSync(record, recordText("one"));
    expect(why(await status(worktree))).toBe("one");
    replace(record, recordText("two"));
    expect(why(await status(worktree))).toBe("two");
    rmSync(record);
    expect(await status(worktree)).toEqual(NONE);
    expect(reads).toHaveLength(4);
  });

  it("sees a replacement of the same size whose modification time was put back", async () => {
    const { status, record, worktree } = world();
    const then = new Date("2026-12-01T00:00:00.000Z");
    writeFileSync(record, recordText("one"));
    utimesSync(record, then, then);
    expect(why(await status(worktree))).toBe("one");
    writeFileSync(`${record}.tmp`, recordText("two"));
    utimesSync(`${record}.tmp`, then, then);
    renameSync(`${record}.tmp`, record);
    expect(why(await status(worktree))).toBe("two");
  });

  it("reads again when the record's older name appears or moves", async () => {
    const { status, reads, worktree } = world();
    await status(worktree);
    writeFileSync(join(worktree, LEGACY_CONTROL_STATE_RELATIVE_PATH), recordText("old"));
    await status(worktree);
    appendFileSync(join(worktree, LEGACY_CONTROL_STATE_RELATIVE_PATH), "\n");
    await status(worktree);
    expect(reads).toHaveLength(3);
  });

  it("does not keep a read of a file that has only just changed", async () => {
    const { status, reads, record, worktree, state } = world();
    state.ahead = 0;
    writeFileSync(record, recordText("one"));
    expect(why(await status(worktree))).toBe("one");
    expect(why(await status(worktree))).toBe("one");
    expect(reads).toHaveLength(2);
    state.ahead = SETTLED_MS * 5;
    await status(worktree);
    await status(worktree);
    expect(reads).toHaveLength(3);
  });

  it("does not keep a read while the clock stands before the file's change", async () => {
    const { status, reads, record, worktree, state } = world();
    state.ahead = -60 * 60_000;
    writeFileSync(record, recordText("one"));
    await status(worktree);
    await status(worktree);
    expect(reads).toHaveLength(2);
  });

  it("never answers with the old record right after a write, 300 writes in a row", async () => {
    const { cliDir, read, record, worktree } = world();
    const status = createControlStatusCache({ cliDir, read });
    for (let i = 100; i < 400; i += 1) {
      if (i % 2 === 0) replace(record, recordText(`w${i}`));
      else writeFileSync(record, recordText(`w${i}`));
      expect(why(await status(worktree))).toBe(`w${i}`);
    }
  });

  it("does not hand a caller that arrives after a write the read that began before it", async () => {
    const { status, reads, record, worktree, state } = world();
    writeFileSync(record, recordText("one"));
    let release = (): void => {};
    state.gate = new Promise((done) => (release = done));
    const before = status(worktree);
    replace(record, recordText("two"));
    const after = status(worktree);
    release();
    expect(why(await before)).toBe("one");
    expect(why(await after)).toBe("two");
    // The older read settling last does not take the newer one's place.
    expect(why(await status(worktree))).toBe("two");
    expect(reads).toHaveLength(2);
  });

  it("shares one read between callers that arrive together, settled or not", async () => {
    for (const ahead of [0, SETTLED_MS * 5]) {
      const { status, reads, record, worktree, state } = world();
      state.ahead = ahead;
      writeFileSync(record, recordText("one"));
      const answers = await Promise.all(Array.from({ length: 20 }, () => status(worktree)));
      expect(new Set(answers.map(why))).toEqual(new Set(["one"]));
      expect(reads).toHaveLength(1);
    }
  });

  it("never keeps an unreadable answer, nor a read that threw", async () => {
    const { cliDir, status, reads, worktree, state, now } = world();
    state.answer = { kind: "unreadable", why: "boom" };
    expect((await status(worktree)).kind).toBe("unreadable");
    state.answer = null;
    expect(await status(worktree)).toEqual(NONE);
    expect(reads).toHaveLength(2);

    let calls = 0;
    const throwing = createControlStatusCache({
      cliDir,
      now,
      read: async () => {
        calls += 1;
        if (calls === 1) throw new Error("boom");
        return NONE;
      },
    });
    await expect(throwing(worktree)).rejects.toThrow("boom");
    expect(await throwing(worktree)).toEqual(NONE);
    expect(calls).toBe(2);
  });

  it("asks every time while the checkout is gone or its files cannot be looked at", async () => {
    const { status, reads, record, worktree } = world();
    writeFileSync(record, recordText("one"));
    await status(worktree);
    const logs = join(worktree, ".ralph", "logs");
    if (process.getuid?.() !== 0) {
      chmodSync(join(worktree, ".ralph"), 0o000);
      await status(worktree);
      await status(worktree);
      chmodSync(join(worktree, ".ralph"), 0o755);
      expect(reads).toHaveLength(3);
    }
    const at = reads.length;
    rmSync(worktree, { recursive: true });
    await status(worktree);
    await status(worktree);
    expect(reads).toHaveLength(at + 2);
    // Made again at the same path: a checkout of its own.
    mkdirSync(logs, { recursive: true });
    expect(await status(worktree)).toEqual(NONE);
  });

  it("reads again when the harness's CLI, or a module beside it, is replaced", async () => {
    const { status, reads, cliDir, worktree } = world();
    await status(worktree);
    replace(join(cliDir, "loop", "controls.ts"), "// v2\n");
    await status(worktree);
    expect(reads).toHaveLength(2);
    replace(join(cliDir, "loop", "phase.ts"), "// new\n");
    await status(worktree);
    await status(worktree);
    expect(reads).toHaveLength(3);
  });

  it("asks again once an answer is as old as the limit", async () => {
    const { status, reads, worktree, state } = world();
    await status(worktree);
    state.ahead += CONTROL_STATUS_TTL_MS - 60_000;
    await status(worktree);
    expect(reads).toHaveLength(1);
    state.ahead += 60_000;
    await status(worktree);
    expect(reads).toHaveLength(2);
  });

  it("holds 50 loops, one that joins and one that leaves and comes back, each by its own record", async () => {
    const { status, reads, checkout } = world();
    const loops = Array.from({ length: 50 }, (_, i) => checkout(`l${i}`));
    loops.forEach((root, i) => writeFileSync(join(root, CONTROL_STATE_RELATIVE_PATH), recordText(`loop-${i}`)));
    const all = async (roots: string[]) => (await Promise.all(roots.map((root) => status(root)))).map(why);
    const names = loops.map((_, i) => `loop-${i}`);
    expect(await all(loops)).toEqual(names);
    expect(await all(loops)).toEqual(names);
    expect(reads).toHaveLength(50);
    const joined = checkout("joined");
    expect(await all([...loops, joined])).toEqual([...names, "none"]);
    expect(reads).toHaveLength(51);
    expect(await all(loops.slice(1))).toEqual(names.slice(1));
    replace(join(loops[0]!, CONTROL_STATE_RELATIVE_PATH), recordText("back"));
    expect(await all(loops)).toEqual(["back", ...names.slice(1)]);
    expect(reads).toHaveLength(52);
  });
});

describe("against the real loop/controls.ts", () => {
  it("answers what an uncached read answers, through every state of the file", async () => {
    const { record, worktree, state } = world();
    const read = (root: string) => createRalphControlAdapter({ cliDir: REPO, root, exec: createProcessExecutor() }).readControlStatus();
    const status = createControlStatusCache({ cliDir: REPO, read, now: () => Date.now() + state.ahead });
    const same = async (kind: ControlStatusRead["kind"]): Promise<void> => {
      const [first, kept, fresh] = [await status(worktree), await status(worktree), await read(worktree)];
      expect(first).toEqual(fresh);
      expect(kept).toEqual(fresh);
      expect(fresh.kind).toBe(kind);
    };
    await same("none");
    replace(record, recordText("held"));
    await same("record");
    // Torn mid-write, not JSON, another version: the CLI calls each no record.
    writeFileSync(record, recordText("held").slice(0, 40));
    await same("none");
    writeFileSync(record, "not json");
    await same("none");
    replace(record, JSON.stringify({ version: 2, ralphRun: "run-1" }));
    await same("none");
    // The older name speaks when the current one says nothing.
    writeFileSync(join(worktree, LEGACY_CONTROL_STATE_RELATIVE_PATH), recordText("legacy"));
    await same("record");
    rmSync(record);
    await same("record");
    mkdirSync(record);
    await same("unreadable");
  });

  /**
   * The stamp is only right while the CLI reads nothing else. An input added
   * to `status --json` must join `stampOf` in `control-status-cache.ts`.
   */
  it("prints a record made of the two stamped files and nothing else", () => {
    const source = readFileSync(join(REPO, "loop", "controls.ts"), "utf8");
    const body = (name: string): string => new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\n`).exec(source)?.[0].replace(/\s+/g, " ").trim() ?? "";
    expect(body("readControlState")).toBe(
      "function readControlState(root: string): ControlState | null { return ( readJson(join(root, CONTROL_STATE_RELATIVE_PATH), parseControlState) ?? readJson(join(root, LEGACY_CONTROL_STATE_RELATIVE_PATH), parseControlState) ); }",
    );
    expect(body("runStatus")).toContain(
      'const state = readControlState(root); if (argv.includes("--json")) { console.log(JSON.stringify(state, null, 2)); return; }',
    );
    expect(body("parseControlState")).not.toMatch(/Date\.now|new Date|process\.|existsSync|readFileSync|statSync/);
    const stamped = readFileSync(join(REPO, "dashboard", "control-status-cache.ts"), "utf8");
    for (const path of [CONTROL_STATE_RELATIVE_PATH, LEGACY_CONTROL_STATE_RELATIVE_PATH]) {
      expect(stamped).toContain(`"${path.split("/").at(-1)}"`);
    }
  });
});
