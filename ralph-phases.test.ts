// @vitest-environment node
/**
 * Phases: their boundaries, their control, and resuming an interrupted ticket.
 *
 * Drives `ralph.sh` against the scratch worktree in test-support/test-ralph-fixture.ts;
 * its header says what these suites guard and how.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXTURE_CONFIG, scratchWorktree, type Run, runSupervisor, workAnswer } from './test-support/test-ralph-fixture';
import { subprocessSuite } from './test-support/test-timeouts';

subprocessSuite('runs ralph.sh through bash against fixture repos');

/**
 * An iteration yields at each phase boundary and the supervisor resumes the
 * SAME session, so the context carries over. Nothing acts on a boundary yet:
 * apart from the extra turns, an iteration runs exactly as before, and a
 * malformed or runaway phase sigil falls back to what the loop already does.
 */
describe('phase boundaries', () => {
  const records = (run: Run): string[] => run.argv.filter((line) => line.includes('loop-state.ts record'));
  const events = (run: Run): Array<string | undefined> => records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1]);
  const turns = (run: Run): string[] => run.argv.filter((line) => line.startsWith('claude argv='));
  const SESSION = '00000000-0000-4000-8000-000000000000';

  it('records each boundary, appends it to the ticket ledger, and resumes the same session', () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'logs', 'phase-612-select.md'), 'mapped it\n');
    // COMPLETE rather than DONE: DONE finishes the ticket and clears the
    // ledger this reads back (pinned in 'resuming an interrupted ticket').
    const run = runSupervisor(work, ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 612</ralph>|<ralph>PHASE verify 612</ralph>|<ralph>COMPLETE</ralph>',
    });

    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(3);
    expect(turns(run)[0]).toContain(`--session-id ${SESSION}`);
    for (const resumed of turns(run).slice(1)) {
      expect(resumed).toContain(`--resume ${SESSION}`);
      expect(resumed).not.toContain('--session-id');
    }
    expect(turns(run)[1]).toContain('`select` → `implement`');
    expect(turns(run)[1]).toContain('`.ralph/logs/phase-612-select.md`');
    expect(turns(run)[2]).toContain('`implement` → `verify`');

    // The loop state carries the phase from the iteration's start onward.
    const phased = records(run).filter((line) => line.includes('--phase'));
    expect(phased.map((line) => /--event ([^ ]+).*--phase ([a-z]+)/.exec(line)?.slice(1).join(' '))).toEqual([
      'iteration-start select',
      'phase implement',
      'phase verify',
    ]);
    expect(events(run)).not.toContain('sigil-recovery');
    expect(events(run)).not.toContain('no-sigil');
    // A boundary is not a new session: no usage step is closed for it.
    expect(run.argv.some((line) => line.includes('awaiting'))).toBe(false);

    const ledger = readFileSync(join(work.root, '.ralph', 'logs', 'phases', '612.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(ledger).toEqual([
      expect.objectContaining({ ticket: 612, phase: 'select', next: 'implement', note: '.ralph/logs/phase-612-select.md', iteration: 1, session: SESSION }),
      expect.objectContaining({ ticket: 612, phase: 'implement', next: 'verify', note: null }),
    ]);
  });

  it.each([
    ['drops the ledger of a ticket it blocked over a spent budget', '0', true],
    ['keeps it when the label was left, since the claim may come back', '1', false],
  ])('%s (#1413)', (_case, status, cleared) => {
    const run = runSupervisor(scratchWorktree(), ['3'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 612</ralph>|<ralph>RETRY_LATER</ralph>',
      FAKE_BACKOFF_EXHAUSTED: JSON.stringify({ event: 'backoff-exhausted', why: 'it did not clear' }),
      FAKE_BLOCK_SPENT_STATUS: status,
    });
    expect(run.status, run.stdout).toBe(0);
    expect(run.argv.some((line) => line.includes('block-spent-ticket.ts'))).toBe(true);
    expect(run.argv.some((line) => line.includes('phase.ts clear --ticket 612'))).toBe(cleared);
  });

  it('lets AWAIT_PR win over the boundary, and resumes a phase in the fresh session it starts', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: [
        '<ralph>PHASE finish 612</ralph>',
        '<ralph>PHASE finish 612</ralph> <ralph>AWAIT_PR 7 ci</ralph>',
        '<ralph>DONE</ralph>',
      ].join('|'),
      FAKE_PR_WAIT_RESULT: '{"outcome":"green","mode":"ci","pr":"7","head":"aaaa111"}',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(3);
    expect(turns(run)[1]).toContain('--resume');
    // The wait's session is fresh, told it is past every boundary.
    expect(turns(run)[2]).toContain('Resuming iteration 1');
    expect(turns(run)[2]).toContain('This session is the `finish` phase');
    expect(turns(run)[2]).not.toContain('--resume');
    expect(events(run).filter((name) => name === 'phase')).toHaveLength(1);
    expect(records(run).find((line) => line.includes('--event pr-wait'))).toContain('--phase finish');
  });

  it('sends a malformed phase sigil to the missing-sigil recovery, never a hang', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_FIRST_SIGIL: '<ralph>PHASE daydream 612</ralph>',
      FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(turns(run)).toHaveLength(2);
    expect(turns(run)[1]).toContain('This is the only recovery turn');
    expect(events(run)).toContain('sigil-recovery');
    expect(events(run)).not.toContain('phase');
  });

  it('stops for safety, as before, when the recovery also yields no valid sigil', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_FIRST_SIGIL: '<ralph>PHASE</ralph>',
      FAKE_RECOVERY_SIGIL: '<ralph>PHASE implement three</ralph>',
    });
    expect(run.status).toBe(1);
    expect(events(run)).toContain('no-sigil');
  });

  it('bounds the boundaries one iteration may take, and hands off rather than halting', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>PHASE implement 612</ralph>',
      RALPH_PHASE_YIELDS: '2',
    });
    expect(run.status).toBe(0);
    // The first turn and the two resumes the bound allows.
    expect(turns(run)).toHaveLength(3);
    expect(run.stdout).toContain('ended at a phase boundary');
    expect(events(run)).not.toContain('no-sigil');
  });

  it('refuses a yield bound that is not a number', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { RALPH_PHASE_YIELDS: 'many' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('RALPH_PHASE_YIELDS must be a non-negative whole number');
  });

  it('hands off at the token cap when it stops a resumed phase', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 612</ralph>|<ralph>PHASE verify 612</ralph>|<ralph>DONE</ralph>',
      FAKE_BUDGET_TRIP: '130000000',
      FAKE_BUDGET_TRIP_ON: '2',
      FAKE_TURN_DELAY: '1',
      FAKE_OWN_CLAIM: '1',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(3);
    expect(turns(run)[1]).toContain('--resume');
    // The cap outranks the stopped session's own boundary sigil.
    expect(turns(run)[2]).toContain('stopped at its token cap');
    expect(turns(run)[2]).toContain('.ralph/logs/phase-*.md');
    // Same iteration budget across the resumed session: not the handoff's own cap.
    expect(run.argv.filter((line) => /iteration-budget\.ts watch .*--limit 120000000/.test(line))).toHaveLength(2);
    expect(events(run)).toEqual(expect.arrayContaining(['phase', 'budget-stop']));
    expect(events(run).filter((name) => name === 'phase')).toHaveLength(1);
  });

  // A ticket closed from outside the loops mid-iteration (#809): the boundary
  // probes its state and, on `closed`, resumes once with a wrap-up.
  const views = (run: Run): string[] => run.argv.filter((line) => line.includes('tracker.ts view'));
  const wrapsUp = (turn: string | undefined, ticket: string): void => {
    expect(turn).toContain(`--resume ${SESSION}`);
    expect(turn).toContain(`#${ticket} was closed outside this loop`);
    expect(turn).toContain(`tracker.ts" comment ${ticket} --body-file`);
    expect(turn).toContain(`label remove ${ticket} $RALPH_LOOP_NAME-wip`);
    expect(turn).toContain('<ralph>DONE</ralph>');
  };

  it('wraps up once, without the next phase, when the ticket is closed at implement → verify', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 612</ralph>|<ralph>PHASE verify 612</ralph>|<ralph>DONE</ralph>',
      // Open at select → implement, closed from the second read on.
      FAKE_VIEW_STATE_SEQUENCE: 'open',
      FAKE_VIEW_STATE: 'closed',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(views(run)).toHaveLength(2);
    expect(turns(run)).toHaveLength(3);
    expect(turns(run)[1]).toContain('`select` → `implement`');
    wrapsUp(turns(run)[2], '612');
    expect(turns(run)[2]).not.toContain('`implement` → `verify`');
    expect(run.argv.some((line) => line.includes('phase.ts boundary --from select'))).toBe(true);
    expect(run.argv.some((line) => line.includes('phase.ts boundary --from implement'))).toBe(false);
    expect(run.argv.some((line) => line.includes('phase.ts clear --ticket 612'))).toBe(true);
    expect(run.argv.some((line) => line.includes('claim-lease.ts release 612'))).toBe(true);
    expect(run.stdout).toContain('#612 was closed outside the loop');
    expect(records(run).find((line) => line.includes('--event ticket-closed'))).toContain('--phase implement');
    expect(events(run).filter((name) => name === 'phase')).toHaveLength(1);
  });

  it('wraps up the same way when the ticket is closed at select → implement', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 612</ralph>|<ralph>DONE</ralph>',
      FAKE_VIEW_STATE: 'closed',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(2);
    wrapsUp(turns(run)[1], '612');
    expect(run.argv.some((line) => line.includes('phase.ts boundary'))).toBe(false);
    expect(run.argv.some((line) => line.includes('phase.ts clear --ticket 612'))).toBe(true);
    expect(run.argv.some((line) => line.includes('claim-lease.ts release 612'))).toBe(true);
    expect(run.stdout).toContain('#612 was closed outside the loop');
    expect(events(run)).toContain('ticket-closed');
    expect(events(run)).not.toContain('phase');
  });

  it('ends the iteration when the wrap-up answers with another boundary, and resets for the next one', () => {
    const run = runSupervisor(scratchWorktree(), ['2'], {
      FAKE_SIGIL_SEQUENCE: [
        '<ralph>PHASE implement 612</ralph>',
        '<ralph>PHASE verify 612</ralph>',
        '<ralph>PHASE implement 613</ralph>',
        '<ralph>DONE</ralph>',
      ].join('|'),
      // #612 reads closed; #613, in the second iteration, reads open.
      FAKE_VIEW_STATE_SEQUENCE: 'closed',
      FAKE_VIEW_STATE: 'open',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(4);
    wrapsUp(turns(run)[1], '612');
    // The wrap-up's boundary got no further turn: the next is a fresh session.
    expect(turns(run)[2]).not.toContain('--resume');
    expect(run.argv.some((line) => line.includes('phase.ts clear --ticket 612'))).toBe(true);
    expect(run.argv.some((line) => line.includes('claim-lease.ts release 612'))).toBe(true);
    expect(run.stdout).toContain('the closed ticket is not resumed');
    expect(run.stdout).not.toContain('the next iteration resumes it');
    expect(events(run).filter((name) => name === 'ticket-closed')).toHaveLength(1);
    expect(events(run)).not.toContain('no-sigil');
    expect(events(run)).not.toContain('control-stop');
    // The second iteration's boundary resumes into its next phase as before.
    expect(views(run).at(-1)).toContain('tracker.ts view 613 --json');
    expect(turns(run)[3]).toContain('--resume');
    expect(turns(run)[3]).toContain('`select` → `implement`');
    expect(run.argv.some((line) => line.includes('claim-lease.ts release 613'))).toBe(false);
  });

  it('never probes select → finish, the shepherd path that runs on a closed ticket', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE finish 612</ralph>|<ralph>DONE</ralph>',
      FAKE_VIEW_STATE: 'closed',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(views(run)).toHaveLength(0);
    expect(turns(run)).toHaveLength(2);
    expect(turns(run)[1]).toContain('`select` → `finish`');
    expect(events(run)).not.toContain('ticket-closed');
  });

  it("never probes a pr-medic's boundary, whose number is a pull request's", () => {
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({ ...FIXTURE_CONFIG, loops: ['nova', { name: 'medi', role: 'pr-medic' }], prMedic: { branches: ['felipearosr/*'] } }),
    );
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'medi',
      FAKE_GATE_OUTPUT: workAnswer(
        'operator PR #2197 on felipearosr/thing — conflicting',
        { watchPr: 2197, intake: { pr: '2197', reason: 'conflicting' } },
        'pr-medic-gate',
      ),
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 2197</ralph>|<ralph>DONE</ralph>',
      FAKE_VIEW_STATE: 'closed',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(views(run)).toHaveLength(0);
    expect(turns(run)).toHaveLength(2);
    expect(turns(run)[1]).toContain(`--resume ${SESSION}`);
    expect(events(run)).not.toContain('ticket-closed');
  });

  it('never probes a boundary with no ticket to read', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement</ralph>|<ralph>DONE</ralph>',
      FAKE_VIEW_STATE: 'closed',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(views(run)).toHaveLength(0);
    expect(turns(run)).toHaveLength(2);
    expect(turns(run)[1]).toContain('`select` → `implement`');
    expect(events(run)).not.toContain('ticket-closed');
  });

  it.each([
    ['an open ticket', { FAKE_VIEW_STATE: 'open' }],
    ['a failed read', { FAKE_VIEW_EXIT: '1' }],
    ['an answer that is not JSON', { FAKE_VIEW_RAW: 'not json' }],
    ['an answer with no state', { FAKE_VIEW_RAW: '{"number":612}' }],
    ['a read that outlasts its timeout', { FAKE_VIEW_HANG: '30', RALPH_RECOVERY_PROBE_TIMEOUT: '1' }],
  ])('resumes into the next phase as before on %s', (_case, env) => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 612</ralph>|<ralph>DONE</ralph>',
      ...env,
    });
    expect(run.status, run.stdout).toBe(0);
    expect(views(run)).toHaveLength(1);
    expect(turns(run)).toHaveLength(2);
    expect(turns(run)[1]).toContain(`--resume ${SESSION}`);
    expect(turns(run)[1]).toContain('`select` → `implement`');
    expect(events(run)).toContain('phase');
    expect(events(run)).not.toContain('ticket-closed');
    expect(run.argv.some((line) => line.includes('claim-lease.ts release'))).toBe(false);
  });
});

/**
 * Pause and stop at the next phase boundary. The channel's own rules — which
 * scope applies where, what the record says — are `loop/controls.test.ts`; these
 * pin what the SUPERVISOR does with each answer at a boundary.
 */
describe('phase control', () => {
  const records = (run: Run): string[] => run.argv.filter((line) => line.includes('loop-state.ts record'));
  const turns = (run: Run): string[] => run.argv.filter((line) => line.startsWith('claude argv='));
  const phasePolls = (run: Run): string[] =>
    run.argv.filter((line) => line.includes('controls.ts poll') && line.includes('--phase'));
  const SESSION = '00000000-0000-4000-8000-000000000000';

  it('asks the control channel at every boundary, naming the phase finished and the one next', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 612</ralph>|<ralph>PHASE verify 612</ralph>|<ralph>DONE</ralph>',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(3);
    expect(phasePolls(run)).toHaveLength(2);
    expect(phasePolls(run)[0]).toContain('poll --supervised --phase implement --after select');
    expect(phasePolls(run)[1]).toContain('--phase verify --after implement');
  });

  it('holds at the boundary, then resumes the same session into the next phase', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE review 612</ralph>|<ralph>DONE</ralph>',
      FAKE_PHASE_HOLDS: '2',
      RALPH_CONTROL_POLL_SECONDS: '1',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(run.stdout).toContain('held by an operator (pause) before review');
    expect(run.stdout).toContain('released —');
    // Two holding polls and the one that released it.
    expect(phasePolls(run)).toHaveLength(3);
    expect(turns(run)).toHaveLength(2);
    expect(turns(run)[1]).toContain(`--resume ${SESSION}`);
    expect(turns(run)[1]).toContain('`select` → `review`');
    // Recorded once, as a pause at the boundary it is held before, and
    // released back into the iteration in that phase.
    const held = records(run).filter((line) => line.includes('--event control-hold'));
    expect(held).toHaveLength(1);
    expect(held[0]).toContain('--stage paused --phase review');
    expect(records(run).find((line) => line.includes('--event control-resume'))).toContain('--stage iteration --phase review');
  });

  it('spends no tokens while held: no session and no budget guard runs until it is released', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE review 612</ralph>|<ralph>DONE</ralph>',
      FAKE_PHASE_HOLDS: '3',
      RALPH_CONTROL_POLL_SECONDS: '1',
    });
    expect(run.status, run.stdout).toBe(0);
    const firstHold = run.argv.findIndex((line) => line.includes('--phase review'));
    const lastPoll = run.argv.map((line) => line.includes('--phase review')).lastIndexOf(true);
    const between = run.argv.slice(firstHold, lastPoll + 1);
    expect(between.some((line) => line.startsWith('claude argv='))).toBe(false);
    expect(between.some((line) => line.includes('loop/iteration-budget.ts'))).toBe(false);
    // One guard per session, each with the iteration's whole cap: the hold
    // took nothing from it and started no session of its own.
    const guards = run.argv.filter((line) => line.includes('iteration-budget.ts watch'));
    expect(guards).toHaveLength(2);
    for (const guard of guards) expect(guard).toMatch(/--limit 120000000 /);
  });

  it("logs the lease watcher to a per-run file instead of discarding it (#119)", () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>', RALPH_RUN_ID: 'ralph-run-watch' });
    expect(run.status, run.stdout).toBe(0);
    expect(run.argv).toContain('heartbeat-log=.ralph/logs/heartbeat-ralph-run-watch.log');
    expect(readFileSync(join(work.root, '.ralph/logs/heartbeat-ralph-run-watch.log'), 'utf8'))
      .toContain('fake watcher stderr');
  });

  it('keeps the claim lease renewed through a hold longer than the lease itself', () => {
    const work = scratchWorktree();
    const LEASE_MS = 2_000;
    const now = Date.now();
    writeFileSync(
      join(work.root, '.ralph-claim-leases.json'),
      JSON.stringify({
        version: 1,
        leases: {
          612: {
            version: 1, issue: 612, run: 'ralph-run-hold', owner: 'ralph@test', loop: 'ralph', pid: null,
            host: 'test', worktree: work.root, branch: 'ralph/612', claim: 'ralph-wip', logs: '.ralph/logs',
            usageLedger: '.ralph/logs/usage-ledger.tsv', claimedAt: new Date(now).toISOString(),
            heartbeatAt: new Date(now).toISOString(), expiresAt: new Date(now + LEASE_MS).toISOString(),
            leaseMs: LEASE_MS, attempt: 1, history: [],
          },
        },
      }),
    );
    const run = runSupervisor(work, ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE review 612</ralph>|<ralph>DONE</ralph>',
      FAKE_PHASE_HOLDS: '5',
      FAKE_LEASE_PROBE: '1',
      REAL_LEASE: '1',
      RALPH_RUN_ID: 'ralph-run-hold',
      RALPH_CONTROL_POLL_SECONDS: '1',
      RALPH_LEASE_HEARTBEAT_SECONDS: '1',
    });
    expect(run.status, run.stdout).toBe(0);

    // What another loop would have seen at each poll of the hold.
    const probes = readdirSync(join(work.root, 'lease-probes')).sort().map((name) => {
      const [at, ...json] = readFileSync(join(work.root, 'lease-probes', name), 'utf8').split('\n');
      const lease = (JSON.parse(json.join('\n')) as { leases: Array<{ issue: number; run: string; expiresAt: string }> })
        .leases.find((row) => row.issue === 612);
      return { at: Number(at), lease };
    });
    expect(probes).toHaveLength(5);
    // Long enough that an unrenewed lease would have lapsed partway through.
    expect(probes[probes.length - 1]!.at - probes[0]!.at).toBeGreaterThan(LEASE_MS);
    for (const probe of probes) {
      expect(probe.lease?.run).toBe('ralph-run-hold');
      expect(Date.parse(probe.lease!.expiresAt)).toBeGreaterThan(probe.at);
    }
  }, 30_000);

  it('stops before the next phase with the claim kept, and records the phase it stopped before', () => {
    const run = runSupervisor(scratchWorktree(), ['3'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE finish 612</ralph>|<ralph>DONE</ralph>',
      FAKE_PHASE_STOP: 'blocked',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(run.stdout).toContain('iteration 1 stopped before finish on #612');
    expect(run.stdout).toContain('stopped by an operator before finish — stop before it opens a PR');
    // The session is not resumed, and no other iteration starts.
    expect(turns(run)).toHaveLength(1);
    const events = records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1]);
    expect(events.slice(-2)).toEqual(['iteration-end', 'control-stop']);
    expect(records(run).at(-1)).toContain(
      '--event control-stop --stop blocked --phase finish --why stopped before finish: stop before it opens a PR',
    );
    // Nothing gives the claim back: no release, and no label edit.
    expect(run.argv.some((line) => /controls\.ts poll .*release|issue edit/.test(line))).toBe(false);
    expect(run.stdout).not.toContain('iteration cap');
  });

  it('exits non-zero for a phase stop the operator called a failure', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE verify 612</ralph>|<ralph>DONE</ralph>',
      FAKE_PHASE_STOP: 'failed',
    });
    expect(run.status).toBe(1);
    expect(records(run).at(-1)).toContain('--event control-stop --stop failed --phase verify');
  });

  it('stays held at a boundary through polls that fail, and resumes only on an answer (#778)', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE review 612</ralph>|<ralph>DONE</ralph>',
      FAKE_PHASE_HOLDS: '1',
      FAKE_PHASE_FAILS: '2',
      RALPH_CONTROL_POLL_SECONDS: '1',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(phasePolls(run)).toHaveLength(4);
    expect(run.stdout).toContain('a poll of its controls failed (exit 137, no error output); still held');
    expect(turns(run)).toHaveLength(2);
    // The next turn starts only after the last poll, the one that answered.
    const lastPoll = run.argv.map((line) => line.includes('controls.ts poll') && line.includes('--phase')).lastIndexOf(true);
    expect(run.argv.map((line) => line.startsWith('claude argv=')).lastIndexOf(true)).toBeGreaterThan(lastPoll);
  });

  it('resumes the session as before when the channel cannot answer at a boundary', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 612</ralph>|<ralph>DONE</ralph>',
      FAKE_PHASE_STATUS: '3',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(2);
    expect(turns(run)[1]).toContain(`--resume ${SESSION}`);
    expect(run.stdout).toContain('iteration cap (1) reached');
  });

  it('retries the phase just finished in a fresh session, under the same cap, and supersedes its ledger line', () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'logs', 'phase-612-verify.md'), 'gates green\n');
    const run = runSupervisor(work, ['1'], {
      FAKE_SIGIL_SEQUENCE: [
        '<ralph>PHASE verify 612</ralph>',
        '<ralph>PHASE review 612</ralph>',
        '<ralph>PHASE finish 612</ralph>',
        '<ralph>PHASE finish 612</ralph>',
        // Not DONE, which would clear the ledger read back below.
        '<ralph>COMPLETE</ralph>',
      ].join('|'),
      FAKE_PHASE_RETRY: 'review',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(5);
    // The retry is a fresh session, not a resume, on the note before review
    // over the rendered prompt (cut to review's sections: `prompts/phase-prompt.test.ts`).
    const retry = turns(run)[3]!;
    expect(retry).toContain(`--session-id ${SESSION}`);
    expect(retry).not.toContain('--resume');
    expect(retry).toContain('# Retrying the `review` phase of iteration 1 on #612');
    expect(retry).toContain('`.ralph/logs/phase-612-verify.md`');
    expect(retry).toContain('rendered:a stub prompt');
    // Once it yields, that fresh session is the one resumed into finish.
    expect(turns(run)[4]).toContain(`--resume ${SESSION}`);
    expect(turns(run)[4]).toContain('`review` → `finish`');
    expect(run.stdout).toContain('released to retry review — new reviewer model');
    // The old session's usage closes before the new one starts.
    expect(run.argv.some((line) => line.includes('iteration 1 retrying review'))).toBe(true);

    // The retry spends from the iteration's cap like every other session.
    const guards = run.argv.filter((line) => line.includes('iteration-budget.ts watch'));
    expect(guards).toHaveLength(5);
    for (const guard of guards) {
      expect(guard).toMatch(/--limit 120000000 /);
      expect(guard).not.toContain('--only-session');
    }

    const retried = records(run).find((line) => line.includes('--event phase-retry'));
    expect(retried).toContain('--phase review');
    expect(retried).toContain('retrying review on #612 before finish');

    const ledger = readFileSync(join(work.root, '.ralph', 'logs', 'phases', '612.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(ledger.map((entry) => [entry.phase, entry.next, entry.attempt, entry.retry])).toEqual([
      ['select', 'verify', 1, false],
      ['verify', 'review', 1, false],
      ['review', 'finish', 1, false],
      ['review', 'finish', 2, true],
    ]);
  });

  it('resumes the old session into the next phase when the retry prompt cannot be built', () => {
    const work = scratchWorktree();
    rmSync(join(work.home, 'prompts/phase-prompt.ts'));
    const run = runSupervisor(work, ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE finish 612</ralph>|<ralph>DONE</ralph>',
      FAKE_PHASE_RETRY: 'select',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(2);
    expect(turns(run)[1]).toContain(`--resume ${SESSION}`);
    expect(turns(run)[1]).toContain('`select` → `finish`');
    expect(run.stdout).toContain('could not build the prompt to retry select');
    expect(records(run).some((line) => line.includes('--event phase-retry'))).toBe(false);
  });

  /** A gate armed before the run starts, as the dashboard leaves it in the inbox. */
  const armed = (phase: string) => {
    const work = scratchWorktree();
    mkdirSync(join(work.root, '.ralph', 'control', 'inbox'), { recursive: true });
    writeFileSync(
      join(work.root, '.ralph', 'control', 'inbox', 'arm-1.json'),
      JSON.stringify({ version: 1, id: 'arm-1', command: 'arm-gate', phase }),
    );
    return work;
  };
  const controlRecord = (work: { root: string }) =>
    JSON.parse(readFileSync(join(work.root, '.ralph', 'logs', 'controls.json'), 'utf8')) as {
      gates: { phase: string }[];
      hold: unknown;
      stop: { kind: string; phase?: string } | null;
    };

  it('holds for approval at an armed gate, and approve resumes the same session into the phase', () => {
    const work = armed('finish');
    const run = runSupervisor(work, ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE review 612</ralph>|<ralph>PHASE finish 612</ralph>|<ralph>DONE</ralph>',
      REAL_CONTROLS: '1',
      FAKE_GATE_ANSWER: 'approve',
      RALPH_CONTROL_POLL_SECONDS: '1',
    });
    expect(run.status, run.stdout).toBe(0);
    // Passed before review, held before finish.
    expect(run.stdout).not.toContain('before review —');
    expect(run.stdout).toContain('held by an operator (approval) before finish — decision gate before-finish');
    expect(run.stdout).toContain('control — approve: approved — from the test');
    expect(turns(run)).toHaveLength(3);
    expect(turns(run)[2]).toContain(`--resume ${SESSION}`);
    expect(turns(run)[2]).toContain('`review` → `finish`');
    // Still armed once the iteration is done: it asks again next time.
    expect(controlRecord(work)).toMatchObject({ gates: [{ phase: 'finish' }], hold: null, stop: null });
  }, 30_000);

  it('ends the iteration before the gated phase on deny, with the claim kept and the outcome recorded', () => {
    const work = armed('finish');
    const run = runSupervisor(work, ['3'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE finish 612</ralph>|<ralph>DONE</ralph>',
      REAL_CONTROLS: '1',
      FAKE_GATE_ANSWER: 'deny',
      RALPH_CONTROL_POLL_SECONDS: '1',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(run.stdout).toContain('iteration 1 stopped before finish on #612');
    expect(turns(run)).toHaveLength(1);
    expect(records(run).at(-1)).toContain('--event control-stop --stop blocked --phase finish --why stopped before finish: approval denied');
    expect(run.argv.some((line) => /controls\.ts poll .*release|issue edit/.test(line))).toBe(false);
    expect(controlRecord(work)).toMatchObject({ gates: [{ phase: 'finish' }], stop: { kind: 'blocked', phase: 'finish' } });
  }, 30_000);

  it('runs as before with the real channel and no gate armed', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE finish 612</ralph>|<ralph>DONE</ralph>',
      REAL_CONTROLS: '1',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(run.stdout).not.toContain('held by an operator');
    expect(turns(run)).toHaveLength(2);
  }, 30_000);
});

/**
 * An iteration cut off between phases is picked up at the phase after the
 * last one that finished, once the ledger agrees with the worktree. What the
 * check accepts is `prompts/phase-prompt.test.ts`; these pin what the SUPERVISOR does
 * with its answer, and that every other answer is today's path.
 */
describe('resuming an interrupted ticket', () => {
  const records = (run: Run): string[] => run.argv.filter((line) => line.includes('loop-state.ts record'));
  const turns = (run: Run): string[] => run.argv.filter((line) => line.startsWith('claude argv='));
  const SESSION = '00000000-0000-4000-8000-000000000000';
  const BRANCH = 'ralph/612-loader';
  const ledgerFile = (work: ReturnType<typeof scratchWorktree>, ticket = 612) =>
    join(work.root, '.ralph', 'logs', 'phases', `${ticket}.jsonl`);
  /** A ledger that finished `verify` of #<ticket> on BRANCH at aaaa111, with its note on disk. */
  const interrupted = (work: ReturnType<typeof scratchWorktree>, ticket = 612, line: Record<string, unknown> = {}) => {
    mkdirSync(join(work.root, '.ralph', 'logs', 'phases'), { recursive: true });
    writeFileSync(join(work.root, '.ralph', 'logs', `phase-${ticket}-verify.md`), 'gates green\n');
    const entry = (phase: string, next: string, note: string | null) => ({
      version: 1, ticket, phase, next, note, at: '2026-09-24T01:00:00Z', run: 'ralph-run-old', iteration: 3,
      session: 'old-session', attempt: 1, retry: false, branch: BRANCH, head: 'aaaa111',
    });
    writeFileSync(
      ledgerFile(work, ticket),
      [
        entry('select', 'implement', null),
        entry('implement', 'verify', null),
        { ...entry('verify', 'review', `.ralph/logs/phase-${ticket}-verify.md`), ...line },
      ].map((row) => JSON.stringify(row)).join('\n') + '\n',
    );
  };

  it('resumes the claim at the next phase in a fresh session, and records where', () => {
    const work = scratchWorktree();
    interrupted(work, 1);
    const run = runSupervisor(work, ['1'], {
      FAKE_OWN_CLAIM: '1',
      FAKE_BRANCH: BRANCH,
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE finish 1</ralph>|<ralph>COMPLETE</ralph>',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(2);
    // A fresh session on the per-phase prompt, not the whole one from select.
    const first = turns(run)[0]!;
    expect(first).toContain(`--session-id ${SESSION}`);
    expect(first).not.toContain('--resume');
    expect(first).toContain('# Resuming #1 at the `review` phase, iteration 1');
    expect(first).toContain('`.ralph/logs/phase-1-verify.md`');
    expect(first).toContain('rendered:a stub prompt');
    // Its boundary is the resumed phase's, and resumes that same session.
    expect(turns(run)[1]).toContain(`--resume ${SESSION}`);
    expect(turns(run)[1]).toContain('`review` → `finish`');
    expect(run.stdout).toContain('iteration 1 resumes #1 at review in a fresh session — verify finished at aaaa111 on ralph/612-loader');

    const start = records(run).find((line) => line.includes('--event iteration-start'));
    expect(start).toContain('--phase review --resumed-at review');
    expect(start).toContain('resuming #1 at review');
  });

  it('enters the resumed phase across its boundary, so a stop or a denied gate there runs no turn', () => {
    const work = scratchWorktree();
    interrupted(work, 1);
    const run = runSupervisor(work, ['3'], {
      FAKE_OWN_CLAIM: '1',
      FAKE_BRANCH: BRANCH,
      FAKE_PHASE_STOP: 'blocked',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(run.argv.some((line) => /controls\.ts poll --supervised --phase review --after verify/.test(line))).toBe(true);
    expect(turns(run)).toHaveLength(0);
    expect(run.stdout).toContain('iteration 1 stopped before review on #1 — the claim is kept for the next run.');
    expect(records(run).at(-1)).toContain('--event control-stop --stop blocked --phase review');
    // Nothing finished, so nothing is cleared: the next run is asked again.
    expect(existsSync(ledgerFile(work, 1))).toBe(true);
  });

  it('runs the finished phase again when a retry-phase answers the resumed boundary', () => {
    const work = scratchWorktree();
    interrupted(work, 1);
    writeFileSync(join(work.root, '.ralph', 'logs', 'phase-1-implement.md'), 'built\n');
    const run = runSupervisor(work, ['1'], {
      FAKE_OWN_CLAIM: '1',
      FAKE_BRANCH: BRANCH,
      FAKE_PHASE_RETRY: 'verify',
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE review 1</ralph>|<ralph>COMPLETE</ralph>',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(2);
    expect(turns(run)[0]).toContain('# Retrying the `verify` phase of iteration 1 on #1');
    expect(turns(run)[1]).toContain('`verify` → `review`');
  });

  it.each([
    ['stale: its handoff note is gone', { note: '.ralph/logs/phase-1-gone.md' }, {}, "#1's verify handoff note .ralph/logs/phase-1-gone.md is gone"],
    ['mismatched: another branch', {}, { FAKE_BRANCH: 'ralph/1-other' }, "#1's ledger was written on ralph/612-loader, but the worktree is on ralph/1-other"],
    ['mismatched: the head left the history', {}, { FAKE_GONE_SHA: 'aaaa111' }, "#1's ledger head aaaa111 is not in ralph/612-loader's history"],
    ['unrecorded: a line from before heads were kept', { branch: undefined, head: undefined }, {}, "#1's ledger ends at verify → review without the branch and head it was written on"],
  ])('falls back to the whole prompt when the ledger is %s, and says why', (_name, line, env, why) => {
    const work = scratchWorktree();
    interrupted(work, 1, line);
    const run = runSupervisor(work, ['1'], {
      FAKE_OWN_CLAIM: '1',
      FAKE_BRANCH: BRANCH,
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
      ...env,
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(1);
    expect(turns(run)[0]).not.toContain('# Resuming');
    expect(turns(run)[0]).toContain('rendered:a stub prompt');
    expect(run.stdout).toContain(`#1 is not resumed from its phase ledger — ${why}`);
    const start = records(run).find((line) => line.includes('--event iteration-start'))!;
    expect(start).toContain('--phase select');
    expect(start).not.toContain('--resumed-at');
    expect(start).toContain('#1 not resumed from its ledger');
  });

  it('falls back, never halts, when the resume check cannot run', () => {
    const work = scratchWorktree();
    interrupted(work, 1);
    rmSync(join(work.home, 'prompts/phase-prompt.ts'));
    const run = runSupervisor(work, ['1'], { FAKE_OWN_CLAIM: '1', FAKE_BRANCH: BRANCH, FAKE_SIGIL: '<ralph>COMPLETE</ralph>' });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(1);
    expect(turns(run)[0]).not.toContain('# Resuming');
    expect(run.stdout).toContain('#1 is not resumed from its phase ledger — the resume check could not run');
  });

  it('asks the tracker for a claim only when a ledger is on disk, and resumes nothing without one', () => {
    const quiet = runSupervisor(scratchWorktree(), ['1'], { FAKE_OWN_CLAIM: '1', FAKE_SIGIL: '<ralph>COMPLETE</ralph>' });
    expect(quiet.argv.some((line) => line.includes('phase-prompt.ts resume'))).toBe(false);
    expect(quiet.stdout).not.toContain('not resumed');

    // A ledger, but no claim of this loop's: nothing to resume, nothing to explain.
    const work = scratchWorktree();
    interrupted(work, 1);
    const unclaimed = runSupervisor(work, ['1'], { FAKE_BRANCH: BRANCH, FAKE_SIGIL: '<ralph>COMPLETE</ralph>' });
    expect(unclaimed.argv.some((line) => line.includes('phase-prompt.ts resume'))).toBe(false);
    expect(turns(unclaimed)[0]).not.toContain('# Resuming');
  });

  it("uses the ledger for Stop now's interrupted ticket when no other loop holds it", () => {
    const work = scratchWorktree();
    interrupted(work, 42);
    const run = runSupervisor(work, ['1'], {
      RALPH_RESUME_WORK: '1',
      RALPH_RESUME_ISSUE: '42',
      FAKE_BRANCH: BRANCH,
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)[0]).toContain('# Resuming #42 at the `review` phase');
    expect(records(run).find((line) => line.includes('--event iteration-start'))).toContain('--resumed-at review');

    // With no ledger for it, Resume work is today's path, and says so.
    const bare = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_RESUME_WORK: '1',
      RALPH_RESUME_ISSUE: '42',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });
    expect(bare.status, bare.stdout).toBe(0);
    expect(turns(bare)[0]).not.toContain('# Resuming');
    expect(bare.stdout).toContain('#42 is not resumed from its phase ledger — #42 has no phase ledger');
  });

  it('does not resume a ticket another loop claimed while this one was stopped', () => {
    const work = scratchWorktree();
    interrupted(work, 42);
    const run = runSupervisor(work, ['1'], {
      RALPH_RESUME_WORK: '1',
      RALPH_RESUME_ISSUE: '42',
      FAKE_BRANCH: BRANCH,
      FAKE_RESUME_HOLDER: 'held\tremo\t#42 carries remo-wip with a live lease',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(run.argv.some((line) => line.includes('resume-holder.ts 42'))).toBe(true);
    // The resume is dropped before the ledger is even read: the session is the
    // whole prompt, on whatever the gate answered.
    expect(run.argv.some((line) => line.includes('phase-prompt.ts resume'))).toBe(false);
    expect(turns(run)).toHaveLength(1);
    expect(turns(run)[0]).not.toContain('# Resuming');
    expect(turns(run)[0]).toContain('rendered:a stub prompt');
    expect(run.stdout).toContain("Resume work drops #42 — #42 carries remo-wip with a live lease; iteration 1 goes by the gate's answer instead.");
    const start = records(run).find((line) => line.includes('--event iteration-start'))!;
    expect(start).toContain('--phase select');
    expect(start).not.toContain('--resumed-at');
  });

  it.each([
    ['fails', { FAKE_RESUME_HOLDER_EXIT: '1' }],
    ['answers nothing it knows', { FAKE_RESUME_HOLDER: 'maybe' }],
    ['says free', { FAKE_RESUME_HOLDER: 'free' }],
  ])('resumes as before when the holder check %s', (_name, env) => {
    const work = scratchWorktree();
    interrupted(work, 42);
    const run = runSupervisor(work, ['1'], {
      RALPH_RESUME_WORK: '1',
      RALPH_RESUME_ISSUE: '42',
      FAKE_BRANCH: BRANCH,
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
      ...env,
    });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)[0]).toContain('# Resuming #42 at the `review` phase');
    expect(run.stdout).not.toContain('Resume work drops');
  });

  it('records the branch and head each boundary finished on', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      FAKE_BRANCH: BRANCH,
      FAKE_HEAD: 'bbbb222',
      FAKE_MAIN: 'bbbb222',
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 612</ralph>|<ralph>COMPLETE</ralph>',
    });
    expect(run.status, run.stdout).toBe(0);
    const [line] = readFileSync(ledgerFile(work), 'utf8').trim().split('\n').map((row) => JSON.parse(row));
    expect(line).toMatchObject({ phase: 'select', next: 'implement', branch: BRANCH, head: 'bbbb222' });
  });

  it('clears the ledger and the notes when the ticket ends DONE, and keeps them otherwise', () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'logs', 'phase-612-select.md'), 'mapped it\n');
    const done = runSupervisor(work, ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 612</ralph>|<ralph>DONE</ralph>',
    });
    expect(done.status, done.stdout).toBe(0);
    expect(existsSync(ledgerFile(work))).toBe(false);
    expect(existsSync(join(work.root, '.ralph', 'logs', 'phase-612-select.md'))).toBe(false);

    // A phase stop keeps the claim, and with it everything a resume needs.
    const stopped = scratchWorktree();
    writeFileSync(join(stopped.root, '.ralph', 'logs', 'phase-612-select.md'), 'mapped it\n');
    const run = runSupervisor(stopped, ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 612</ralph>|<ralph>DONE</ralph>',
      FAKE_PHASE_STOP: 'blocked',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(existsSync(ledgerFile(stopped))).toBe(true);
    expect(existsSync(join(stopped.root, '.ralph', 'logs', 'phase-612-select.md'))).toBe(true);
  });

  it('clears the ledger of a resumed ticket that ends DONE', () => {
    const work = scratchWorktree();
    interrupted(work, 1);
    const run = runSupervisor(work, ['1'], { FAKE_OWN_CLAIM: '1', FAKE_BRANCH: BRANCH, FAKE_SIGIL: '<ralph>DONE</ralph>' });
    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)[0]).toContain('# Resuming #1');
    expect(existsSync(ledgerFile(work, 1))).toBe(false);
  });
});
