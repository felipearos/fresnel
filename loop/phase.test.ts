// @vitest-environment node
/**
 * A phase boundary is a checkpoint, never a way for an iteration to stall.
 * These pin the vocabulary the supervisor and the prompt share, the order a
 * final message is read in, and what a boundary leaves on disk.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import {
  appendLedger,
  clearLedger,
  ENDING_SIGILS,
  LEDGER_DIR,
  ledgerPath,
  main,
  notePath,
  PHASE_SIGIL_SOURCE,
  PHASES,
  readLedger,
  readLedgerHistory,
  resumePrompt,
} from "./phase";
import { roleDescriptor, SIGILS } from "../roles/roles";

const RALPH_SH = readFileSync(join(dirname(import.meta.dirname), "ralph.sh"), "utf8");
const PROMPT = readFileSync(join(dirname(import.meta.dirname), "prompts/prompt.md"), "utf8");

const scratch: string[] = [];
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const worktree = (): string => {
  const root = mkdtempSync(join(tmpdir(), "ralph-phase-"));
  scratch.push(root);
  mkdirSync(join(root, ".ralph", "logs"), { recursive: true });
  return root;
};

describe("the vocabulary the supervisor and the prompt share", () => {
  it("gives ralph.sh the same sigil pattern as the roster", () => {
    const line = /^PHASE_SIGIL='(.*)'$/m.exec(RALPH_SH)?.[1];
    expect(line).toBe(PHASE_SIGIL_SOURCE);
  });

  it("gives ralph.sh the same names where it checks an answer and where it falls back", () => {
    const next = /"\$ENDING_NEXT" =~ \^\((.*)\)\$ \]\]/.exec(RALPH_SH)?.[1];
    expect(next?.split("|")).toEqual([...PHASES]);
    const last = /grep -Eo '<ralph>\((.*)\)\[ <\]'/.exec(RALPH_SH)?.[1];
    expect(last?.split("|").sort()).toEqual([...ENDING_SIGILS].sort());
  });

  it("puts every boundary in the prompt, in the roster's order", () => {
    const at = PHASES.slice(1).map((phase) => PROMPT.indexOf(`<ralph>PHASE ${phase} <n></ralph>`));
    expect(at.every((index) => index > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    for (const phase of PHASES.slice(0, -1)) expect(PROMPT).toContain(`.ralph/logs/phase-<n>-${phase}.md`);
    // The boundaries follow the sections they close.
    expect(at[0]).toBeGreaterThan(PROMPT.indexOf("## 3. Implement"));
    expect(at[1]).toBeLessThan(PROMPT.indexOf("## 4. Verify"));
    expect(at[2]).toBeLessThan(PROMPT.indexOf("## 5. Review gate"));
    expect(at[3]).toBeLessThan(PROMPT.indexOf("3. Push and `gh pr create`"));
  });

  it("lists PHASE among the endings, as a hand-back rather than an ending", () => {
    const endings = PROMPT.indexOf("End your output with exactly one of:");
    expect(PROMPT.indexOf("`<ralph>PHASE <next> <n></ralph>` — a phase boundary", endings)).toBeGreaterThan(endings);
  });
});

describe("reading a session's final message", () => {
  /** The precedence, spelled out here on purpose: read from the source, it would agree with any order. */
  const PRECEDENCE = ["NEEDS_TRIAGE", "RETRY_LATER", "COMPLETE", "ALL_BLOCKED", "DONE", "AWAIT_HOST", "AWAIT_PR", "PHASE"] as const;
  type Name = (typeof PRECEDENCE)[number];
  type Fields = Partial<Record<"kind" | "sigil" | "ticket" | "pr" | "mode" | "next" | "last", string>>;

  /** One well-formed sigil of each ending, and what the command says of it. */
  const ENDINGS: Record<Name, { text: string; fields: Fields }> = {
    NEEDS_TRIAGE: { text: "<ralph>NEEDS_TRIAGE</ralph>", fields: { kind: "stop", sigil: "NEEDS_TRIAGE" } },
    RETRY_LATER: { text: "<ralph>RETRY_LATER</ralph>", fields: { kind: "stop", sigil: "RETRY_LATER" } },
    COMPLETE: { text: "<ralph>COMPLETE</ralph>", fields: { kind: "stop", sigil: "COMPLETE" } },
    ALL_BLOCKED: { text: "<ralph>ALL_BLOCKED</ralph>", fields: { kind: "stop", sigil: "ALL_BLOCKED" } },
    DONE: { text: "<ralph>DONE</ralph>", fields: { kind: "stop", sigil: "DONE" } },
    AWAIT_HOST: { text: "<ralph>AWAIT_HOST 1604</ralph>", fields: { kind: "host", sigil: "AWAIT_HOST", ticket: "1604" } },
    AWAIT_PR: { text: "<ralph>AWAIT_PR 9 merge</ralph>", fields: { kind: "await", sigil: "AWAIT_PR", pr: "9", mode: "merge" } },
    PHASE: { text: "<ralph>PHASE review 3</ralph>", fields: { kind: "phase", sigil: "PHASE", ticket: "3", next: "review" } },
  };

  const root = worktree();
  const run = (...args: string[]) => main(["ending", ...args], root, {}, new Date(0));
  const answer = (final: string, sigils: readonly string[] = PRECEDENCE) => {
    writeFileSync(join(root, "final.txt"), final);
    return run("--final", join(root, "final.txt"), "--sigils", sigils.join(" "));
  };
  /** The whole answer, so a field that should be empty and is not fails too. */
  const lines = (fields: Fields) => ({
    code: 0,
    out: [
      "version=1",
      ...(["kind", "sigil", "ticket", "pr", "mode", "next", "last"] as const).map((name) => `${name}=${fields[name] ?? ""}`),
      "end",
    ].join("\n"),
  });

  it("prints the version, every field in its order, and the end", () => {
    // Literal: a running supervisor is older than this command, so fields may only be added.
    expect(answer("mapped it\n<ralph>PHASE implement 612</ralph>\n")).toEqual({
      code: 0,
      out: "version=1\nkind=phase\nsigil=PHASE\nticket=612\npr=\nmode=\nnext=implement\nlast=PHASE\nend",
    });
  });

  it("knows the same endings as the roles", () => {
    expect([...ENDING_SIGILS].sort()).toEqual([...SIGILS].sort());
  });

  it.each<[string, Fields]>([
    ...PRECEDENCE.map((name): [string, Fields] => [ENDINGS[name].text, { ...ENDINGS[name].fields, last: name }]),
    ["<ralph>AWAIT_PR 9 ci</ralph>", { kind: "await", sigil: "AWAIT_PR", pr: "9", mode: "ci", last: "AWAIT_PR" }],
    ["<ralph>AWAIT_PR 9</ralph>", { kind: "await", sigil: "AWAIT_PR", pr: "9", mode: "ci", last: "AWAIT_PR" }],
    ["<ralph>AWAIT_HOST #1604</ralph>", { kind: "host", sigil: "AWAIT_HOST", ticket: "1604", last: "AWAIT_HOST" }],
    ["<ralph>PHASE verify #7</ralph>", { kind: "phase", sigil: "PHASE", ticket: "7", next: "verify", last: "PHASE" }],
    ["<ralph>PHASE finish</ralph>", { kind: "phase", sigil: "PHASE", next: "finish", last: "PHASE" }],
  ])("reads %s alone", (text, fields) => {
    expect(answer(`all that is left\n${text}\n`)).toEqual(lines(fields));
  });

  const pairs = PRECEDENCE.flatMap((winner, at) => PRECEDENCE.slice(at + 1).map((loser): [Name, Name] => [winner, loser]));
  it.each(pairs)("lets %s win over %s, whichever comes first", (winner, loser) => {
    const { text, fields } = ENDINGS[winner];
    expect(answer(`${text}\n${ENDINGS[loser].text}`)).toEqual(lines({ ...fields, last: loser }));
    expect(answer(`${ENDINGS[loser].text}\n${text}`)).toEqual(lines({ ...fields, last: winner }));
  });

  it.each<[string, Fields]>([
    ["<ralph>PHASE implement 1</ralph>\n<ralph>PHASE verify 2</ralph>", { kind: "phase", sigil: "PHASE", ticket: "2", next: "verify", last: "PHASE" }],
    ["<ralph>AWAIT_PR 9 merge</ralph>\n<ralph>AWAIT_PR 10 ci</ralph>", { kind: "await", sigil: "AWAIT_PR", pr: "10", mode: "ci", last: "AWAIT_PR" }],
    ["<ralph>AWAIT_HOST 1</ralph>\n<ralph>AWAIT_HOST 2</ralph>", { kind: "host", sigil: "AWAIT_HOST", ticket: "2", last: "AWAIT_HOST" }],
  ])("lets the last of two of one kind win, as the supervisor's tail does (%j)", (final, fields) => {
    expect(answer(final)).toEqual(lines(fields));
  });

  it.each([
    ["<ralph>PHASE</ralph>", "PHASE"],
    ["<ralph>PHASE daydream 3</ralph>", "PHASE"],
    ["<ralph>PHASE Implement 3</ralph>", "PHASE"],
    ["<ralph>PHASE implement three</ralph>", "PHASE"],
    ["<ralph>PHASE implement 3", "PHASE"],
    ["PHASE implement 3", ""],
    ["", ""],
  ])("reads a malformed phase sigil (%j) as no sigil at all, and still names it", (final, last) => {
    expect(answer(final)).toEqual(lines({ kind: "none", last }));
  });

  it("reads a final message that was never written as no sigil", () => {
    expect(run("--final", join(root, "never-written.txt"), "--sigils", "DONE")).toEqual(lines({ kind: "none" }));
  });

  // Exact, so that a role whose set grows to everything cannot leave the cases below empty.
  const ROLES = [
    { role: "triager", outside: ["COMPLETE", "AWAIT_HOST", "AWAIT_PR", "PHASE"] },
    { role: "ci-doctor", outside: ["COMPLETE"] },
  ] as const;
  describe.each(ROLES)("for the $role", ({ role, outside }) => {
    const allowed = roleDescriptor(role).sigils;

    it("is given every ending but the ones outside its set", () => {
      expect(PRECEDENCE.filter((name) => !allowed.includes(name))).toEqual([...outside]);
    });

    it.each([...outside])("reads %s alone as no sigil, and still names it", (name) => {
      expect(answer(ENDINGS[name].text, allowed)).toEqual(lines({ kind: "none", last: name }));
    });

    it.each([...outside])("never lets %s hide an ending it may use", (name) => {
      for (const own of PRECEDENCE.filter((candidate) => allowed.includes(candidate))) {
        const { text, fields } = ENDINGS[own];
        expect(answer(`${ENDINGS[name].text}\n${text}`, allowed)).toEqual(lines({ ...fields, last: own }));
        expect(answer(`${text}\n${ENDINGS[name].text}`, allowed)).toEqual(lines({ ...fields, last: name }));
      }
    });
  });

  it.each([
    ["no --final", ["--sigils", "DONE"]],
    ["a --final with no value", ["--final", "--sigils", "DONE"]],
    ["a blank --final", ["--final", "", "--sigils", "DONE"]],
    ["no --sigils", ["--final", "final.txt"]],
    ["a --sigils with no value", ["--final", "final.txt", "--sigils"]],
    ["a blank --sigils", ["--final", "final.txt", "--sigils", "  "]],
    ["a name it does not know", ["--final", "final.txt", "--sigils", "DONE FINISHED"]],
  ])("refuses %s, with no answer to mistake for one", (_what, args) => {
    writeFileSync(join(root, "final.txt"), "<ralph>DONE</ralph>");
    const { code, out } = run(...args);
    expect(code).toBe(64);
    expect(out).not.toContain("version=1");
  });

  it("fails on a file it cannot read, rather than calling it no sigil", () => {
    // A directory: the one read error a test can count on whoever runs it.
    const { code, out } = run("--final", root, "--sigils", "DONE");
    expect(code).toBe(1);
    expect(out).not.toContain("version=1");
  });

  it("gives ralph.sh a host sigil the reader agrees with", () => {
    const line = /^HOST_SIGIL='(.*)'$/m.exec(RALPH_SH)?.[1];
    expect(line).toBe("<ralph>AWAIT_HOST #?[0-9]+</ralph>");
    expect(PROMPT).toContain("`<ralph>AWAIT_HOST <n></ralph>` — only as §4's host lease describes");
  });

  it("gives ralph.sh a pull request sigil the reader agrees with", () => {
    const grep = new RegExp(/^AWAIT_SIGIL='(.*)'$/m.exec(RALPH_SH)?.[1] ?? "no pattern in ralph.sh");
    for (const text of ["9", "9 ci", "9 merge", "#9", "9 later", "nine", ""]) {
      const final = `<ralph>AWAIT_PR ${text}</ralph>`;
      expect(grep.test(final), final).toBe(answer(final).out.includes("\nkind=await\n"));
    }
    expect(grep.test("<ralph>AWAIT_PR 9 ci</ralph>")).toBe(true);
  });

  it("agrees with the supervisor's grep on what is a phase sigil", () => {
    const grep = new RegExp(PHASE_SIGIL_SOURCE);
    for (const final of ["<ralph>PHASE review 3</ralph>", "<ralph>PHASE daydream 3</ralph>", "<ralph>PHASE implement three</ralph>"]) {
      expect(answer(final).out.includes("\nkind=phase\n")).toBe(grep.test(final));
    }
  });
});

describe("what a boundary leaves on disk", () => {
  const env = { RALPH_RUN_ID: "ralph-run-1", RALPH_SESSION_ID: "00000000-0000-4000-8000-000000000000" };
  const now = new Date("2026-09-23T10:00:00Z");

  it("appends the finished phase with its note to the ticket's ledger", () => {
    const root = worktree();
    writeFileSync(join(root, notePath(612, "select")), "mapped the loader\n");
    const first = main(["boundary", "--from", "select", "--next", "implement", "--ticket", "612", "--iteration", "3"], root, env, now);
    const second = main(["boundary", "--from", "implement", "--next", "verify", "--ticket", "612", "--iteration", "3"], root, env, now);
    expect(first.code).toBe(0);
    expect(second.code).toBe(0);

    expect(readLedger(root, 612)).toEqual([
      {
        version: 1,
        ticket: 612,
        phase: "select",
        next: "implement",
        note: ".ralph/logs/phase-612-select.md",
        at: "2026-09-23T10:00:00.000Z",
        run: "ralph-run-1",
        iteration: 3,
        session: env.RALPH_SESSION_ID,
        attempt: 1,
        retry: false,
      },
      // No note on disk is recorded as none, never as a path that is not there.
      expect.objectContaining({ phase: "implement", next: "verify", note: null }),
    ]);
    expect(readFileSync(join(root, ledgerPath(612)), "utf8").trim().split("\n")).toHaveLength(2);
  });

  it("hands the resumed session a prompt, and asks for a note that was not written", () => {
    const root = worktree();
    writeFileSync(join(root, notePath(612, "select")), "x\n");
    const written = main(["boundary", "--from", "select", "--next", "implement", "--ticket", "612"], root, env, now).out;
    expect(written).toContain("`select` → `implement`");
    expect(written).toContain("same session");
    expect(written).toContain("`.ralph/logs/phase-612-select.md`");
    expect(written).toContain("<ralph>PHASE verify 612</ralph>");

    const missing = main(["boundary", "--from", "implement", "--next", "verify", "--ticket", "612"], root, env, now).out;
    expect(missing).toContain("write it now");
  });

  it("still resumes when the ticket is unknown, and writes no ledger for it", () => {
    const root = worktree();
    const out = main(["boundary", "--from", "select", "--next", "implement"], root, env, now);
    expect(out.code).toBe(0);
    expect(out.out).toContain("<ralph>PHASE verify <n></ralph>");
    expect(readLedger(root, 0)).toEqual([]);
  });

  it("still resumes when the ledger cannot be written", () => {
    const root = worktree();
    // A file where the ledger's directory should be.
    writeFileSync(join(root, ".ralph", "logs", "phases"), "");
    const out = main(["boundary", "--from", "select", "--next", "implement", "--ticket", "5"], root, env, now);
    expect(out.code).toBe(0);
    expect(out.out).toContain("`implement`");
  });

  it("says there is nothing after finish", () => {
    expect(resumePrompt({ from: "review", next: "finish", ticket: 5, note: null })).toContain("There are no more boundaries");
  });

  it("refuses a phase it does not know", () => {
    expect(main(["boundary", "--from", "select", "--next", "daydream"], worktree(), env, now).code).toBe(64);
    expect(main(["nonsense"], worktree(), env, now).code).toBe(64);
  });

  it("skips a ledger line cut short by a kill", () => {
    const root = worktree();
    appendLedger(root, { version: 1, ticket: 9, phase: "select", next: "finish", note: null, at: now.toISOString(), run: null, iteration: null, session: null, attempt: 1, retry: false });
    writeFileSync(join(root, ledgerPath(9)), readFileSync(join(root, ledgerPath(9)), "utf8") + '{"version":1,"ticket":9,"pha');
    expect(readLedger(root, 9)).toHaveLength(1);
  });
});

describe("a phase that finishes again supersedes, never deletes", () => {
  const env = { RALPH_RUN_ID: "ralph-run-1", RALPH_SESSION_ID: "s-1" };
  const now = new Date("2026-09-23T10:00:00Z");
  const boundary = (root: string, from: string, next: string, ...extra: string[]) =>
    main(["boundary", "--from", from, "--next", next, "--ticket", "612", "--iteration", "3", ...extra], root, env, now);

  it("keeps both attempts in the history, and answers readLedger with the latest", () => {
    const root = worktree();
    boundary(root, "select", "implement");
    boundary(root, "implement", "verify");
    boundary(root, "verify", "review");
    boundary(root, "review", "finish");
    boundary(root, "review", "finish", "--retry");

    const history = readLedgerHistory(root, 612);
    expect(history.map((row) => [row.phase, row.attempt, row.retry, row.superseded])).toEqual([
      ["select", 1, false, false],
      ["implement", 1, false, false],
      ["verify", 1, false, false],
      ["review", 1, false, true],
      ["review", 2, true, false],
    ]);
    const current = readLedger(root, 612);
    expect(current.map((entry) => `${entry.phase}#${entry.attempt}`)).toEqual(["select#1", "implement#1", "verify#1", "review#2"]);
    expect(current.at(-1)).toMatchObject({ phase: "review", next: "finish", retry: true });
    expect(current.every((entry) => !("superseded" in entry))).toBe(true);
    // Appended, never rewritten: every line is still on disk.
    expect(readFileSync(join(root, ledgerPath(612)), "utf8").trim().split("\n")).toHaveLength(5);
  });

  it("reads a line written before attempts were counted as the first, and supersedes it by position", () => {
    const root = worktree();
    mkdirSync(join(root, ".ralph", "logs", "phases"), { recursive: true });
    const old = { version: 1, ticket: 7, phase: "verify", next: "review", note: null, at: "T", run: null, iteration: 1, session: null };
    writeFileSync(join(root, ledgerPath(7)), `${JSON.stringify(old)}\n${JSON.stringify({ ...old, attempt: "two" })}\n`);
    const history = readLedgerHistory(root, 7);
    expect(history.map((row) => [row.attempt, row.retry, row.superseded])).toEqual([
      [1, false, true],
      [1, false, false],
    ]);
    expect(readLedger(root, 7)).toHaveLength(1);
  });
});

describe("the checkout a ledger line was written on, and clearing it", () => {
  const env = { RALPH_RUN_ID: "ralph-run-1", RALPH_SESSION_ID: "s-1" };
  const now = new Date("2026-09-23T10:00:00Z");

  it("records the branch and head a phase finished on, and leaves them out when unknown", () => {
    const root = worktree();
    main(["boundary", "--from", "select", "--next", "implement", "--ticket", "612", "--branch", "ralph/612-x", "--head", "abc123"], root, env, now);
    main(["boundary", "--from", "implement", "--next", "verify", "--ticket", "612", "--branch", ""], root, env, now);
    const [first, second] = readLedger(root, 612);
    expect(first).toMatchObject({ phase: "select", branch: "ralph/612-x", head: "abc123" });
    expect(second).not.toHaveProperty("branch");
    expect(second).not.toHaveProperty("head");
  });

  it("clears a ticket's ledger and every note, and nothing of another ticket's", () => {
    const root = worktree();
    for (const ticket of [612, 613]) {
      main(["boundary", "--from", "select", "--next", "implement", "--ticket", String(ticket)], root, env, now);
      for (const phase of PHASES) writeFileSync(join(root, notePath(ticket, phase)), `${phase}\n`);
    }
    expect(main(["clear", "--ticket", "612"], root, env, now)).toEqual({ code: 0, out: "cleared the phase ledger of #612" });
    expect(existsSync(join(root, ledgerPath(612)))).toBe(false);
    for (const phase of PHASES) expect(existsSync(join(root, notePath(612, phase)))).toBe(false);
    expect(readLedger(root, 613)).toHaveLength(1);
    for (const phase of PHASES) expect(existsSync(join(root, notePath(613, phase)))).toBe(true);
    // Nothing there is nothing to clear, not a failure.
    expect(() => clearLedger(root, 612)).not.toThrow();
    expect(() => clearLedger(join(root, "no-such-worktree"), 612)).not.toThrow();
    expect(main(["clear"], root, env, now).code).toBe(64);
  });

  it("gives ralph.sh the ledger directory it looks for", () => {
    expect(RALPH_SH).toContain(`${LEDGER_DIR}/*.jsonl`);
  });
});
