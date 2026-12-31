// @vitest-environment node
/**
 * Usage limits: a turn the limit rejected, and the plan usage stop.
 *
 * Drives `ralph.sh` against the scratch worktree in test-support/test-ralph-fixture.ts;
 * its header says what these suites guard and how.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXTURE_CONFIG, scratchWorktree, type Run, runSupervisor, gateCalls, parkAtStart, workAnswer } from './test-support/test-ralph-fixture';
import { subprocessSuite } from './test-support/test-timeouts';

subprocessSuite('runs ralph.sh through bash against fixture repos');

/**
 * A turn the account's usage limit rejected ends at once with no sigil. It is
 * not a broken loop: the supervisor waits, with no model, until the reset the
 * events name, keeps the claim, and goes again (#407). The wait does not spend
 * the cap, so `['1']` still runs the resumed iteration.
 */
describe('a turn the usage limit rejected', () => {
  const records = (run: Run): string[] => run.argv.filter((line) => line.includes('loop-state.ts record'));
  const turns = (run: Run): string[] => run.argv.filter((line) => line.startsWith('claude run-id='));
  const events = (run: Run): string[] =>
    records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1] ?? '');
  // The reader's clock is pinned, so the wait is exactly `resetIn`'s seconds
  // however long the supervisor took to get there: on a loaded host a reset a
  // few real seconds out could pass before the first turn ends, and the wait
  // the test is about would never happen.
  const NOW_MS = Date.now();
  const FAST = {
    RALPH_USAGE_RESET_MARGIN_SECONDS: '0',
    RALPH_USAGE_MIN_WAIT_SECONDS: '1',
    RALPH_USAGE_NOW_MS: String(NOW_MS),
    RALPH_CONTROL_POLL_SECONDS: '1',
  };
  const LIMIT_TEXT = "You've hit your session limit · resets 10:30pm (America/Santiago)";

  /** One stream file in the scratch root, written from JSON lines. */
  const streamFile = (work: ReturnType<typeof scratchWorktree>, name: string, lines: object[]): string => {
    const path = join(work.root, name);
    writeFileSync(path, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
    return path;
  };
  const rateLimit = (info: Record<string, unknown>) => ({ type: 'rate_limit_event', rate_limit_info: info });
  const result = (text: string, isError: boolean) => ({
    type: 'result',
    subtype: 'success',
    is_error: isError,
    result: text,
    usage: { input_tokens: 0, output_tokens: 0 },
  });
  /** The rejected turn's own shape, as `claude -p` printed it on 2026-10-21. */
  const rejected = (work: ReturnType<typeof scratchWorktree>, name: string, info: Record<string, unknown>, text = LIMIT_TEXT) =>
    streamFile(work, name, [
      rateLimit({ status: 'rejected', rateLimitType: 'five_hour', overageStatus: 'rejected', isUsingOverage: false, ...info }),
      { type: 'assistant', message: { content: [{ type: 'text', text }] } },
      result(text, true),
    ]);
  const resetIn = (seconds: number): number => NOW_MS / 1000 + seconds;

  /** Waited, reset and ran again — never stopped as failed. */
  const expectWaitedAndResumed = (run: Run) => {
    const seen = events(run);
    const waitAt = seen.indexOf('usage-wait');
    const resetAt = seen.indexOf('usage-reset');
    const starts = seen.flatMap((event, at) => (event === 'iteration-start' ? [at] : []));
    expect(waitAt).toBeGreaterThan(starts[0]!);
    expect(resetAt).toBeGreaterThan(waitAt);
    expect(starts).toHaveLength(2);
    expect(starts[1]).toBeGreaterThan(resetAt);
    expect(seen).not.toContain('no-sigil');
    expect(records(run).join('\n')).not.toContain('--stop failed');
  };

  for (const status of ['0', '1']) {
    it(`waits out a rejected main turn (exit ${status}) until its reset, then runs the next iteration`, () => {
      const work = scratchWorktree();
      const resetsAt = resetIn(4);
      const stream = rejected(work, 'rejected.jsonl', { resetsAt });
      const started = Date.now();
      const run = runSupervisor(work, ['1'], {
        ...FAST,
        FAKE_STREAM_SEQUENCE: stream,
        FAKE_STREAM_SEQUENCE_STATUS: status,
      });

      expect(run.status).toBe(0);
      expectWaitedAndResumed(run);
      expect(events(run)).not.toContain('sigil-recovery');
      expect(turns(run)).toHaveLength(2);
      // The wait really slept: with the reader's clock pinned, the top of the
      // loop had exactly four seconds left, and slept them.
      expect(run.stdout).toContain('waiting for the usage limit to reset');
      expect(run.stdout).toContain('(4s left)');
      expect(Date.now() - started).toBeGreaterThanOrEqual(4000);
      expect(existsSync(join(work.root, '.ralph/logs/usage-wait.json'))).toBe(false);
    }, 30_000);
  }

  it('drops the rejected turn\'s park hand-off before the turn after the wait (#776)', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      ...FAST,
      FAKE_STREAM_SEQUENCE: rejected(work, 'rejected.jsonl', { resetsAt: resetIn(1) }),
      FAKE_SESSION_BLOCK_PARK: JSON.stringify({ ticket: 7, condition: { kind: 'reference', ref: '#6' }, summary: 'from the rejected turn' }),
    });
    expect(run.status).toBe(0);
    expectWaitedAndResumed(run);
    expect(parkAtStart(run)).toEqual(['absent', 'absent']);
  }, 30_000);

  /**
   * Two registered accounts and a project rule naming both (`runners/claude-account.ts`).
   * The registry is the scratch one, so a host's real accounts never answer.
   */
  const withAccounts = (work: ReturnType<typeof scratchWorktree>, onLimit: string) => {
    const dirs = { first: join(work.root, '..', 'acct-first'), second: join(work.root, '..', 'acct-second') };
    mkdirSync(dirs.first, { recursive: true });
    mkdirSync(dirs.second, { recursive: true });
    const registry = join(work.root, '..', 'claude-accounts.json');
    writeFileSync(registry, JSON.stringify({ accounts: { first: { configDir: dirs.first }, second: { configDir: dirs.second } } }));
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({ ...FIXTURE_CONFIG, claudeAccounts: { use: ['first', 'second'], onLimit } }, null, 2),
    );
    return { dirs, env: { RALPH_CLAUDE_ACCOUNTS_FILE: registry } };
  };
  const configDirs = (run: Run): string[] =>
    run.argv.filter((line) => line.startsWith('claude config-dir=')).map((line) => line.slice('claude config-dir='.length));

  it('moves to the next account at once when onLimit is next, and marks the spent one', () => {
    const work = scratchWorktree();
    const { dirs, env } = withAccounts(work, 'next');
    // An hour out: a loop that waited for it instead would time the test out.
    const stream = rejected(work, 'rejected.jsonl', { resetsAt: resetIn(3600) });
    const run = runSupervisor(work, ['1'], { ...FAST, ...env, FAKE_STREAM_SEQUENCE: stream });

    expect(run.status).toBe(0);
    expect(configDirs(run)).toEqual([dirs.first, dirs.second]);
    expect(events(run).filter((event) => event === 'account-switch')).toHaveLength(2);
    expect(events(run)).not.toContain('usage-reset');
    expect(records(run).join('\n')).not.toContain('--stop failed');
    const mark = JSON.parse(readFileSync(join(dirs.first, '.ralph-limit.json'), 'utf8')) as { until: string; window: string };
    expect(Date.parse(mark.until)).toBeGreaterThanOrEqual(resetIn(3600) * 1000);
    expect(mark.window).toBe('five_hour');
    expect(existsSync(join(work.root, '.ralph/logs/usage-wait.json'))).toBe(false);
  }, 30_000);

  it('starts on the next account when another loop already marked the first one spent', () => {
    const work = scratchWorktree();
    const { dirs, env } = withAccounts(work, 'next');
    writeFileSync(join(dirs.first, '.ralph-limit.json'), JSON.stringify({ until: new Date(NOW_MS + 3_600_000).toISOString() }));
    const run = runSupervisor(work, ['1'], { ...FAST, ...env, FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(0);
    expect(configDirs(run)).toEqual([dirs.second]);
  }, 30_000);

  it('stops the loop as blocked, claim kept, when onLimit is stop', () => {
    const work = scratchWorktree();
    const { dirs, env } = withAccounts(work, 'stop');
    const stream = rejected(work, 'rejected.jsonl', { resetsAt: resetIn(3600) });
    const run = runSupervisor(work, ['1'], { ...FAST, ...env, FAKE_STREAM_SEQUENCE: stream });

    expect(run.status).toBe(0);
    expect(configDirs(run)).toEqual([dirs.first]);
    expect(records(run).join('\n')).toContain('--event usage-limit-stop --stop blocked');
    expect(run.stdout).toContain('onLimit is stop');
  }, 30_000);

  it('waits for the same account when onLimit is wait', () => {
    const work = scratchWorktree();
    const { dirs, env } = withAccounts(work, 'wait');
    // On the real clock: the account's mark outlives the loop's own wait, and
    // under the pinned one it would never reset. A reset that passes before
    // the turn ends still waits the minimum, so the wait is always there.
    const stream = rejected(work, 'rejected.jsonl', { resetsAt: Math.floor(Date.now() / 1000) + 2 });
    const run = runSupervisor(work, ['1'], { ...FAST, RALPH_USAGE_NOW_MS: '', ...env, FAKE_STREAM_SEQUENCE: stream });

    expect(run.status).toBe(0);
    expect(configDirs(run)).toEqual([dirs.first, dirs.first]);
    expect(events(run)).toContain('usage-wait');
  }, 30_000);

  it('leaves CLAUDE_CONFIG_DIR as the loop was started when the project names no accounts', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], { ...FAST, CLAUDE_CONFIG_DIR: '/inherited/claude', FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(0);
    expect(configDirs(run)).toEqual(['/inherited/claude']);
    expect(events(run)).not.toContain('account-switch');
  }, 30_000);

  it('waits when the sigil recovery is the turn the limit rejected', () => {
    const work = scratchWorktree();
    const clean = streamFile(work, 'clean.jsonl', [result('Waiting on the executor.', false)]);
    const stream = rejected(work, 'rejected.jsonl', { resetsAt: resetIn(2) });
    const run = runSupervisor(work, ['1'], { ...FAST, FAKE_STREAM_SEQUENCE: `${clean}|${stream}` });

    expect(run.status).toBe(0);
    expect(events(run).filter((event) => event === 'sigil-recovery')).toHaveLength(1);
    expect(events(run).indexOf('usage-wait')).toBeGreaterThan(events(run).indexOf('sigil-recovery'));
    expectWaitedAndResumed(run);
    expect(turns(run)).toHaveLength(3);
    expect(existsSync(join(work.root, '.ralph/logs/usage-wait.json'))).toBe(false);
  }, 30_000);

  it('waits when the rejected turn\'s ending could not be read either (#1264)', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      ...FAST,
      FAKE_STREAM_SEQUENCE: rejected(work, 'rejected.jsonl', { resetsAt: resetIn(1) }),
      // One ask a turn, so only the rejected turn's answer is spoiled.
      FAKE_ENDING: 'fail',
      FAKE_ENDING_TIMES: '1',
      RALPH_ENDING_RETRY_SECONDS: '0',
    });
    expect(run.status, run.stdout).toBe(0);
    expectWaitedAndResumed(run);
  });

  it('waits the default when the rejection names no reset', () => {
    const work = scratchWorktree();
    const stream = rejected(work, 'rejected.jsonl', {}, "You've hit your session limit");
    const run = runSupervisor(work, ['1'], {
      ...FAST,
      RALPH_USAGE_WAIT_DEFAULT_SECONDS: '1',
      FAKE_STREAM_SEQUENCE: stream,
    });

    expect(run.status).toBe(0);
    expect(records(run).join('\n')).toContain('(five_hour, default)');
    expectWaitedAndResumed(run);
    expect(turns(run)).toHaveLength(2);
    expect(existsSync(join(work.root, '.ralph/logs/usage-wait.json'))).toBe(false);
  }, 30_000);

  it('stops at once for an operator stop sent during the wait', () => {
    const work = scratchWorktree();
    const stream = rejected(work, 'rejected.jsonl', { resetsAt: resetIn(3600) });
    const started = Date.now();
    const run = runSupervisor(work, ['1'], {
      ...FAST,
      REAL_CONTROLS: '1',
      FAKE_USAGE_WAIT_COMMAND: 'stop',
      FAKE_STREAM_SEQUENCE: stream,
    });

    expect(run.status).toBe(0);
    expect(Date.now() - started).toBeLessThan(25_000);
    expect(records(run).join('\n')).toContain('--event control-stop --stop completed');
    expect(records(run).join('\n')).not.toContain('--stop failed');
    expect(events(run)).not.toContain('usage-reset');
    expect(turns(run)).toHaveLength(1);
  }, 30_000);

  it('holds for a pause sent during the wait, and goes back to the wait on resume', () => {
    // FAKE_GATE_ANSWER answers the first hold with a resume, as an operator on
    // the dashboard would; the wait then resumes from the state it kept.
    const work = scratchWorktree();
    const stream = rejected(work, 'rejected.jsonl', { resetsAt: resetIn(4) });
    const run = runSupervisor(work, ['1'], {
      ...FAST,
      REAL_CONTROLS: '1',
      FAKE_USAGE_WAIT_COMMAND: 'pause',
      FAKE_GATE_ANSWER: 'resume',
      FAKE_STREAM_SEQUENCE: stream,
    });

    expect(run.status).toBe(0);
    const seen = events(run);
    const holdAt = seen.indexOf('control-hold');
    expect(holdAt).toBeGreaterThan(seen.indexOf('usage-wait'));
    expect(seen.indexOf('usage-reset')).toBeGreaterThan(holdAt);
    expectWaitedAndResumed(run);
    expect(turns(run)).toHaveLength(2);
    expect(existsSync(join(work.root, '.ralph/logs/usage-wait.json'))).toBe(false);
  }, 30_000);

  it('holds when the project falls asleep during the wait, and goes back to the wait once woken', () => {
    const work = scratchWorktree();
    const stream = rejected(work, 'rejected.jsonl', { resetsAt: resetIn(4) });
    const run = runSupervisor(work, ['1'], {
      ...FAST,
      REAL_CONTROLS: '1',
      FAKE_USAGE_WAIT_SLEEP: '1',
      FAKE_WAKE_ON_HOLD: '1',
      FAKE_STREAM_SEQUENCE: stream,
    });

    expect(run.status, run.stdout).toBe(0);
    const seen = events(run);
    const holdAt = seen.indexOf('control-hold');
    expect(holdAt).toBeGreaterThan(seen.indexOf('usage-wait'));
    expect(seen.indexOf('usage-reset')).toBeGreaterThan(holdAt);
    expect(run.stdout).toContain('asleep with its project');
    expect(turns(run)).toHaveLength(2);
  }, 30_000);

  it('still stops as failed on an API error that no usage limit explains', () => {
    // A provider 500 with no rate_limit_event is the death the stop exists
    // for: nothing names a reset, so there is nothing to wait for.
    const work = scratchWorktree();
    const stream = streamFile(work, 'api-error.jsonl', [result('API Error: 500 {"type":"error"}', true)]);
    const run = runSupervisor(work, ['1'], { ...FAST, FAKE_STREAM_FILE: stream, FAKE_CLAUDE_STATUS: '1' });

    expect(run.status).toBe(1);
    expect(records(run).join('\n')).toContain('--event no-sigil --stop failed');
    expect(events(run)).not.toContain('usage-wait');
    expect(existsSync(join(work.root, '.ralph/logs/usage-wait.json'))).toBe(false);
  }, 30_000);

  const LOGIN_TEXT = 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run claude auth login to sign in again';

  it('names an expired login when it stops on the missing sigil (#629)', () => {
    const work = scratchWorktree();
    const stream = streamFile(work, 'login.jsonl', [result(LOGIN_TEXT, true)]);
    const run = runSupervisor(work, ['1'], { ...FAST, FAKE_STREAM_FILE: stream, FAKE_CLAUDE_STATUS: '1' });

    expect(run.status).toBe(1);
    expect(run.stdout).toContain(`ended without a sigil (authentication: ${LOGIN_TEXT}) — stopping for safety`);
    const stop = records(run).find((line) => line.includes('--event no-sigil --stop failed'));
    expect(stop).toContain(`(authentication: ${LOGIN_TEXT}); see `);
  }, 30_000);

  it('keeps the first turn\'s error when the recovery ends with neither a sigil nor an error', () => {
    const work = scratchWorktree();
    const login = streamFile(work, 'login.jsonl', [result(LOGIN_TEXT, true)]);
    const silent = streamFile(work, 'silent.jsonl', [result('Still nothing to say.', false)]);
    const run = runSupervisor(work, ['1'], { ...FAST, FAKE_STREAM_SEQUENCE: `${login}|${silent}` });

    expect(run.status).toBe(1);
    expect(events(run)).toContain('sigil-recovery');
    expect(records(run).find((line) => line.includes('--event no-sigil'))).toContain(`(authentication: ${LOGIN_TEXT})`);
  }, 30_000);

  it('still stops as failed on an allowed turn whose overageStatus reads rejected', () => {
    // `overageStatus` is "rejected" on ordinary allowed events: it is a trap,
    // not the limit.
    const work = scratchWorktree();
    const stream = streamFile(work, 'allowed.jsonl', [
      rateLimit({ status: 'allowed_warning', resetsAt: resetIn(60), rateLimitType: 'five_hour', overageStatus: 'rejected', isUsingOverage: false }),
      result('no sigil here', false),
    ]);
    const run = runSupervisor(work, ['1'], { ...FAST, FAKE_STREAM_FILE: stream });

    expect(run.status).toBe(1);
    expect(records(run).join('\n')).toContain('--event no-sigil --stop failed');
    expect(events(run)).not.toContain('usage-wait');
    expect(existsSync(join(work.root, '.ralph/logs/usage-wait.json'))).toBe(false);
  }, 30_000);
});

/**
 * The plan usage stop (`usage/usage-stop.ts`): at a share of the plan the operator
 * chose, a loop drains — no new ticket, only what it already holds — and at
 * the hard threshold, or once nothing held is left, parks until the window
 * resets. Neither is an iteration, so `['1']` still runs the one after.
 */
describe('the plan usage stop', () => {
  const records = (run: Run): string[] => run.argv.filter((line) => line.includes('loop-state.ts record'));
  const events = (run: Run): string[] => records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1] ?? '');
  const turns = (run: Run): string[] => run.argv.filter((line) => line.startsWith('claude run-id='));
  const pushes = (run: Run): string[] => run.argv.filter((line) => line.includes('push-notification.ts push --kind usage-stop'));
  const FAST = { RALPH_CONTROL_POLL_SECONDS: '1', RALPH_USAGE_STOP_RECHECK_SECONDS: '1' };
  const PARK = 'park\\t900\\tseven_day:1794841200\\tseven_day 96% ≥ 95% — parked until Tue 17 11:02';
  const DRAIN = 'drain\\t900\\tseven_day:1794841200\\tseven_day 81% ≥ 80% — no new work until Tue 17 11:02; parks at 95%';

  it('runs as before when no stop applies', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], FAST);
    expect(run.status).toBe(0);
    expect(run.argv).toContain('ralph/usage/usage-stop.ts check --loop ralph');
    expect(events(run).filter((event) => event.startsWith('usage-'))).toEqual([]);
    expect(turns(run)).toHaveLength(1);
  });

  it('parks at the hard threshold without asking the gate, records and pages once, then resumes', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { ...FAST, FAKE_USAGE_STOP: `${PARK}|${PARK}` });
    expect(run.status).toBe(0);
    const seen = events(run);
    // Two parked passes, one record and one page: a park that lasts days
    // must not write a line per recheck.
    expect(seen.filter((event) => event === 'usage-stop')).toHaveLength(1);
    expect(pushes(run)).toHaveLength(1);
    expect(pushes(run)[0]).toContain('--occurrence usage-stop:ralph:seven_day:1794841200');
    expect(pushes(run)[0]).not.toContain('--ticket');
    expect(seen.indexOf('usage-stop-cleared')).toBeGreaterThan(seen.indexOf('usage-stop'));
    // The gate is first asked after the park cleared.
    const firstGate = run.argv.findIndex((line) => line.includes('frontier/frontier-gate.ts'));
    const lastCheckParked = run.argv.map((line, at) => (line.includes('usage-stop.ts check') ? at : -1)).filter((at) => at >= 0)[1]!;
    expect(firstGate).toBeGreaterThan(lastCheckParked);
    expect(run.stdout).toContain('plan usage stop — seven_day 96% ≥ 95%');
    expect(turns(run)).toHaveLength(1);
    expect(records(run).join('\n')).not.toMatch(/--stop (failed|blocked)/);
    expect(records(run).find((line) => line.includes('--event usage-stop-cleared'))).toContain('no usage stop');
  });

  it('drains: asks the gate once even when gated, and parks on new work rather than spawning', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      RALPH_WAIT_FOR_WORK: '300',
      FAKE_USAGE_STOP: DRAIN,
    });
    expect(run.status).toBe(0);
    // Draining it asked `--once`; once the stop cleared, the blocking gate.
    // The drain's ask claims nothing (#5): it parks on a new frontier ticket,
    // and a claim taken then would sit fenced off until the window resets. It
    // still re-leases a claim it already holds (#275), hence `--recover-own`.
    expect(gateCalls(run.argv)).toEqual(['ralph/frontier/frontier-gate.ts --once --recover-own', 'ralph/frontier/frontier-gate.ts 300 --claim']);
    const seen = events(run);
    expect(seen).toContain('usage-drain');
    expect(seen.indexOf('usage-stop')).toBeGreaterThan(seen.indexOf('usage-drain'));
    expect(records(run).find((line) => line.includes('--event usage-stop '))).toContain('nothing held is left to finish');
    expect(turns(run)).toHaveLength(1);
  });

  it('drains quietly once finished: a recheck that parks again writes nothing new', () => {
    // 2026-11-13 on loggd: every 5-minute recheck of a finished drain wrote a
    // drain and a park pair, 60–78 of them per loop over one night.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      FAKE_USAGE_STOP: `${DRAIN}|${DRAIN}|${DRAIN}`,
    });
    expect(run.status).toBe(0);
    const seen = events(run);
    expect(seen.filter((event) => event === 'usage-drain')).toHaveLength(1);
    expect(seen.filter((event) => event === 'usage-stop')).toHaveLength(1);
    expect(run.stdout.match(/draining: only work/g)).toHaveLength(1);
    // Still asked each time: held work may have turned up since. The drain's
    // asks claim nothing (#5), only re-lease a claim already held (#275); the
    // one after the window resets claims.
    expect(gateCalls(run.argv).filter((line) => line.endsWith('--once --recover-own')).length).toBeGreaterThanOrEqual(3);
    expect(gateCalls(run.argv).filter((line) => line.includes('--once')).length).toBeGreaterThanOrEqual(4);
    expect(turns(run)).toHaveLength(1);
  });

  /** Held work, as the coder's gate describes the PR it shepherds. */
  const SHEPHERD_HELD = workAnswer('Ralph PR #7 to shepherd', { watchPr: 7, held: true });

  it('drains: announces the drain again when held work turns up after a quiet park', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      FAKE_USAGE_STOP: `${DRAIN}|${DRAIN}`,
      // New work, then held work: the gate says which in its `held` field (#325).
      FAKE_GATE_SEQUENCE: [workAnswer('frontier ticket #1', { ticket: 1 }), SHEPHERD_HELD].join('|'),
    });
    expect(run.status).toBe(0);
    expect(events(run)).toEqual(expect.arrayContaining(['usage-drain', 'usage-stop']));
    const seen = events(run);
    expect(seen.lastIndexOf('usage-drain')).toBeGreaterThan(seen.indexOf('usage-stop'));
    expect(turns(run)).toHaveLength(1);
  });

  it('drains: spawns on a pull request the loop already holds', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      FAKE_USAGE_STOP: DRAIN,
      FAKE_GATE_OUTPUT: SHEPHERD_HELD,
    });
    expect(run.status).toBe(0);
    expect(events(run)).toContain('usage-drain');
    expect(events(run)).not.toContain('usage-stop');
    expect(turns(run)).toHaveLength(1);
  });

  it('drains: parks rather than stops when an ungated gate finds nothing held', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      FAKE_USAGE_STOP: DRAIN,
      FAKE_GATE_OUTPUT: 'frontier-gate: nothing to do — the frontier is empty',
      FAKE_GATE_STATUS: '1',
    });
    expect(run.status).toBe(0);
    // Draining, the empty answer parked; once the stop cleared, the same
    // answer stopped the run as it always has.
    const seen = events(run);
    expect(seen.indexOf('usage-stop')).toBeGreaterThan(seen.indexOf('usage-drain'));
    expect(seen.indexOf('frontier-empty')).toBeGreaterThan(seen.indexOf('usage-stop'));
    expect(turns(run)).toHaveLength(0);
  });

  it('reads an unreadable check as run', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { ...FAST, FAKE_USAGE_STOP: 'garbage' });
    expect(run.status).toBe(0);
    expect(events(run).filter((event) => event.startsWith('usage-'))).toEqual([]);
    expect(turns(run)).toHaveLength(1);
  });
});
