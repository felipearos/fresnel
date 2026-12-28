// @vitest-environment node
/**
 * What is checked before a loop starts: preflight, credentials, secrets, a stale worktree.
 *
 * Drives `ralph.sh` against the scratch worktree in test-support/test-ralph-fixture.ts;
 * its header says what these suites guard and how.
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { writeExecutable, FIXTURE_CONFIG, scratchWorktree, runSupervisor, gateCalls } from './test-support/test-ralph-fixture';
import { subprocessSuite } from './test-support/test-timeouts';

subprocessSuite('runs ralph.sh through bash against fixture repos');

describe('the development credential fence', () => {
  it('uses fixture credentials when the host supplies production database variables', () => {
    for (const name of ['DATABASE_URL', 'SUPABASE_DB_URL', 'DATABASE_DIRECT_URL']) {
      vi.stubEnv(name, 'postgresql://postgres:host-only@db.liuuaowngrfjgsfndeeu.supabase.co/postgres');
    }
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://liuuaowngrfjgsfndeeu.supabase.co');
    try {
      const run = runSupervisor(scratchWorktree(), ['1']);
      expect(run.status).toBe(0);
      expect(run.argv.some((line) => line.startsWith('claude '))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(['SUPABASE_DB_URL', 'DATABASE_DIRECT_URL', 'NEXT_PUBLIC_SUPABASE_URL'])('rejects a mixed-project %s', (name) => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      [name]: name === 'NEXT_PUBLIC_SUPABASE_URL'
        ? 'https://liuuaowngrfjgsfndeeu.supabase.co'
        : 'postgresql://postgres:hidden@db.liuuaowngrfjgsfndeeu.supabase.co/postgres',
    });
    expect(run.status).not.toBe(0);
    expect(run.argv.some((line) => line.startsWith('claude '))).toBe(false);
    expect(run.stderr + run.stdout).toContain(`${name} must target`);
  });

  it('rejects production credentials before starting the orchestrator', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      DATABASE_URL: 'postgresql://postgres:never-log-this@db.liuuaowngrfjgsfndeeu.supabase.co/postgres',
    });
    expect(run.status).not.toBe(0);
    expect(run.argv.some((line) => line.startsWith('claude '))).toBe(false);
    expect(run.stderr + run.stdout).not.toContain('never-log-this');
  });
});

describe('the worktree freshness guard', () => {
  it('fast-forwards a clean worktree that is strictly behind origin/main', () => {
    // The lossless case: an ancestor HEAD, nothing uncommitted, no claim. §1
    // would detach to the same ref before asking the frontier, so refusing
    // here only costs the operator a restart that exits instantly.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_HEAD: 'old111',
      FAKE_MAIN: 'new222',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });

    expect(run.status).toBe(0);
    expect(run.argv).toContain('git checkout --detach origin/main --quiet');
    // Moved BEFORE spawning: an iteration on old code is the thing being
    // prevented, not something to repair afterwards.
    const moved = run.argv.indexOf('git checkout --detach origin/main --quiet');
    const spawned = run.argv.findIndex((l) => l.startsWith('claude run-id='));
    expect(moved).toBeGreaterThanOrEqual(0);
    expect(spawned).toBeGreaterThan(moved);
  });

  it('says that it moved HEAD, and where from and to', () => {
    // A supervisor that silently rewrites the checkout is worse than one that
    // refuses: the log is the only record that HEAD is not where it was left.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_HEAD: 'old111',
      FAKE_MAIN: 'new222',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });

    expect(run.stderr).toContain('fast-forwarded');
    expect(run.stderr).toContain('old111');
    expect(run.stderr).toContain('new222');
  });

  it('refuses when the fast-forward does not take, and names the remedy', () => {
    // Detaching a clean ancestor is as safe as git gets. A failure is not
    // staleness — it is a worktree that does not do what it says — so this
    // one keeps the old refusal rather than starting on unknown code.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_HEAD: 'old111',
      FAKE_MAIN: 'new222',
      FAKE_CHECKOUT_FAILS: '1',
    });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('could not be fast-forwarded');
    expect(run.stderr).toContain('git checkout --detach origin/main');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  });

  it('starts when the worktree is level with origin/main', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_HEAD: 'same333',
      FAKE_MAIN: 'same333',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });

    expect(run.status).toBe(0);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('starts when the worktree carries its own commits — mid-ticket is not stale', () => {
    // A killed iteration leaves exactly this: a ralph/<n> branch with work on
    // it. Refusing here would strand the work §1 exists to shepherd.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_HEAD: 'ticket444',
      FAKE_MAIN: 'new222',
      FAKE_HAS_OWN_COMMITS: '1',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });

    expect(run.status).toBe(0);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('starts when a behind worktree has uncommitted recovery work', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_HEAD: 'old111',
      FAKE_MAIN: 'new222',
      FAKE_DIRTY: ' M src/recovery.ts',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });

    expect(run.status).toBe(0);
    expect(run.stderr).toContain('uncommitted work');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    // The fast-forward is for the lossless case only. Here it would discard
    // the very work §0 is being started to inspect.
    expect(run.argv.some((l) => l.startsWith('git checkout'))).toBe(false);
  });

  it('starts when a clean behind worktree has this loop\'s unfinished claim', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_HEAD: 'old111',
      FAKE_MAIN: 'new222',
      FAKE_OWN_CLAIM: '1',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });

    expect(run.status).toBe(0);
    expect(run.stderr).toContain('unfinished claim');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    // §1 resumes the claim on the checkout it was left on; moving HEAD out
    // from under it is how a resumable ticket becomes a lost one.
    expect(run.argv.some((l) => l.startsWith('git checkout'))).toBe(false);
  });

  it('never moves HEAD when an operator resumes interrupted work', () => {
    // Resume work after a Stop now: the killed iteration's claim may already
    // have lapsed from the label, and a clean ancestor HEAD would otherwise be
    // fast-forwarded. Resuming means picking up exactly what was left.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_HEAD: 'old111',
      FAKE_MAIN: 'new222',
      RALPH_RESUME_WORK: '1',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });

    expect(run.status).toBe(0);
    expect(run.stderr).toContain('resuming');
    expect(run.argv.some((l) => l.startsWith('git checkout'))).toBe(false);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('warns but still starts when origin cannot be fetched', () => {
    // A fetch that fails leaves origin/main at whatever it knew, so the
    // comparison can only be too permissive. Stopping a healthy loop over a
    // network blip is the worse trade.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_FETCH_FAILS: '1',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });

    expect(run.status).toBe(0);
    expect(run.stderr).toContain('stale ref');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('skips the check entirely outside a git repository', () => {
    // Behind-looking shas that must NOT be consulted: with no repository there
    // is nothing to be behind, and refusing would make the guard the reason a
    // loop cannot run anywhere but a checkout.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_NOT_A_REPO: '1',
      FAKE_HEAD: 'old111',
      FAKE_MAIN: 'new222',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });

    expect(run.status).toBe(0);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('bounds the fetch, so an authentication prompt cannot hang the supervisor', () => {
    // Unauthenticated HTTPS makes git prompt, and a supervisor under
    // `nohup … &` would sit on it forever — a hang that reads as nothing at
    // all, since the prompt goes to /dev/null with the rest of stderr.
    const worktree = scratchWorktree();
    writeExecutable(join(worktree.bin, 'git'), [
      '#!/bin/sh',
      'case "$1 $2" in',
      '  "rev-parse --git-dir") echo .git; exit 0 ;;',
      // Hangs unless something upstream bounds it.
      '  "fetch --quiet") sleep 60; exit 0 ;;',
      'esac',
      'case "$1" in',
      '  rev-parse) echo same333; exit 0 ;;',
      '  merge-base) exit 0 ;;',
      'esac',
      'exit 0',
    ]);

    const started = Date.now();
    const run = runSupervisor(worktree, ['1'], {
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
      RALPH_FETCH_TIMEOUT: '2',
    });

    // The fake fetch sleeps 60s. Returning in anything like 2s proves the cap
    // fired rather than the fetch finishing, and the supervisor carried on to
    // spawn — a bound that killed the run instead would be no better than the
    // hang.
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(run.status).toBe(0);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });
});

/**
 * The ungated supervisor asks the same question the gated one does (`--once`,
 * claiming the ticket it reports for a coder, #5) —
 * once, before each spawn — so an empty frontier costs `gh` calls, not a
 * fresh-context turn. The gate itself is pinned by `frontier/frontier-gate.test.ts`;
 * what matters here is that the ask happens by default and that each answer
 * lands where it should.
 */
describe('the default pre-flight check', () => {
  it('asks the gate once before every iteration, without being asked to wait', () => {
    const run = runSupervisor(scratchWorktree(), ['2']);
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toEqual([
      'ralph/frontier/frontier-gate.ts --once --claim',
      'ralph/frontier/frontier-gate.ts --once --claim',
    ]);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(2);
  });

  it('stops without spending an iteration when the answer is nothing to do', () => {
    // Exit 1 with the gate's verdict in the output. The whole point of the
    // check: this used to be one Opus turn discovering ALL_BLOCKED for itself.
    const work = scratchWorktree();
    const run = runSupervisor(work, ['3'], {
      FAKE_GATE_OUTPUT: 'frontier-gate: nothing to do — every frontier candidate is held (#628)',
      FAKE_GATE_STATUS: '1',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('stopping without spending');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
    // The reason reaches the supervisor log, not just the console — status.sh
    // and a human read that file, not the nohup stdout.
    expect(run.supervisorLogs).toHaveLength(1);
    const log = readFileSync(join(work.root, '.ralph', 'logs', run.supervisorLogs[0]!), 'utf8');
    expect(log).toContain('every frontier candidate is held (#628)');
  });

  it('treats a gate that cannot run as fatal, like gated mode does', () => {
    // Exit 2 is not a verdict; it is a missing or unrunnable script. Stopping
    // exit 1 here matches "the frontier gate failed to start", and spawning
    // anyway would skip the only check standing between a spawn and an empty
    // frontier. Retried first (see the describe below), hence the knobs.
    const run = runSupervisor(scratchWorktree(), ['2'], {
      FAKE_GATE_STATUS: '2',
      RALPH_GATE_RETRY_SECONDS: '1',
    });

    expect(run.status).toBe(1);
    expect(run.stdout).toContain('failed to start');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  });
});

/**
 * The startup preflight, from the supervisor's side. What the checks ARE is
 * `loop/preflight.test.ts`'s subject; what matters here is the wiring:
 *
 *   - it runs before the frontier gate and before the first paid turn, so a
 *     worktree missing a prerequisite costs a message rather than an Opus
 *     iteration;
 *   - a *denied* local requirement refuses the run, with the remedy the
 *     preflight printed, having claimed nothing;
 *   - an *unavailable* external service is a wait in BOTH modes — never a
 *     refusal, since a network blip must not permanently end a loop left
 *     running overnight, and never the ungated "nothing to do" stop either:
 *     an unreachable GitHub is not an empty backlog, it is no answer at all.
 */
describe('the startup preflight', () => {
  it('asks before the gate and before any paid turn', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1']);

    expect(run.status).toBe(0);
    const asked = run.argv.filter((l) => l.includes('loop/preflight.ts') || l.includes('frontier/frontier-gate.ts'));
    expect(asked).toEqual(['ralph/loop/preflight.ts', 'ralph/frontier/frontier-gate.ts --once --claim']);
    // Once for the whole run, not once per iteration: it answers about the
    // worktree, and the worktree does not change under a running supervisor.
    expect(runSupervisor(scratchWorktree(), ['2']).argv.filter((l) => l.includes('loop/preflight.ts'))).toHaveLength(1);
  });

  it('refuses a denied local requirement, and repeats its remedy', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['3'], {
      FAKE_PREFLIGHT_STATUS: '1',
      FAKE_PREFLIGHT_OUTPUT: [
        'preflight: loop-labels — the repository has no rafa-wip label, so this loop could claim nothing',
        '           fix: gh label create rafa-wip',
      ].join('\n'),
    });

    expect(run.status).toBe(1);
    expect(run.stdout).toContain('gh label create rafa-wip');
    expect(run.stdout).toContain('nothing was claimed');
    expect(gateCalls(run.argv)).toHaveLength(0);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
    // The failed check and its remedy reach the supervisor log too — that file
    // is what an operator reads after a loop was found stopped.
    const log = readFileSync(join(work.root, '.ralph', 'logs', run.supervisorLogs[0]!), 'utf8');
    expect(log).toContain('the repository has no rafa-wip label');
    expect(log).toContain('gh label create rafa-wip');
  });

  it('waits without claiming even ungated, on its own retry interval', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
      FAKE_PREFLIGHT_UNAVAILABLE_ONCE: '1',
    });

    // No RALPH_WAIT_FOR_WORK, so the gate here is still the ungated one-shot
    // ask — but the preflight waits anyway, and claims nothing while it does.
    // An unreachable GitHub is not the gate's "nothing to do": stopping on it
    // would report a drained backlog this loop never actually saw.
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('waiting 1s without claiming work');
    expect(run.argv.filter((l) => l.includes('loop/preflight.ts'))).toHaveLength(2);
    expect(gateCalls(run.argv)).toEqual(['ralph/frontier/frontier-gate.ts --once --claim']);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('re-asks on the poll interval when there is one, rather than its own', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_WAIT_FOR_WORK: '1',
      RALPH_PREFLIGHT_RETRY_SECONDS: '900',
      FAKE_PREFLIGHT_UNAVAILABLE_ONCE: '1',
    });

    // An operator who tightened or widened the poll interval gets that cadence
    // here too; the default exists only for a supervisor with no interval.
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('waiting 1s without claiming work');
  });

  it('refuses a retry interval that is not a positive number of seconds', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_PREFLIGHT_RETRY_SECONDS: 'soon',
    });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('RALPH_PREFLIGHT_RETRY_SECONDS must be a positive integer');
    expect(run.argv.filter((l) => l.includes('loop/preflight.ts'))).toHaveLength(0);
  });

  it('waits and re-asks rather than ending the loop', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_PREFLIGHT_UNAVAILABLE_ONCE: '1',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('the Doppler secrets could not be read');
    expect(run.stdout).toContain('waiting 1s without claiming work');
    // Asked twice: unavailable, then ready — and only then does anything spend.
    expect(run.argv.filter((l) => l.includes('loop/preflight.ts'))).toHaveLength(2);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('names the refusing check in the stop record, so a reader need not parse the log', () => {
    const denied = (name: string) => JSON.stringify({
      verdict: 'denied',
      checks: [
        { name: 'tools', outcome: { status: 'ok' } },
        { name, outcome: { status: 'denied', why: 'no', remedy: 'fix it' } },
      ],
    });
    const stopOf = (name: string) => {
      const run = runSupervisor(scratchWorktree(), ['1'], {
        FAKE_PREFLIGHT_STATUS: '1',
        FAKE_PREFLIGHT_CHECKS: denied(name),
      });
      expect(run.status).toBe(1);
      return run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--event preflight-denied'));
    };

    // `--detail` is lastEvent.detail in loop-state: the bare names, so a
    // Doppler scope a human must fix reads apart from a local config slip.
    const doppler = stopOf('doppler-scope');
    const config = stopOf('project-config');
    expect(doppler).toHaveLength(1);
    expect(config).toHaveLength(1);
    expect(doppler[0]).toContain('--stop failed --detail doppler-scope --why preflight refused startup on doppler-scope');
    expect(config[0]).toContain('--stop failed --detail project-config --why preflight refused startup on project-config');
  });

  it('keeps the old refusal when the verdict file names no check', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_PREFLIGHT_STATUS: '1',
      FAKE_PREFLIGHT_CHECKS: JSON.stringify({ verdict: 'denied', checks: [] }),
    });

    expect(run.status).toBe(1);
    const stop = run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--event preflight-denied'));
    expect(stop).toHaveLength(1);
    expect(stop[0]).not.toContain('--detail');
    expect(stop[0]).toContain('--why preflight refused startup; a local requirement is not met');
  });

  it('waits on a denial with no verdict file, a preflight bun could not load (#767)', () => {
    // A module missing between `git pull` and `bun install` exits 1 before
    // main() writes anything: no evidence about the requirements, so a wait.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
      FAKE_PREFLIGHT_BROKEN_TIMES: '1',
      FAKE_PREFLIGHT_BROKEN_STATUS: '1',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('the preflight could not run (status 1, no verdict) — waiting 1s and asking again');
    const waits = run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--event preflight-wait'));
    expect(waits).toHaveLength(1);
    expect(waits[0]).toContain('could not run (status 1, no verdict)');
    expect(run.argv.filter((l) => l.includes('--event preflight-denied'))).toHaveLength(0);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('alerts once on a long wait, names the check, and keeps waiting', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
      RALPH_PREFLIGHT_ALERT_SECONDS: '1',
      FAKE_PREFLIGHT_UNAVAILABLE_TIMES: '3',
    });

    // Waited 0s, 1s, 2s: the second and third waits are both past the
    // threshold, and only the first of them may page anyone.
    expect(run.status).toBe(0);
    const waits = run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--event preflight-wait'));
    expect(waits).toHaveLength(3);
    expect(waits[0]).toContain('--detail unavailable: doppler-scope; idle 0s');
    const pushes = run.argv.filter((l) => l.includes('push-notification.ts push --kind preflight-stalled'));
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toContain('--priority high');
    expect(pushes[0]).toContain('preflight waiting on doppler-scope');
    expect(run.argv.filter((l) => l.includes('loop-state.ts record') && /--event preflight-\S+ --stop/.test(l))).toHaveLength(0);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('refuses an alert threshold that is not a number of seconds', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_PREFLIGHT_ALERT_SECONDS: 'later',
    });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('RALPH_PREFLIGHT_ALERT_SECONDS must be a non-negative integer');
    expect(run.argv.filter((l) => l.includes('loop/preflight.ts'))).toHaveLength(0);
  });

  it('records a failed development environment check as a stop', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { FAKE_SECRETS_ENV_FAILS: '1' });

    // It used to exit with no record, so the dashboard kept the last event
    // before it and showed a stopped loop as running.
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('development environment verification failed');
    expect(run.argv.some((l) => l.includes('loop-state.ts record --event secrets-env --stop failed'))).toBe(true);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  });

  it('holds a turn while the secrets scope cannot be read, then runs it once', () => {
    // Startup reads the scope; the turn's own probe then fails twice, the way
    // a keyring that locked again mid-run does, and reads on the third (#759).
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SECRETS_ENV_FAIL_TIMES: '2',
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
    });

    expect(run.status).toBe(0);
    const waits = run.stdout.split('\n').filter((l) => l.includes('the secrets scope could not be read'));
    expect(waits).toHaveLength(1);
    expect(waits[0]).toContain('(Doppler Error: failed to unlock correct collection');
    expect(waits[0]).not.toContain('second line of detail');
    expect(waits[0]).toContain('the turn waits and tries again every 1s.');
    // `waited` is wall-clock: two 1s retries take 2s on an idle host and more
    // on a loaded one, so pin the floor, not the exact figure.
    const resumed = /the secrets scope reads again after (\d+)s — running the turn\./.exec(run.stdout);
    expect(resumed, run.stdout).not.toBeNull();
    expect(Number(resumed![1])).toBeGreaterThanOrEqual(2);
    const records = run.argv.filter((l) => l.includes('loop-state.ts record --event secrets-scope-wait'));
    expect(records).toHaveLength(1);
    expect(records[0]).toContain('--stage iteration');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    // Neither a failed turn nor a stop: the wait spent nothing and broke nothing.
    // `observe` runs on a clean turn too; what must not appear is a turn that
    // exited non-zero.
    const observed = run.argv.filter((l) => l.includes('runner-failure.ts observe --stage orchestrator'));
    expect(observed).toHaveLength(1);
    expect(observed[0]).toContain('--exit 0');
    expect(run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--stop failed'))).toHaveLength(0);
    expect(run.argv.filter((l) => l.includes('loop-state.ts record --event no-sigil'))).toHaveLength(0);
  });

  it('stops, spending no turn, when the secrets scope is denied mid-run (#759)', () => {
    // Startup read the scope; the turn's probe then answers an auth failure,
    // which no wait fixes: stop as the startup check does, with the remedy.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SECRETS_ENV_FAIL_TIMES: '5',
      FAKE_SECRETS_ENV_ERROR: 'Doppler Error: Unauthorized',
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
    });

    expect(run.status).toBe(1);
    expect(run.stdout).toContain('secrets cannot be read — missing access or expired auth (Doppler Error: Unauthorized)');
    expect(run.stdout).toContain('to fix: doppler setup -p loggd-web -c dev   (then: doppler login)');
    expect(run.stdout).not.toContain('the secrets scope could not be read');
    expect(run.argv.filter((l) => l.includes('loop-state.ts record --event secrets-env --stop failed'))).toHaveLength(1);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  });

  describe('a new iteration while the loops are stalled on memory', () => {
    const pressure = (work: ReturnType<typeof scratchWorktree>, full: string) => {
      const file = join(work.root, '..', 'memory.pressure');
      // The `some` line is always high: only `full` may decide.
      writeFileSync(file, `some avg10=99.00 avg60=99.00 avg300=99.00 total=9\nfull avg10=0.00 avg60=${full} avg300=0.00 total=9\n`);
      return { RALPH_LOOP_PRESSURE_FILE: file, RALPH_MEMORY_HOLD_POLL_SECONDS: '1' };
    };
    const waits = (run: ReturnType<typeof runSupervisor>) => run.argv.filter((l) => l.includes('loop-state.ts record --event memory-wait'));
    const turns = (run: ReturnType<typeof runSupervisor>) => run.argv.filter((l) => l.startsWith('claude run-id='));

    it('waits, and runs its turn once the stall is over', () => {
      const work = scratchWorktree();
      const run = runSupervisor(work, ['1'], { ...pressure(work, '62.50'), FAKE_MEMORY_WAIT_ENDS: '1' });
      expect(run.status).toBe(0);
      expect(run.stdout).toContain('the loops are stalled on memory 62% of the time; a new iteration waits up to 900s');
      expect(run.stdout).toMatch(/waited \d+s for memory \(now stalled 4% of the time\) — running the turn\./);
      expect(waits(run)).toHaveLength(1);
      expect(turns(run)).toHaveLength(1);
    });

    it('runs its turn anyway when the stall outlasts the wait', () => {
      const work = scratchWorktree();
      const run = runSupervisor(work, ['1'], { ...pressure(work, '62.50'), RALPH_MEMORY_HOLD_SECONDS: '1' });
      expect(run.status).toBe(0);
      expect(run.stdout).toContain('(now stalled 62% of the time) — running the turn.');
      expect(waits(run)).toHaveLength(1);
      expect(turns(run)).toHaveLength(1);
    });

    for (const [what, full, env] of [
      ['below the threshold', '29.99', {}],
      ['when the hold is off', '99.00', { RALPH_MEMORY_HOLD_SECONDS: '0' }],
      ['when the figure cannot be read', 'garbage', {}],
    ] as const) {
      it(`does not wait ${what}`, () => {
        const work = scratchWorktree();
        const run = runSupervisor(work, ['1'], { ...pressure(work, full), ...env });
        expect(run.status).toBe(0);
        expect(waits(run)).toHaveLength(0);
        expect(turns(run)).toHaveLength(1);
      });
    }
  });

  for (const status of ['126', '127', '3']) {
    it(`waits on a preflight that could not run (status ${status}), then runs (#767)`, () => {
      // Not a verdict: an exec failure of the runtime (126 is `bun: Text file
      // busy`, 127 a missing one) or a crash (3) says nothing about the
      // loop's requirements, so it waits and asks again instead of stopping.
      const run = runSupervisor(scratchWorktree(), ['1'], {
        RALPH_PREFLIGHT_RETRY_SECONDS: '1',
        FAKE_PREFLIGHT_BROKEN_TIMES: '1',
        FAKE_PREFLIGHT_BROKEN_STATUS: status,
      });

      expect(run.status).toBe(0);
      expect(run.stdout).toContain(`the preflight could not run (status ${status}) — waiting 1s and asking again`);
      const waits = run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--event preflight-wait'));
      expect(waits).toHaveLength(1);
      expect(waits[0]).toContain(`could not run (status ${status})`);
      expect(run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--stop failed'))).toHaveLength(0);
      // The notifier pages on every preflight-broken record; a wait must not.
      expect(run.argv.filter((l) => l.includes('--event preflight-broken'))).toHaveLength(0);
      expect(run.argv.filter((l) => l.includes('loop/preflight.ts'))).toHaveLength(2);
      expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    });
  }

  it('doubles the wait on each consecutive could-not-run, and alerts once (#767)', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
      RALPH_PREFLIGHT_ALERT_SECONDS: '1',
      FAKE_PREFLIGHT_BROKEN_TIMES: '3',
    });

    expect(run.status).toBe(0);
    const said = run.stdout.split('\n').filter((l) => l.includes('the preflight could not run'));
    expect(said.map((l) => /waiting (\d+)s/.exec(l)?.[1])).toEqual(['1', '2', '4']);
    // Idle 0s, 1s, 3s: two waits are past the threshold, one may page.
    const pushes = run.argv.filter((l) => l.includes('push-notification.ts push --kind preflight-stalled'));
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toContain('--priority high');
    expect(pushes[0]).toContain('preflight could not run (status 126)');
    expect(run.argv.filter((l) => l.includes('loop-state.ts record') && /--event preflight-\S+ --stop/.test(l))).toHaveLength(0);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('alerts again when the wait changes kind, under its own occurrence (#767)', () => {
    // An outage already paged for must not swallow the page for a preflight
    // that then stops running: a different thing for the operator to fix.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
      RALPH_PREFLIGHT_ALERT_SECONDS: '0',
      FAKE_PREFLIGHT_UNAVAILABLE_TIMES: '1',
      FAKE_PREFLIGHT_BROKEN_TIMES: '1',
    });

    expect(run.status).toBe(0);
    const pushes = run.argv.filter((l) => l.includes('push-notification.ts push --kind preflight-stalled'));
    expect(pushes).toHaveLength(2);
    expect(pushes[0]).toContain('preflight waiting on doppler-scope');
    expect(pushes[1]).toContain('preflight could not run (status 126)');
    const occurrences = pushes.map((l) => /--occurrence (\S+)/.exec(l)?.[1]);
    expect(occurrences[0]).toBeDefined();
    expect(occurrences[1]).toBeDefined();
    expect(occurrences[0]).not.toBe(occurrences[1]);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });
});

/**
 * The dotenv secrets runner at the supervisor (#49). A project with no secrets
 * manager names a dotenv file on the host, and `ralph.sh` runs every child
 * under the real `secrets/dotenv-run.sh` in place of `doppler run`. These pin
 * what the swap must keep: the file's variables reach the session, a withheld
 * one does not, no value lands in a log, no `doppler` is ever called, and a
 * file that went away stops the loop rather than parking it in the wait the
 * Doppler path takes for an outage that may clear on its own.
 */
describe('the dotenv secrets runner', () => {
  const INJECTED = 'withheld-value-0123456789';
  const APP_URL = 'https://app.example.test';

  /**
   * A worktree configured for the dotenv runner, its file OUTSIDE the
   * worktree as on a host. No envCheck: the fixture's check asks for the
   * Doppler fixture's database variables, which a dotenv project need not
   * have, and what is under test here is the injection, not that check.
   */
  const dotenvWorktree = (withhold: string[]): { work: ReturnType<typeof scratchWorktree>; file: string } => {
    const work = scratchWorktree();
    const file = join(work.root, '..', 'host-secrets', 'loop.env');
    mkdirSync(join(work.root, '..', 'host-secrets'), { recursive: true });
    writeFileSync(file, `DOTENV_APP_URL=${APP_URL}\nINJECTED_API_TOKEN=${INJECTED}\n`);
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({ ...FIXTURE_CONFIG, secrets: { runner: 'dotenv', file, withhold }, envCheck: [] }),
    );
    return { work, file };
  };

  /** Every `doppler` call the fake recorded: `run …` or `secrets …`. */
  const dopplerCalls = (argv: string[]): string[] => argv.filter((l) => l.startsWith('run ') || l.startsWith('secrets '));

  /** Every file under the scratch worktree's `.ralph/logs`, with its text. */
  const logTexts = (work: ReturnType<typeof scratchWorktree>): Array<[string, string]> => {
    const logs = join(work.root, '.ralph', 'logs');
    return readdirSync(logs, { recursive: true })
      .map((name) => join(logs, String(name)))
      .filter((path) => statSync(path).isFile())
      .map((path) => [path, readFileSync(path, 'utf8')]);
  };

  it('hands the session the file variables, strips a withheld one, and logs neither value', () => {
    // Control first: without the withhold, the file's token DOES reach the
    // orchestrator, so the assertion below cannot pass merely because the
    // wrapper never injected anything.
    const control = dotenvWorktree([...FIXTURE_CONFIG.secrets.withhold]);
    const shown = runSupervisor(control.work, ['1']);
    expect(shown.status).toBe(0);
    expect(shown.argv).toContain('claude injected=set');
    expect(shown.argv).toContain('claude dotenv-app-url=set');

    const { work } = dotenvWorktree([...FIXTURE_CONFIG.secrets.withhold, 'INJECTED_API_TOKEN']);
    const run = runSupervisor(work, ['1']);
    expect(run.status).toBe(0);
    expect(run.argv).toContain('claude dotenv-app-url=set');
    expect(run.argv).toContain('claude injected=');
    expect(run.argv).not.toContain('claude injected=set');
    // The file's path is the supervisor's: a session handed it could read the
    // withheld names back out of the file.
    expect(run.argv).toContain('claude secrets-file=unset');
    // The children ran under the real wrapper, which parsed the file.
    expect(run.argv.some((l) => l.includes('ralph/secrets/dotenv.ts export'))).toBe(true);
    // A dotenv project never asks Doppler for anything.
    expect(dopplerCalls(run.argv)).toEqual([]);

    // Neither value reaches the supervisor's output or any of the run's logs —
    // the session's transcript and the supervisor log included. Asserted
    // against logs that exist, so an empty directory cannot pass it.
    const texts = logTexts(work);
    expect(texts.some(([path]) => path.includes('supervisor-'))).toBe(true);
    for (const value of [INJECTED, APP_URL]) {
      expect(run.stdout).not.toContain(value);
      expect(run.stderr).not.toContain(value);
      for (const [path, text] of texts) expect(text, path).not.toContain(value);
    }
  });

  it('waits once, then stops before the turn, when the file is gone at the per-turn probe', () => {
    // The fixture's `loop/preflight.ts` is a stub that answers ready, so its
    // `secrets-file` check never runs here: what refuses is the per-turn
    // probe (`await_secrets_scope`), which runs the real wrapper against a
    // file that no longer exists. The file is there for the startup checks
    // (the environment verification runs under the wrapper too) and the fake
    // gate deletes it, which is the shape of a file removed while the loop
    // runs. Refusals are waited on — an operator mid-save clears by a later
    // probe — until they span at least one retry interval of real time
    // (RALPH_PREFLIGHT_RETRY_SECONDS), and then the loop stops.
    const { work, file } = dotenvWorktree([...FIXTURE_CONFIG.secrets.withhold]);
    const run = runSupervisor(work, ['1'], { FAKE_GATE_REMOVES: file, RALPH_PREFLIGHT_RETRY_SECONDS: '1' });

    expect(run.status).toBe(1);
    expect(run.stdout).toContain(`the secrets file ${file} cannot be read`);
    expect(run.stdout).toContain('stopping before the turn');
    const records = run.argv.filter((l) => l.includes('loop-state.ts record'));
    expect(records.filter((l) => l.includes('--event secrets-scope-wait'))).toHaveLength(1);
    expect(records.some((l) => l.includes('--event secrets-env --stop failed'))).toBe(true);
    // No turn was spent, and Doppler was never the fallback.
    expect(run.argv.some((l) => l.startsWith('claude '))).toBe(false);
    expect(dopplerCalls(run.argv)).toEqual([]);
  });

  it('keeps the file path from a manager-less role too', () => {
    // A triager's runner reads `none` once the supervisor drops the manager
    // for its role, but the path read off the config is still exported: a
    // filter keyed on the runner would hand the triager's session the path.
    const { work, file } = dotenvWorktree([...FIXTURE_CONFIG.secrets.withhold]);
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({
        ...FIXTURE_CONFIG,
        loops: ['nova', { name: 'tria', role: 'triager' }],
        secrets: { runner: 'dotenv', file, withhold: [...FIXTURE_CONFIG.secrets.withhold] },
        envCheck: [],
      }),
    );
    const run = runSupervisor(work, ['1'], { RALPH_LOOP_NAME: 'tria', FAKE_SIGIL: '<ralph>DONE</ralph>' });
    expect(run.status).toBe(0);
    expect(run.stderr).toContain('is given no application environment');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    expect(run.argv).toContain('claude secrets-file=unset');
  });

  it('keeps waiting, never stops, while a refusal clears before the second probe', () => {
    // A file caught mid-save: gone at one probe, back by the next. The loop
    // must take the turn, not stop.
    const { work, file } = dotenvWorktree([...FIXTURE_CONFIG.secrets.withhold]);
    writeFileSync(`${file}.saved`, readFileSync(file, 'utf8'));
    const run = runSupervisor(work, ['1'], {
      FAKE_GATE_REMOVES: file,
      FAKE_SCOPE_WAIT_RESTORES: `${file}.saved`,
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
    });
    expect(run.status).toBe(0);
    expect(run.argv.some((l) => l.startsWith('claude '))).toBe(true);
  });
});

/**
 * The 1password secrets runner at the supervisor (#166). A project whose
 * variables live in one 1Password item names its vault and item, and
 * `ralph.sh` runs every child under the real `secrets/onepassword-run.sh`,
 * which reads the item through the host's `op` (a fake here). These pin what
 * the swap must keep — the item's fields reach the session, a withheld one
 * does not, no value lands in a log, no `doppler` is ever called — and what
 * it adds: a locked or signed-out `op`, at start or mid-run, is a wait and
 * never a stop, since it clears when the operator unlocks the app.
 */
describe('the 1password secrets runner', () => {
  const INJECTED = 'withheld-value-0123456789';
  const APP_URL = 'https://app.example.test';

  /**
   * A worktree configured for the 1password runner, and the item the fake
   * `op` answers with, written OUTSIDE the worktree. The field names are the
   * ones the fake `claude` already reports set or unset (the dotenv suite's),
   * never their values. No envCheck, as in the dotenv suite: the fixture's
   * check asks for the Doppler fixture's database variables.
   */
  const onePasswordWorktree = (withhold: string[]): { work: ReturnType<typeof scratchWorktree>; item: string } => {
    const work = scratchWorktree();
    const item = join(work.root, '..', 'op-item.json');
    writeFileSync(
      item,
      JSON.stringify({
        id: 'abc123',
        title: 'acme-loop',
        fields: [
          { id: 'f1', label: 'DOTENV_APP_URL', type: 'STRING', value: APP_URL },
          { id: 'f2', label: 'INJECTED_API_TOKEN', type: 'CONCEALED', value: INJECTED },
        ],
      }),
    );
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({
        ...FIXTURE_CONFIG,
        secrets: { runner: '1password', vault: 'acme-vault', item: 'acme-loop', withhold },
        envCheck: [],
      }),
    );
    return { work, item };
  };

  /** Every `doppler` call the fake recorded: `run …` or `secrets …`. */
  const dopplerCalls = (argv: string[]): string[] => argv.filter((l) => l.startsWith('run ') || l.startsWith('secrets '));

  /** Every `op item get` the fake recorded. */
  const itemReads = (argv: string[]): string[] => argv.filter((l) => l.startsWith('op item get '));

  /** Every file under the scratch worktree's `.ralph/logs`, with its text. */
  const logTexts = (work: ReturnType<typeof scratchWorktree>): Array<[string, string]> => {
    const logs = join(work.root, '.ralph', 'logs');
    return readdirSync(logs, { recursive: true })
      .map((name) => join(logs, String(name)))
      .filter((path) => statSync(path).isFile())
      .map((path) => [path, readFileSync(path, 'utf8')]);
  };

  it('hands the session the item fields, strips a withheld one, and logs neither value', () => {
    // Control first: without the withhold, the item's token DOES reach the
    // orchestrator, so the assertion below cannot pass merely because the
    // wrapper never injected anything.
    const control = onePasswordWorktree([...FIXTURE_CONFIG.secrets.withhold]);
    const shown = runSupervisor(control.work, ['1'], { FAKE_OP_ITEM: control.item });
    expect(shown.status).toBe(0);
    expect(shown.argv).toContain('claude injected=set');
    expect(shown.argv).toContain('claude dotenv-app-url=set');

    const { work, item } = onePasswordWorktree([...FIXTURE_CONFIG.secrets.withhold, 'INJECTED_API_TOKEN']);
    const run = runSupervisor(work, ['1'], { FAKE_OP_ITEM: item });
    expect(run.status).toBe(0);
    expect(run.argv).toContain('claude dotenv-app-url=set');
    expect(run.argv).toContain('claude injected=');
    expect(run.argv).not.toContain('claude injected=set');
    // The children ran under the real wrapper, which read the named item.
    expect(run.argv.some((l) => l.includes('ralph/secrets/onepassword.ts export acme-vault acme-loop'))).toBe(true);
    expect(itemReads(run.argv)).toContain('op item get acme-loop --vault acme-vault --format json --reveal');
    // A 1password project never asks Doppler for anything.
    expect(dopplerCalls(run.argv)).toEqual([]);

    // Neither value reaches the supervisor's output or any of the run's logs,
    // asserted against logs that exist, so an empty directory cannot pass it.
    const texts = logTexts(work);
    expect(texts.some(([path]) => path.includes('supervisor-'))).toBe(true);
    for (const value of [INJECTED, APP_URL]) {
      expect(run.stdout).not.toContain(value);
      expect(run.stderr).not.toContain(value);
      for (const [path, text] of texts) expect(text, path).not.toContain(value);
    }
  });

  it('waits on an op locked at start, then runs the turn once, never stopping', () => {
    // The app still locked after a reboot: the first reads fail as a
    // signed-out `op` does. The startup check must wait on them rather than
    // stop on "development environment verification failed".
    const { work, item } = onePasswordWorktree([...FIXTURE_CONFIG.secrets.withhold]);
    const run = runSupervisor(work, ['1'], {
      FAKE_OP_ITEM: item,
      FAKE_OP_LOCKED_READS: '2',
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
    });

    expect(run.status, run.stdout).toBe(0);
    expect(run.stdout).not.toContain('development environment verification failed');
    const waits = run.stdout.split('\n').filter((l) => l.includes('the secrets scope could not be read'));
    expect(waits).toHaveLength(1);
    expect(waits[0]).toContain('You are not currently signed in');
    expect(run.stdout).toContain('the secrets scope reads again after');
    expect(run.argv.filter((l) => l.includes('loop-state.ts record --event secrets-scope-wait'))).toHaveLength(1);
    expect(run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--stop failed'))).toHaveLength(0);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    expect(dopplerCalls(run.argv)).toEqual([]);
  });

  it('waits on an op that locks again at the per-turn probe, then runs the turn', () => {
    // Startup reads the item twice (its own scope wait and the environment
    // verification); the turn's probe then fails twice and reads on the third.
    const { work, item } = onePasswordWorktree([...FIXTURE_CONFIG.secrets.withhold]);
    const run = runSupervisor(work, ['1'], {
      FAKE_OP_ITEM: item,
      FAKE_OP_LOCKED_AFTER: '2',
      FAKE_OP_LOCKED_READS: '2',
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
    });

    expect(run.status, run.stdout).toBe(0);
    const waits = run.stdout.split('\n').filter((l) => l.includes('the secrets scope could not be read'));
    expect(waits).toHaveLength(1);
    expect(waits[0]).toContain('You are not currently signed in');
    expect(waits[0]).toContain('the turn waits and tries again every 1s.');
    // Wall-clock: two 1s retries take at least 2s, more on a loaded host.
    const resumed = /the secrets scope reads again after (\d+)s — running the turn\./.exec(run.stdout);
    expect(resumed, run.stdout).not.toBeNull();
    expect(Number(resumed![1])).toBeGreaterThanOrEqual(2);
    const records = run.argv.filter((l) => l.includes('loop-state.ts record --event secrets-scope-wait'));
    expect(records).toHaveLength(1);
    expect(records[0]).toContain('--stage iteration');
    expect(run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--stop failed'))).toHaveLength(0);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    expect(dopplerCalls(run.argv)).toEqual([]);
  });
});
