// @vitest-environment node
/**
 * How a turn ended: `loop/phase.ts ending` is asked once a turn, and an answer
 * the supervisor cannot use falls back to its old patterns (#1263).
 *
 * Drives `ralph.sh` against the scratch worktree in test-support/test-ralph-fixture.ts;
 * its header says what these suites guard and how. Which ending a message with
 * several of them means is the command's own table, in `loop/phase.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scratchWorktree, type Run, runSupervisor, workAnswer } from './test-support/test-ralph-fixture';
import { subprocessSuite } from './test-support/test-timeouts';

subprocessSuite('runs ralph.sh through bash against fixture repos');

describe('how a turn ended', () => {
  const records = (run: Run): string[] => run.argv.filter((line) => line.includes('loop-state.ts record'));
  const events = (run: Run): Array<string | undefined> => records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1]);
  const turns = (run: Run): string[] => run.argv.filter((line) => line.startsWith('claude argv='));
  const endingCalls = (run: Run): string[] => run.argv.filter((line) => line.includes('loop/phase.ts ending '));
  /** The supervisor log's lines about the fallback, whole: a person searches for this exact text. */
  const fallbacks = (work: ReturnType<typeof scratchWorktree>, run: Run): string[] =>
    run.supervisorLogs
      .flatMap((name) => readFileSync(join(work.root, '.ralph', 'logs', name), 'utf8').split('\n'))
      .filter((line) => line.includes('old patterns'));

  // One run holds every kind of ending that carries a number, then DONE. All
  // cases share the assertions: a fallback has to go on exactly as the
  // command's own answer does.
  it.each([
    { answer: 'a whole answer', knob: undefined, refused: undefined },
    { answer: 'a command that fails', knob: 'fail', refused: 'the command exited with 1' },
    { answer: 'an answer without its last line', knob: 'cut', refused: 'its answer was cut off' },
    { answer: 'an answer in another version', knob: 'version', refused: 'its answer is not version 1' },
    { answer: 'an answer of an unknown kind', knob: 'kind', refused: 'its answer names no ending this loop can use' },
  ])('acts on every ending of an iteration with $answer', ({ knob, refused }) => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      FAKE_SIGIL_SEQUENCE: [
        '<ralph>PHASE implement 612</ralph>',
        '<ralph>AWAIT_HOST 1604</ralph>',
        '<ralph>AWAIT_PR 7 ci</ralph>',
        '<ralph>DONE</ralph>',
      ].join('|'),
      FAKE_HOST_LEASE_RESULT: '{"outcome":"granted","ticket":1604,"command":"bun run build twice","expiresAt":"2026-09-29T12:00:00Z","detail":"idle"}',
      FAKE_PR_WAIT_RESULT: '{"outcome":"green","mode":"ci","pr":"7","head":"aaaa111"}',
      ...(knob === undefined ? {} : { FAKE_ENDING: knob }),
    });

    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(4);
    expect(turns(run)[1]).toContain('`select` → `implement`');
    expect(turns(run)[2]).toContain('Host lease GRANTED for #1604');
    expect(turns(run)[3]).toContain('Outcome: **green**');
    // The whole iteration, so a `sigil-recovery` or a step left out fails too.
    const seen = events(run);
    expect(seen.slice(seen.indexOf('iteration-start'), seen.indexOf('iteration-end') + 1)).toEqual([
      'iteration-start',
      'phase',
      'host-lease-wait',
      'host-lease',
      'pr-wait',
      'pr-session',
      'iteration-end',
    ]);
    expect(seen).not.toContain('no-sigil');

    // Each number reached what it is for: the ledger, the lease and the wait.
    const calls = (part: string): string[] => run.argv.filter((line) => line.includes(part));
    expect(calls('phase.ts boundary')).toEqual([expect.stringMatching(/--from select --next implement --ticket 612 /)]);
    expect(calls('host-lease.ts acquire')).toEqual([expect.stringContaining('acquire --ticket 1604 ')]);
    expect(calls('pr-wait.ts')).toEqual([expect.stringMatching(/pr-wait\.ts 7 --mode ci\b/)]);

    // Asked once a turn, whether or not the answer was usable.
    expect(endingCalls(run)).toHaveLength(4);
    expect(fallbacks(work, run)).toEqual(
      refused === undefined ? [] : Array(4).fill(`ending: read by the old patterns (${refused})`),
    );
  });

  // The command's table cannot see the patterns, so their order is held here.
  it('keeps the order of precedence when it falls back', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_ENDING: 'fail',
      FAKE_SIGIL_SEQUENCE: [
        '<ralph>AWAIT_HOST 1604</ralph> <ralph>AWAIT_PR 7 ci</ralph> <ralph>PHASE implement 612</ralph>',
        '<ralph>AWAIT_PR 7 ci</ralph> <ralph>PHASE finish 612</ralph>',
        '<ralph>DONE</ralph> <ralph>AWAIT_HOST 1604</ralph> <ralph>AWAIT_PR 7 ci</ralph> <ralph>PHASE finish 612</ralph>',
      ].join('|'),
      FAKE_PR_WAIT_RESULT: '{"outcome":"green","mode":"ci","pr":"7","head":"aaaa111"}',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(3);
    expect(events(run).filter((name) => /^(phase|host-lease|pr-session|sigil-recovery)$/.test(name ?? ''))).toEqual([
      'host-lease',
      'pr-session',
    ]);

    const fault = runSupervisor(scratchWorktree(), ['3'], {
      FAKE_ENDING: 'fail',
      FAKE_SIGIL: '<ralph>DONE</ralph> <ralph>COMPLETE</ralph> <ralph>NEEDS_TRIAGE</ralph>',
    });
    expect(fault.status).toBe(1);
    expect(fault.stdout).toContain('halting for repair');
  });

  it('settles a message with COMPLETE and DONE on COMPLETE, for the backoff as for the stop', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      // A shepherd PR, because the backoff is asked to settle only when there is one.
      FAKE_GATE_OUTPUT: workAnswer('Ralph PR #7 to shepherd', { watchPr: 7 }),
      FAKE_SIGIL: '<ralph>COMPLETE</ralph> <ralph>DONE</ralph>',
    });

    expect(run.status, run.stdout).toBe(0);
    expect(run.stdout).toContain('backlog drained after 1 iteration(s)');
    const settles = run.argv.filter((line) => line.includes('backoff.ts settle'));
    expect(settles).toEqual([expect.stringMatching(/settle --sigil other --pr 7\b/)]);
  });
});
