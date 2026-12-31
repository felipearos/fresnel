// @vitest-environment node
/**
 * What the supervisor does with what the gate decided: no verdict, a park, a target that is not moving.
 *
 * Drives `ralph.sh` against the scratch worktree in test-support/test-ralph-fixture.ts;
 * its header says what these suites guard and how.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXTURE_CONFIG, scratchWorktree, type Run, runSupervisor, gateCalls, parkAtStart, gateAnswer, workAnswer } from './test-support/test-ralph-fixture';
import { subprocessSuite } from './test-support/test-timeouts';

subprocessSuite('runs ralph.sh through bash against fixture repos');

/**
 * A gate exit that is not a verdict used to stop the loop on the spot, and a
 * missing file or an unrunnable script still stops it — a few tries later. But
 * it is also what a transient spawn failure looks like: loggd's rafa took
 * `ETXTBSY: text file is busy, posix_spawn 'bun'` on 2026-10-07 while idle on
 * its thirteenth poll, with the self-hosted CI runner writing at the time, and
 * sat down for 25 minutes over a frontier that was merely empty. So the ask is
 * retried, a bounded number of times, before the stop it had before.
 */
describe('a gate that never reached a verdict', () => {
  // One second per wait, so the doubling is visible without the test taking it.
  const RETRY_FAST = { RALPH_GATE_RETRY_SECONDS: '1', RALPH_GATE_RETRY_MAX_SECONDS: '1' };

  it('retries a single spawn failure and keeps going, ungated', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...RETRY_FAST,
      FAKE_GATE_BROKEN_UNTIL: '1',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('did not reach a verdict (status 2) — retrying in 1s (try 1 of 3)');
    expect(run.stdout).not.toContain('failed to start');
    // Asked twice — the failure and the ask that got an answer — and the
    // iteration the second answer called for was spawned.
    expect(gateCalls(run.argv)).toHaveLength(2);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('retries a single spawn failure and keeps waiting, gated', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...RETRY_FAST,
      RALPH_WAIT_FOR_WORK: '300',
      FAKE_GATE_BROKEN_UNTIL: '1',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('did not reach a verdict (status 2)');
    expect(gateCalls(run.argv)).toHaveLength(2);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('records every retry as a gate runner failure', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...RETRY_FAST,
      FAKE_GATE_BROKEN_UNTIL: '2',
    });

    expect(run.status).toBe(0);
    const observed = run.argv.filter((l) => l.includes('runner-failure.ts observe --stage gate'));
    expect(observed).toHaveLength(2);
    // The spawn error itself travels in the note, because on this path it is
    // the only error output there is — and it is what says "transient".
    expect(observed[0]).toContain('--exit 2');
    expect(observed[0]).toContain('ETXTBSY');
    expect(observed[1]).toContain('try 2 of 3');
  });

  it('still stops the loop once the gate has failed RALPH_GATE_RETRY_MAX times', () => {
    const run = runSupervisor(scratchWorktree(), ['2'], {
      ...RETRY_FAST,
      RALPH_GATE_RETRY_MAX: '2',
      FAKE_GATE_BROKEN_UNTIL: '9',
    });

    expect(run.status).toBe(1);
    expect(run.stdout).toContain('the intake gate failed to start; stopping.');
    // Two asks, one retry between them, and no iteration.
    expect(gateCalls(run.argv)).toHaveLength(2);
    expect(run.stdout).toContain('try 1 of 2');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  });

  it('counts the streak per ask, so a recovered gate does not stop the next one', () => {
    // Broken, recovered, broken, recovered: with a run-long counter and a max
    // of 2 the second failure would be the last straw. It must not be.
    const run = runSupervisor(scratchWorktree(), ['2'], {
      ...RETRY_FAST,
      RALPH_GATE_RETRY_MAX: '2',
      FAKE_GATE_BROKEN_EVERY_OTHER: '1',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).not.toContain('failed to start');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(2);
  });

  it('grows the wait and holds it at the ceiling', () => {
    // The one mechanism the ticket named. Clamped to 1s everywhere else in this
    // describe, so without this a regression to a flat wait passes the suite.
    // Base 1, ceiling 2, four asks: 1s, 2s, 2s, then the stop.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_GATE_RETRY_SECONDS: '1',
      RALPH_GATE_RETRY_MAX_SECONDS: '2',
      RALPH_GATE_RETRY_MAX: '4',
      FAKE_GATE_BROKEN_UNTIL: '9',
    });

    expect(run.status).toBe(1);
    expect(run.stdout).toContain('retrying in 1s (try 1 of 4)');
    expect(run.stdout).toContain('retrying in 2s (try 2 of 4)');
    expect(run.stdout).toContain('retrying in 2s (try 3 of 4)');
    expect(run.stdout).toContain('the intake gate failed to start; stopping.');
  }, 30_000);

  it('never waits longer than the ceiling, even on the first try', () => {
    // The knobs are validated for shape, not against each other, and try 1
    // skips the doubling loop entirely — so a base above the ceiling used to
    // make the first wait the longest one.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_GATE_RETRY_SECONDS: '30',
      RALPH_GATE_RETRY_MAX_SECONDS: '1',
      RALPH_GATE_RETRY_MAX: '2',
      FAKE_GATE_BROKEN_UNTIL: '1',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('retrying in 1s (try 1 of 2)');
  });

  it('stops for an operator whose command arrives during the retry wait', () => {
    // The code's own comment calls sleeping through a stop a worse fault than
    // the one the retry covers, so the wait polls the inbox.
    const run = runSupervisor(scratchWorktree(), ['2'], {
      ...RETRY_FAST,
      REAL_CONTROLS: '1',
      RALPH_CONTROL_POLL_SECONDS: '1',
      FAKE_GATE_BROKEN_UNTIL: '9',
      FAKE_GATE_STOP_ON_BREAK: '1',
    });

    // The operator's stop, not the gate's streak: one ask, no "failed to start".
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('stopped by an operator — that is enough for tonight');
    expect(run.stdout).not.toContain('failed to start');
    expect(gateCalls(run.argv)).toHaveLength(1);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  }, 30_000);

  it('retries, records and finally stops on the gated path too', () => {
    // The incident's own path, and the one with the PIPESTATUS/tee machinery
    // around it — every other case here that exhausts the streak is ungated.
    const run = runSupervisor(scratchWorktree(), ['2'], {
      ...RETRY_FAST,
      RALPH_WAIT_FOR_WORK: '1',
      RALPH_GATE_RETRY_MAX: '2',
      FAKE_GATE_BROKEN_UNTIL: '9',
    });

    expect(run.status).toBe(1);
    expect(run.stdout).toContain('the intake gate failed to start; stopping.');
    expect(gateCalls(run.argv)).toHaveLength(2);
    const observed = run.argv.filter((l) => l.includes('runner-failure.ts observe --stage gate'));
    expect(observed).toHaveLength(2);
    expect(observed[0]).toContain('ETXTBSY');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  }, 30_000);

  it('refuses a retry knob that is not a positive whole number', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { RALPH_GATE_RETRY_MAX: '0' });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('RALPH_GATE_RETRY_MAX must be a positive integer');
    expect(gateCalls(run.argv)).toHaveLength(0);
  });
});

/**
 * The park sweep (#775) runs before the gate is asked, so a ticket it wakes is
 * one the gate can see. It is harness bookkeeping, not a session, and nothing
 * about how it ends may reach the loop.
 */
describe('the park sweep before the gate', () => {
  const sweeps = (argv: string[]): string[] => argv.filter((l) => l.includes('claims/park-probe.ts'));
  const claudeTurns = (argv: string[]): string[] => argv.filter((l) => l.startsWith('claude run-id='));

  it('sweeps once before each ask of the gate, ahead of it', () => {
    const run = runSupervisor(scratchWorktree(), ['1']);
    expect(run.status).toBe(0);
    expect(sweeps(run.argv)).toEqual(['ralph/claims/park-probe.ts sweep']);
    const sweep = run.argv.indexOf('ralph/claims/park-probe.ts sweep');
    const gate = run.argv.indexOf('ralph/frontier/frontier-gate.ts --once --claim');
    expect(sweep).toBeGreaterThanOrEqual(0);
    expect(gate).toBeGreaterThan(sweep);
    expect(claudeTurns(run.argv)).toHaveLength(1);
  });

  it('spawns no model session of its own', () => {
    // The gate finds nothing, so the only thing between start and stop is the
    // sweep and the ask: a sweep that started a session would show here.
    const run = runSupervisor(scratchWorktree(), ['3'], {
      FAKE_GATE_OUTPUT: 'frontier-gate: nothing to do — the frontier is empty',
      FAKE_GATE_STATUS: '1',
    });
    expect(run.status).toBe(0);
    expect(sweeps(run.argv)).toHaveLength(1);
    expect(run.argv.filter((l) => l.startsWith('claude '))).toHaveLength(0);
  });

  it.each([
    ['exits non-zero', { FAKE_PARK_SWEEP_STATUS: '3' }],
    ['crashes on a signal', { FAKE_PARK_SWEEP_CRASH: '1' }],
    ['is missing', { REAL_PARK_SWEEP: '1' }],
  ])('changes nothing when the sweep %s', (_how, env) => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['2'], env);
    expect(run.status).toBe(0);
    expect(sweeps(run.argv)).toHaveLength(2);
    expect(gateCalls(run.argv)).toEqual(['ralph/frontier/frontier-gate.ts --once --claim', 'ralph/frontier/frontier-gate.ts --once --claim']);
    expect(claudeTurns(run.argv)).toHaveLength(2);
    const log = readFileSync(join(work.root, '.ralph', 'logs', run.supervisorLogs[0]!), 'utf8');
    expect(log).toMatch(/the park sweep exited \d+; going on to the gate\./);
  });

  it('sweeps the merge hand-offs after it, only on a project that hands off, and whatever that sweep says', () => {
    const handOffs = (argv: string[]): number[] => argv.flatMap((l, at) => (l === 'ralph/claims/merge-handoff.ts sweep' ? [at] : []));
    expect(handOffs(runSupervisor(scratchWorktree(), ['1']).argv)).toEqual([]);

    const work = scratchWorktree();
    const path = join(work.root, '.ralph', 'config.json');
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), mergeHandoff: {} }));
    const run = runSupervisor(work, ['1'], { FAKE_HANDOFF_SWEEP_STATUS: '3' });
    expect(run.status).toBe(0);
    expect(handOffs(run.argv)).toHaveLength(1);
    expect(handOffs(run.argv)[0]).toBeGreaterThan(run.argv.indexOf('ralph/claims/park-probe.ts sweep'));
    expect(handOffs(run.argv)[0]).toBeLessThan(run.argv.indexOf('ralph/frontier/frontier-gate.ts --once --claim'));
    expect(claudeTurns(run.argv)).toHaveLength(1);
    expect(readFileSync(join(work.root, '.ralph', 'logs', run.supervisorLogs[0]!), 'utf8')).toMatch(/hand-off sweep exited 3; going on to the gate\./);
  });

  it('goes by the config of the checkout it fast-forwards to, which its prompt is rendered from, on the first start', () => {
    const handOffs = (argv: string[]): number => argv.filter((l) => l === 'ralph/claims/merge-handoff.ts sweep').length;
    const start = (before: object, base: object | null) => {
      const work = scratchWorktree();
      writeFileSync(join(work.root, '.ralph', 'config.json'), JSON.stringify({ ...FIXTURE_CONFIG, ...before }));
      const run = runSupervisor(work, ['1'], {
        FAKE_HEAD: 'old111', FAKE_MAIN: 'new222',
        ...(base === null ? {} : { FAKE_BASE_CONFIG: JSON.stringify({ ...FIXTURE_CONFIG, ...base }) }),
      });
      expect(run.status).toBe(0);
      expect(run.argv).toContain('git checkout --detach origin/main --quiet');
      return handOffs(run.argv);
    };
    expect(start({}, { mergeHandoff: {} })).toBe(1);
    expect(start({ mergeHandoff: {} }, {})).toBe(0);
    expect(start({ mergeHandoff: {} }, null)).toBe(1);
    expect(start({}, { displayName: 'Other' })).toBe(0);
  });

  it('asks the blocking gate to sweep before its polls too, and only that gate', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { RALPH_WAIT_FOR_WORK: '1' });
    expect(run.status).toBe(0);
    const asked = run.argv.indexOf('ralph/frontier/frontier-gate.ts 1 --claim');
    expect(asked).toBeGreaterThan(run.argv.indexOf('ralph/claims/park-probe.ts sweep'));
    expect(run.argv.slice(asked)).toContain('gate park-sweep-in-gate=1');

    const once = runSupervisor(scratchWorktree(), ['1']);
    expect(once.argv).not.toContain('gate park-sweep-in-gate=1');
  });
});

/**
 * A target that is not moving is waited on, not re-spawned into.
 *
 * Rafa, 2026-09-23: the gate named the same PR seven times running and seven
 * Opus sessions ended DONE on it, a minute apart, while Vercel was blocking
 * every deploy. Only the ninth ended — with NEEDS_TRIAGE, which killed the
 * loop for the night over an outage. The supervisor now tells "went round
 * again" from "made progress" by the PR itself, gives an external blocker a
 * sigil of its own, and backs off both on a growing interval with a budget.
 */

describe('backing off a target that is not moving', () => {
  const turns = (run: Run): string[] => run.argv.filter((l) => l.startsWith('claude run-id='));
  const records = (run: Run): string[] => run.argv.filter((line) => line.includes('loop-state.ts record'));
  // The PR to watch is the gate's `watch_pr` field (#325), as the coder's gate writes it.
  const SHEPHERD = workAnswer('Ralph PR #7 to shepherd', { watchPr: 7, held: true });
  const PR_VIEW = JSON.stringify({
    state: 'OPEN',
    mergedAt: null,
    labels: [{ name: 'dequeued' }],
    headRefOid: 'HEADSHA',
    statusCheckRollup: [{ __typename: 'StatusContext', context: 'Vercel', state: 'SUCCESS', targetUrl: null }],
  });
  // Seconds, not minutes: base 1s, ceiling 1s, poll 1s.
  const FAST = {
    RALPH_BACKOFF_BASE_SECONDS: '1',
    RALPH_BACKOFF_MAX_SECONDS: '1',
    RALPH_BACKOFF_POLL_SECONDS: '1',
  };

  it('waits instead of re-spawning when an iteration left its shepherd PR exactly as it found it', () => {
    const run = runSupervisor(scratchWorktree(), ['5'], {
      ...FAST,
      RALPH_BACKOFF_BUDGET_SECONDS: '2',
      FAKE_GATE_OUTPUT: SHEPHERD,
      FAKE_PR_VIEW: PR_VIEW,
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });

    expect(run.status).toBe(0);
    // Iteration, 1s wait, iteration, 1s wait, iteration, budget spent — not
    // five back-to-back turns up to the cap.
    expect(turns(run)).toHaveLength(3);
    expect(run.stdout).toContain('PR #7 is exactly as the iteration found it');
    expect(run.stdout).toContain('no model turn while it does');
    expect(run.stdout).not.toContain('iteration cap (5) reached');
    expect(run.stdout).toContain('escalating to a human');
    const written = records(run).join('\n');
    expect(written).toContain('--event backoff-wait --stage gate');
    expect(written).toContain('--event backoff-exhausted --stop blocked');
  }, 30_000);

  // loggd, 2026-12-13: a green PR that waits on somebody else's issue, with
  // other tickets ready. The gate offers the PR until it is parked.
  describe('a shepherd PR that waits on something no iteration can change', () => {
    const WAITING = {
      ...FAST,
      RALPH_BACKOFF_BUDGET_SECONDS: '2',
      FAKE_PR_VIEW: PR_VIEW,
      FAKE_SIGIL: '<ralph>RETRY_LATER</ralph>',
      FAKE_SESSION_BLOCKER: JSON.stringify({ key: 'ref:acme/app#4737', summary: 'the deploy host is down', clearedBy: '#4737' }),
    };
    const parks = (run: Run): string[] => run.argv.filter((line) => line.includes('claims/park-blocked-pr.ts'));

    it('re-checks the same PR until the budget stops the loop, while it is not parked', () => {
      const run = runSupervisor(scratchWorktree(), ['5'], { ...WAITING, FAKE_GATE_OUTPUT: SHEPHERD });
      expect(turns(run)).toHaveLength(3);
      expect(parks(run)).toHaveLength(3);
      expect(records(run).join('\n')).toContain('--event backoff-exhausted --stop blocked');
    }, 30_000);

    it('asks the gate again at once when the PR was parked, with no wait and no backoff left', () => {
      const work = scratchWorktree();
      const run = runSupervisor(work, ['2'], { ...WAITING, FAKE_GATE_SEQUENCE: `${SHEPHERD}|${workAnswer('frontier ticket #8', { ticket: 8 })}`, FAKE_PARK_BLOCKED: '1' });
      expect(turns(run)).toHaveLength(2);
      expect(records(run).join('\n')).not.toContain('backoff-');
      expect(run.stdout).toContain('iteration cap (2) reached');
      expect(existsSync(join(work.root, '.ralph', 'logs', 'backoff.json'))).toBe(false);
    }, 30_000);

    it('never asks when no backoff is armed', () => {
      const run = runSupervisor(scratchWorktree(), ['2'], { ...FAST, FAKE_PARK_BLOCKED: '1' });
      expect(turns(run)).toHaveLength(2);
      expect(parks(run)).toEqual([]);
    });
  });

  it('runs straight on while the shepherd PR keeps moving', () => {
    const run = runSupervisor(scratchWorktree(), ['3'], {
      ...FAST,
      RALPH_BACKOFF_BUDGET_SECONDS: '1',
      FAKE_GATE_OUTPUT: SHEPHERD,
      FAKE_PR_VIEW: PR_VIEW,
      FAKE_PR_VIEW_MOVES: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });

    expect(run.status).toBe(0);
    expect(turns(run)).toHaveLength(3);
    expect(run.stdout).toContain('iteration cap (3) reached');
    expect(run.stdout).not.toContain('backoff:');
 }, 30_000);

  it('never backs off frontier work on a DONE — a claimed ticket changes the frontier itself', () => {
    const run = runSupervisor(scratchWorktree(), ['3'], { ...FAST, RALPH_BACKOFF_BUDGET_SECONDS: '1' });
    expect(run.status).toBe(0);
    expect(turns(run)).toHaveLength(3);
    expect(run.stdout).not.toContain('backoff:');
  });

  it.each([
    ['ungated', {}],
    ['gated', { RALPH_WAIT_FOR_WORK: '1' }],
  ] as [string, Record<string, string>][])('backs off on RETRY_LATER instead of halting (%s)', (_mode, env) => {
    const run = runSupervisor(scratchWorktree(), ['4'], {
      ...FAST,
      ...env,
      RALPH_BACKOFF_BUDGET_SECONDS: '1',
      FAKE_SIGIL: '<ralph>RETRY_LATER</ralph>',
    });
    expect(run.status).toBe(0);
    // Strike, one 1s wait, a re-check iteration, then the budget is spent.
    expect(turns(run)).toHaveLength(2);
    expect(run.stdout).toContain('blocked on something external');
    expect(run.stdout).not.toContain('halting for repair');
    expect(run.stdout).not.toContain('without a sigil');
    expect(run.stdout).toContain('escalating to a human');
    expect(records(run).join('\n')).toContain('--event backoff-exhausted --stop blocked');
  }, 30_000);

  describe('a spent shared episode (#431)', () => {
    const TODAY = '--event backoff-exhausted --stop blocked --why backed off for 1s on a target no iteration could move; needs human triage';
    const exhaust = (record: string): Run =>
      runSupervisor(scratchWorktree(), ['4'], {
        ...FAST,
        RALPH_BACKOFF_BUDGET_SECONDS: '1',
        FAKE_SIGIL: '<ralph>RETRY_LATER</ralph>',
        FAKE_BACKOFF_EXHAUSTED: record,
      });

    it('records the escalation the loop claimed, naming every waiting loop', () => {
      const why = 'shared blocker ci:buildkite/loggd:unit did not clear in 1s; waiting loops: rafa, ralph; needs human triage';
      const run = exhaust(JSON.stringify({ event: 'backoff-exhausted', why }));
      expect(run.status).toBe(0);
      const written = records(run).join('\n');
      expect(written).toContain(`--event backoff-exhausted --stop blocked --why ${why}`);
      expect(written).not.toContain(TODAY);
    }, 30_000);

    it('records a -shared exhaustion for every other loop on the episode', () => {
      const why = 'shared blocker ci:buildkite/loggd:unit did not clear in 1s; already escalated on this host';
      const run = exhaust(JSON.stringify({ event: 'backoff-exhausted-shared', why }));
      expect(run.status).toBe(0);
      const written = records(run).join('\n');
      expect(written).toContain(`--event backoff-exhausted-shared --stop blocked --why ${why}`);
      expect(written).not.toContain('--event backoff-exhausted --stop');
    }, 30_000);

    it.each([
      ['unparseable', 'not json'],
      ['an unknown event', JSON.stringify({ event: 'stop', why: 'something else' })],
      ['an empty why', JSON.stringify({ event: 'backoff-exhausted-shared', why: '' })],
    ])('falls back to today\'s record on %s', (_case, record) => {
      const run = exhaust(record);
      expect(run.status).toBe(0);
      expect(records(run).join('\n')).toContain(TODAY);
    }, 30_000);

    it('drops a record a previous run left behind', () => {
      const work = scratchWorktree();
      const stale = join(work.root, '.ralph', 'logs', 'backoff-exhausted.json');
      writeFileSync(stale, JSON.stringify({ event: 'backoff-exhausted-shared', why: 'from another night' }));
      const run = runSupervisor(work, ['1'], FAST);
      expect(run.status).toBe(0);
      expect(existsSync(stale)).toBe(false);
    });
  });

  describe('a role whose backoff budget is spent (#940)', () => {
    const work = (name: string, role: string) => {
      const made = scratchWorktree();
      writeFileSync(
        join(made.root, '.ralph', 'config.json'),
        JSON.stringify({
          ...FIXTURE_CONFIG,
          loops: ['nova', { name, role }],
          ...(role === 'pr-medic' ? { prMedic: { branches: ['felipearosr/*'] } } : {}),
        }),
      );
      return made;
    };
    const spend = (made: ReturnType<typeof scratchWorktree>, name: string, iterations: string, env: Record<string, string>): Run =>
      runSupervisor(made, [iterations], {
        ...FAST,
        RALPH_LOOP_NAME: name,
        RALPH_BACKOFF_BUDGET_SECONDS: '1',
        FAKE_GATE_OUTPUT: workAnswer('operator PR #7 on felipearosr/x — red', { watchPr: 7, held: true }),
        FAKE_PR_VIEW: PR_VIEW,
        FAKE_SIGIL: '<ralph>RETRY_LATER</ralph>',
        ...env,
      });
    const downs = (run: Run): string[] => run.argv.filter((line) => line.includes('pr-medic/put-down.ts'));
    const medicGates = (run: Run): string[] => run.argv.filter((line) => line.includes('pr-medic/gate.ts'));
    const backoffLeft = (made: ReturnType<typeof scratchWorktree>) => existsSync(join(made.root, '.ralph', 'logs', 'backoff.json'));

    it('puts a medic\'s pull request down and asks the gate again in the same turn', () => {
      const made = work('medi', 'pr-medic');
      // Two iterations spend the budget; the third is the one the put-down buys.
      const run = spend(made, 'medi', '3', { FAKE_PUT_DOWN: '0' });
      expect(run.status).toBe(0);
      expect(turns(run)).toHaveLength(3);
      expect(downs(run)).toHaveLength(1);
      expect(run.stdout).toContain('iteration cap (3) reached');
      const written = records(run);
      expect(written.join('\n')).not.toContain('backoff-exhausted');
      const event = written.filter((line) => line.includes('--event backoff-put-down'));
      expect(event).toHaveLength(1);
      expect(event[0]).not.toContain('--stop');
      // The third iteration's own strike started a new streak, not the spent one.
      expect(JSON.parse(readFileSync(join(made.root, '.ralph', 'logs', 'backoff.json'), 'utf8'))).toMatchObject({ strikes: 1, waitedSeconds: 0 });
    }, 60_000);

    it.each([['throttled', '75'], ['hung', '124'], ['killed', '137']])('goes on once when GitHub does not answer (%s), and halts on the second in a row', (_why, status) => {
      const made = work('medi', 'pr-medic');
      const run = spend(made, 'medi', '6', { FAKE_PUT_DOWN: status });
      expect(run.status).toBe(0);
      expect(turns(run)).toHaveLength(3);
      expect(downs(run)).toHaveLength(2);
      expect(records(run).join('\n')).toContain('--event backoff-exhausted --stop blocked');
      expect(backoffLeft(made)).toBe(true);
    }, 60_000);

    it('counts only failures in a row: a put-down between two of them starts again', () => {
      const run = spend(work('medi', 'pr-medic'), 'medi', '6', { FAKE_PUT_DOWN: '75 0 75' });
      expect(turns(run)).toHaveLength(6);
      expect(downs(run)).toHaveLength(3);
      expect(run.stdout).toContain('iteration cap (6) reached');
      expect(records(run).join('\n')).not.toContain('backoff-exhausted');
    }, 60_000);

    it('does not spend the second try on a gate hand-back that started no iteration', () => {
      const made = work('medi', 'pr-medic');
      const run = spend(made, 'medi', '3', {
        RALPH_WAIT_FOR_WORK: '1',
        FAKE_PUT_DOWN: '75 0',
        // The ask right after the failed put-down wakes for an operator command.
        FAKE_GATE_NTH: '3',
        FAKE_GATE_NTH_OUTPUT: gateAnswer('pr-medic-gate: an operator command is waiting', { outcome: 'control' }),
      });
      expect(run.status).toBe(0);
      expect(medicGates(run)).toHaveLength(4);
      expect(downs(run)).toHaveLength(1);
      expect(turns(run)).toHaveLength(3);
    }, 60_000);

    it.each([
      ['a medic that cannot put it down', 'medi', 'pr-medic', 1],
      ['a coder', 'lior', 'coder', 0],
      ['a ci-doctor', 'doco', 'ci-doctor', 0],
    ])('halts %s at once, with the records it always wrote', (_case, name, role, asked) => {
      const run = spend(work(name, role), name, '4', { FAKE_PUT_DOWN: role === 'pr-medic' ? '1' : '0' });
      expect(run.status).toBe(0);
      expect(turns(run)).toHaveLength(2);
      expect(downs(run)).toHaveLength(asked);
      expect(records(run).join('\n')).toContain('--event backoff-exhausted --stop blocked --why backed off for 1s on a target no iteration could move; needs human triage');

      const why = 'shared blocker ci:buildkite/loggd:unit did not clear in 1s; already escalated on this host';
      const shared = spend(work(name, role), name, '4', {
        FAKE_PUT_DOWN: role === 'pr-medic' ? '1' : '0',
        FAKE_BACKOFF_EXHAUSTED: JSON.stringify({ event: 'backoff-exhausted-shared', why }),
      });
      expect(records(shared).join('\n')).toContain(`--event backoff-exhausted-shared --stop blocked --why ${why}`);
    }, 60_000);

    describe('and its ticket (#1413)', () => {
      const asks = (run: Run): string[] => run.argv.filter((line) => line.includes('block-spent-ticket.ts'));
      const log = (made: ReturnType<typeof scratchWorktree>) => {
        const dir = join(made.root, '.ralph', 'logs');
        return readdirSync(dir).filter((name) => name.startsWith('supervisor-')).map((name) => readFileSync(join(dir, name), 'utf8')).join('\n');
      };
      const STOP = '--event backoff-exhausted --stop blocked';

      it('asks for a coder\'s ticket to be blocked once, after the record whose alert needs the live claim', () => {
        const run = spend(work('lior', 'coder'), 'lior', '4', { FAKE_BLOCK_SPENT_STATUS: '0' });
        expect(run.status).toBe(0);
        expect(turns(run)).toHaveLength(2);
        expect(asks(run)).toHaveLength(1);
        expect(asks(run)[0]).toContain('--event backoff-exhausted');
        const at = (text: string) => run.argv.findIndex((line) => line.includes(text));
        expect(at(STOP)).toBeGreaterThan(-1);
        expect(at('block-spent-ticket.ts')).toBeGreaterThan(at(STOP));
      }, 60_000);

      it('names the shared event, which left no alert on the ticket', () => {
        const why = 'shared blocker ref:example-org/acme#9 did not clear in 1s; already escalated on this host';
        const run = spend(work('lior', 'coder'), 'lior', '4', {
          FAKE_BACKOFF_EXHAUSTED: JSON.stringify({ event: 'backoff-exhausted-shared', why }),
        });
        expect(asks(run)).toHaveLength(1);
        expect(asks(run)[0]).toContain('--event backoff-exhausted-shared');
      }, 60_000);

      it.each([['medi', 'pr-medic'], ['doco', 'ci-doctor']])('leaves the ticket of %s, a %s, alone', (name, role) => {
        const run = spend(work(name, role), name, '4', { FAKE_PUT_DOWN: '1' });
        expect(records(run).join('\n')).toContain(STOP);
        expect(asks(run)).toHaveLength(0);
      }, 60_000);

      it.each([
        ['never answers', { FAKE_BLOCK_SPENT_HANG: '1', RALPH_SPENT_TICKET_TIMEOUT: '1' }, 'did not finish in 1s'],
        ['cannot run', { FAKE_BLOCK_SPENT_STATUS: '127' }, 'failed (status 127)'],
        ['left the label', { FAKE_BLOCK_SPENT_STATUS: '1' }, 'block-spent-ticket: status 1'],
      ])('stops as before, with the reason in the log, when the script %s', (_case, env, said) => {
        const made = work('lior', 'coder');
        const run = spend(made, 'lior', '4', env);
        expect(run.status).toBe(0);
        expect(turns(run)).toHaveLength(2);
        expect(records(run).filter((line) => line.includes(STOP))).toHaveLength(1);
        expect(run.stdout).toContain(said);
        expect(log(made)).toContain(said);
      }, 60_000);
    });
  });

  it('starts every run with a clean slate — a restart is an operator saying try now', () => {
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'logs', 'backoff.json'),
      JSON.stringify({ version: 1, reason: 'external', pr: null, fingerprint: null, strikes: 9, waitedSeconds: 99999, since: '2026-09-23T03:00:00Z' }),
    );
    const run = runSupervisor(work, ['1'], FAST);
    expect(run.status).toBe(0);
    expect(turns(run)).toHaveLength(1);
    expect(run.stdout).not.toContain('escalating');
  });

  it('clears a blocker a killed run left behind before the first iteration', () => {
    const work = scratchWorktree();
    const stale = join(work.root, '.ralph', 'logs', 'retry-blocker.json');
    writeFileSync(stale, JSON.stringify({ key: 'pr-red:7', summary: 'a blocker from another night' }));
    const run = runSupervisor(work, ['1'], FAST);
    expect(run.status).toBe(0);
    expect(existsSync(stale)).toBe(false);
    expect(run.stdout).not.toContain('a blocker from another night');
  });

  it('hands the iteration\'s blocker to the backoff, then drops it', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      ...FAST,
      FAKE_SIGIL: '<ralph>RETRY_LATER</ralph>',
      FAKE_SESSION_BLOCKER: JSON.stringify({ key: 'migration:0042', summary: 'prod is ahead of main on migration 0042' }),
    });
    expect(run.status).toBe(0);
    expect(
      run.argv.some((l) => l.includes('backoff.ts settle') && l.includes('--blocker-file .ralph/logs/retry-blocker.json')),
    ).toBe(true);
    expect(run.stdout).toContain('waiting on: prod is ahead of main on migration 0042');
    const state = JSON.parse(readFileSync(join(work.root, '.ralph', 'logs', 'backoff.json'), 'utf8'));
    expect(state.blocker).toMatchObject({ summary: 'prod is ahead of main on migration 0042' });
    expect(existsSync(join(work.root, '.ralph', 'logs', 'retry-blocker.json'))).toBe(false);
  });

  it('clears a park hand-off a killed run left behind before the first iteration (#776)', () => {
    const work = scratchWorktree();
    const stale = join(work.root, '.ralph', 'logs', 'block-park.json');
    writeFileSync(stale, JSON.stringify({ ticket: 7, condition: { kind: 'reference', ref: '#6' }, summary: 'from another night' }));
    const run = runSupervisor(work, ['1'], FAST);
    expect(run.status).toBe(0);
    expect(parkAtStart(run)).toEqual(['absent']);
    expect(existsSync(stale)).toBe(false);
  });

  it('drops an iteration\'s unread park hand-off before the next iteration (#776)', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['2'], {
      ...FAST,
      FAKE_SESSION_BLOCK_PARK: JSON.stringify({ ticket: 7, condition: { kind: 'reference', ref: '#6' }, summary: 'never read' }),
    });
    expect(run.status).toBe(0);
    expect(parkAtStart(run)).toEqual(['absent', 'absent']);
    expect(existsSync(join(work.root, '.ralph', 'logs', 'block-park.json'))).toBe(false);
  });

  it('does not wait the backoff again for a re-gate after a secret re-read hand-back (#759)', () => {
    // Iteration 1 leaves a backoff; the next ask waits it once, the gate hands
    // back for a re-read, and the re-gate goes straight to the gate again.
    // Waiting it on every hand-back would add a backoff per poll and spend the
    // budget until the loop stopped blocked.
    const run = runSupervisor(scratchWorktree(), ['2'], {
      ...FAST,
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>RETRY_LATER</ralph>',
      FAKE_GATE_NTH: '2',
      FAKE_GATE_NTH_OUTPUT: gateAnswer('frontier-gate: secret re-read due — handing back to the supervisor — poll again in 0s', {
        outcome: 'secret-reread',
        wait: 0,
        poll: 1,
      }),
    });
    expect(run.status).toBe(0);
    expect(turns(run)).toHaveLength(2);
    expect(run.argv.filter((l) => l.includes('ralph/loop/backoff.ts wait'))).toHaveLength(1);
    expect(run.argv.filter((l) => l.includes('ralph/frontier/frontier-gate.ts'))).toHaveLength(3);
  }, 30_000);

  it('refuses backoff knobs that are not whole seconds', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { RALPH_BACKOFF_BUDGET_SECONDS: 'overnight' });
    expect(run.status).toBe(1);
    expect(turns(run)).toHaveLength(0);
  });
});
