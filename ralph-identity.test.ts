// @vitest-environment node
/**
 * Loop identity and what each role gets with it (rails, secrets, the claim
 * race), run identity, the durable record, and ending on a signal.
 *
 * Drives `ralph.sh` against the scratch worktree in test-support/test-ralph-fixture.ts;
 * its header says what these suites guard and how.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HARNESS, writeExecutable, FIXTURE_CONFIG, scratchWorktree, type Run, supervisorEnvironment, runSupervisor, gateCalls, gateAnswer, workAnswer } from './test-support/test-ralph-fixture';
import { subprocessSuite } from './test-support/test-timeouts';

subprocessSuite('runs ralph.sh through bash against fixture repos');

/**
 * Which loop this worktree is. `ralph` in the main worktree, `rafa` in the
 * second — and the iteration cannot be trusted to guess, because the label it
 * claims with is what keeps the other loop off the same ticket.
 */
describe('loop identity', () => {
  const loopOf = (run: Run): string[] =>
    run.argv.filter((l) => l.startsWith('claude loop=')).map((l) => l.replace('claude loop=', ''));

  it('defaults to ralph, and hands the name to the iteration', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(loopOf(run)).toEqual(['ralph']);
  });

  it('takes the name from the worktree, so a hand-restarted loop keeps it', () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'loop-name'), 'rafa\n');

    const run = runSupervisor(work, ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(loopOf(run)).toEqual(['rafa']);
    // And it says so on the console, because a log that reads "Ralph" while
    // rafa is claiming is the confusion the names exist to remove.
    expect(run.stdout).toContain('Rafa run ');
  });

  it('lets the environment override the file, for a one-off run', () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'loop-name'), 'rafa\n');

    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'ralph',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });

    expect(loopOf(run)).toEqual(['ralph']);
  });

  it('refuses a name nothing else reads, before spawning anything', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { RALPH_LOOP_NAME: 'ralph2' });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain("must be one of this project's loops (ralph, rafa, remo, rulo); got 'ralph2'");
    expect(loopOf(run)).toEqual([]);
  });

  it("checks the name against the project's own roster, and defaults to its first loop", () => {
    const project = () => {
      const work = scratchWorktree();
      writeFileSync(join(work.root, '.ralph', 'config.json'), JSON.stringify({ ...FIXTURE_CONFIG, loops: ['nova', 'vera'] }));
      return work;
    };

    expect(loopOf(runSupervisor(project(), ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' }))).toEqual(['nova']);
    expect(loopOf(runSupervisor(project(), ['1'], { RALPH_LOOP_NAME: 'vera', FAKE_SIGIL: '<ralph>DONE</ralph>' }))).toEqual(['vera']);

    const refused = runSupervisor(project(), ['1'], { RALPH_LOOP_NAME: 'rafa' });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("must be one of this project's loops (nova, vera); got 'rafa'");
  });

  it("hands the iteration the loop's role from the roster, never from the caller's environment", () => {
    const roleOf = (run: Run): string[] =>
      run.argv.filter((l) => l.startsWith('claude role=')).map((l) => l.replace('claude role=', ''));
    // loggd's roster is all strings: every loop is a coder, whatever the caller exported.
    const coder = runSupervisor(scratchWorktree(), ['1'], { RALPH_LOOP_ROLE: 'triager', FAKE_SIGIL: '<ralph>DONE</ralph>' });
    expect(loopOf(coder)).toEqual(['ralph']);
    expect(roleOf(coder)).toEqual(['coder']);

    const mixed = () => {
      const work = scratchWorktree();
      writeFileSync(
        join(work.root, '.ralph', 'config.json'),
        JSON.stringify({ ...FIXTURE_CONFIG, loops: ['nova', { name: 'tria', role: 'triager' }] }),
      );
      return work;
    };
    const triager = runSupervisor(mixed(), ['1'], { RALPH_LOOP_NAME: 'tria', FAKE_SIGIL: '<ralph>DONE</ralph>' });
    expect(loopOf(triager)).toEqual(['tria']);
    expect(roleOf(triager)).toEqual(['triager']);
    expect(roleOf(runSupervisor(mixed(), ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' }))).toEqual(['coder']);
  });

  it("runs the gate its role declares, and hands the session the case whichever gate answered", () => {
    const caseOf = (run: Run): string[] =>
      run.argv.filter((l) => l.startsWith('claude case=')).map((l) => l.replace('claude case=', ''));
    const doctor = () => {
      const work = scratchWorktree();
      writeFileSync(
        join(work.root, '.ralph', 'config.json'),
        JSON.stringify({ ...FIXTURE_CONFIG, loops: ['nova', { name: 'doco', role: 'ci-doctor' }] }),
      );
      return work;
    };

    // A coder's gate is unchanged, and it is the role's declaration that says so.
    const coder = runSupervisor(doctor(), ['1'], {
      RALPH_LOOP_NAME: 'nova',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(gateCalls(coder.argv)).toEqual(['ralph/frontier/frontier-gate.ts --once --claim']);

    // The doctor's asks Buildkite rather than the backlog, so it is a different
    // command — and it names itself differently on the verdict line, which the
    // supervisor never reads: the case comes from the outcome file (#325).
    const run = runSupervisor(doctor(), ['1'], {
      RALPH_LOOP_NAME: 'doco',
      FAKE_GATE_OUTPUT: workAnswer('build 4821 on main is red (unit, 3 cases)', {}, 'ci-doctor-gate'),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.argv.filter((l) => l.includes('ci-doctor/gate.ts'))).toEqual(['ralph/ci-doctor/gate.ts --once']);
    expect(gateCalls(run.argv)).toEqual([]);
    expect(caseOf(run)).toEqual(['build 4821 on main is red (unit, 3 cases)']);

    // A coder's ticket case comes from its own gate's outcome file the same way.
    const ticket = runSupervisor(doctor(), ['1'], {
      RALPH_LOOP_NAME: 'nova',
      FAKE_GATE_OUTPUT: workAnswer('frontier ticket #612 — dup rows', { ticket: 612 }),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(caseOf(ticket)).toEqual(['frontier ticket #612 — dup rows']);
  });

  it("hands a pr-medic's claimed PR to the session as RALPH_INTAKE_PR and RALPH_INTAKE_REASON", () => {
    const field = (run: Run, name: string): string[] =>
      run.argv.filter((l) => l.startsWith(`claude ${name}=`)).map((l) => l.replace(`claude ${name}=`, ''));
    const medic = () => {
      const work = scratchWorktree();
      writeFileSync(
        join(work.root, '.ralph', 'config.json'),
        JSON.stringify({
          ...FIXTURE_CONFIG,
          loops: ['nova', { name: 'medi', role: 'pr-medic' }],
          prMedic: { branches: ['felipearosr/*'] },
        }),
      );
      return work;
    };

    // The gate names the PR and the reason in its fields (#325); the reason
    // reaches the session whole, a check name with a space or a dash included.
    const run = runSupervisor(medic(), ['1'], {
      RALPH_LOOP_NAME: 'medi',
      FAKE_GATE_OUTPUT: workAnswer(
        'operator PR #2197 on felipearosr/thing — conflicting; red: buildkite/loggd, CI — e2e',
        { watchPr: 2197, intake: { pr: '2197', reason: 'conflicting; red: buildkite/loggd, CI — e2e' } },
        'pr-medic-gate',
      ),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.argv.filter((l) => l.includes('pr-medic/gate.ts'))).toEqual(['ralph/pr-medic/gate.ts --once']);
    expect(field(run, 'intake-pr')).toEqual(['2197']);
    expect(field(run, 'intake-reason')).toEqual(['conflicting; red: buildkite/loggd, CI — e2e']);
    // And the backoff watches the PR, as it watches a coder's shepherd PR.
    expect(run.argv.some((l) => l.includes('backoff.ts settle') && l.includes('--pr 2197'))).toBe(true);

    // Any other case leaves both empty — set, never stale or absent.
    const coder = runSupervisor(medic(), ['1'], {
      RALPH_LOOP_NAME: 'nova',
      FAKE_GATE_OUTPUT: workAnswer('frontier ticket #612 — operator PR #1 on x — y', { ticket: 612 }),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(field(coder, 'intake-pr')).toEqual(['']);
    expect(field(coder, 'intake-reason')).toEqual(['']);
  });

  /**
   * A pr-medic's gate on the gate runner (#321) describes its case as fields
   * in the outcome file, which is all the supervisor reads (#325).
   */
  const medicWithFields = () => {
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({
        ...FIXTURE_CONFIG,
        loops: ['nova', { name: 'medi', role: 'pr-medic' }],
        prMedic: { branches: ['felipearosr/*'] },
      }),
    );
    return work;
  };
  const intakeField = (run: Run, name: string): string[] =>
    run.argv.filter((l) => l.startsWith(`claude ${name}=`)).map((l) => l.replace(`claude ${name}=`, ''));

  it("hands a described pr-medic case's intake fields to the session, whatever its case text says", () => {
    // The case text has no `operator PR #<n> on <branch> — ` shape, so only
    // the fields can have put the number and the reason there.
    const run = runSupervisor(medicWithFields(), ['1'], {
      RALPH_LOOP_NAME: 'medi',
      FAKE_GATE_OUTPUT: workAnswer(
        'operator pull request 2197 is red',
        { watchPr: 2197, intake: { pr: '2197', reason: 'conflicting; red: buildkite/loggd, CI — e2e: unit' } },
        'pr-medic-gate',
      ),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.argv).toContain('gate outcome-file=set');
    expect(intakeField(run, 'intake-pr')).toEqual(['2197']);
    expect(intakeField(run, 'intake-reason')).toEqual(['conflicting; red: buildkite/loggd, CI — e2e: unit']);
  });

  it("watches the PR a described pr-medic case names in watch_pr, not one in its case text", () => {
    const run = runSupervisor(medicWithFields(), ['1'], {
      RALPH_LOOP_NAME: 'medi',
      FAKE_GATE_OUTPUT: workAnswer(
        'operator PR #2197 on felipearosr/thing — conflicting',
        { watchPr: 3141, intake: { pr: '2197', reason: 'conflicting' } },
        'pr-medic-gate',
      ),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    const settles = run.argv.filter((l) => l.includes('backoff.ts settle'));
    expect(settles.some((l) => l.includes('--pr 3141'))).toBe(true);
    expect(settles.some((l) => l.includes('--pr 2197'))).toBe(false);
  });

  it("hands a described reviewer case's pull request and head to the session, and watches no PR (#317)", () => {
    const head = '4f1c2a9b8e7d6c5b4a39281706f5e4d3c2b1a098';
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({ ...FIXTURE_CONFIG, loops: ['nova', { name: 'revi', role: 'reviewer' }] }),
    );
    // The fixture stubs no reviewer prompt (the fake renderer only reads it)
    // and copies no reviewer rails, which every reviewer start reads.
    writeFileSync(join(work.home, 'prompts', 'reviewer.md'), 'a stub reviewer prompt\n');
    mkdirSync(join(work.home, 'reviewer'), { recursive: true });
    cpSync(join(HARNESS, 'reviewer', 'orchestrator-settings.json'), join(work.home, 'reviewer', 'orchestrator-settings.json'));
    const caseText = `reviewer pr #2197 @ ${head} — Fix the export dialog`;
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'revi',
      FAKE_GATE_OUTPUT: workAnswer(caseText, { intake: { pr: '2197', head } }, 'reviewer-gate'),
      // RETRY_LATER settles the backoff whatever the case, so the settle line exists to read.
      FAKE_SIGIL: '<ralph>RETRY_LATER</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.argv).toContain('gate outcome-file=set');
    expect(intakeField(run, 'intake-pr')).toEqual(['2197']);
    expect(run.argv).toContain(`claude intake-env=RALPH_INTAKE_HEAD=${head}`);
    // The reviewer's work answer names no watch_pr, so the backoff watches nothing.
    const settles = run.argv.filter((l) => l.includes('backoff.ts settle'));
    expect(settles.length).toBeGreaterThan(0);
    expect(settles.some((l) => l.includes('--pr'))).toBe(false);
  });

  /**
   * Sigils, phases, secrets, the worktree invariant and the host lease are the
   * supervisor's last per-role behaviours (#140). Each is read off the role
   * descriptor through `roles/role-behaviour.ts`, so these drive the REAL descriptors
   * — `roles/roles.test.ts` pins what they say; this pins what `ralph.sh` does with
   * it — except where a fence needs a credential no role declares yet, which
   * the harness declares for itself below.
   */
  const withRole = (role: string, name = 'tria') => {
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({ ...FIXTURE_CONFIG, loops: ['nova', { name, role }] }),
    );
    return work;
  };

  it('gives a sigil this role may not use the recovery turn, then stops as no-sigil', () => {
    // A triager opens no pull request, runs no local gate and has no phases, so
    // all three hand-backs are endings it cannot honestly reach. Read instead
    // of refused, each would have the supervisor wait for something that does
    // not exist — a PR it never opened, a host it never contends for.
    for (const sigil of ['<ralph>AWAIT_PR 7 ci</ralph>', '<ralph>AWAIT_HOST 7</ralph>', '<ralph>PHASE verify 7</ralph>']) {
      const run = runSupervisor(withRole('triager'), ['1'], {
        RALPH_LOOP_NAME: 'tria',
        FAKE_SIGIL_SEQUENCE: `${sigil}|${sigil}`,
      });
      expect(run.status, `${sigil} did not stop the loop`).toBe(1);
      expect(run.stdout).toContain('ended cleanly without a sigil — recovering the missing sigil once');
      expect(run.stdout).toContain('ended without a sigil — stopping for safety');
      // And none of the machinery that sigil names was entered.
      expect(run.argv.some((line) => line.includes('ci/pr-wait.ts') || line.includes('ci/merge-wait.ts'))).toBe(false);
      expect(run.argv.some((line) => line.includes('host-lease.ts acquire'))).toBe(false);
      expect(run.argv.some((line) => line.includes('phase.ts boundary'))).toBe(false);
      // Exactly two model turns: the iteration and its one recovery.
      expect(run.argv.filter((line) => line.startsWith('claude run-id='))).toHaveLength(2);
    }
  });

  it('refuses a sigil outside the role when it falls back to the old patterns too', () => {
    const run = runSupervisor(withRole('triager'), ['1'], {
      RALPH_LOOP_NAME: 'tria',
      FAKE_ENDING: 'fail',
      FAKE_SIGIL_SEQUENCE: '<ralph>AWAIT_PR 7 ci</ralph>|<ralph>DONE</ralph>',
    });
    expect(run.status, run.stdout).toBe(0);
    expect(run.stdout).toContain('recovering the missing sigil once');
    expect(run.argv.some((line) => line.includes('ci/pr-wait.ts'))).toBe(false);
  });

  it('settles a sigil the role may use, and only recovers the ones it may not', () => {
    const ok = runSupervisor(withRole('triager'), ['1'], {
      RALPH_LOOP_NAME: 'tria',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(ok.status).toBe(0);
    expect(ok.stdout).not.toContain('recovering the missing sigil');
    expect(ok.argv.filter((line) => line.startsWith('claude run-id='))).toHaveLength(1);
  });

  it("handles a ci-doctor's COMPLETE as a missing sigil, not as a drained backlog", () => {
    // A doctor watches a branch that is never "drained", so the one ending
    // that retires a loop is not its to use. The danger is specific: read as
    // COMPLETE this would retire a loop whose subject is still red.
    const run = runSupervisor(withRole('ci-doctor', 'doco'), ['1'], {
      RALPH_LOOP_NAME: 'doco',
      FAKE_GATE_OUTPUT: workAnswer('build 4821 on main is red', {}, 'ci-doctor-gate'),
      FAKE_SIGIL_SEQUENCE: '<ralph>COMPLETE</ralph>|<ralph>COMPLETE</ralph>',
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('recovering the missing sigil once');
    expect(run.stdout).not.toContain('backlog drained');
    // A coder's COMPLETE is untouched by any of this.
    const coder = runSupervisor(withRole('ci-doctor', 'doco'), ['1'], {
      RALPH_LOOP_NAME: 'nova',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });
    expect(coder.status).toBe(0);
    expect(coder.stdout).toContain('backlog drained');
  });

  it('offers the recovery turn only the endings the role may use', () => {
    const run = runSupervisor(withRole('triager'), ['1'], {
      RALPH_LOOP_NAME: 'tria',
      FAKE_SIGIL_SEQUENCE: 'no sigil at all|<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    const recovery = run.argv.find((line) => line.includes('--resume') && line.includes('only recovery turn'));
    expect(recovery).toBeDefined();
    expect(recovery).not.toContain('<ralph>AWAIT_PR');
    expect(recovery).not.toContain('<ralph>COMPLETE');
    expect(recovery).toContain('<ralph>RETRY_LATER</ralph>');
  });

  it('never enters the phase machinery for a role whose phases are off', () => {
    const work = withRole('triager');
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'tria',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    // No resume probe, no ledger, no boundary — and no ledger directory either,
    // which is what a later iteration would read as an interrupted ticket.
    expect(run.argv.some((line) => line.includes('prompts/phase-prompt.ts'))).toBe(false);
    // The module is still asked how the turn ended (#1263), as for every role,
    // and for nothing else.
    const asked = run.argv.filter((line) => line.includes('loop/phase.ts'));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('loop/phase.ts ending ');
    expect(existsSync(join(work.root, '.ralph', 'logs', 'phases'))).toBe(false);
    // And no record claims a phase. This is the assertion that can fail: the
    // fixture has no ledger and no claim, so `phase_resume` would return early
    // whether the guard were there or not — while `--phase` is passed from
    // `ITERATION_PHASE`, which the guard is the only thing that leaves empty.
    // It is load-bearing too: `loop/loop-state.ts` throws on an empty `--phase` and
    // `record` swallows it, so a regression here would silently drop a
    // phaseless role's whole timeline.
    const records = (from: Run): string[] => from.argv.filter((line) => line.includes('loop-state.ts record'));
    expect(records(run).length).toBeGreaterThan(0);
    expect(records(run).filter((line) => line.includes('--phase'))).toEqual([]);

    // A coder's records still carry one, from the same code path.
    const coder = runSupervisor(withRole('triager'), ['1'], {
      RALPH_LOOP_NAME: 'nova',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(records(coder).some((line) => line.includes('--phase select'))).toBe(true);
  });

  /**
   * The pr-medic's orchestrator rails (#247): its session is denied a raw
   * `git push` so `pr-medic/push.ts` is its one route to the operator's
   * branch. What has to hold as much as that is that no OTHER role's session
   * changes at all.
   */
  const withMedic = () => {
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({
        ...FIXTURE_CONFIG,
        loops: ['nova', { name: 'tria', role: 'triager' }, { name: 'doco', role: 'ci-doctor' }, { name: 'medi', role: 'pr-medic' }],
        prMedic: { branches: ['felipearosr/*'] },
      }),
    );
    return work;
  };
  const sessionArgv = (run: Run): string[] =>
    run.argv.filter((line) => line.startsWith('claude argv=')).map((line) => line.replace('claude argv=', ''));

  it("hands the pr-medic's and the ci-doctor's sessions their own rails, and every other role's session the harness rails", () => {
    const work = withMedic();
    const medic = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'medi',
      FAKE_GATE_OUTPUT: workAnswer('PR #2197 is red (buildkite/loggd)', { watchPr: 2197, intake: { pr: '2197', reason: 'red (buildkite/loggd)' } }, 'pr-medic-gate'),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(medic.status).toBe(0);
    expect(sessionArgv(medic)).toHaveLength(1);
    expect(sessionArgv(medic)[0]).toContain(`--settings ${join(work.home, 'pr-medic', 'orchestrator-settings.json')}`);
    // A role file REPLACES the harness one, so the medic carries exactly one
    // `--settings` and it is not the harness file. Claude Code takes the last
    // of two, so handing it both would silently drop one file's rules — which
    // is the whole reason the medic's file repeats them.
    expect(sessionArgv(medic)[0]).not.toContain('runners/claude-orchestrator-settings.json');
    expect(sessionArgv(medic)[0]?.match(/--settings/g) ?? []).toHaveLength(1);

    // The ci-doctor carries a file of its own too (#277), in place of the
    // harness file, and so exactly one `--settings`.
    const doctorWork = withMedic();
    const doctor = runSupervisor(doctorWork, ['1'], {
      RALPH_LOOP_NAME: 'doco',
      FAKE_GATE_OUTPUT: workAnswer('build 4821 on main is red', {}, 'ci-doctor-gate'),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(doctor.status).toBe(0);
    expect(sessionArgv(doctor)).toHaveLength(1);
    expect(sessionArgv(doctor)[0]).toContain(`--settings ${join(doctorWork.home, 'ci-doctor', 'orchestrator-settings.json')}`);
    expect(sessionArgv(doctor)[0]).not.toContain('runners/claude-orchestrator-settings.json');
    expect(sessionArgv(doctor)[0]?.match(/--settings/g) ?? []).toHaveLength(1);

    for (const [loop, gate] of [
      ['nova', workAnswer('frontier ticket #612 — dup rows', { ticket: 612 })],
      ['tria', workAnswer('3 issues to triage', {}, 'triage-gate')],
    ] as const) {
      // Its own scratch harness, so the path asserted below is this run's.
      const roleWork = withMedic();
      const run = runSupervisor(roleWork, ['1'], { RALPH_LOOP_NAME: loop, FAKE_GATE_OUTPUT: gate, FAKE_SIGIL: '<ralph>DONE</ralph>' });
      expect(run.status).toBe(0);
      expect(sessionArgv(run)).toHaveLength(1);
      expect(sessionArgv(run)[0]).toContain(`--settings ${join(roleWork.home, 'runners/claude-orchestrator-settings.json')}`);
      expect(sessionArgv(run)[0]).not.toContain('pr-medic/orchestrator-settings.json');
      expect(sessionArgv(run)[0]).not.toContain('ci-doctor/orchestrator-settings.json');
      expect(sessionArgv(run)[0]?.match(/--settings/g) ?? []).toHaveLength(1);
    }
  });

  const CLERK_BATCH = workAnswer(
    '1 settled report in C0TESTCHAN1 (batch-1760961660.000100, attempt 1) — oldest https://example.slack.com/archives/C0TESTCHAN1/p1760961660000100',
    { intake: { kind: 'report-batch' } },
    'clerk-gate',
  );

  it("runs a clerk's iteration on its batch under its own rails, holding no Slack or Jira credential", () => {
    // One clerk iteration through the supervisor (felipearos/ralph#318): the
    // gate's batch line reaches the session as its case, the session runs under
    // the clerk's rails rather than the harness's, and both clerk tokens are
    // stripped from it by name whatever the manager injects.
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({
        ...FIXTURE_CONFIG,
        loops: ['nova', { name: 'clara', role: 'clerk' }],
        appLabels: { backoffice: 'acme-backoffice', pwa: 'acme-pwa' },
        clerk: { channel: 'C0TESTCHAN1', jira: { site: 'example.atlassian.net', project: 'OA' } },
      }),
    );
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'clara',
      RALPH_CLERK_SLACK_TOKEN: 'xoxb-clerk-test-0123456789',
      RALPH_CLERK_JIRA_TOKEN: 'clerk@example.com:jira-test-0123456789',
      FAKE_GATE_OUTPUT: CLERK_BATCH,
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.argv.filter((line) => line.includes('clerk/gate.ts'))).toEqual(['ralph/clerk/gate.ts --once']);
    expect(run.argv).toContain('claude role=clerk');
    expect(run.argv).toContain(
      'claude case=1 settled report in C0TESTCHAN1 (batch-1760961660.000100, attempt 1) — oldest https://example.slack.com/archives/C0TESTCHAN1/p1760961660000100',
    );
    expect(sessionArgv(run)).toHaveLength(1);
    expect(sessionArgv(run)[0]).toContain(`--settings ${join(work.home, 'clerk', 'orchestrator-settings.json')}`);
    expect(sessionArgv(run)[0]?.match(/--settings/g) ?? []).toHaveLength(1);
    // Both tokens were in the supervisor's environment and passed their
    // checks; the session still holds neither.
    expect(run.stdout).toContain('RALPH_CLERK_SLACK_TOKEN is available to the intake gate');
    expect(run.stdout).toContain('RALPH_CLERK_JIRA_TOKEN is available to the intake gate');
    expect(run.argv).toContain('claude clerk-tokens=');
    expect(run.stdout + run.stderr).not.toContain('xoxb-clerk-test-0123456789');
  });

  it("reads a clerk's tokens by name from the project's scope, though its children run unwrapped", () => {
    // The clerk is given no secrets manager, and its tokens live only in the
    // configured Doppler scope: the supervisor must still read them by name and
    // hand them to the gate (#358). Before the fix it never asked, and every
    // real clerk loop refused to start with both tokens stored.
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({
        ...FIXTURE_CONFIG,
        loops: ['nova', { name: 'clara', role: 'clerk' }],
        appLabels: { backoffice: 'acme-backoffice', pwa: 'acme-pwa' },
        clerk: { channel: 'C0TESTCHAN1', jira: { site: 'example.atlassian.net', project: 'OA' } },
      }),
    );
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'clara',
      FAKE_CLERK_SLACK: 'xoxb-clerk-scope-0123456789',
      FAKE_CLERK_JIRA: 'clerk@example.com:jira-scope-0123456789',
      FAKE_GATE_OUTPUT: CLERK_BATCH,
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.argv).toContain('secrets get RALPH_CLERK_SLACK_TOKEN --plain -p loggd-web -c dev');
    expect(run.argv).toContain('secrets get RALPH_CLERK_JIRA_TOKEN --plain -p loggd-web -c dev');
    expect(run.stdout).toContain('RALPH_CLERK_SLACK_TOKEN is available to the intake gate');
    expect(run.stdout).toContain('RALPH_CLERK_JIRA_TOKEN is available to the intake gate');
    expect(run.stdout).not.toContain('is not in the secrets scope');
    // Still no application environment: nothing runs under `doppler run`.
    expect(run.argv.some((line) => line.startsWith('run '))).toBe(false);
    expect(run.argv).toContain('claude clerk-tokens=');
    expect(run.stdout + run.stderr).not.toContain('xoxb-clerk-scope-0123456789');
  });

  it("waits through a locked keyring and re-reads the clerk's tokens rather than refusing to start", () => {
    // 2026-10-29: the boot-time reconciler started clara before the login
    // keyring unlocked; both reads failed, the tokens were taken as absent,
    // the preflight denied, and the 09:00 KPI report never went out.
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({
        ...FIXTURE_CONFIG,
        loops: ['nova', { name: 'clara', role: 'clerk' }],
        appLabels: { backoffice: 'acme-backoffice', pwa: 'acme-pwa' },
        clerk: { channel: 'C0TESTCHAN1', jira: { site: 'example.atlassian.net', project: 'OA' } },
      }),
    );
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'clara',
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
      FAKE_DOPPLER_LOCKED_READS: '2',
      FAKE_PREFLIGHT_SEES_UNREAD: '1',
      FAKE_CLERK_SLACK: 'xoxb-clerk-scope-0123456789',
      FAKE_CLERK_JIRA: 'clerk@example.com:jira-scope-0123456789',
      FAKE_GATE_OUTPUT: CLERK_BATCH,
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('RALPH_CLERK_SLACK_TOKEN could not be read from Doppler (Doppler Error: failed to unlock correct collection');
    expect(run.stdout).not.toContain('is not in the secrets scope');
    // One wait, then each token read a second time and proved.
    expect(run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--event preflight-wait'))).toHaveLength(1);
    expect(run.argv.filter((l) => l === 'secrets get RALPH_CLERK_SLACK_TOKEN --plain -p loggd-web -c dev')).toHaveLength(2);
    expect(run.stdout).toContain('RALPH_CLERK_SLACK_TOKEN is available to the intake gate');
    expect(run.stdout).toContain('RALPH_CLERK_JIRA_TOKEN is available to the intake gate');
    expect(run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--event preflight-denied'))).toHaveLength(0);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    expect(run.stdout + run.stderr).not.toContain('xoxb-clerk-scope-0123456789');
  });

  /**
   * A sentinel's Sentry token is checked by no preflight, so a keyring still
   * locked at boot left the gate polling tokenless all night (#759). The gate
   * now hands back after a tokenless poll, and the supervisor reads the token
   * again between polls — without spawning an iteration for the hand-back.
   */
  const SENTINEL_CONFIG = {
    ...FIXTURE_CONFIG,
    loops: ['nova', { name: 'senti', role: 'sentinel' }],
    sentinel: { reporter: { kind: 'sentry', org: 'acme', project: 'web', environment: 'production' } },
  };
  const SENTINEL_REREAD = gateAnswer('sentinel-gate: secret re-read due — handing back to the supervisor — poll again in 1s', {
    outcome: 'secret-reread',
    wait: 1,
    poll: 1,
  });
  const SENTRY_WEB_1 = workAnswer('sentry issue WEB-1', { intake: { reporter: 'sentry', issue_id: 'WEB-1' } }, 'sentinel-gate');
  const SENTINEL_TOKEN = 'sntrys_sentinel-test-0123456789';

  it("re-reads a sentinel's token Doppler could not hand over, between gate polls", () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'config.json'), JSON.stringify(SENTINEL_CONFIG));
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'senti',
      // Wide, so the rate-limited re-read before an ask never fires within
      // the test: only the hand-back's forced one does, and its sleep is the
      // line's `poll again in 1s`, not this interval (#759).
      RALPH_WAIT_FOR_WORK: '30',
      FAKE_DOPPLER_LOCKED_READS: '1',
      FAKE_SENTINEL_SENTRY: SENTINEL_TOKEN,
      FAKE_GATE_FIRST_OUTPUT: SENTINEL_REREAD,
      FAKE_GATE_OUTPUT: SENTRY_WEB_1,
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('RALPH_SENTINEL_SENTRY_TOKEN could not be read from Doppler (Doppler Error: failed to unlock correct collection');
    expect(run.argv.filter((l) => l === 'secrets get RALPH_SENTINEL_SENTRY_TOKEN --plain -p loggd-web -c dev')).toHaveLength(2);
    expect(run.stdout.split('RALPH_SENTINEL_SENTRY_TOKEN read on retry')).toHaveLength(2);
    // The first poll ran tokenless and handed back; the second had the token.
    expect(run.argv.filter((l) => l.startsWith('gate sentry-token='))).toEqual([
      'gate sentry-token=unset',
      'gate sentry-token=set',
    ]);
    // The hand-back spawned nothing: the one iteration is the work line's.
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    expect(run.stdout + run.stderr).not.toContain(SENTINEL_TOKEN);
  });

  it("withholds a sentinel's token its check refuses, and does not read it again", () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'config.json'), JSON.stringify(SENTINEL_CONFIG));
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'senti',
      RALPH_WAIT_FOR_WORK: '30',
      FAKE_SENTINEL_SENTRY: SENTINEL_TOKEN,
      FAKE_SENTINEL_CHECK_STATUS: '1',
      FAKE_GATE_FIRST_OUTPUT: SENTINEL_REREAD,
      FAKE_GATE_OUTPUT: SENTRY_WEB_1,
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('RALPH_SENTINEL_SENTRY_TOKEN withheld');
    expect(run.stdout).not.toContain('read on retry');
    // Withheld is not unread: nothing is left to read again.
    expect(run.argv.filter((l) => l === 'secrets get RALPH_SENTINEL_SENTRY_TOKEN --plain -p loggd-web -c dev')).toHaveLength(1);
    expect(run.argv.filter((l) => l.startsWith('gate sentry-token='))).toEqual([
      'gate sentry-token=unset',
      'gate sentry-token=unset',
    ]);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    expect(run.stdout + run.stderr).not.toContain(SENTINEL_TOKEN);
  });

  it("hands a PostHog sentinel the key stored on this host, and no Sentry token (#163)", () => {
    const work = scratchWorktree();
    const config = { ...SENTINEL_CONFIG, sentinel: { reporter: { kind: 'posthog', project: '4242' } } };
    writeFileSync(join(work.root, '.ralph', 'config.json'), JSON.stringify(config));
    // The host connector store (#160) and what it loads, run for real.
    for (const file of ['connectors/store.ts', 'sentinel/credentials.ts', 'reporter/sentry.ts', 'reporter/posthog.ts', 'reporter/evidence.ts', 'reporter/types.ts']) {
      mkdirSync(join(work.home, file, '..'), { recursive: true });
      cpSync(join(HARNESS, file), join(work.home, file));
    }
    const stored = join(process.env.XDG_CONFIG_HOME!, 'ralph', 'connectors', 'acme-web', 'posthog.json');
    mkdirSync(join(stored, '..'), { recursive: true });
    writeFileSync(stored, JSON.stringify({ token: SENTINEL_TOKEN }));
    chmodSync(stored, 0o600);
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'senti',
      RALPH_PROJECT_ID: 'acme-web',
      RALPH_WAIT_FOR_WORK: '30',
      FAKE_GATE_OUTPUT: workAnswer('posthog issue 01', { intake: { reporter: 'posthog', issue_id: '01' } }, 'sentinel-gate'),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    const gate = run.argv.filter((l) => l.startsWith('gate posthog-token=') || l.startsWith('gate sentry-token='));
    expect(gate).toContain('gate posthog-token=set');
    expect(gate.filter((l) => l.startsWith('gate posthog-token=')).every((l) => l === 'gate posthog-token=set')).toBe(true);
    expect(gate.filter((l) => l.startsWith('gate sentry-token=')).every((l) => l === 'gate sentry-token=unset')).toBe(true);
    expect(run.stdout + run.stderr).not.toContain(SENTINEL_TOKEN);
  });

  it("names why a Sentry token stored on this host was refused, rather than calling it out of scope", () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'config.json'), JSON.stringify(SENTINEL_CONFIG));
    // The host connector store (#160) and what it loads, run for real.
    for (const file of ['connectors/store.ts', 'sentinel/credentials.ts', 'reporter/sentry.ts', 'reporter/posthog.ts', 'reporter/evidence.ts', 'reporter/types.ts']) {
      mkdirSync(join(work.home, file, '..'), { recursive: true });
      cpSync(join(HARNESS, file), join(work.home, file));
    }
    // Readable by every user: the store refuses it, and the loop must say so.
    const stored = join(process.env.XDG_CONFIG_HOME!, 'ralph', 'connectors', 'acme-web', 'sentry.json');
    mkdirSync(join(stored, '..'), { recursive: true });
    writeFileSync(stored, JSON.stringify({ token: SENTINEL_TOKEN }));
    chmodSync(stored, 0o644);
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'senti',
      RALPH_PROJECT_ID: 'acme-web',
      RALPH_WAIT_FOR_WORK: '30',
      FAKE_GATE_OUTPUT: SENTRY_WEB_1,
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('no RALPH_SENTINEL_SENTRY_TOKEN (the sentry token stored on this host is refused: mode 644 lets other users read it');
    expect(run.stdout).not.toContain('RALPH_SENTINEL_SENTRY_TOKEN is not in the secrets scope');
    expect(run.argv.filter((l) => l.startsWith('gate sentry-token=')).every((l) => l === 'gate sentry-token=unset')).toBe(true);
    expect(run.stdout + run.stderr).not.toContain(SENTINEL_TOKEN);
  });

  /**
   * Every role, every target (#759): a coder's iteration-only Buildkite read
   * token and a ci-doctor's gate-only retry token are read again the same
   * way, and a re-read that passes reaches exactly the targets a startup read
   * would have.
   */
  const BUILDKITE_TOKEN = 'bkua_reread0123456789abcdef0123456789';
  const bkReads = (run: Run): string[] =>
    run.argv.filter((l) => l === 'secrets get RALPH_BUILDKITE_READ_TOKEN --plain -p loggd-web -c dev');

  it("re-reads a coder's iteration token before a later iteration, and that iteration has it", () => {
    const run = runSupervisor(scratchWorktree(), ['2'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_BUILDKITE_SECRET: BUILDKITE_TOKEN,
      // Locked until the first turn, which lasts past one poll interval, so
      // the next rate-limited re-read is due before the second iteration.
      FAKE_DOPPLER_LOCKED_UNTIL_TURN: '1',
      FAKE_TURN_DELAY: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('RALPH_BUILDKITE_READ_TOKEN could not be read from Doppler (Doppler Error: failed to unlock correct collection');
    expect(run.stdout).toContain('it is read again before the next gate poll or iteration.');
    expect(run.stdout.split('RALPH_BUILDKITE_READ_TOKEN read on retry — available to the iteration.')).toHaveLength(2);
    const seen = run.argv.filter((l) => l.startsWith('claude buildkite='));
    // The first iteration ran without it: `doppler run` injects the whole
    // scope, so this is the filter's `-u` at work. The last has it, which only
    // holds once a passing re-read takes that `-u` back out.
    expect(seen[0]).toBe('claude buildkite=');
    expect(seen.at(-1)).toBe(`claude buildkite=${BUILDKITE_TOKEN}`);
    expect(run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--event secret-reread'))).toHaveLength(1);
    expect(run.stdout + run.stderr).not.toContain(BUILDKITE_TOKEN);
  });

  it("never lifts a project's own withhold of a name when a re-read of it passes", () => {
    // The project's `secrets.withhold` names the token too: that `-u` is the
    // project's deny, so a passing re-read must leave it in the filter.
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({
        ...FIXTURE_CONFIG,
        secrets: { ...FIXTURE_CONFIG.secrets, withhold: [...FIXTURE_CONFIG.secrets.withhold, 'RALPH_BUILDKITE_READ_TOKEN'] },
      }),
    );
    const run = runSupervisor(work, ['2'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_BUILDKITE_SECRET: BUILDKITE_TOKEN,
      FAKE_DOPPLER_LOCKED_UNTIL_TURN: '1',
      FAKE_TURN_DELAY: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout.split('RALPH_BUILDKITE_READ_TOKEN read on retry')).toHaveLength(2);
    const seen = run.argv.filter((l) => l.startsWith('claude buildkite='));
    expect(seen).toHaveLength(2);
    expect(seen.every((l) => l === 'claude buildkite=')).toBe(true);
    expect(run.stdout + run.stderr).not.toContain(BUILDKITE_TOKEN);
  });

  it("recovers a ci-doctor's gate-only retry token through the gate's hand-back, for the gate alone", () => {
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({ ...FIXTURE_CONFIG, loops: ['nova', { name: 'doco', role: 'ci-doctor' }] }),
    );
    const token = 'bkua_retry0123456789abcdef0123456789';
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'doco',
      // Wide, as in the sentinel's: only the hand-back's forced re-read fires.
      RALPH_WAIT_FOR_WORK: '30',
      FAKE_RETRY_SECRET: token,
      FAKE_DOPPLER_LOCKED_READS: '1',
      FAKE_DOPPLER_LOCKED_NAME: 'RALPH_BUILDKITE_RETRY_TOKEN',
      FAKE_GATE_FIRST_OUTPUT: gateAnswer('ci-doctor-gate: secret re-read due — handing back to the supervisor — poll again in 1s', { outcome: 'secret-reread', wait: 1, poll: 1 }),
      FAKE_GATE_OUTPUT: workAnswer('build 4821 on main is red (unit, 3 cases)', {}, 'ci-doctor-gate'),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('RALPH_BUILDKITE_RETRY_TOKEN could not be read from Doppler');
    expect(run.stdout.split('RALPH_BUILDKITE_RETRY_TOKEN read on retry — available to the intake gate.')).toHaveLength(2);
    expect(run.argv.filter((l) => l.startsWith('gate retry-token='))).toEqual([
      'gate retry-token=unset',
      'gate retry-token=set',
    ]);
    // A gate secret, so the iteration never sees it, re-read or not.
    expect(run.argv.filter((l) => l.startsWith('claude retry-token='))).toEqual(['claude retry-token=unset']);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    expect(run.stdout + run.stderr).not.toContain(token);
  });

  it("hands an acting verifier's gate the Buildkite read token, by the config it fast-forwards to, and never its session (#606)", () => {
    const verifier = (mode: string) => ({
      ...FIXTURE_CONFIG,
      loops: ['nova', { name: 'veri', role: 'verifier' }],
      verifier: { productionUrl: 'https://app.example.com', deploy: { source: 'github-deployments' }, sentry: { org: 'acme', project: 'app' }, mode },
    });
    const start = (mode: string, base: string) => {
      const work = scratchWorktree();
      writeFileSync(join(work.root, '.ralph', 'config.json'), JSON.stringify(verifier(mode)));
      writeFileSync(join(work.home, 'prompts', 'verifier.md'), 'a stub verifier prompt\n');
      cpSync(join(HARNESS, 'verifier', 'orchestrator-settings.json'), join(work.home, 'verifier', 'orchestrator-settings.json'));
      const run = runSupervisor(work, ['1'], {
        RALPH_LOOP_NAME: 'veri',
        FAKE_HEAD: 'old111',
        FAKE_MAIN: 'new222',
        FAKE_BASE_CONFIG: JSON.stringify(verifier(base)),
        FAKE_BUILDKITE_SECRET: BUILDKITE_TOKEN,
        FAKE_GATE_OUTPUT: workAnswer('verifier check-in +1h of PR #12 (#184), deploy dpl_1', {}, 'verifier-gate'),
        FAKE_SIGIL: '<ralph>DONE</ralph>',
      });
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.argv.filter((l) => l.startsWith('claude buildkite='))).toEqual(['claude buildkite=']);
      expect(run.stdout + run.stderr).not.toContain(BUILDKITE_TOKEN);
      return run;
    };
    const promoted = start('observe', 'act');
    expect(promoted.argv).toContain('gate buildkite-token=set');
    expect(bkReads(promoted)).toHaveLength(1);
    const demoted = start('act', 'observe');
    expect(demoted.argv).toContain('gate buildkite-token=unset');
    expect(bkReads(demoted)).toEqual([]);
    expect(demoted.stdout).not.toContain('RALPH_BUILDKITE_READ_TOKEN');
  });

  it('reads a secret the scope does not hold exactly once', () => {
    const run = runSupervisor(scratchWorktree(), ['2'], {
      RALPH_WAIT_FOR_WORK: '1',
      // Past one poll interval, so a re-read would be due if it were unread.
      FAKE_TURN_DELAY: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('no RALPH_BUILDKITE_READ_TOKEN (RALPH_BUILDKITE_READ_TOKEN is not in the secrets scope)');
    expect(bkReads(run)).toHaveLength(1);
    expect(run.stdout).not.toContain('read on retry');
  });

  it('withholds a re-read token its check refuses, and never reads it a third time', () => {
    const run = runSupervisor(scratchWorktree(), ['3'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_BUILDKITE_SECRET: BUILDKITE_TOKEN,
      FAKE_DOPPLER_LOCKED_READS: '1',
      FAKE_BK_CHECK_STATUS: '3',
      FAKE_TURN_DELAY: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('RALPH_BUILDKITE_READ_TOKEN could not be read from Doppler');
    expect(run.stdout).toContain('RALPH_BUILDKITE_READ_TOKEN withheld: the Buildkite token is not read-only');
    expect(run.stdout).not.toContain('read on retry');
    expect(bkReads(run)).toHaveLength(2);
    expect(run.argv.filter((l) => l.startsWith('claude buildkite=')).every((l) => l === 'claude buildkite=')).toBe(true);
    expect(run.stdout + run.stderr).not.toContain(BUILDKITE_TOKEN);
  });

  /**
   * A check that could not ask its service (#653): on 2026-12-18 one refused
   * connection at boot withheld a good Buildkite token for the whole run.
   */
  const UNPROVED = 'RALPH_BUILDKITE_READ_TOKEN could not be checked (';

  it.each([
    ['could not reach its service', '75', 'Buildkite unreachable: ECONNREFUSED Bearer <redacted>'],
    ['timed out', '124', 'its check timed out'],
  ])('lists a secret whose check %s as unread, and hands it over once a later check passes', (_what, status, why) => {
    const run = runSupervisor(scratchWorktree(), ['2'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_BUILDKITE_SECRET: BUILDKITE_TOKEN,
      FAKE_BK_CHECK_OUTAGES: '1',
      FAKE_BK_CHECK_OUTAGE_STATUS: status,
      FAKE_PREFLIGHT_SEES_UNREAD: '1',
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(run.stdout).toContain(`${UNPROVED}${why}); it is given to nothing, and is checked again`);
    expect(run.stdout).not.toContain('withheld');
    // The preflight saw the name in the unread list and waited, once.
    expect(run.argv.filter((l) => l.includes('loop-state.ts record') && l.includes('--event preflight-wait'))).toHaveLength(1);
    expect(run.stdout.split('RALPH_BUILDKITE_READ_TOKEN read on retry — available to the iteration.')).toHaveLength(2);
    const seen = run.argv.filter((l) => l.startsWith('claude buildkite='));
    expect(seen).toHaveLength(2);
    expect(seen.every((l) => l === `claude buildkite=${BUILDKITE_TOKEN}`)).toBe(true);
    expect(run.stdout + run.stderr).not.toContain(BUILDKITE_TOKEN);
  });

  it('gives an unproved token to no iteration while its service stays down', () => {
    const run = runSupervisor(scratchWorktree(), ['2'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_BUILDKITE_SECRET: BUILDKITE_TOKEN,
      FAKE_BK_CHECK_OUTAGES: '99',
      FAKE_TURN_DELAY: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout.split(UNPROVED).length).toBeGreaterThan(2);
    const seen = run.argv.filter((l) => l.startsWith('claude buildkite='));
    expect(seen).toHaveLength(2);
    expect(seen.every((l) => l === 'claude buildkite=')).toBe(true);
    expect(run.argv).not.toContain('claude secrets-withheld=RALPH_BUILDKITE_READ_TOKEN');
    expect(run.argv).not.toContain('claude secrets-available=RALPH_BUILDKITE_READ_TOKEN');
    expect(run.stdout + run.stderr).not.toContain(BUILDKITE_TOKEN);
  });

  it('checks again a token the operator set in the environment, which no secrets manager holds', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_BUILDKITE_READ_TOKEN: BUILDKITE_TOKEN,
      FAKE_BK_CHECK_OUTAGES: '1',
      FAKE_PREFLIGHT_SEES_UNREAD: '1',
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(run.stdout).toContain(UNPROVED);
    expect(run.stdout.split('RALPH_BUILDKITE_READ_TOKEN read on retry')).toHaveLength(2);
    expect(bkReads(run)).toEqual([]);
    expect(run.argv.filter((l) => l.startsWith('claude buildkite='))).toEqual([`claude buildkite=${BUILDKITE_TOKEN}`]);
    expect(run.stdout + run.stderr).not.toContain(BUILDKITE_TOKEN);
  });

  it("gives a ci-doctor's gate neither Buildkite token while Buildkite is down, then both", () => {
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({ ...FIXTURE_CONFIG, loops: ['nova', { name: 'doco', role: 'ci-doctor' }] }),
    );
    const retry = 'bkua_retry0123456789abcdef0123456789';
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'doco',
      RALPH_WAIT_FOR_WORK: '30',
      FAKE_BUILDKITE_SECRET: BUILDKITE_TOKEN,
      FAKE_RETRY_SECRET: retry,
      FAKE_BK_CHECK_OUTAGES: '2',
      FAKE_GATE_FIRST_OUTPUT: gateAnswer('ci-doctor-gate: secret re-read due — handing back to the supervisor — poll again in 1s', { outcome: 'secret-reread', wait: 1, poll: 1 }),
      FAKE_GATE_OUTPUT: workAnswer('build 4821 on main is red (unit, 3 cases)', {}, 'ci-doctor-gate'),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(run.argv.filter((l) => l.startsWith('gate retry-token='))).toEqual(['gate retry-token=unset', 'gate retry-token=set']);
    // The read token is the session's too, once proved.
    expect(run.argv.filter((l) => l.startsWith('claude buildkite='))).toEqual([`claude buildkite=${BUILDKITE_TOKEN}`]);
    expect(run.argv.filter((l) => l.startsWith('claude retry-token='))).toEqual(['claude retry-token=unset']);
    expect(run.stdout + run.stderr).not.toContain(BUILDKITE_TOKEN);
    expect(run.stdout + run.stderr).not.toContain(retry);
  });

  it('withholds a token its service refuses once it answers, and does not check it a third time', () => {
    const run = runSupervisor(scratchWorktree(), ['3'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_BUILDKITE_SECRET: BUILDKITE_TOKEN,
      FAKE_BK_CHECK_OUTAGES: '1',
      FAKE_BK_CHECK_STATUS: '2',
      FAKE_TURN_DELAY: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(UNPROVED);
    expect(run.stdout).toContain('RALPH_BUILDKITE_READ_TOKEN withheld: ');
    expect(run.stdout + run.stderr).not.toContain(BUILDKITE_TOKEN);
    expect(bkReads(run)).toHaveLength(2);
    expect(run.argv.filter((l) => l.startsWith('claude buildkite=')).every((l) => l === 'claude buildkite=')).toBe(true);
  });

  /**
   * The clerk's code-context iterations (felipearos/ralph#499): a case the gate
   * hands as `code context <KEY> (<apps>)` runs the code-context prompt on the
   * lineup's `code-context` model, under the clerk's own rails; a report batch
   * runs exactly as before, even right after one.
   */
  const CLERK_EXPORTS = [
    "export RALPH_MODEL_ORCHESTRATOR='claude-opus-5'",
    "export RALPH_RUNNER_ORCHESTRATOR='claude'",
    "export RALPH_MODEL_CODE_CONTEXT='claude-opus-5-5'",
    "export RALPH_RUNNER_CODE_CONTEXT='claude'",
    "export RALPH_MODEL_ORCHESTRATOR_EFFORT='medium'",
    "export RALPH_MODEL_CODE_CONTEXT_EFFORT='high'",
    "export RALPH_MODEL_STAGE_VARS='RALPH_MODEL_ORCHESTRATOR RALPH_MODEL_CODE_CONTEXT'",
    "export RALPH_RUNNER_STAGE_VARS='RALPH_RUNNER_ORCHESTRATOR RALPH_RUNNER_CODE_CONTEXT'",
  ].join('\n');
  const CODE_CONTEXT_CASE = workAnswer('code context OAI-62 (pwa)', { intake: { kind: 'code-context', ticket_key: 'OAI-62' } }, 'clerk-gate');
  const clerkWork = (template = true) => {
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({
        ...FIXTURE_CONFIG,
        loops: ['nova', { name: 'clara', role: 'clerk' }],
        appLabels: { backoffice: 'acme-backoffice', pwa: 'acme-pwa' },
        clerk: { channel: 'C0TESTCHAN1', jira: { site: 'example.atlassian.net', project: 'OA' } },
      }),
    );
    if (template) writeFileSync(join(work.home, 'prompts', 'clerk-code-context.md'), 'a stub code-context prompt\n');
    return work;
  };
  const clerkEnv = (env: Record<string, string>) => ({
    RALPH_LOOP_NAME: 'clara',
    RALPH_CLERK_SLACK_TOKEN: 'xoxb-clerk-test-0123456789',
    RALPH_CLERK_JIRA_TOKEN: 'clerk@example.com:jira-test-0123456789',
    FAKE_LINEUP_EXPORTS: CLERK_EXPORTS,
    FAKE_SIGIL: '<ralph>DONE</ralph>',
    ...env,
  });

  it("runs a clerk's code-context case on its own prompt and model, and the next report batch on the clerk's", () => {
    const work = clerkWork();
    const run = runSupervisor(work, ['2'], clerkEnv({ FAKE_GATE_FIRST_OUTPUT: CODE_CONTEXT_CASE, FAKE_GATE_OUTPUT: CLERK_BATCH }));
    expect(run.status).toBe(0);
    const [codeContext, batch] = sessionArgv(run);
    expect(sessionArgv(run)).toHaveLength(2);
    expect(run.argv).toContain('claude case=code context OAI-62 (pwa)');
    const rails = `--settings ${join(work.home, 'clerk', 'orchestrator-settings.json')}`;

    expect(codeContext).toContain('-p rendered:a stub code-context prompt');
    expect(codeContext).toContain(`--model claude-opus-5-5 --effort high ${rails}`);
    expect(codeContext).not.toContain('a stub clerk prompt');
    expect(codeContext?.match(/--settings/g) ?? []).toHaveLength(1);
    expect(run.stdout).toContain('iteration 1 is code context OAI-62 — prompts/clerk-code-context.md on claude-opus-5-5 (effort high).');

    // The batch after it is untouched: the clerk's prompt, model and rails.
    expect(batch).toContain('-p rendered:a stub clerk prompt');
    expect(batch).toContain(`--model claude-opus-5 --effort medium ${rails}`);
    expect(batch).not.toContain('claude-opus-5-5');
    expect(batch).not.toContain('code-context prompt');
    expect(run.stdout).not.toContain('iteration 2 is code context');
    // Named in the models line like every other stage, hyphen and all.
    expect(run.stdout).toContain('models — orchestrator claude-opus-5 on claude, code-context claude-opus-5-5 on claude');
    expect(run.stdout + run.stderr).not.toContain('xoxb-clerk-test-0123456789');
  });

  it("keeps a code-context iteration's recovery turn on the code-context model, with its own menu of endings", () => {
    const work = clerkWork();
    const run = runSupervisor(work, ['1'], clerkEnv({
      FAKE_GATE_OUTPUT: CODE_CONTEXT_CASE,
      FAKE_FIRST_SIGIL: 'no sigil',
      FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
    }));
    expect(run.status).toBe(0);
    const [first, recovery] = sessionArgv(run);
    expect(sessionArgv(run)).toHaveLength(2);
    expect(first).toContain('--model claude-opus-5-5 --effort high');
    expect(recovery).toContain('--model claude-opus-5-5 --effort high');
    expect(recovery).toContain('--resume');
    expect(recovery).toContain('You read the code behind one filed ticket and write one result file');
    expect(recovery).not.toContain('every report in the batch gets an entry');
  });

  it('runs a code-context case as a clerk iteration, with a warning, when its prompt cannot be rendered', () => {
    // Fail soft: the clerk still starts and still files reports.
    const work = clerkWork(false);
    const run = runSupervisor(work, ['1'], clerkEnv({ FAKE_GATE_OUTPUT: CODE_CONTEXT_CASE }));
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('code context is off for this run: prompts/clerk-code-context.md could not be rendered (models: cannot read');
    expect(run.stdout).toContain('the gate handed a code-context case (code context OAI-62 (pwa)), but code context is off for this run; running it as a clerk iteration.');
    expect(sessionArgv(run)).toHaveLength(1);
    expect(sessionArgv(run)[0]).toContain('-p rendered:a stub clerk prompt');
    expect(sessionArgv(run)[0]).toContain('--model claude-opus-5 --effort medium');
    expect(sessionArgv(run)[0]).not.toContain('claude-opus-5-5');
  });

  /**
   * The clerk's gate on the gate runner (#322) describes its work as fields:
   * `intake.kind` and, for a code-context case, `intake.ticket_key`. A case is
   * chosen from them, whatever its text says; one with no outcome file is no
   * verdict at all (#325), and runs no session.
   */

  it("chooses a described clerk case's code-context session from its fields, not its case text", () => {
    const run = runSupervisor(clerkWork(), ['1'], clerkEnv({
      FAKE_GATE_OUTPUT: workAnswer('a case worded any way at all', { intake: { kind: 'code-context', ticket_key: 'OAI-77' } }, 'clerk-gate'),
    }));
    expect(run.status).toBe(0);
    expect(run.argv).toContain('gate outcome-file=set');
    expect(sessionArgv(run)).toHaveLength(1);
    expect(sessionArgv(run)[0]).toContain('-p rendered:a stub code-context prompt');
    expect(sessionArgv(run)[0]).toContain('--model claude-opus-5-5 --effort high');
    expect(run.stdout).toContain('iteration 1 is code context OAI-77 — prompts/clerk-code-context.md on claude-opus-5-5 (effort high).');
  });

  it("runs a described report batch as a clerk iteration even when its case text reads like code context", () => {
    const run = runSupervisor(clerkWork(), ['1'], clerkEnv({
      FAKE_GATE_OUTPUT: workAnswer('code context OAI-62 (pwa)', { intake: { kind: 'report-batch' } }, 'clerk-gate'),
    }));
    expect(run.status).toBe(0);
    expect(sessionArgv(run)).toHaveLength(1);
    expect(sessionArgv(run)[0]).toContain('-p rendered:a stub clerk prompt');
    expect(sessionArgv(run)[0]).not.toContain('claude-opus-5-5');
    expect(run.stdout).not.toContain('is code context');
  });

  it("never reads a code-context case out of the line when the gate wrote no outcome file (#325)", () => {
    // A line with no outcome file, as a gate from before the runner printed
    // it: no verdict, so the bounded retry and then a stop, never a session.
    const run = runSupervisor(clerkWork(), ['1'], clerkEnv({
      RALPH_GATE_RETRY_MAX: '2',
      RALPH_GATE_RETRY_SECONDS: '1',
      RALPH_GATE_RETRY_MAX_SECONDS: '1',
      FAKE_GATE_OUTPUT: gateAnswer('clerk-gate: work available — code context OAI-62 (pwa)'),
    }));
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('the intake gate did not reach a verdict (status 0) — retrying');
    expect(run.stdout).toContain('the intake gate failed to start; stopping.');
    expect(sessionArgv(run)).toHaveLength(0);
    expect(run.stdout).not.toContain('is code context');
  });

  it("runs a described code-context case as a clerk iteration, with a warning, when code context is off", () => {
    const run = runSupervisor(clerkWork(false), ['1'], clerkEnv({
      FAKE_GATE_OUTPUT: workAnswer('code context OAI-77 (pwa)', { intake: { kind: 'code-context', ticket_key: 'OAI-77' } }, 'clerk-gate'),
    }));
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('but code context is off for this run; running it as a clerk iteration.');
    expect(sessionArgv(run)).toHaveLength(1);
    expect(sessionArgv(run)[0]).toContain('-p rendered:a stub clerk prompt');
    expect(sessionArgv(run)[0]).not.toContain('claude-opus-5-5');
  });

  it("never renders the code-context prompt, or switches on its case text, for a role that is not the clerk", () => {
    const work = clerkWork();
    const run = runSupervisor(work, ['1'], { FAKE_GATE_OUTPUT: workAnswer('code context OAI-62 (pwa)') });
    expect(run.status).toBe(0);
    expect(run.argv.some((line) => line.includes('clerk-code-context.md'))).toBe(false);
    expect(sessionArgv(run)[0]).toContain('-p rendered:a stub prompt');
    expect(sessionArgv(run)[0]).toContain('--model claude-opus-5 ');
  });

  /**
   * The harness-wide rails (#300): the orchestrator session reads untrusted
   * ticket text and the project's secrets CLI is still authenticated on the
   * host, so every claude orchestrator carries
   * `runners/claude-orchestrator-settings.json` — on EVERY turn, because a resumed
   * session that dropped the flag would read the next ticket unrailed.
   */
  it('carries the harness orchestrator rails on every turn, a resumed one included', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      FAKE_FIRST_SIGIL: '<ralph>AWAIT_HOST 1604</ralph>',
      FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
      FAKE_HOST_LEASE_RESULT:
        '{"outcome":"granted","ticket":1604,"command":"bun run build twice","expiresAt":"2026-09-29T12:00:00Z","detail":"idle"}',
    });

    expect(run.status, run.stderr).toBe(0);
    const argv = sessionArgv(run);
    expect(argv).toHaveLength(2);
    expect(argv[1]).toContain('--resume');
    for (const turn of argv) {
      expect(turn).toContain(`--settings ${join(work.home, 'runners/claude-orchestrator-settings.json')}`);
    }
  });

  /**
   * `merge: "human"` (acme-pwa PR #41, 2026-10-26): a person merges, so the
   * orchestrator is denied `gh pr merge` on every turn, beside its rails. A
   * project that leaves `merge` out keeps the flag off its argv.
   */
  it('denies gh pr merge on every turn when a person merges, and only then', () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'config.json'), JSON.stringify({ ...FIXTURE_CONFIG, merge: 'human' }));
    const run = runSupervisor(work, ['1'], {
      FAKE_FIRST_SIGIL: '<ralph>AWAIT_HOST 1604</ralph>',
      FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
      FAKE_HOST_LEASE_RESULT:
        '{"outcome":"granted","ticket":1604,"command":"bun run build twice","expiresAt":"2026-09-29T12:00:00Z","detail":"idle"}',
    });

    expect(run.status, run.stderr).toBe(0);
    const argv = sessionArgv(run);
    expect(argv).toHaveLength(2);
    for (const turn of argv) expect(turn).toContain('--disallowedTools Bash(gh pr merge:*) Bash(gh pr merge *)');

    const loop = runSupervisor(scratchWorktree(), ['1'], { FAKE_FIRST_SIGIL: '<ralph>DONE</ralph>' });
    expect(loop.status, loop.stderr).toBe(0);
    expect(sessionArgv(loop)[0]).not.toContain('--disallowedTools');
  });

  /**
   * The ci-doctor enqueues its own pull request and never merges one (#277).
   * Under Mergify (the default, an absent `mergeMethod`) `gh pr merge` is no
   * part of its flow, so `ralph.sh` denies it; under `github-queue` that
   * command IS the queue command, so it stays open. A coder's session never
   * gets the flag from this.
   */
  it("denies a ci-doctor gh pr merge under the Mergify queue, and not under GitHub's", () => {
    const deny = '--disallowedTools Bash(gh pr merge:*) Bash(gh pr merge *)';
    const doctor = (mergeMethod?: string) => {
      const work = withMedic();
      if (mergeMethod) {
        const config = JSON.parse(readFileSync(join(work.root, '.ralph', 'config.json'), 'utf8')) as Record<string, unknown>;
        writeFileSync(join(work.root, '.ralph', 'config.json'), JSON.stringify({ ...config, mergeMethod }));
      }
      return work;
    };
    const session = (mergeMethod: string | undefined, loop: string, gate: string): string => {
      const run = runSupervisor(doctor(mergeMethod), ['1'], { RALPH_LOOP_NAME: loop, FAKE_GATE_OUTPUT: gate, FAKE_SIGIL: '<ralph>DONE</ralph>' });
      expect(run.status, run.stderr).toBe(0);
      expect(sessionArgv(run)).toHaveLength(1);
      return sessionArgv(run)[0] ?? '';
    };
    const DOCO = workAnswer('build 4821 on main is red', {}, 'ci-doctor-gate');

    expect(session(undefined, 'doco', DOCO)).toContain(deny);
    expect(session('mergify', 'doco', DOCO)).toContain(deny);
    expect(session('github-queue', 'doco', DOCO)).not.toContain('--disallowedTools');
    expect(session('direct', 'doco', DOCO)).not.toContain('--disallowedTools');
    expect(session(undefined, 'nova', workAnswer('frontier ticket #612 — dup rows', { ticket: 612 }))).not.toContain('--disallowedTools');
  });

  /**
   * With no `mergeMethod` the queue command is the prompt fragment's ENQUEUE
   * section, which may itself be `gh pr merge`: then the doctor keeps it. Prose
   * elsewhere in a fragment naming the command does not count (#277).
   */
  it("leaves a ci-doctor gh pr merge open when the fragment's ENQUEUE section is that command", () => {
    const deny = '--disallowedTools Bash(gh pr merge:*) Bash(gh pr merge *)';
    const DOCO = workAnswer('build 4821 on main is red', {}, 'ci-doctor-gate');
    const withFragment = (fragment: string): string => {
      const work = withMedic();
      writeFileSync(join(work.root, '.ralph', 'prompt.md'), fragment);
      const run = runSupervisor(work, ['1'], { RALPH_LOOP_NAME: 'doco', FAKE_GATE_OUTPUT: DOCO, FAKE_SIGIL: '<ralph>DONE</ralph>' });
      expect(run.status, run.stderr).toBe(0);
      expect(sessionArgv(run)).toHaveLength(1);
      return sessionArgv(run)[0] ?? '';
    };
    expect(withFragment('Project rules.\n<!-- ralph:section ENQUEUE -->\n```bash\ngh pr merge <pr>\n```\n')).not.toContain('--disallowedTools');
    expect(withFragment('Never run `gh pr merge` here.\n<!-- ralph:section ENQUEUE -->\n```bash\ngh pr comment <pr> --body "@mergifyio queue"\n```\n')).toContain(deny);
  });

  it('starts a codex orchestrator with no rails, saying so once, for a role that needs none', () => {
    const work = withMedic();
    // A real `codex` is needed here, unlike the refusal test below, because
    // this run is expected to reach the session rather than exit before it.
    writeExecutable(join(work.bin, 'codex'), [
      '#!/usr/bin/env python3',
      'import json, sys',
      'sys.stdin.read()',
      "print(json.dumps({'type': 'thread.started', 'thread_id': 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'}))",
      "print(json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': '<ralph>DONE</ralph>'}}))",
      "print(json.dumps({'type': 'turn.completed', 'usage': {'input_tokens': 100, 'cached_input_tokens': 40, 'output_tokens': 5}}))",
    ]);
    const run = runSupervisor(work, ['1'], {
      CODEX_HOME: work.root,
      RALPH_LOOP_NAME: 'nova',
      FAKE_LINEUP_EXPORTS: [
        "export RALPH_MODEL_ORCHESTRATOR='gpt-5.5'",
        "export RALPH_RUNNER_ORCHESTRATOR='codex'",
        "export RALPH_MODEL_STAGE_VARS='RALPH_MODEL_ORCHESTRATOR'",
        "export RALPH_RUNNER_STAGE_VARS='RALPH_RUNNER_ORCHESTRATOR'",
      ].join('\n'),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });

    // No settings file can be handed to codex, so it is not refused — the
    // prompt's rule is its fence, and the absence is said once rather than
    // being silent. Only a role that REQUIRES rails is refused (above).
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toContain('carries no settings rails');
    expect(run.argv.some((line) => line.includes('--settings'))).toBe(false);
  });

  it('refuses to start a claude orchestrator whose harness rails cannot be read', () => {
    const work = scratchWorktree();
    rmSync(join(work.home, 'runners/claude-orchestrator-settings.json'));
    const run = runSupervisor(work, ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('refusing to start: the orchestrator rails');
    expect(run.argv.some((line) => line.startsWith('claude argv='))).toBe(false);
  });

  it("does not let an operator's environment rail a role that declares no rails", () => {
    const work = withMedic();
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'nova',
      RALPH_ROLE_ORCHESTRATOR_SETTINGS: 'pr-medic/orchestrator-settings.json',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    // `roles/role-behaviour.ts` exports the name EMPTY for a role with none, so the
    // operator's value never reaches `--settings`; the coder gets the harness
    // rails, which is not the same thing as the medic's.
    expect(sessionArgv(run)[0]).toContain(`--settings ${join(work.home, 'runners/claude-orchestrator-settings.json')}`);
    expect(sessionArgv(run)[0]).not.toContain('pr-medic/orchestrator-settings.json');
  });

  it('refuses to start a pr-medic under an orchestrator runner that cannot carry its rails', () => {
    const run = runSupervisor(withMedic(), ['1'], {
      RALPH_LOOP_NAME: 'medi',
      FAKE_LINEUP_EXPORTS: [
        "export RALPH_MODEL_ORCHESTRATOR='gpt-5.5'",
        "export RALPH_RUNNER_ORCHESTRATOR='codex'",
        "export RALPH_MODEL_STAGE_VARS='RALPH_MODEL_ORCHESTRATOR'",
        "export RALPH_RUNNER_STAGE_VARS='RALPH_RUNNER_ORCHESTRATOR'",
      ].join('\n'),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("refusing to start: the pr-medic role's orchestrator must run under rails");
    expect(run.argv.some((line) => line.startsWith('claude ') || line.includes('runners/codex-orchestrator.py'))).toBe(false);
  });

  it('keeps the phase machinery for a role that has it', () => {
    const run = runSupervisor(withRole('ci-doctor', 'doco'), ['1'], {
      RALPH_LOOP_NAME: 'doco',
      FAKE_GATE_OUTPUT: workAnswer('build 4821 on main is red', {}, 'ci-doctor-gate'),
      FAKE_SIGIL_SEQUENCE: '<ralph>PHASE verify 7</ralph>|<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.argv.some((line) => line.includes('phase.ts boundary'))).toBe(true);
    expect(run.stdout).toContain('phase select → verify');
  });

  it('gives a role with no secrets no environment at all, and no env check', () => {
    const run = runSupervisor(withRole('triager'), ['1'], {
      RALPH_LOOP_NAME: 'tria',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_INJECTED_VALUE: 'withheld-value-0123456789',
      FAKE_BUILDKITE_SECRET: 'bkua_readonly0123456789abcdef0123456789',
    });
    expect(run.status).toBe(0);
    // `doppler run` never wraps a triager's children, so nothing is injected —
    // and the project's own env check is skipped with it, since with nothing
    // injected it would refuse every triager start over a DATABASE_URL no
    // triager uses.
    expect(run.argv.some((line) => line.startsWith('run '))).toBe(false);
    expect(run.argv).toContain('claude injected=');
    expect(run.argv).toContain('claude buildkite=');
    expect(run.argv.some((line) => line.includes('ci/bk-log.ts'))).toBe(false);
    expect(run.stderr).toContain('is given no application environment');
    // And it still ran: no environment is not "no iteration".
    expect(run.argv.filter((line) => line.startsWith('claude run-id='))).toHaveLength(1);
  });

  it("gives a gate secret to the role's gate alone, and never to any iteration", () => {
    // The harness declares a fake gate secret rather than borrowing the
    // doctor's retry token: what is under test is the supervisor's split, not
    // the descriptor's contents, which `roles/roles.test.ts` pins.
    const fake = 'fake-gate-token-0123456789';
    const gated = (work: ReturnType<typeof scratchWorktree>) => {
      cpSync(join(HARNESS, 'roles/role-behaviour.ts'), join(work.home, 'roles', 'role-behaviour.real.ts'));
      writeFileSync(
        join(work.home, 'roles/role-behaviour.ts'),
        [
          'import { exportLines } from "./role-behaviour.real";',
          'const role = process.argv[3] ?? "coder";',
          'console.log([...exportLines(role as never),',
          '  "export RALPH_ROLE_SECRETS=\'FAKE_GATE_TOKEN\'",',
          '  "export RALPH_ROLE_SECRETS_GATE=\'FAKE_GATE_TOKEN\'",',
          '  "export RALPH_ROLE_SECRETS_ITERATION=\'\'",',
          '  "export RALPH_ROLE_SECRET_CHECK_FAKE_GATE_TOKEN=\'fake-check.ts\'",',
          "].join(String.fromCharCode(10)));",
        ].join('\n'),
      );
      return work;
    };

    const run = runSupervisor(gated(scratchWorktree()), ['1'], {
      FAKE_GATE_CREDENTIAL: fake,
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    // Checked before it is handed anywhere.
    expect(run.argv).toContain('ralph/fake-check.ts');
    // The gate acts with it…
    expect(run.argv).toContain(`gate secret=${fake}`);
    // …and no model session sees it, even though `doppler run` injects the
    // whole scope into every child: the strip is what makes this true.
    expect(run.argv).toContain('claude gate-secret=');
    expect(run.argv).not.toContain(`claude gate-secret=${fake}`);
    expect(run.argv.some((line) => line.startsWith('run ') && line.includes('-u FAKE_GATE_TOKEN'))).toBe(true);
    // Never logged, in either direction.
    expect(run.stdout + run.stderr).not.toContain(fake);

    // A failed check withholds it from the gate too, not merely from the session.
    const refused = runSupervisor(gated(scratchWorktree()), ['1'], {
      FAKE_GATE_CREDENTIAL: fake,
      FAKE_CHECK_STATUS: '3',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(refused.status).toBe(0);
    expect(refused.argv).toContain('gate secret=');
    expect(refused.argv).not.toContain(`gate secret=${fake}`);
    expect(refused.stdout).toContain('FAKE_GATE_TOKEN withheld');
    // Stored and refused: withheld, never available. The preflight reads these
    // two lists to tell that apart from nothing being stored at all.
    expect(refused.argv).toContain('claude secrets-withheld=FAKE_GATE_TOKEN');
    expect(refused.argv).toContain('claude secrets-available=');
  });

  it('gives a host-lease secret to acquire and release alone (#90)', () => {
    // The agent-pause token can stop CI taking jobs: the supervisor's lease
    // wait uses it, and neither a model session nor the gate is handed it.
    const fake = 'fake-pause-token-0123456789';
    const work = scratchWorktree();
    cpSync(join(HARNESS, 'roles/role-behaviour.ts'), join(work.home, 'roles', 'role-behaviour.real.ts'));
    writeFileSync(
      join(work.home, 'roles/role-behaviour.ts'),
      [
        'import { exportLines } from "./role-behaviour.real";',
        'const role = process.argv[3] ?? "coder";',
        'console.log([...exportLines(role as never),',
        '  "export RALPH_ROLE_SECRETS=\'FAKE_GATE_TOKEN\'",',
        '  "export RALPH_ROLE_SECRETS_GATE=\'\'",',
        '  "export RALPH_ROLE_SECRETS_ITERATION=\'\'",',
        '  "export RALPH_ROLE_SECRETS_HOST_LEASE=\'FAKE_GATE_TOKEN\'",',
        '  "export RALPH_ROLE_SECRET_CHECK_FAKE_GATE_TOKEN=\'fake-check.ts\'",',
        "].join(String.fromCharCode(10)));",
      ].join('\n'),
    );

    const run = runSupervisor(work, ['1'], {
      FAKE_GATE_CREDENTIAL: fake,
      FAKE_FIRST_SIGIL: '<ralph>AWAIT_HOST 1604</ralph>',
      FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
      FAKE_HOST_LEASE_RESULT: '{"outcome":"granted","ticket":1604,"command":"bun run build twice","expiresAt":"2026-09-29T12:00:00Z","detail":"idle"}',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('FAKE_GATE_TOKEN is available to the host lease');
    expect(run.argv).toContain(`host-lease acquire secret=${fake}`);
    expect(run.argv).toContain(`host-lease release secret=${fake}`);
    expect(run.argv).not.toContain(`claude gate-secret=${fake}`);
    expect(run.argv).not.toContain(`gate secret=${fake}`);
    expect(run.argv.some((line) => line.startsWith('run ') && line.includes('-u FAKE_GATE_TOKEN'))).toBe(true);
    expect(run.stdout + run.stderr).not.toContain(fake);
  });

  it('reports a secret declared with no checker as withheld, not as missing', () => {
    // No role declares `check: null` today — the doctor's retry token was the
    // last one and #161 gave it a checker — but the supervisor's third answer
    // must keep working for the next secret declared ahead of its check, which
    // is what `loop/preflight.ts`'s `buildkite-retry` warning rests on. Fenced end
    // to end here because the reader's
    // own tests set the lists by hand: without this, narrowing the accumulator
    // to secrets that have a checker would leave the whole suite green while
    // the doctor silently went back to being told to store a token it has.
    const fake = 'fake-gate-token-0123456789';
    const work = scratchWorktree();
    cpSync(join(HARNESS, 'roles/role-behaviour.ts'), join(work.home, 'roles', 'role-behaviour.real.ts'));
    writeFileSync(
      join(work.home, 'roles/role-behaviour.ts'),
      [
        'import { exportLines } from "./role-behaviour.real";',
        'const role = process.argv[3] ?? "coder";',
        'console.log([...exportLines(role as never),',
        '  "export RALPH_ROLE_SECRETS=\'FAKE_GATE_TOKEN\'",',
        '  "export RALPH_ROLE_SECRETS_GATE=\'FAKE_GATE_TOKEN\'",',
        '  "export RALPH_ROLE_SECRETS_ITERATION=\'\'",',
        // The whole point: declared, in the scope, and with no check command.
        '  "export RALPH_ROLE_SECRET_CHECK_FAKE_GATE_TOKEN=\'\'",',
        "].join(String.fromCharCode(10)));",
      ].join('\n'),
    );

    const run = runSupervisor(work, ['1'], { FAKE_GATE_CREDENTIAL: fake, FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('FAKE_GATE_TOKEN has no check command yet, so it is withheld');
    expect(run.argv).toContain('claude secrets-withheld=FAKE_GATE_TOKEN');
    expect(run.argv).toContain('claude secrets-available=');
    // Withheld means withheld: the gate does not get it either.
    expect(run.argv).not.toContain(`gate secret=${fake}`);
    expect(run.stdout + run.stderr).not.toContain(fake);
  });

  it("strips another role's secret from a loop that declares none of it", () => {
    // The manager injects the whole scope into every child, so a credential a
    // coder never declared still reaches it unless it is stripped by name.
    const run = runSupervisor(scratchWorktree(), ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' });
    expect(run.status).toBe(0);
    expect(
      run.argv.some((line) => line.startsWith('run ') && line.includes('-u RALPH_BUILDKITE_RETRY_TOKEN')),
      "the doctor's retry token is not stripped from a coder",
    ).toBe(true);
    // And it is never read for a coder: it is not that role's to have.
    expect(run.argv.some((line) => line.includes('secrets get RALPH_BUILDKITE_RETRY_TOKEN'))).toBe(false);
  });

  it("restores the worktree a read-only role dirtied, and says so once", () => {
    const work = withRole('triager');
    const run = runSupervisor(work, ['1'], {
      RALPH_LOOP_NAME: 'tria',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_SESSION_WRITES: join(work.root, 'stray.txt'),
      FAKE_DIRTY: '?? stray.txt',
    });
    // Repaired, not fatal: a read-only role that wrote something has a prompt
    // bug, and stopping the run would leave the stray edit where the next loop
    // reads it.
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('left the worktree dirty');
    // The diff is saved BEFORE the restore, so the restore can never be the
    // thing that loses it.
    const saved = readdirSync(join(work.root, '.ralph', 'logs')).filter((f) => f.startsWith('triager-violation-'));
    expect(saved).toHaveLength(1);
    // The patch has the work in it. File existence alone is satisfied by the
    // shell redirection, so it would pass with the `git diff` dropped entirely.
    expect(readFileSync(join(work.root, '.ralph', 'logs', saved[0]!), 'utf8')).toContain('+stray');
    // Against the BASE REF: a role that wrongly committed has its work in a
    // commit, which `git diff HEAD` does not show — and the reset would then be
    // the thing that lost it.
    expect(run.argv).toContain('git diff origin/main');
    const order = run.argv.map((line, index) => ({ line, index }));
    const at = (prefix: string): number => order.find((entry) => entry.line.startsWith(prefix))?.index ?? -1;
    expect(at('git diff origin/main')).toBeGreaterThanOrEqual(0);
    // Saved before anything is restored, and DETACHED before the reset: a reset
    // on an attached HEAD rewrites the branch the role should merely have
    // abandoned.
    expect(at('git switch --detach origin/main')).toBeGreaterThan(at('git diff origin/main'));
    expect(at('git reset --hard origin/main')).toBeGreaterThan(at('git switch --detach origin/main'));
    expect(run.argv).toContain('git clean -fd');
    // And a human hears about it: a role breaking its own fence is worth an eye.
    expect(run.argv.some((line) => line.includes('push-notification.ts push --kind role-invariant'))).toBe(true);
  });

  /**
   * `withRole('triager')` over a REAL repository, for what the fake `git` has
   * only canned answers to: whether HEAD is behind the base or beside it, and
   * where it ends up. `session` is shell the session runs in the worktree
   * before it answers.
   */
  const inRealRepo = (session: string) => {
    const work = withRole('triager');
    const scratch = dirname(work.root);
    const origin = join(scratch, 'origin.git');
    const other = join(scratch, 'other-loop');
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    // The only config git reads here, so the host's (signing, hooks) cannot.
    const gitConfig = join(scratch, 'gitconfig');
    writeFileSync(gitConfig, '[user]\n\tname = Test\n\temail = test@example.org\n[init]\n\tdefaultBranch = main\n');
    writeExecutable(join(scratch, 'real-git'), [
      '#!/bin/sh',
      'unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR',
      `export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=${JSON.stringify(gitConfig)}`,
      `exec ${JSON.stringify(realGit)} "$@"`,
    ]);
    const git = (cwd: string, ...args: string[]): string => {
      const result = spawnSync(join(scratch, 'real-git'), args, { cwd, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
      return result.stdout.trim();
    };

    git(scratch, 'init', '--quiet', '--bare', origin);
    git(work.root, 'init', '--quiet');
    // Only `src/` is the project's: the fixture keeps its own files (argv.log,
    // `.ralph/`, its counters) in this directory, and the tree must start clean.
    writeFileSync(join(work.root, '.git', 'info', 'exclude'), '/*\n!/src/\n');
    mkdirSync(join(work.root, 'src'));
    writeFileSync(join(work.root, 'src', 'app.ts'), 'original\n');
    git(work.root, 'add', '-A');
    git(work.root, 'commit', '--quiet', '-m', 'start');
    git(work.root, 'remote', 'add', 'origin', origin);
    git(work.root, 'push', '--quiet', 'origin', 'main');
    git(work.root, 'switch', '--quiet', '--detach', 'origin/main');
    git(work.root, 'branch', '--quiet', '-D', 'main');
    git(scratch, 'clone', '--quiet', origin, other);
    const start = git(work.root, 'rev-parse', 'HEAD');

    writeExecutable(join(work.bin, 'git'), [
      '#!/bin/sh',
      `printf 'git %s\\n' "$*" >> ${JSON.stringify(join(work.root, 'argv.log'))}`,
      // The scratch harness is no repository, so its freshness check is skipped.
      `[ "$1 $2" = ${JSON.stringify(`-C ${work.home}`)} ] && exit 128`,
      '[ -n "${FAKE_ANCESTRY_FAILS:-}" ] && [ "$1 $2" = "merge-base --is-ancestor" ] && exit 128',
      '[ -n "${FAKE_SWITCH_FAILS:-}" ] && [ "$1" = switch ] && exit 1',
      `exec ${JSON.stringify(join(scratch, 'real-git'))} "$@"`,
    ]);
    renameSync(join(work.bin, 'claude'), join(work.bin, 'claude-answer'));
    writeExecutable(join(work.bin, 'claude'), [
      '#!/bin/sh',
      // A step that fails ends the session with no sigil, so the run's status
      // says so rather than the test passing over a violation never made.
      `( set -e; cd ${JSON.stringify(work.root)}`,
      session,
      // Another loop merges, and its fetch moves the ref this worktree shares.
      `cd ${JSON.stringify(other)}; echo moved > src/moved.ts; git add -A; git commit --quiet -m moved; git push --quiet origin main`,
      `cd ${JSON.stringify(work.root)}; git fetch --quiet origin`,
      ') >&2',
      // Not `( … ) || exit`: the left side of `||` runs with `set -e` ignored.
      '[ $? -eq 0 ] || exit 97',
      `exec ${JSON.stringify(join(work.bin, 'claude-answer'))} "$@"`,
    ]);

    const supervise = (env: Record<string, string> = {}) => {
      const run = runSupervisor(work, ['1'], { RALPH_LOOP_NAME: 'tria', FAKE_SIGIL: '<ralph>DONE</ralph>', ...env });
      const logs = join(work.root, '.ralph', 'logs');
      return {
        run,
        head: git(work.root, 'rev-parse', 'HEAD'),
        base: git(work.root, 'rev-parse', 'origin/main'),
        branch: git(work.root, 'branch', '--show-current'),
        dirty: git(work.root, 'status', '--porcelain'),
        patches: readdirSync(logs)
          .filter((f) => f.startsWith('triager-violation-'))
          .map((f) => readFileSync(join(logs, f), 'utf8')),
        event: run.argv.some((line) => line.includes('--event role-invariant')),
        push: run.argv.some((line) => line.includes('push --kind role-invariant')),
      };
    };
    return { start, supervise, git: (...args: string[]) => git(work.root, ...args) };
  };

  it('moves a clean, detached HEAD forward without a word when only the base moved (#628)', () => {
    const repo = inRealRepo('');
    const after = repo.supervise();

    expect(after.run.status).toBe(0);
    expect(after.base).not.toBe(repo.start);
    expect(after.head).toBe(after.base);
    expect(after.branch).toBe('');
    expect(after.dirty).toBe('');
    expect(after.patches).toEqual([]);
    expect(after.event).toBe(false);
    expect(after.push).toBe(false);
    expect(after.run.stdout).not.toContain('restored the checkout');
    expect(after.run.stdout).not.toContain('could not move the checkout');
  });

  it('says so, and reports no violation, when that move does not take', () => {
    const repo = inRealRepo('');
    const after = repo.supervise({ FAKE_SWITCH_FAILS: '1' });

    expect(after.run.status).toBe(0);
    expect(after.base).not.toBe(repo.start);
    expect(after.head).toBe(repo.start);
    expect(after.run.stdout).toContain(`could not move the checkout forward to origin/main; it stays at ${repo.start.slice(0, 12)}`);
    expect(after.patches).toEqual([]);
    expect(after.event).toBe(false);
    expect(after.push).toBe(false);
  });

  // `why` is the whole reason: a dirty tree on an older base says only that,
  // and never "left HEAD at" as well.
  it.each([
    { left: 'a tracked edit', session: 'echo edited > src/app.ts', why: /left the worktree dirty/, work: '+edited' },
    { left: 'an untracked file', session: 'echo stray > src/stray.ts', why: /left the worktree dirty/, work: '+stray' },
    {
      left: 'a branch with a commit',
      session: 'git switch --quiet -c tria/140-x; echo branched > src/branch.ts; git add -A; git commit --quiet -m branched',
      why: /left the checkout on tria\/140-x/,
      work: '+branched',
      branch: { name: 'tria/140-x', file: 'src/branch.ts', content: 'branched' },
    },
    {
      left: 'a branch with nothing on it',
      session: 'git switch --quiet -c tria/140-x',
      why: /left the checkout on tria\/140-x/,
      branch: { name: 'tria/140-x', file: 'src/app.ts', content: 'original' },
    },
    {
      left: 'a detached commit the base lacks',
      session: 'echo committed > src/own.ts; git add -A; git commit --quiet -m own',
      why: /left HEAD at [0-9a-f]{12} rather than origin\/main/,
      work: '+committed',
    },
  ])('still reports and restores $left when the base moved too', ({ session, why, work, branch }) => {
    const repo = inRealRepo(session);
    const after = repo.supervise();

    expect(after.run.status).toBe(0);
    expect(after.run.stdout).toMatch(new RegExp(`the triager ${why.source} — saved \\S+ and restored the checkout`));
    expect(after.patches).toHaveLength(1);
    if (work) expect(after.patches[0]).toContain(work);
    expect(after.event).toBe(true);
    expect(after.push).toBe(true);
    expect(after.base).not.toBe(repo.start);
    expect(after.head).toBe(after.base);
    expect(after.branch).toBe('');
    expect(after.dirty).toBe('');
    if (branch) expect(repo.git('show', `${branch.name}:${branch.file}`)).toBe(branch.content);
  });

  it('counts an ancestry it cannot read as the violation it always was', () => {
    const repo = inRealRepo('');
    const after = repo.supervise({ FAKE_ANCESTRY_FAILS: '1' });

    expect(after.run.status).toBe(0);
    expect(after.run.stdout).toContain(`left HEAD at ${repo.start.slice(0, 12)} rather than origin/main`);
    expect(after.patches).toHaveLength(1);
    expect(after.event).toBe(true);
    expect(after.push).toBe(true);
    expect(after.head).toBe(after.base);
  });

  it("reads being left on a branch as a violation too, and leaves a role with no invariant alone", () => {
    const onBranch = runSupervisor(withRole('triager'), ['1'], {
      RALPH_LOOP_NAME: 'tria',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_BRANCH: 'tria/140-something',
    });
    expect(onBranch.status).toBe(0);
    expect(onBranch.stdout).toContain('left the checkout on tria/140-something');
    expect(onBranch.argv).toContain('git switch --detach origin/main');

    // A coder's whole job is a branch with commits on it. Restoring THAT would
    // destroy the iteration's work, so a role with no invariant is never touched.
    const coder = runSupervisor(withRole('triager'), ['1'], {
      RALPH_LOOP_NAME: 'nova',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_BRANCH: 'nova/140-something',
      FAKE_DIRTY: ' M src/app.ts',
    });
    expect(coder.status).toBe(0);
    expect(coder.stdout).not.toContain('restored the checkout');
    expect(coder.argv.some((line) => line.startsWith('git reset --hard'))).toBe(false);
    expect(coder.argv.some((line) => line.includes('--kind role-invariant'))).toBe(false);
  });

  it("checks the claim race against the ROLE's own pick, not a coder's", () => {
    // A CHARACTERISATION test, not a change: `ralph.sh` takes the ticket from
    // whichever gate's outcome file it got (its `ticket` field, #325), so this
    // passes on `main` too and no production line in this branch touches it. Pinned
    // because #146 asks for the behaviour by name — a triager's gate probed
    // the triage bucket, so the ticket is a triage unit's, and a triager that
    // lost its unit to another loop must go back to the gate rather than count
    // a disagreement it never had. A future "re-ask the frontier here" would
    // silently re-ask the CODER's bucket, and this is what would fail.
    const run = runSupervisor(withRole('triager'), ['2'], {
      RALPH_LOOP_NAME: 'tria',
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
      FAKE_CLAIM_RACE: '0',
      FAKE_GATE_OUTPUT: workAnswer('frontier ticket #146 — Staff the tree', { ticket: 146 }),
    });
    expect(run.status).toBe(0);
    expect(run.argv.filter((l) => l.includes('claim-race.ts 146'))).not.toHaveLength(0);
    // Only the coder's gate knows `--claim` (#5); a triager's gets the argv it
    // always got, and its answer carries no `claimed`, so the race is asked.
    const roleGate = run.argv.filter((l) => l.startsWith('ralph/triage/gate.ts'));
    expect(roleGate).not.toHaveLength(0);
    expect(roleGate.some((l) => l.includes('--claim'))).toBe(false);
    expect(run.stdout).toContain('back to the gate; not counted as a disagreement.');
    expect(run.stdout).not.toContain('disagree persistently');
  }, 30_000);

  it('halts a role that does not hold at the gate after two disagreements, as before (#771)', () => {
    // A ci-doctor's gate does not hold, so even a holdable verdict is counted
    // from the first refusal and the record is never written.
    const work = withRole('ci-doctor', 'doco');
    const run = runSupervisor(work, ['20'], {
      RALPH_LOOP_NAME: 'doco',
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
      FAKE_GATE_OUTPUT: workAnswer('frontier ticket #1', {}, 'ci-doctor-gate'),
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('disagree persistently');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(2);
    expect(run.argv.some((l) => l.includes('claims/gate-verdict-store.ts'))).toBe(false);
  }, 30_000);

  it('never holds a role that runs no local gates behind the host lease', () => {
    const triager = runSupervisor(withRole('triager'), ['1'], {
      RALPH_LOOP_NAME: 'tria',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(triager.status).toBe(0);
    expect(triager.argv.some((line) => line.includes('claims/host-lease.ts'))).toBe(false);
    // A coder still takes its turn in the queue on every session.
    const coder = runSupervisor(withRole('triager'), ['1'], {
      RALPH_LOOP_NAME: 'nova',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(coder.argv.some((line) => line.includes('host-lease.ts turn-begin'))).toBe(true);
  });

  /**
   * The fallback is `ralph` — the loop that owns the tracker's original
   * labels — so it is the one default a broken identity must never reach. A
   * rafa worktree whose `.loop-name` turned unreadable would otherwise start
   * claiming `ralph-wip`, which is the single-label collision the file exists
   * to prevent, and it would do it without printing anything.
   */
  it('refuses a name file that exists but says nothing, rather than defaulting', () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'loop-name'), '   \n');

    const run = runSupervisor(work, ['1']);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('is empty');
    expect(loopOf(run)).toEqual([]);
  });

  it('refuses a name file it cannot read, rather than defaulting', () => {
    const work = scratchWorktree();
    // A directory is the readable-but-unreadable case that survives a `-r`
    // test, which is what the guard used to be.
    mkdirSync(join(work.root, '.ralph', 'loop-name'), { recursive: true });

    const run = runSupervisor(work, ['1']);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('could not be read');
    expect(loopOf(run)).toEqual([]);
  });

  it('names its own branch prefix when it refuses a stale worktree', () => {
    // The hint used to say `ralph/<n>` to both loops — the exact
    // mis-attribution the naming work exists to remove.
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'loop-name'), 'rafa\n');

    const run = runSupervisor(work, ['1'], {
      FAKE_HEAD: 'old111',
      FAKE_MAIN: 'new222',
      // The hint only prints where the refusal survives: a fast-forward that
      // did not take.
      FAKE_CHECKOUT_FAILS: '1',
    });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('rafa/<n>');
    expect(run.stderr).not.toContain('ralph/<n>');
  });

  it('stamps the run id with the loop, so the usage ledger attributes it', () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.ralph', 'loop-name'), 'rafa\n');

    const run = runSupervisor(work, ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(
      run.argv.filter((l) => l.startsWith('claude run-id=rafa-run-')),
    ).toHaveLength(1);
  });
});

describe('run identity', () => {
  it('gives two supervisors started in the same second two different run ids', async () => {
    // The old id was a whole-second timestamp, so this is exactly the case a
    // second loop produces, and a shared id makes one usage report out of two.
    const work = scratchWorktree();
    const start = (): Promise<void> =>
      new Promise((resolve) => {
        const child = spawn('bash', [join(work.home, 'ralph.sh'), '1'], {
          cwd: work.root,
          env: supervisorEnvironment(work),
          stdio: 'ignore',
        });
        child.on('close', () => resolve());
      });

    await Promise.all([start(), start()]);

    const ids = work
      .argv()
      .filter((line) => line.startsWith('claude run-id='))
      .map((line) => line.replace('claude run-id=', ''));
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);

    // And each keeps its own supervisor log, so the two never interleave.
    const logs = readdirSync(join(work.root, '.ralph', 'logs')).filter((f) =>
      f.startsWith('supervisor-'),
    );
    expect(logs).toHaveLength(2);
  }, 30_000);
});

describe('the durable record', () => {
  /** The `record` calls the supervisor made, in order, as whole argv lines. */
  const records = (run: Run): string[] =>
    run.argv.filter((line) => line.includes('loop-state.ts record'));

  it('writes the iteration it is about to spend, and the ending it stops on', () => {
    // The supervisor log already says both in prose. The record says them in a
    // form `status.sh` can classify AFTER the process is gone — which is the
    // only moment anybody needs to be told the difference between a loop that
    // finished and one that died.
    const run = runSupervisor(scratchWorktree(), ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(0);
    const written = records(run);
    expect(written[0]).toContain('--event supervisor-start --stage starting');
    expect(written.join('\n')).toContain(
      '--event iteration-start --stage iteration --iteration 1 --max 1',
    );
    expect(written[written.length - 1]).toContain('--event cap-reached --stop completed');
  });

  it('writes each iteration into the speed ledger, with its ending and its waits', () => {
    // The claim-to-hand-off clock (#578) needs the iterations between the
    // claim and the hand-off, and what each spent waiting with no model turn.
    const work = scratchWorktree();
    const dir = join(work.root, '..', 'speed-ledger');
    const run = runSupervisor(work, ['1'], {
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      REAL_SPEED: '1',
      RALPH_SPEED_DIR: dir,
    });

    expect(run.status).toBe(0);
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    const events = readFileSync(join(dir, files[0]!), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.map((event) => event.kind)).toEqual(['iteration-start', 'iteration-end']);
    expect(events[1]).toMatchObject({ outcome: 'DONE', waitedSeconds: 0, iteration: 1 });
    expect(events[0]!.run).toBe(events[1]!.run);
  });

  it('carries on when the speed ledger cannot be written, and says so in the supervisor log', () => {
    // A path under a regular FILE: mkdir fails there even as root.
    const work = scratchWorktree();
    const blocker = join(work.root, '..', 'not-a-dir');
    writeFileSync(blocker, '');
    const run = runSupervisor(work, ['1'], {
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      REAL_SPEED: '1',
      RALPH_SPEED_DIR: join(blocker, 'speed'),
    });

    expect(run.status).toBe(0);
    expect(records(run).join('\n')).toContain('--event cap-reached --stop completed');
    const log = readFileSync(join(work.root, '.ralph', 'logs', run.supervisorLogs[0]!), 'utf8');
    expect(log).toContain('speed: could not record iteration-start');
    expect(log).toContain('speed: could not record iteration-end');
  });

  it('keeps a triager out of the speed ledger', () => {
    // A triager's claim is routing, not a ticket being built.
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({ ...FIXTURE_CONFIG, loops: ['nova', { name: 'tria', role: 'triager' }] }),
    );
    const run = runSupervisor(work, ['1'], { RALPH_LOOP_NAME: 'tria', FAKE_SIGIL: '<ralph>DONE</ralph>' });
    expect(run.status).toBe(0);
    expect(run.argv.filter((line) => line.includes('speed.ts record'))).toEqual([]);
  });

  it('separates a loop that broke from one that ran out of work', () => {
    // `failed` and `completed` are the same "supervisor NOT running" to the
    // process table, and they are opposite instructions to an operator: repair
    // this, versus give it more tickets.
    const broken = runSupervisor(scratchWorktree(), ['1'], { FAKE_SIGIL: 'no sigil here' });
    expect(broken.status).toBe(1);
    expect(records(broken).join('\n')).toContain('--event no-sigil --stop failed');
    // With the iteration log as a FIELD, not only inside the `--why` prose.
    // `loop/controls.ts` copies a retry's evidence out of `lastEvent.detail`,
    // so a failure stop that named the log only in a sentence left the link's
    // documented `log` empty — which is exactly the attempt a retry follows.
    expect(records(broken).join('\n')).toMatch(
      /--event no-sigil --stop failed --detail \S*ralph\/logs\/iter-\S+\.log/,
    );

    const drained = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });
    expect(drained.status).toBe(0);
    expect(records(drained).join('\n')).toContain('--event stop --stop completed');

    const blocked = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
    });
    expect(blocked.status).toBe(0);
    expect(records(blocked).join('\n')).toContain('--event stop --stop blocked');
  });

  it('gives one clean sigil-less turn a bounded recovery turn', () => {
    const recovered = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_FIRST_SIGIL: 'Waiting on the executor.',
      FAKE_RECOVERY_SIGIL: '<ralph>DONE</ralph>',
    });

    expect(recovered.status).toBe(0);
    expect(recovered.stdout).toContain('recovering the missing sigil once');
    expect(recovered.argv.filter((line) => line.startsWith('claude run-id='))).toHaveLength(2);
    const boundaries = records(recovered).filter((line) =>
      /--event (iteration-start|sigil-recovery|iteration-end)\b/.test(line),
    );
    expect(boundaries.map((line) => /--event ([^ ]+)/.exec(line)?.[1])).toEqual([
      'iteration-start',
      'sigil-recovery',
      'iteration-end',
    ]);
    expect(recovered.argv.filter((line) => line.startsWith('claude timeline='))).toEqual([
      expect.stringMatching(/\.events\.jsonl$/),
      expect.stringMatching(/\.events\.jsonl$/),
    ]);
    const timelines = recovered.argv
      .filter((line) => line.startsWith('claude timeline='))
      .map((line) => line.slice('claude timeline='.length));
    expect(new Set(timelines).size).toBe(1);
    const turnsAndUsage = recovered.argv.filter(
      (line) => line.startsWith('claude run-id=') || line.startsWith('usage '),
    );
    expect(turnsAndUsage.at(-1)).toBe('usage --step iteration 1 end');
    expect(records(recovered).join('\n')).not.toContain('--event no-sigil --stop failed');
  });

  it('stops when the bounded recovery turn also omits its sigil', () => {
    const failed = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_FIRST_SIGIL: 'Waiting on the executor.',
      FAKE_RECOVERY_SIGIL: 'Still waiting.',
    });

    expect(failed.status).toBe(1);
    expect(failed.argv.filter((line) => line.startsWith('claude run-id='))).toHaveLength(2);
    expect(records(failed).join('\n')).toContain('--event no-sigil --stop failed');
  });

  it('is bookkeeping, so a record that cannot be written never stops the loop', () => {
    // The record exists to explain a loop's ending. A loop that ENDED because
    // its record could not be written would be strictly worse than the missing
    // panel it was meant to prevent.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_RECORD_STATUS: '3',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('iteration cap (1) reached');
  });
});

/**
 * A signal is an ending, not a crash (2026-10-28): a shutdown, a reboot or an
 * operator's `kill <pid>` reaches the supervisor as SIGTERM, and a supervisor
 * that died of it without writing a stop was restarted at boot by the
 * dashboard's reconciler like any oomd victim. Mid-turn is the case that
 * matters, because the turn is where the supervisor spends its life and bash
 * defers a trap until a foreground command returns. That the record keeps the
 * loop stopped is `loop/controls.test.ts` and `end-to-end.test.ts`; here it is the
 * supervisor's half: answered at once, the model told, the stop recorded as
 * the owner, and nothing of the kind on an ordinary exit.
 */
describe('ending on a signal', () => {
  const pgrep = (pattern: string): boolean => spawnSync('pgrep', ['-f', pattern]).status === 0;
  const until = async (predicate: () => boolean, timeoutMs = 20_000): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      await new Promise((settle) => setTimeout(settle, 50));
    }
    return predicate();
  };

  for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]] as const) {
    it(`answers ${signal} mid-turn: the model is told, the stop is recorded as interrupted, and it exits`, async () => {
      const work = scratchWorktree();
      // The trap asks systemd whether the host is going down (#284); a fake on
      // PATH answers `running`, as for a `kill`, so the record does not depend
      // on this host's systemd.
      writeExecutable(join(work.bin, 'systemctl'), ['#!/bin/sh', 'echo running']);
      // A delay no other process on the host is sleeping, so pgrep finds this turn alone.
      const delay = `29.${String(process.pid).padStart(7, '0')}${code}`;
      const child = spawn('bash', [join(work.home, 'ralph.sh'), '1'], {
        cwd: work.root,
        env: { ...supervisorEnvironment(work), FAKE_TURN_DELAY: delay },
        stdio: 'ignore',
      });
      const closed = new Promise<number | null>((resolve) => child.on('close', (status) => resolve(status)));
      try {
        expect(await until(() => pgrep(`sleep ${delay}`))).toBe(true);
        // The supervisor alone, as `kill <pid>` does; a shutdown or Stop now
        // reaches its children too, which this case would only make easier.
        child.kill(signal);
        const status = await Promise.race([closed, new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 15_000))]);
        expect(status).toBe(code);
        expect(await until(() => !pgrep(`sleep ${delay}`), 5_000)).toBe(true);
        const recorded = work.argv().filter((line) => line.startsWith('ralph/loop/controls.ts interrupted'));
        expect(recorded).toEqual([
          `ralph/loop/controls.ts interrupted --self ${child.pid} --signal ${signal} --host-stopping no --key signal-${work.argv().find((l) => l.startsWith('claude run-id='))?.replace('claude run-id=', '')} --why stopped by ${signal} (a shutdown, a reboot or a kill)`,
        ]);
        // The iteration never got to end: the stop is the trap's, not a sigil's.
        expect(work.argv().some((line) => line.includes('--event iteration-end'))).toBe(false);
      } finally {
        child.kill('SIGKILL');
        spawnSync('pkill', ['-f', `sleep ${delay}`]);
      }
    }, 40_000);
  }

  it('records nothing of the kind when the run ends on its own', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { FAKE_SIGIL: '<ralph>COMPLETE</ralph>' });
    expect(run.status).toBe(0);
    expect(run.argv.some((line) => line.includes('controls.ts interrupted'))).toBe(false);
  });
});
