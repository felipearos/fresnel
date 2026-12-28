// @vitest-environment node
/**
 * The orchestrator: observing it, the control channel, waiting on a PR or a delegation, Codex dispatch.
 *
 * Drives `ralph.sh` against the scratch worktree in test-support/test-ralph-fixture.ts;
 * its header says what these suites guard and how.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WAIT_RESULT } from './dashboard/ci-health';
import { FIXTURE_CONFIG, HARNESS, writeExecutable, scratchWorktree, type Run, supervisorEnvironment, runSupervisor, gateCalls } from './test-support/test-ralph-fixture';
import { subprocessSuite } from './test-support/test-timeouts';

subprocessSuite('runs ralph.sh through bash against fixture repos');

/** What a session may push to (#919). The fence itself is pinned by `loop/push-fence.test.ts`. */
describe('the push fence of a session', () => {
  const fences = (run: Run): string[] => run.argv.filter((line) => line.startsWith('claude push-fence='));
  const asked = (run: Run): string[] => run.argv.filter((line) => line.includes('push-fence.ts'));
  /** The scratch checkout as one of a project's two repositories. */
  const ofTwo = () => {
    const work = scratchWorktree();
    const config = join(work.root, '..', 'config');
    const gitDir = join(work.root, '.git');
    mkdirSync(gitDir, { recursive: true });
    mkdirSync(join(config, 'ralph', 'projects'), { recursive: true });
    writeFileSync(join(config, 'ralph', 'projects', 'acme-api.json'), JSON.stringify({
      version: 1, id: 'acme-api', name: 'Acme', home: 'api', tracker: { kind: 'github', repo: FIXTURE_CONFIG.repo }, loops: FIXTURE_CONFIG.loops,
      repos: [
        { key: 'api', path: work.root, slug: FIXTURE_CONFIG.repo },
        { key: 'web', path: join(work.root, '..', 'web'), slug: 'example-org/acme-web' },
      ],
    }));
    writeFileSync(join(gitDir, 'ralph-project.json'), JSON.stringify({ version: 1, project: 'acme-api', repo: 'api', homeGitDir: gitDir }));
    return { work, env: { XDG_CONFIG_HOME: config, FAKE_COMMON_DIR: gitDir } };
  };

  it('is absent, and never asked about, in a project of one repository', () => {
    const run = runSupervisor(scratchWorktree(), ['1']);
    expect(run.status).toBe(0);
    expect(fences(run)).toEqual(['claude push-fence=unset gh-repo=unset git-config=unset']);
    expect(asked(run)).toEqual([]);
  });

  it('names the checkout\'s own repository in a project of several', () => {
    const { work, env } = ofTwo();
    const run = runSupervisor(work, ['1'], env);
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(fences(run)).toEqual([`claude push-fence=${FIXTURE_CONFIG.repo} gh-repo=${FIXTURE_CONFIG.repo} git-config=https://github.com/`]);
  });

  it('refuses every push when it cannot be worked out, and the loop goes on', () => {
    const { work, env } = ofTwo();
    const run = runSupervisor(work, ['1'], { ...env, FAKE_PUSH_FENCE_BROKEN: '1' });
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(run.stdout).toContain('it may push to none');
    expect(fences(run)).toEqual(['claude push-fence=unset gh-repo=unset git-config=https://github.com/']);
  });
});

/**
 * A session that has pushed hands the wait to the supervisor and ends; the
 * supervisor waits with no model involved and starts a FRESH session on the
 * outcome. The cap stops an iteration from outside, and a short session with a
 * cap of its own hands the ticket off.
 */
describe('waiting on a PR without a model', () => {
  const records = (run: Run): string[] => run.argv.filter((line) => line.includes('loop-state.ts record'));
  const turns = (run: Run): string[] => run.argv.filter((line) => line.startsWith('claude argv='));
  const waits = (run: Run): string[] => run.argv.filter((line) => line.includes('ralph/ci/pr-wait.ts'));

  it('waits on CI for the pushed head, then resumes in a fresh session with the outcome', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_FIRST_SIGIL: '<ralph>AWAIT_PR 7 ci</ralph>',
      FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
      FAKE_PR_WAIT_RESULT: '{"outcome":"green","mode":"ci","pr":"7","head":"aaaa111","checks":[{"name":"buildkite/loggd","state":"pass","url":null}]}',
    });

    expect(run.status).toBe(0);
    expect(waits(run)).toEqual([expect.stringMatching(/^ralph\/ci\/pr-wait\.ts 7 --mode ci --head aaaa111$/)]);
    expect(turns(run)).toHaveLength(2);
    const resumed = turns(run)[1]!;
    expect(resumed).toContain('Resuming iteration 1');
    expect(resumed).toContain('Outcome: **green**');
    expect(resumed).toContain('AWAIT_PR 7 merge');
    expect(resumed).toContain('.ralph/logs/handoff-pr-7.md');
    // A new session, not a resumed one: the point is the empty context.
    expect(resumed).toContain('--session-id');
    expect(resumed).not.toContain('--resume');
    const events = records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1]);
    expect(events).toEqual(expect.arrayContaining(['pr-wait', 'pr-session', 'iteration-end']));
    expect(events).not.toContain('no-sigil');
    expect(events).not.toContain('sigil-recovery');
    // The waiting session's usage is closed before the next one starts.
    expect(run.argv).toContain('usage --step iteration 1 awaiting PR #7');
  });

  // #807: testo ended with AWAIT_PR 2694 (its issue, off branch testo/2694-...)
  // while its PR was 2768, and the supervisor waited on the issue.
  describe('a sigil that names a number the branch has no PR for', () => {
    const REFUSAL = 'The supervisor refused your AWAIT_PR sigil and started no wait. End again with <ralph>AWAIT_PR 2768 ci</ralph>.';

    it('starts no wait and resumes the SAME session with the real number', () => {
      const run = runSupervisor(scratchWorktree(), ['1'], {
        FAKE_FIRST_SIGIL: '<ralph>AWAIT_PR 2694 ci</ralph>',
        FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
        FAKE_AWAIT_PR_CHECK: REFUSAL,
      });

      expect(run.status, run.stdout).toBe(0);
      expect(run.argv).toEqual(expect.arrayContaining([expect.stringMatching(/ralph\/ci\/await-pr-check\.ts 2694 --mode ci$/)]));
      expect(waits(run)).toEqual([]);
      expect(turns(run)).toHaveLength(2);
      const resumed = turns(run)[1]!;
      expect(resumed).toContain('--resume');
      expect(resumed).not.toContain('--session-id');
      expect(resumed).toContain('AWAIT_PR 2768 ci');
      const events = records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1]);
      expect(events).toContain('pr-sigil-refused');
      expect(events).not.toContain('pr-wait');
    });

    it('waits as before when the check cannot judge', () => {
      const run = runSupervisor(scratchWorktree(), ['1'], {
        FAKE_FIRST_SIGIL: '<ralph>AWAIT_PR 7 ci</ralph>',
        FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
        FAKE_AWAIT_PR_CHECK_STATUS: '1',
        FAKE_PR_WAIT_RESULT: '{"outcome":"green","mode":"ci","pr":"7","head":"aaaa111"}',
      });

      expect(run.status, run.stdout).toBe(0);
      expect(waits(run)).toHaveLength(1);
      expect(turns(run)[1]).toContain('--session-id');
    });

    it('refuses a repeat until the cap, then waits on it as asked', () => {
      const run = runSupervisor(scratchWorktree(), ['1'], {
        FAKE_FIRST_SIGIL: '<ralph>AWAIT_PR 2694 ci</ralph>',
        FAKE_RECOVERY_SIGIL: '<ralph>AWAIT_PR 2694 ci</ralph>',
        FAKE_AWAIT_PR_CHECK: REFUSAL,
        RALPH_AWAIT_PR_REFUSALS: '1',
        RALPH_PR_WAIT_ROUNDS: '1',
        FAKE_PR_WAIT_RESULT: '{"outcome":"green","mode":"ci","pr":"2694","head":"aaaa111"}',
      });

      expect(records(run).filter((line) => line.includes('pr-sigil-refused'))).toHaveLength(1);
      expect(turns(run)[1]).toContain('--resume');
      expect(waits(run)).toHaveLength(1);
    });

    it('waits as asked once its refusals are spent', () => {
      const run = runSupervisor(scratchWorktree(), ['1'], {
        FAKE_FIRST_SIGIL: '<ralph>AWAIT_PR 2694 ci</ralph>',
        FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
        FAKE_AWAIT_PR_CHECK: REFUSAL,
        RALPH_AWAIT_PR_REFUSALS: '0',
        FAKE_PR_WAIT_RESULT: '{"outcome":"green","mode":"ci","pr":"2694","head":"aaaa111"}',
      });

      expect(run.status, run.stdout).toBe(0);
      expect(waits(run)).toHaveLength(1);
      expect(records(run).some((line) => line.includes('pr-sigil-refused'))).toBe(false);
      // Spent refusals are not asked for at all.
      expect(run.argv.some((line) => line.includes('ci/await-pr-check.ts'))).toBe(false);
    });
  });

  // 356 of 553 PR sessions in Oct 2026 only asked to wait again after a timeout.
  describe('a wait that times out with nothing failed', () => {
    const TIMEOUT = '{"outcome":"timeout","mode":"ci","pr":"7","detail":"running, no failed jobs"}';
    const GREEN = '{"outcome":"green","mode":"ci","pr":"7","head":"aaaa111"}';
    const sequence = (work: ReturnType<typeof scratchWorktree>, lines: string[]): string => {
      const file = join(work.root, '.ralph/logs/fake-pr-wait-sequence');
      writeFileSync(file, `${lines.join('\n')}\n`);
      return file;
    };

    it('is waited out again by the supervisor, and only the settled outcome starts a session', () => {
      const work = scratchWorktree();
      const run = runSupervisor(work, ['1'], {
        FAKE_FIRST_SIGIL: '<ralph>AWAIT_PR 7 ci</ralph>',
        FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
        FAKE_PR_WAIT_SEQUENCE: sequence(work, [TIMEOUT, TIMEOUT, GREEN]),
      });

      expect(run.status, run.stdout).toBe(0);
      expect(waits(run)).toHaveLength(3);
      expect(turns(run)).toHaveLength(2);
      expect(turns(run)[1]).toContain('Outcome: **green**');
      expect(run.stdout).toContain('waiting again (2/2) — no session for that');
      expect(records(run).filter((line) => line.includes('extension'))).toHaveLength(2);
      // One result file per wait, all one iteration to the dashboard's CI-wait medians.
      const files = readdirSync(join(work.root, '.ralph/logs')).filter((name) => WAIT_RESULT.test(name));
      expect(files).toHaveLength(3);
      expect(new Set(files.map((name) => WAIT_RESULT.exec(name)![1]))).toHaveProperty('size', 1);
    });

    it('does not extend a merge-queue timeout', () => {
      const work = scratchWorktree();
      const run = runSupervisor(work, ['1'], {
        FAKE_FIRST_SIGIL: '<ralph>AWAIT_PR 7 merge</ralph>',
        FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
        FAKE_PR_WAIT_SEQUENCE: sequence(work, ['{"outcome":"timeout","mode":"merge","pr":"7"}', GREEN]),
      });

      expect(run.status, run.stdout).toBe(0);
      expect(waits(run)).toHaveLength(1);
      expect(turns(run)[1]).toContain('Outcome: **timeout**');
    });

    it('starts the session after the last extension still times out', () => {
      const work = scratchWorktree();
      const run = runSupervisor(work, ['1'], {
        FAKE_FIRST_SIGIL: '<ralph>AWAIT_PR 7 ci</ralph>',
        FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
        FAKE_PR_WAIT_SEQUENCE: sequence(work, [TIMEOUT, TIMEOUT, TIMEOUT, GREEN]),
      });

      expect(run.status, run.stdout).toBe(0);
      expect(waits(run)).toHaveLength(3);
      expect(turns(run)).toHaveLength(2);
      expect(turns(run)[1]).toContain('Outcome: **timeout**');
    });

    it('extends a queued CI wait as it extends a timeout, and hands the last one to the session', () => {
      const QUEUED =
        '{"outcome":"queued","mode":"ci","pr":"7","detail":"build 4089 has no running job after 1500s — waiting for an agent (9 scheduled); ahead of it: 4085 (acme/1, running)"}';
      const work = scratchWorktree();
      const run = runSupervisor(work, ['1'], {
        FAKE_FIRST_SIGIL: '<ralph>AWAIT_PR 7 ci</ralph>',
        FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
        FAKE_PR_WAIT_SEQUENCE: sequence(work, [QUEUED, TIMEOUT, QUEUED, GREEN]),
      });

      expect(run.status, run.stdout).toBe(0);
      expect(waits(run)).toHaveLength(3);
      expect(turns(run)).toHaveLength(2);
      expect(turns(run)[1]).toContain('Outcome: **queued**');
      expect(turns(run)[1]).toContain('ahead of it: 4085');
    });

    it('keeps the old one-wait behaviour at RALPH_PR_WAIT_EXTENSIONS=0', () => {
      const work = scratchWorktree();
      const run = runSupervisor(work, ['1'], {
        FAKE_FIRST_SIGIL: '<ralph>AWAIT_PR 7 ci</ralph>',
        FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
        RALPH_PR_WAIT_EXTENSIONS: '0',
        FAKE_PR_WAIT_SEQUENCE: sequence(work, [TIMEOUT, GREEN]),
      });

      expect(run.status, run.stdout).toBe(0);
      expect(waits(run)).toHaveLength(1);
      expect(turns(run)[1]).toContain('Outcome: **timeout**');
    });
  });

  it('waits for a quiet host, resumes the SAME session with the answer, and releases after it', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_FIRST_SIGIL: '<ralph>AWAIT_HOST 1604</ralph>',
      FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
      FAKE_HOST_LEASE_RESULT: '{"outcome":"granted","ticket":1604,"command":"bun run build twice","expiresAt":"2026-09-29T12:00:00Z","detail":"idle"}',
    });

    expect(run.status).toBe(0);
    const lease = run.argv.filter((line) => line.includes('ralph/claims/host-lease.ts'));
    const acquireAt = lease.findIndex((line) => / acquire --ticket 1604 /.test(line));
    const releaseAt = lease.findIndex((line) => line.endsWith('host-lease.ts release'));
    expect(acquireAt).toBeGreaterThanOrEqual(0);
    expect(releaseAt).toBeGreaterThan(acquireAt);
    // Every turn is bracketed, so a draining holder can see it.
    expect(lease.filter((line) => line.endsWith('turn-begin'))).toHaveLength(2);
    expect(lease.filter((line) => line.endsWith('turn-end'))).toHaveLength(2);
    expect(turns(run)).toHaveLength(2);
    expect(turns(run)[1]).toContain('Host lease GRANTED for #1604');
    expect(turns(run)[1]).toContain('--resume');
    const events = records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1]);
    expect(events).toEqual(expect.arrayContaining(['host-lease-wait', 'host-lease']));
    expect(events).not.toContain('no-sigil');
  });

  it('applies a stop sent while it is held for the host, before any model turn', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      REAL_CONTROLS: '1',
      FAKE_TURN_BEGIN_HOLD: 'stop',
      RALPH_CONTROL_POLL_SECONDS: '1',
    });

    expect(run.status, run.stdout).toBe(0);
    // The hold handed back once, the checkpoint read the stop, and no session
    // ever started: the stop is applied BEFORE the model, not after it.
    expect(run.argv.filter((line) => line.endsWith('host-lease.ts turn-begin'))).toHaveLength(1);
    expect(turns(run)).toHaveLength(0);
    const events = records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1]);
    expect(events).toContain('control-stop');
    expect(run.stdout).toContain('stopped by an operator while held for the host');
  }, 30_000);

  it('asks again after a handed-back command the checkpoint lets through', () => {
    // A `resume` is the other half of the loop: the checkpoint answers it,
    // nothing stops, and the turn it was holding has to actually happen — the
    // reason the one-line call became a loop.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      REAL_CONTROLS: '1',
      FAKE_TURN_BEGIN_HOLD: 'resume',
      RALPH_CONTROL_POLL_SECONDS: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });

    expect(run.status, run.stdout).toBe(0);
    // Asked twice: handed back once, then again once the command was applied.
    expect(run.argv.filter((line) => line.endsWith('host-lease.ts turn-begin'))).toHaveLength(2);
    expect(turns(run)).toHaveLength(1);
    const events = records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1]);
    expect(events).not.toContain('control-stop');
  }, 30_000);

  it('lets a turn held for the host go on when the project falls asleep meanwhile', () => {
    // Soft: the iteration has started, so the sleep holds it at the next one
    // rather than parking it here, between two turns, with its ticket claimed.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      REAL_CONTROLS: '1',
      FAKE_TURN_BEGIN_HOLD: 'resume',
      FAKE_TURN_BEGIN_SLEEP: '1',
      RALPH_CONTROL_POLL_SECONDS: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });

    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(1);
    expect(run.argv.some((line) => line.includes('controls.ts poll') && line.includes('--in-iteration'))).toBe(true);
    expect(run.stdout).not.toContain('asleep with its project');
  }, 30_000);

  it('lets the turn through on any other status from turn-begin', () => {
    // Never fatal: a lease store it cannot read must not cost a turn.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_TURN_BEGIN_STATUS: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });

    expect(run.status, run.stdout).toBe(0);
    expect(turns(run)).toHaveLength(1);
  }, 30_000);

  it('asks the store once per iteration, and stops resuming a session that keeps asking', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>AWAIT_HOST 1604</ralph>',
    });

    expect(run.status).toBe(0);
    expect(run.argv.filter((line) => / acquire --ticket/.test(line))).toHaveLength(1);
    // main, the refusal, the in-iteration refusal — and no fourth.
    expect(turns(run)).toHaveLength(3);
    expect(turns(run)[2]).toContain('this iteration already asked for the host once');
    expect(run.stdout).toContain('ended still asking for the host');
    expect(records(run).join('\n')).not.toContain('--event no-sigil');
  });

  it('waits on the queue without pinning a head', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_FIRST_SIGIL: '<ralph>AWAIT_PR 7 merge</ralph>',
      FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(waits(run)).toEqual([expect.stringMatching(/pr-wait\.ts 7 --mode merge$/)]);
    expect(turns(run)[1]).toContain('Outcome: **merged**');
  });

  it('bounds the waits, tells the last session to hand off, and settles as a handoff', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>AWAIT_PR 7 ci</ralph>',
      FAKE_PR_WAIT_RESULT: '{"outcome":"red","mode":"ci","pr":"7"}',
      RALPH_PR_WAIT_ROUNDS: '1',
    });

    expect(run.status).toBe(0);
    expect(waits(run)).toHaveLength(1);
    // main, the round-1 session, and the one told its waits are used up.
    expect(turns(run)).toHaveLength(3);
    expect(turns(run)[2]).toContain('Outcome: **rounds-exhausted**');
    expect(turns(run)[2]).toContain('1. ci → red');
    expect(run.stdout).toContain('ended still waiting on a PR');
    expect(records(run).join('\n')).not.toContain('--event no-sigil');
  });

  it('caps every session by default and can be switched off', () => {
    const capped = runSupervisor(scratchWorktree(), ['1']);
    expect(capped.argv.some((line) => /iteration-budget\.ts watch .*--limit 120000000/.test(line))).toBe(true);

    const uncapped = runSupervisor(scratchWorktree(), ['1'], { RALPH_ITERATION_TOKEN_CAP: '0' });
    expect(uncapped.argv.some((line) => line.includes('loop/iteration-budget.ts'))).toBe(false);
  });

  it('keeps what the token cap\'s watcher complains about in the supervisor log', () => {
    const work = scratchWorktree();
    const complaint = 'iteration-budget: ps failed (ENOBUFS)';
    // The turn's end kills the watcher, so the turn waits (bounded) for the
    // line: a fast turn must not end before a slow host has started the watcher.
    const realClaude = join(work.bin, 'claude-after-watcher');
    renameSync(join(work.bin, 'claude'), realClaude);
    writeExecutable(join(work.bin, 'claude'), [
      '#!/usr/bin/env bash',
      'case " $* " in *" --session-id "*)',
      '  for _ in {1..100}; do',
      '    grep -qsF "$FAKE_BUDGET_STDERR" .ralph/logs/supervisor-*.log && break',
      '    sleep 0.1',
      '  done ;;',
      'esac',
      `exec ${JSON.stringify(realClaude)} "$@"`,
    ]);
    const run = runSupervisor(work, ['1'], { FAKE_BUDGET_STDERR: complaint });

    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(turns(run)).toHaveLength(1);
    expect(run.supervisorLogs).toHaveLength(1);
    expect(readFileSync(join(work.root, '.ralph', 'logs', run.supervisorLogs[0]!), 'utf8')).toContain(complaint);
  });

  it('refuses a cap that is not a number', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { RALPH_ITERATION_TOKEN_CAP: 'lots' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('RALPH_ITERATION_TOKEN_CAP must be a non-negative whole number');
  });

  it('hands off in a small, separately capped session when the cap stops an iteration', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      FAKE_BUDGET_TRIP: '130000000',
      FAKE_TURN_DELAY: '1',
      FAKE_OWN_CLAIM: '1',
    });

    expect(run.status).toBe(0);
    expect(turns(run)).toHaveLength(2);
    const handoff = turns(run)[1]!;
    expect(handoff).toContain('stopped at its token cap');
    expect(handoff).toContain('130M tokens against a cap of 120M');
    expect(handoff).toContain('strike 1 of 2');
    expect(run.argv.some((line) => /iteration-budget\.ts watch .*--limit 8000000 .*--only-session/.test(line))).toBe(true);
    expect(records(run).join('\n')).toContain('--event budget-stop');
    expect(readFileSync(join(work.root, '.ralph', 'logs', 'budget-strikes.tsv'), 'utf8')).toMatch(/^1\t/);
  });

  it('makes the second stop on the same ticket the blocked exit', () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'logs', 'budget-strikes.tsv'), '1\tearlier-run\t2026-09-19T13:00:00Z\n');
    const run = runSupervisor(work, ['1'], {
      FAKE_BUDGET_TRIP: '130000000',
      FAKE_TURN_DELAY: '1',
      FAKE_OWN_CLAIM: '1',
    });

    expect(run.status).toBe(0);
    expect(turns(run)[1]).toContain('strike 2 of 2');
    expect(turns(run)[1]).toContain('stuck path');
  });
});

/** Every model turn of an iteration starts through `run_turn` (#1262): its files, its order, its recovery. */
describe('one function for every model turn', () => {
  const records = (run: Run): string[] => run.argv.filter((line) => line.includes('loop-state.ts record'));
  const turns = (run: Run): string[] => run.argv.filter((line) => line.startsWith('claude argv='));

  it('releases the host before the recovery turn of a host session that ended with no sigil', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL_SEQUENCE: '<ralph>AWAIT_HOST 1604</ralph>|no sigil here|<ralph>DONE</ralph>',
      FAKE_HOST_LEASE_RESULT: '{"outcome":"granted","ticket":1604,"command":"bun run build twice","expiresAt":"2026-09-29T12:00:00Z","detail":"idle"}',
    });

    expect(run.status, run.stdout + run.stderr).toBe(0);
    // A recovery turn that began before the release would hold the host from every other loop.
    const order = run.argv.flatMap((line) =>
      line.startsWith('claude argv=') ? ['claude'] : (/host-lease\.ts (turn-begin|turn-end|acquire|release)\b/.exec(line)?.slice(1) ?? []));
    expect(order).toEqual([
      'turn-begin', 'claude', 'turn-end',
      'acquire',
      'turn-begin', 'claude', 'turn-end',
      'release',
      'turn-begin', 'claude', 'turn-end',
    ]);
    expect(turns(run)[1]).toContain('Host lease GRANTED for #1604');
    expect(turns(run)[2]).toContain('--resume');
    expect(records(run).filter((line) => line.includes('--event sigil-recovery'))).toHaveLength(1);
  });

  it('starts no recovery turn for a token cap\'s handoff that ended with no sigil', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_BUDGET_TRIP: '130000000',
      FAKE_TURN_DELAY: '1',
      FAKE_OWN_CLAIM: '1',
      FAKE_SIGIL_SEQUENCE: '<ralph>DONE</ralph>|no sigil here',
    });

    // The iteration settles on the handoff's ending, and none at all is the stop for safety.
    expect(run.status, run.stdout + run.stderr).toBe(1);
    expect(run.stdout).toContain('ended without a sigil');
    expect(turns(run)).toHaveLength(2);
    expect(turns(run)[1]).toContain('stopped at its token cap');
    const events = records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1]);
    expect(events).toEqual(expect.arrayContaining(['budget-stop', 'no-sigil']));
    expect(events).not.toContain('sigil-recovery');
  });

  // The dashboard and the operator find a turn by these names.
  it.each<{ kinds: string; env: Record<string, string>; tags: string[] }>([
    {
      kinds: 'the first turn and its recovery',
      env: { FAKE_SIGIL_SEQUENCE: 'no sigil here|<ralph>DONE</ralph>' },
      tags: ['', '-recovery'],
    },
    {
      kinds: 'phase, host, refused sigil, PR turns',
      env: {
        FAKE_SIGIL_SEQUENCE: [
          '<ralph>PHASE implement 612</ralph>',
          '<ralph>AWAIT_HOST 612</ralph>',
          '<ralph>AWAIT_PR 612 ci</ralph>',
          '<ralph>AWAIT_PR 7 ci</ralph>',
          '<ralph>DONE</ralph>',
        ].join('|'),
        FAKE_AWAIT_PR_CHECK: 'The supervisor refused your AWAIT_PR sigil.',
        // The fake check refuses every number, so the second request is let through unasked.
        RALPH_AWAIT_PR_REFUSALS: '1',
      },
      tags: ['', '-phase1', '-host1', '-prsigil1', '-pr1'],
    },
    {
      kinds: 'a retried phase',
      env: { FAKE_SIGIL_SEQUENCE: '<ralph>PHASE finish 612</ralph>|<ralph>DONE</ralph>', FAKE_PHASE_RETRY: 'select' },
      tags: ['', '-retry1'],
    },
    {
      kinds: 'the wrap-up of a closed ticket',
      env: { FAKE_SIGIL_SEQUENCE: '<ralph>PHASE implement 612</ralph>|<ralph>DONE</ralph>', FAKE_VIEW_STATE: 'closed' },
      tags: ['', '-closed1'],
    },
    {
      kinds: 'the token cap\'s handoff',
      env: { FAKE_BUDGET_TRIP: '130000000', FAKE_TURN_DELAY: '1', FAKE_OWN_CLAIM: '1' },
      tags: ['', '-handoff'],
    },
  ])('names the files of $kinds', ({ env, tags }) => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], env);

    expect(run.status, run.stdout + run.stderr).toBe(0);
    const observed = run.argv.filter((line) => line.includes('runner-failure.ts observe --stage orchestrator'));
    const names = observed.map((line) => {
      const name = / --errors \.ralph\/logs\/iter-(\S+)\.err(?: |$)/.exec(line)?.[1];
      expect(line).toContain(` --signals .ralph/logs/signals-orchestrator-${name}.jsonl`);
      return name ?? line;
    });
    const parts = names.map((name) => /^(\d{8}T\d{6})-(\d+)(-[a-z]+\d*)?$/.exec(name));
    expect(parts.map((part) => part && (part[3] ?? '')), names.join('\n')).toEqual(tags);
    // One supervisor, so one pid; and the first turn is named by the iteration's own timestamp, its log's.
    expect(new Set(parts.map((part) => part![2])).size).toBe(1);
    expect(observed[0]).toContain(` --log .ralph/logs/iter-${parts[0]![1]}.log `);
    const finals = readdirSync(join(work.root, '.ralph', 'logs')).filter((name) => name.endsWith('.final.txt'));
    expect(finals.sort()).toEqual(names.map((name) => `iter-${name}.final.txt`).sort());
  });

  it('is the only caller of orchestrator_turn', () => {
    const calls = readFileSync(join(HARNESS, 'ralph.sh'), 'utf8')
      .split('\n')
      .map((line) => line.replace(/(^|\s)#.*$/, ''))
      .filter((line) => /\borchestrator_turn\b(?!\(\))/.test(line));
    expect(calls).toEqual([expect.stringMatching(/^ {2}orchestrator_turn "\$run_prompt" /)]);
  });
});

describe('the control channel', () => {
  /** The control polls the supervisor made, as whole argv lines. */
  const polls = (run: Run): string[] =>
    run.argv.filter((line) => line.includes('controls.ts poll'));

  it('asks before the frontier gate, so a held loop never polls the tracker', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(0);
    expect(polls(run)).toHaveLength(1);
    // `--supervised` is what lets a stop this supervisor reads be recorded as
    // confirmed rather than as a note left for a process nobody can find. It
    // is passed here or nowhere: `loop/controls.ts` infers nothing.
    expect(polls(run)[0]).toContain('--supervised');
    // The gate costs a `gh` round trip and the iteration costs money; a loop
    // an operator has stopped should ask neither question.
    const order = run.argv.findIndex((line) => line.includes('controls.ts poll'));
    const gate = run.argv.findIndex((line) => line.includes('frontier/frontier-gate.ts'));
    expect(order).toBeGreaterThanOrEqual(0);
    expect(order).toBeLessThan(gate);
  });

  it('says where the loop takes its orders at startup', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_CONTROL_LINE: 'Controls: pause since T — the frontier needs a human',
    });

    expect(run.stdout).toContain('Controls: pause since T');
  });

  it('stops the run on a stop verdict, before spending an iteration', () => {
    const run = runSupervisor(scratchWorktree(), ['3'], {
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_CONTROL_STATUS: '20',
      FAKE_CONTROL_VERDICT: 'stop\tblocked\tan operator stopped this loop',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('stopped by an operator — an operator stopped this loop');
    expect(gateCalls(run.argv)).toHaveLength(0);
    expect(run.argv.filter((line) => line.startsWith('claude argv='))).toHaveLength(0);
    // The stop kind is the operator's, carried into the durable record: it is
    // what decides whether the panel reads this as triage or as repair.
    expect(
      run.argv.some((line) =>
        line.includes('loop-state.ts record --event control-stop --stop blocked'),
      ),
    ).toBe(true);
  });

  it('exits non-zero only for a stop the operator called a failure', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_CONTROL_STATUS: '20',
      FAKE_CONTROL_VERDICT: 'stop\tfailed\tthe runner is broken',
    });

    expect(run.status).toBe(1);
  });

  it('parks on a hold and carries on when it is released', () => {
    // A hold is temporary by definition: a supervisor that EXITED on one would
    // need a human to start it again, which is the opposite of "pause".
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_CONTROL_HOLDS: '1',
      RALPH_CONTROL_POLL_SECONDS: '1',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('held by an operator');
    expect(run.stdout).toContain('released —');
    expect(polls(run).length).toBeGreaterThanOrEqual(2);
    // Recorded as its own stage, so the panel can tell a loop waiting on the
    // frontier from one waiting on a person.
    expect(
      run.argv.some((line) =>
        line.includes('loop-state.ts record --event control-hold --stage paused'),
      ),
    ).toBe(true);
    expect(run.stdout).toContain('iteration cap (1) reached');
  });

  it('says a loop held by its sleeping project is woken at the project, and records the hold as the sleep', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_CONTROL_HOLDS: '1',
      FAKE_CONTROL_HOLD_LINE: 'hold\tsleep\tthe project is asleep since T — bedtime; wake it to go on',
      RALPH_CONTROL_POLL_SECONDS: '1',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('asleep with its project — the project is asleep since T — bedtime');
    expect(run.stdout).toContain('wake the project from the dashboard');
    expect(run.stdout).not.toContain('held by an operator');
    expect(
      run.argv.some(
        (line) =>
          line.includes('loop-state.ts record --event control-hold --stage paused') &&
          line.includes('sleep: the project is asleep'),
      ),
    ).toBe(true);
    expect(run.stdout).toContain('released —');
  });

  it('renews the claim lease on every poll it stays parked for', () => {
    // A hold long enough to matter would otherwise hand this loop's ticket to
    // another one. Counted rather than merely present: the background watcher
    // and every `record` renew too, so "a heartbeat happened" is true whether
    // or not the park loop renews anything. One extra poll parked is one extra
    // renewal, and that difference is the only thing that pins the line.
    const renewals = (holds: string): number =>
      runSupervisor(scratchWorktree(), ['1'], {
        FAKE_SIGIL: '<ralph>DONE</ralph>',
        FAKE_CONTROL_HOLDS: holds,
        RALPH_CONTROL_POLL_SECONDS: '1',
      }).argv.filter(
        (line) => line.includes('claim-lease.ts heartbeat') && !line.includes('--watch'),
      ).length;

    expect(renewals('2') - renewals('1')).toBe(1);
  });

  it('is a channel, so one that cannot run never holds or stops the loop', () => {
    // The same trade the plugin host makes. A supervisor held by a broken poller
    // would be indistinguishable from one an operator had paused, and nobody
    // would know which it was.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_CONTROL_STATUS: '3',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('iteration cap (1) reached');
    expect(polls(run)).toHaveLength(1);
    expect(run.argv.some((line) => line.includes('--kind control-blind'))).toBe(false);
  });

  /** What a failed poll must not cause: a release, on the pane or the record. */
  const resumes = (run: Run): string[] => run.argv.filter((line) => line.includes('loop-state.ts record --event control-resume'));
  const blindAlerts = (run: Run): string[] =>
    run.argv.filter((line) => line.includes('push-notification.ts push --kind control-blind'));

  it.each([
    ['an operator', 'hold\tpause\tan operator paused this loop', '1'],
    ['an approval', 'hold\tapproval\tship it?', '137'],
    ['its sleeping project', 'hold\tsleep\tthe project is asleep', '1'],
    // An empty controls.ts, mid-update, exits 0 and says nothing.
    ['an operator, and the poll exits 0 without a verdict', 'hold\tpause\tan operator paused this loop', '0'],
  ])('keeps a loop held by %s when polls fail, until one answers (#778)', (_who, line, status) => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_CONTROL_HOLDS: '1',
      FAKE_CONTROL_HOLD_LINE: line,
      FAKE_CONTROL_FAILS: '2',
      FAKE_CONTROL_FAIL_STATUS: status,
      RALPH_CONTROL_POLL_SECONDS: '1',
    });

    expect(run.status, run.stdout).toBe(0);
    // One hold, two failures, and the answer that released it.
    expect(polls(run)).toHaveLength(4);
    expect(run.stdout).toContain('a poll of its controls failed (controls: ENOSPC: no space left on device); still held');
    // The release is the answer's, recorded once, after the last poll.
    expect(resumes(run)).toHaveLength(1);
    const released = run.argv.findIndex((entry) => entry.includes('--event control-resume'));
    expect(released).toBeGreaterThan(run.argv.map((entry) => entry.includes('controls.ts poll')).lastIndexOf(true));
    // Two failures are nowhere near ten minutes.
    expect(blindAlerts(run)).toHaveLength(0);
  });

  it('stops a held loop on the stop that follows a failed poll, recording no resume (#778)', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_CONTROL_HOLDS: '1',
      FAKE_CONTROL_FAILS: '1',
      FAKE_CONTROL_STATUS: '20',
      FAKE_CONTROL_VERDICT: 'stop\tblocked\tan operator stopped this loop',
      RALPH_CONTROL_POLL_SECONDS: '1',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('stopped by an operator — an operator stopped this loop');
    expect(resumes(run)).toHaveLength(0);
  });

  it('alerts once per run of failed polls, naming the loop and the error; an answer ends the episode (#778)', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_CONTROL_HOLDS: '1',
      FAKE_CONTROL_FAILS: '3',
      FAKE_CONTROL_HOLD_AGAIN: '1',
      FAKE_CONTROL_FAILS_AGAIN: '2',
      RALPH_CONTROL_POLL_SECONDS: '1',
      RALPH_CONTROL_BLIND_ALERT_SECONDS: '0',
    });

    expect(run.status, run.stdout).toBe(0);
    const alerts = blindAlerts(run);
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toContain('--subject ralph is held and cannot read its controls');
    expect(alerts[0]).toContain('controls: ENOSPC: no space left on device');
    expect(alerts[0]).toContain('--priority high');
    expect(run.stdout).toContain('its controls can be read again; still held');
    // The same hold throughout: recorded once, released once.
    expect(run.argv.filter((line) => line.includes('loop-state.ts record --event control-hold'))).toHaveLength(1);
    expect(resumes(run)).toHaveLength(1);
  });

  it('tries the alert again at the next poll when it reached nobody, and not after it did (#778)', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_CONTROL_HOLDS: '1',
      FAKE_CONTROL_FAILS: '4',
      FAKE_PUSH_MISSES: '2',
      RALPH_CONTROL_POLL_SECONDS: '1',
      RALPH_CONTROL_BLIND_ALERT_SECONDS: '0',
    });

    expect(run.status, run.stdout).toBe(0);
    // Missed twice, raised on the third, and the fourth failed poll says nothing.
    expect(blindAlerts(run)).toHaveLength(3);
    expect(run.stdout.match(/the operator is notified, and the loop stays held/g)).toHaveLength(1);
  });

  it('refuses an alert threshold it cannot read', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { RALPH_CONTROL_BLIND_ALERT_SECONDS: 'later' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('RALPH_CONTROL_BLIND_ALERT_SECONDS must be a non-negative integer');
  });
});

/**
 * Why the orchestrator's own turn ended.
 *
 * Every other runner in the loop has a script around it that can see its exit
 * code; the orchestrator's is a pipeline in this file, and it used to be
 * thrown away. So an iteration that died on an expired credential, a usage
 * limit or a transport error arrived at the bottom of the loop as "ended
 * without a sigil" — the supervisor admitting it did not know why — when the
 * runner had said exactly which one it was.
 */
describe('observing the orchestrator', () => {
  it('classifies only the final message when thinking contains a completion sigil', () => {
    const work = scratchWorktree();
    const stream = join(work.root, 'thinking-sigil.jsonl');
    writeFileSync(
      stream,
      [
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-08-27T12:00:00.000Z',
          message: {
            content: [
              {
                type: 'thinking',
                thinking: 'If the task were finished I would emit <ralph>DONE</ralph>, but it is not.',
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          result: 'I could not finish this iteration.',
          usage: {
            input_tokens: 1,
            output_tokens: 2,
            cache_creation_input_tokens: 3,
            cache_read_input_tokens: 4,
            output_tokens_details: { thinking_tokens: 1 },
          },
          permission_denials: [],
        }),
        '',
      ].join('\n'),
    );

    const run = runSupervisor(work, ['1'], { FAKE_STREAM_FILE: stream });

    expect(run.status).toBe(1);
    expect(run.stdout).toContain('ended without a sigil');
    const humanLogName = readdirSync(join(work.root, '.ralph', 'logs')).find((name) =>
      /^iter-.*\.log$/.test(name),
    );
    expect(humanLogName).toBeDefined();
    const humanLog = readFileSync(join(work.root, '.ralph', 'logs', humanLogName!), 'utf8');
    // This is the regression in one line: the former target would stop the
    // loop, while the final-only channel above correctly refuses to.
    expect(humanLog).toContain('<ralph>DONE</ralph>');
  });

  it('hands the turn\'s real exit status to the observation', () => {
    const work = scratchWorktree();
    const result = runSupervisor(work, ['1'], { FAKE_CLAUDE_STATUS: '1', FAKE_SIGIL: 'no sigil here' });

    // Still fatal, and still for the same reason: the supervisor does not
    // treat a classified failure as permission to keep going.
    expect(result.status).toBe(1);
    const observed = result.argv.find((line) => line.includes('runner-failure.ts observe'));
    expect(observed).toContain('--stage orchestrator');
    expect(observed).toContain('--exit 1');
    expect(observed).toContain('--runner claude');
  });

  it('observes a clean turn too, since the record decides what is worth keeping', () => {
    const work = scratchWorktree();

    const observed = runSupervisor(work, ['1']).argv.find((line) =>
      line.includes('runner-failure.ts observe'),
    );

    expect(observed).toContain('--exit 0');
  });

  it('names the attempt, so a failure is attributable to an iteration', () => {
    // `RALPH_ITERATION` is exported for `runners/delegate.sh` and `loop/inspect.sh`, which
    // the ITERATION starts — without it an executor failure is attributable to
    // the run but not to the attempt inside it.
    const work = scratchWorktree();

    const iterations = runSupervisor(work, ['2']).argv
      .filter((line) => line.startsWith('claude iteration='))
      .map((line) => line.replace('claude iteration=', ''));
    expect(iterations).toEqual(['1', '2']);
  });

  it('hands each iteration its own shared event timeline', () => {
    const work = scratchWorktree();

    const timelines = runSupervisor(work, ['2']).argv
      .filter((line) => line.startsWith('claude timeline='))
      .map((line) => line.replace('claude timeline=', ''));
    expect(timelines).toHaveLength(2);
    expect(timelines.every((path) => /^\.ralph\/logs\/iter-.*\.events\.jsonl$/.test(path))).toBe(true);
    expect(new Set(timelines).size).toBe(2);
  });

  it('classifies the runner\'s stderr, and never the model\'s own prose', () => {
    // The two streams are captured apart HERE, where they still are: stdout is
    // structured events, stderr is the only free text handed to the
    // classifier. Merged with `2>&1`, as this used to be, a turn whose
    // OUTPUT discussed a permission denial was recorded as one.
    const work = scratchWorktree();

    const argv = runSupervisor(work, ['1']).argv;
    const observed = argv.find((line) => line.includes('runner-failure.ts observe'));

    // Two DIFFERENT files, which is the whole assertion: `--log` survives as a
    // pointer an operator can follow, and `--errors` is the only one read.
    const logPath = /--log (\S+)/.exec(observed ?? '')?.[1];
    const errorsPath = /--errors (\S+)/.exec(observed ?? '')?.[1];
    expect(logPath).toMatch(/^\.ralph\/logs\/iter-.*\.log$/);
    expect(errorsPath).toMatch(/^\.ralph\/logs\/iter-.*\.err$/);
    expect(errorsPath).not.toBe(logPath);
  });

  it('puts structured stdout through the stream renderer before it reaches disk', () => {
    // The event stream is the largest thing the loop writes. No upstream tee
    // may persist its raw bytes before the renderer can redact them.
    const work = scratchWorktree();

    runSupervisor(work, ['1']);

    const logs = readdirSync(join(work.root, '.ralph', 'logs'));
    expect(logs.some((name) => name.startsWith('iter-') && name.endsWith('.log'))).toBe(true);
    expect(logs.some((name) => name.endsWith('.events.jsonl'))).toBe(true);
    expect(work.argv().some((line) => line.includes('runner-failure.ts redact'))).toBe(true);
  });

  it('gives the redactor the same injected environment the iteration had', () => {
    // `doppler run --` scopes the command it wraps and NOT its pipeline
    // siblings, so a renderer sitting on the right of the pipe inherits the
    // SUPERVISOR's environment — which holds none of the injected secrets. It
    // was therefore striking credential shapes and no values at all, on the
    // largest file the loop writes, while the comment above it claimed
    // otherwise. Nothing but an end-to-end assertion catches that: the filter
    // ran, exited 0, and quietly did half its job.
    const work = scratchWorktree();
    const secret = 'injected-value-that-must-not-survive';

    runSupervisor(work, ['1'], { REAL_REDACT: '1', FAKE_INJECTED_VALUE: secret });

    const logs = join(work.root, '.ralph', 'logs');
    const transcript = readdirSync(logs).find((n) => n.startsWith('iter-') && n.endsWith('.log'));
    const body = readFileSync(join(logs, transcript!), 'utf8');

    // Assert the leak HAPPENED before asserting it was struck: "the secret is
    // absent" passes perfectly against an empty file, which is exactly how the
    // first version of this test passed while the redactor produced nothing.
    expect(body).toContain('leaked');
    // `[redacted:env:` and not a specific variable name: the property under
    // test is that the redactor knew the injected VALUE, which only the
    // environment sweep can supply. Which variable it credits is not a fact
    // about the loop.
    expect(body).toMatch(/\[redacted:env:/);
    expect(body).not.toContain(secret);
  });

  it('never writes the runner\'s stderr to disk in cleartext', () => {
    // Redacted ON THE WAY IN, through a FIFO. Written cleartext and scrubbed
    // afterwards, the one stream chosen for carrying auth failures sat
    // unscrubbed for the whole turn — and permanently if the supervisor was
    // killed before the scrub.
    const work = scratchWorktree();
    const secret = 'stderr-value-that-must-not-survive';

    runSupervisor(work, ['1'], { REAL_REDACT: '1', FAKE_INJECTED_VALUE: secret });

    const logs = join(work.root, '.ralph', 'logs');
    const errs = readdirSync(logs).filter((name) => name.endsWith('.err'));
    expect(errs.length).toBeGreaterThan(0);
    for (const name of errs) {
      const body = readFileSync(join(logs, name), 'utf8');
      expect(body, name).not.toContain(secret);
      expect(body, name).toMatch(/\[redacted:env:/);
    }
    // And the FIFO is not left behind.
    expect(readdirSync(logs).filter((name) => name.endsWith('.errpipe'))).toEqual([]);
  });

  it('keeps stderr out of both the human log and final-only control channel', () => {
    // `$RALPH_PROMPT` contains the sigil literals, so a diagnostic that echoed
    // the command line back would put `<ralph>DONE</ralph>` into the
    // transcript and end the loop on the strength of an error message.
    const work = scratchWorktree();

    runSupervisor(work, ['1'], { REAL_REDACT: '1', FAKE_INJECTED_VALUE: 'x-value-here' });

    const logs = join(work.root, '.ralph', 'logs');
    const transcript = readdirSync(logs).find((name) => name.startsWith('iter-') && name.endsWith('.log'));
    const body = readFileSync(join(logs, transcript!), 'utf8');
    const final = readdirSync(logs).find((name) => name.endsWith('.final.txt'));
    expect(body).not.toContain('stderr leaked');
    expect(body).not.toContain('--- stderr');
    expect(readFileSync(join(logs, final!), 'utf8')).not.toContain('stderr leaked');
  });

  it('does not wait on a stderr reader an orphaned grandchild is holding open', async () => {
    // The hang this shape exists to avoid. An `exec`-opened fd is inherited by
    // `claude` and everything it spawns, so ONE surviving descendant keeps the
    // write end open, the reader never reaches EOF, and an unbounded `wait` on
    // it never returns — past the last `record`, with the heartbeats still
    // pulsing a loop that is dead.
    //
    // The orphan holds ONLY stderr and lives 30s, which is what makes this a
    // test at all. Holding stdout too, `| tee` blocks for the orphan's whole
    // life whatever the stderr capture does — so an orphan that held both
    // passed identically under the unbounded `wait` this is written to catch.
    //
    // Bounded, the supervisor gives up on the capture after ~10s. Unbounded —
    // an `exec` fd and a `wait`, or a COMPOUND process substitution, which
    // bash also waits on inside a pipeline — it takes the orphan's full 30s.
    // The gap between the two is the assertion.
    // Timed on the supervisor's own `exit`, NOT on `spawnSync`, and the
    // difference is the whole measurement: `spawnSync` resolves when the
    // child's STDIO closes, and the redactor reading the orphan's stderr
    // inherits the supervisor's stderr pipe — so it reports the orphan's full
    // life however promptly the supervisor finished. That is a property of the
    // harness, not of the loop.
    const work = scratchWorktree();
    const started = Date.now();

    const { code, elapsed } = await new Promise<{ code: number | null; elapsed: number }>(
      (resolveWith) => {
        const child = spawn('bash', [join(work.home, 'ralph.sh'), '1'], {
          cwd: work.root,
          env: {
            ...supervisorEnvironment(work),
            REAL_REDACT: '1',
            FAKE_ORPHAN: '30',
          },
          stdio: 'ignore',
        });
        child.on('exit', (status) => resolveWith({ code: status, elapsed: Date.now() - started }));
      },
    );

    expect(code).toBe(0);
    expect(elapsed).toBeLessThan(20_000);
  }, 90_000);

  it('is not stopped by a pattern file it cannot read', () => {
    // `redact` fails closed, but it must DRAIN while it fails: returning
    // immediately closed the read end of a live pipe and every subsequent
    // stderr write by the orchestrator took EPIPE. A redactor that kills the
    // runner it was added to protect is worse than the leak.
    const work = scratchWorktree();
    // The scratch's own copy, which is the one the scratch's redactor reads.
    writeFileSync(join(work.home, 'runners/runner-signals.json'), '{ broken');
    const secret = 'v-secret-value-that-must-not-survive';

    const result = runSupervisor(work, ['1'], { REAL_REDACT: '1', FAKE_INJECTED_VALUE: secret });

    // Fail-closed: the filter discarded the stream rather than writing it
    // unredacted, so the transcript is empty, so there is no sigil, so the
    // supervisor stops — loudly and of its own accord rather than hanging.
    expect(result.status).toBe(1);
    const logs = join(work.root, '.ralph', 'logs');
    const transcript = readdirSync(logs).find((n) => n.startsWith('iter-') && n.endsWith('.log'));
    expect(readFileSync(join(logs, transcript!), 'utf8')).toBe('');
    // And nothing anywhere carries the value the runner echoed.
    for (const name of readdirSync(logs)) {
      expect(readFileSync(join(logs, name), 'utf8'), name).not.toContain(secret);
    }
  }, 30_000);

  it('is not allowed to cost the loop anything when it cannot be written', () => {
    // The rule the rest of the supervisor's bookkeeping follows. A loop that
    // stopped because its observability failed would be strictly worse than
    // the blindness this replaces.
    const work = scratchWorktree();
    expect(runSupervisor(work, ['1'], { FAKE_OBSERVE_STATUS: '1' }).status).toBe(0);
  });
});

describe('Codex supervisor dispatch', () => {
  it('recovers the exact Codex thread when its first turn has no sigil', () => {
    const work = scratchWorktree();
    writeExecutable(join(work.bin, 'codex'), [
      '#!/usr/bin/env python3',
      'import json, sys',
      'prompt = sys.stdin.read()',
      `with open(${JSON.stringify(join(work.root, 'codex-calls.jsonl'))}, 'a') as out: out.write(json.dumps(sys.argv[1:]) + '\\n')`,
      `print(json.dumps({'type': 'thread.started', 'thread_id': 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'}))`,
      `text = '<ralph>DONE</ralph>' if 'resume' in sys.argv else 'unfinished'`,
      `print(json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': text}}))`,
      `print(json.dumps({'type': 'turn.completed', 'usage': {'input_tokens': 100, 'cached_input_tokens': 40, 'output_tokens': 5}}))`,
    ]);
    const run = runSupervisor(work, ['1'], {
      CODEX_HOME: work.root,
      FAKE_LINEUP_EXPORTS: [
        "export RALPH_MODEL_ORCHESTRATOR='gpt-5.6-terra'",
        "export RALPH_RUNNER_ORCHESTRATOR='codex'",
        "export RALPH_MODEL_ORCHESTRATOR_EFFORT='high'",
        "export RALPH_MODEL_STAGE_VARS='RALPH_MODEL_ORCHESTRATOR'",
        "export RALPH_RUNNER_STAGE_VARS='RALPH_RUNNER_ORCHESTRATOR'",
      ].join('\n'),
    });
    expect(run.status, run.stderr + run.stdout).toBe(0);
    const calls = readFileSync(join(work.root, 'codex-calls.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain('resume');
    expect(calls[1]).toContain('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    expect(run.argv.some((line) => line.startsWith('claude run-id='))).toBe(false);
    expect(run.argv.some((line) => line.includes('--stage orchestrator --runner codex'))).toBe(true);
  });

  it('resumes the exact Codex thread at a phase boundary', () => {
    const work = scratchWorktree();
    writeExecutable(join(work.bin, 'codex'), [
      '#!/usr/bin/env python3',
      'import json, sys',
      'prompt = sys.stdin.read()',
      `with open(${JSON.stringify(join(work.root, 'codex-calls.jsonl'))}, 'a') as out: out.write(json.dumps({'args': sys.argv[1:], 'prompt': prompt}) + '\\n')`,
      `print(json.dumps({'type': 'thread.started', 'thread_id': 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'}))`,
      `text = '<ralph>DONE</ralph>' if 'resume' in sys.argv else '<ralph>PHASE implement 612</ralph>'`,
      `print(json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': text}}))`,
      `print(json.dumps({'type': 'turn.completed', 'usage': {'input_tokens': 100, 'cached_input_tokens': 40, 'output_tokens': 5}}))`,
    ]);
    const run = runSupervisor(work, ['1'], {
      CODEX_HOME: work.root,
      FAKE_LINEUP_EXPORTS: [
        "export RALPH_MODEL_ORCHESTRATOR='gpt-5.6-terra'",
        "export RALPH_RUNNER_ORCHESTRATOR='codex'",
        "export RALPH_MODEL_STAGE_VARS='RALPH_MODEL_ORCHESTRATOR'",
        "export RALPH_RUNNER_STAGE_VARS='RALPH_RUNNER_ORCHESTRATOR'",
      ].join('\n'),
    });
    expect(run.status, run.stderr + run.stdout).toBe(0);
    const calls = readFileSync(join(work.root, 'codex-calls.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(calls).toHaveLength(2);
    expect(calls[1].args).toContain('resume');
    expect(calls[1].args).toContain('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    expect(calls[1].prompt).toContain('`select` → `implement`');
    expect(run.argv.some((line) => line.includes('--event phase') && line.includes('--phase implement'))).toBe(true);
    expect(run.argv.some((line) => line.includes('--event sigil-recovery'))).toBe(false);
  });
});

/**
 * rafa #1107 (2026-09-23): the orchestrator's Bash tool could not wait longer
 * than 600s, so it wrapped `runners/delegate.sh` in `timeout 590` and stopped waiting
 * on an executor whose own budget was 900s. The supervisor now raises the
 * tool's ceiling past the largest budget a brief can declare.
 */
describe("the orchestrator's wait on a delegation", () => {
  const recordCeiling = (work: ReturnType<typeof scratchWorktree>) =>
    writeExecutable(join(work.bin, 'claude'), [
      '#!/bin/sh',
      `printf 'claude bash-max=%s\\n' "\${BASH_MAX_TIMEOUT_MS:-unset}" >> ${JSON.stringify(join(work.root, 'argv.log'))}`,
      'printf \'{"type":"result","subtype":"success","result":"<ralph>DONE</ralph>","usage":{"input_tokens":1,"output_tokens":1},"permission_denials":[]}\\n\'',
    ]);

  it('raises the Bash tool ceiling above the largest executor budget', () => {
    const work = scratchWorktree();
    recordCeiling(work);
    const run = runSupervisor(work, ['1'], { RALPH_DELEGATE_MAX_TIMEOUT: '3000', BASH_MAX_TIMEOUT_MS: '' });
    const ceiling = run.argv.find((line) => line.startsWith('claude bash-max='));
    expect(ceiling).toBeDefined();
    expect(Number(ceiling?.split('=')[1])).toBeGreaterThan(3000 * 1000);
  });

  it('never lowers a ceiling the operator already set higher', () => {
    const work = scratchWorktree();
    recordCeiling(work);
    const run = runSupervisor(work, ['1'], { BASH_MAX_TIMEOUT_MS: '99000000' });
    expect(run.argv).toContain('claude bash-max=99000000');
  });
});
