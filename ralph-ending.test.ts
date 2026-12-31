// @vitest-environment node
/**
 * How a turn ended: `loop/phase.ts ending` is asked once a turn (#1263). When
 * the supervisor cannot use the answer it asks again for a while, and then stops
 * the run with the claim kept; it has no other way to read a message (#1264).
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
  const endingCalls = (run: Run): string[] => run.argv.filter((line) => line.includes('loop/phase.ts ending --final '));
  /** The supervisor log's lines about an answer it could not use, whole: a person searches for this exact text. */
  const refusals = (work: ReturnType<typeof scratchWorktree>, run: Run): string[] =>
    run.supervisorLogs
      .flatMap((name) => readFileSync(join(work.root, '.ralph', 'logs', name), 'utf8').split('\n'))
      .filter((line) => line.includes('no usable answer'));

  // One run holds every kind of ending that carries a number, then DONE. Both
  // cases share the assertions: an answer that came on the second ask has to go
  // on exactly as one that came on the first.
  it.each<{ answer: string; env: Record<string, string>; asks: number; refused: string[] }>([
    { answer: 'a whole answer', env: {}, asks: 4, refused: [] },
    {
      answer: 'a command that fails once',
      env: { FAKE_ENDING: 'fail', FAKE_ENDING_TIMES: '1' },
      asks: 5,
      refused: ['ending: loop/phase.ts gave no usable answer (the command exited with 1)'],
    },
  ])('acts on every ending of an iteration with $answer', ({ env, asks, refused }) => {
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
      ...env,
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

    // Once a turn, and once more for each answer it could not use.
    expect(endingCalls(run)).toHaveLength(asks);
    expect(refusals(work, run)).toEqual(refused);
  });

  it.each([
    { answer: 'a command that fails', knob: 'fail', refused: 'the command exited with 1' },
    { answer: 'an answer without its last line', knob: 'cut', refused: 'its answer was cut off' },
    { answer: 'an answer in another version', knob: 'version', refused: 'its answer is not version 1' },
    { answer: 'an answer of an unknown kind', knob: 'kind', refused: 'its answer names no ending this loop can use' },
  ])('stops with the claim kept when all it ever gets is $answer', ({ knob, refused }) => {
    const work = scratchWorktree();
    // A ticket and a shepherd PR, so that a DONE it did read would settle the
    // backoff and clear the ticket's phase ledger.
    const run = runSupervisor(work, ['3'], {
      FAKE_GATE_OUTPUT: workAnswer('Ralph PR #7 to shepherd', { ticket: 612, watchPr: 7 }),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_ENDING: knob,
      RALPH_ENDING_RETRY_SECONDS: '1',
    });

    expect(run.status, run.stdout).toBe(1);
    expect(turns(run)).toHaveLength(1);
    expect(events(run)).not.toContain('sigil-recovery');
    const last = records(run).at(-1);
    expect(last).toContain('--event no-sigil --stop failed ');
    expect(last).toContain(`loop/phase.ts ending could not say how the session ended (${refused}); the claim is kept`);

    // Floors: how many asks fit in the time depends on the host.
    expect(endingCalls(run).length).toBeGreaterThanOrEqual(2);
    const said = refusals(work, run);
    expect(said).toHaveLength(endingCalls(run).length);
    expect(new Set(said)).toEqual(new Set([`ending: loop/phase.ts gave no usable answer (${refused})`]));

    // Nothing was concluded from the message, and nothing let go of the ticket.
    const acted = /backoff\.ts settle|phase\.ts clear|tracker\.ts label remove|claim-lease\.ts release/;
    expect(run.argv.filter((line) => acted.test(line))).toEqual([]);
  });

  // `08` is a broken octal to bash arithmetic, and `soon` is no number: neither
  // may cost the second ask, let alone the run.
  it.each(['08', 'soon'])('asks again with a retry time of %j', (seconds) => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_ENDING: 'fail',
      FAKE_ENDING_TIMES: '1',
      RALPH_ENDING_RETRY_SECONDS: seconds,
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(1);
    expect(endingCalls(run)).toHaveLength(2);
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
