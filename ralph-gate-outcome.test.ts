// @vitest-environment node
/**
 * The gate's outcome file (#316): the supervisor reads what the gate said from
 * its fields when the file is usable, and off its last line otherwise.
 *
 * Drives `ralph.sh` against the scratch worktree in test-support/test-ralph-fixture.ts;
 * its header says what these suites guard and how. The fake gate prints what
 * FAKE_GATE_OUTPUT and friends say and writes what FAKE_GATE_OUTCOME_SEQUENCE
 * says, so every case here makes the two disagree and checks which one won.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scratchWorktree, type Run, runSupervisor, gateCalls } from './test-support/test-ralph-fixture';
import { subprocessSuite } from './test-support/test-timeouts';

subprocessSuite('runs ralph.sh through bash against fixture repos');

const GATED = { RALPH_WAIT_FOR_WORK: '1', RALPH_CONTROL_POLL_SECONDS: '1' };
const CONTROL_LINE = 'frontier-gate: control command waiting — handing back to the supervisor';
const FROM_FILE = (outcome: string) => `gate outcome: read from the outcome file (${outcome})`;
const FROM_LINE = "gate outcome: read from the gate's last line";

/**
 * One FAKE_GATE_OUTCOME_SEQUENCE entry: a finished version-1 file holding
 * <lines>, written with the fixture's `printf %b`, so `\n` is a newline.
 */
const outcome = (lines: string[]): string => ['version=1', 'gate=frontier-gate', ...lines, 'end', ''].join('\\n');

const records = (run: Run): string[] => run.argv.filter((line) => line.includes('loop-state.ts record'));
const events = (run: Run): string[] => records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1] ?? '');
const turns = (run: Run): string[] => run.argv.filter((line) => line.startsWith('claude run-id='));
const cases = (run: Run): string[] =>
  run.argv.filter((line) => line.startsWith('claude case=')).map((line) => line.slice('claude case='.length));

/** Each session's own recorded lines, from its `claude run-id=` to the next one's. */
const sessions = (run: Run): string[][] => {
  const out: string[][] = [];
  for (const line of run.argv) {
    if (line.startsWith('claude run-id=')) out.push([]);
    if (out.length > 0 && line.startsWith('claude ')) out[out.length - 1]!.push(line);
  }
  return out;
};

const supervisorLog = (work: ReturnType<typeof scratchWorktree>, run: Run): string =>
  run.supervisorLogs.map((name) => readFileSync(join(work.root, '.ralph', 'logs', name), 'utf8')).join('\n');

describe('the gate outcome file', () => {
  it('names the outcome file to every ask, and reads the last line when the gate writes none', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], GATED);
    expect(run.status).toBe(0);
    expect(run.argv).toContain('gate outcome-file=set');
    expect(run.argv).not.toContain('gate outcome-file=unset');
    const log = supervisorLog(work, run);
    expect(log).toContain(FROM_LINE);
    expect(log).not.toContain('read from the outcome file');
    expect(turns(run)).toHaveLength(1);
    expect(cases(run)).toEqual(['frontier ticket #1']);
  });

  it('spawns on the work case the file names, not the one the line names', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      ...GATED,
      FAKE_GATE_OUTPUT: 'frontier-gate: work available — frontier ticket #1 — from the line',
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=work', 'case=frontier ticket #9 — from the file', 'fields=no']),
    });
    expect(run.status).toBe(0);
    expect(cases(run)).toEqual(['frontier ticket #9 — from the file']);
    const log = supervisorLog(work, run);
    expect(log).toContain(FROM_FILE('work'));
    expect(log).not.toContain(FROM_LINE);
  });

  it('goes back to the checkpoint on a control outcome while the line says work', () => {
    const run = runSupervisor(scratchWorktree(), ['3'], {
      ...GATED,
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=control']),
      FAKE_CONTROL_STOP_FROM: '2',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('stopped by an operator — stopped from the dashboard');
    expect(gateCalls(run.argv)).toHaveLength(1);
    expect(run.argv.filter((line) => line.startsWith('claude argv='))).toHaveLength(0);
  });

  it('re-reads the secrets and asks again on a secret-reread outcome while the line says work', () => {
    const work = scratchWorktree();
    const started = Date.now();
    // The line names neither a wait nor a poll, so only the fields can say
    // to sleep 2s (the interval is 1s) and resume the wait at poll 3.
    const run = runSupervisor(work, ['1'], {
      ...GATED,
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=secret-reread', 'wait=2', 'poll=3']),
    });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toHaveLength(2);
    expect(run.argv.filter((line) => line.startsWith('gate polls='))).toEqual(['gate polls=unset', 'gate polls=3']);
    expect((Date.now() - started) / 1000).toBeGreaterThanOrEqual(2);
    expect(turns(run)).toHaveLength(1);
    const log = supervisorLog(work, run);
    expect(log).toContain(FROM_FILE('secret-reread'));
    expect(log).toContain(FROM_LINE);
  });

  it('stops without a session when a single ask\'s file says nothing while the line says work', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=nothing', 'reason=the frontier is empty']),
    });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toEqual(['ralph/frontier/frontier-gate.ts --once --claim']);
    expect(run.stdout).toContain('nothing for an iteration to do');
    expect(turns(run)).toHaveLength(0);
    expect(supervisorLog(work, run)).toContain(FROM_FILE('nothing'));
  });

  it('judges a single ask by its line when its file names a hold, which no single ask gives', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      FAKE_GATE_OUTPUT: 'frontier-gate: nothing to do — the frontier is empty',
      FAKE_GATE_STATUS: '1',
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=hold-released', 'reason=the frontier moved on', 'poll=1']),
    });
    expect(run.status).toBe(0);
    expect(turns(run)).toHaveLength(0);
    const log = supervisorLog(work, run);
    expect(log).toContain(FROM_LINE);
    expect(log).not.toContain(FROM_FILE('hold-released'));
  });

  it('spawns when a single ask\'s file says work while the line and status say nothing', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      FAKE_GATE_OUTPUT: 'frontier-gate: nothing to do — the frontier is empty',
      FAKE_GATE_STATUS: '1',
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=work', 'case=frontier ticket #4 — from the file', 'fields=no']),
    });
    expect(run.status).toBe(0);
    expect(cases(run)).toEqual(['frontier ticket #4 — from the file']);
    expect(supervisorLog(work, run)).toContain(FROM_FILE('work'));
  });

  it('spawns on a work outcome while the line reads like a control hand-back', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...GATED,
      FAKE_GATE_OUTPUT: CONTROL_LINE,
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=work', 'case=frontier ticket #4 — x', 'fields=no']),
      FAKE_CONTROL_STOP_FROM: '2',
    });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toHaveLength(1);
    expect(cases(run)).toEqual(['frontier ticket #4 — x']);
  });

  // In each the file says control, which re-gates; the line says work. A file
  // the supervisor cannot trust must be ignored whole, so the line spawns.
  // The stop on the second checkpoint bounds a wrongly re-gating run.
  const untrusted: [string, string][] = [
    ['has no end line', ['version=1', 'gate=frontier-gate', 'outcome=control', ''].join('\\n')],
    ['is version 2', ['version=2', 'gate=frontier-gate', 'outcome=control', 'end', ''].join('\\n')],
    ['names an unknown outcome', outcome(['outcome=bogus'])],
  ];
  for (const [what, file] of untrusted) {
    it(`falls back to the line when the file ${what}`, () => {
      const work = scratchWorktree();
      const run = runSupervisor(work, ['1'], {
        ...GATED,
        FAKE_GATE_OUTCOME_SEQUENCE: file,
        FAKE_CONTROL_STOP_FROM: '2',
      });
      expect(run.status).toBe(0);
      expect(gateCalls(run.argv)).toHaveLength(1);
      expect(cases(run)).toEqual(['frontier ticket #1']);
      const log = supervisorLog(work, run);
      expect(log).toContain(FROM_LINE);
      expect(log).not.toContain('read from the outcome file');
    });
  }

  it('spawns on a work case from the file whose text holds the hand-back phrases', () => {
    const text = 'frontier ticket #1 — control command waiting and secret re-read due';
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...GATED,
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=work', `case=${text}`, 'fields=no']),
      FAKE_CONTROL_STOP_FROM: '2',
    });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toHaveLength(1);
    expect(cases(run)).toEqual([text]);
  });

  it('spawns on a work line whose title holds the hand-back phrase', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...GATED,
      FAKE_GATE_OUTPUT: 'frontier-gate: work available — frontier ticket #1 — fix the control command waiting line',
      FAKE_CONTROL_STOP_FROM: '2',
    });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toHaveLength(1);
    expect(cases(run)).toEqual(['frontier ticket #1 — fix the control command waiting line']);
  });
});

// The hold hand-backs (#771), from the fields since #324 and off the line when
// no file is written. Each run seeds the coder's verdict record, as
// ralph-gate.test.ts does, and the gate after the hand-back answers work.
describe('the hold hand-backs', () => {
  const FIRST = '2026-11-01T00:00:00.000Z';
  const recordPath = (work: ReturnType<typeof scratchWorktree>) => join(work.root, '.ralph', 'logs', 'gate-verdict.json');
  const seedHeld = (work: ReturnType<typeof scratchWorktree>) =>
    writeFileSync(
      recordPath(work),
      JSON.stringify({ version: 1, kind: 'frontier-ticket', ticket: 1, first: FIRST, notified: false }),
    );
  const heldRecord = (work: ReturnType<typeof scratchWorktree>) =>
    existsSync(recordPath(work)) ? (JSON.parse(readFileSync(recordPath(work), 'utf8')) as Record<string, unknown>) : null;
  /** The argv lines from the first coder gate call up to the second. */
  const firstRound = (run: Run): string[] => {
    const at = run.argv.map((l, i) => (l.includes('frontier/frontier-gate.ts') ? i : -1)).filter((i) => i >= 0);
    return run.argv.slice(at[0], at[1] ?? run.argv.length);
  };
  const pushes = (run: Run): string[] =>
    run.argv.filter((l) => l.includes('push-notification.ts push --kind gate-hold-exhausted'));

  const spent: [string, Record<string, string>, string][] = [
    [
      'from the fields while the line says work',
      { FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=hold-budget', 'reason=frontier ticket #1', 'poll=4']) },
      FROM_FILE('hold-budget'),
    ],
    [
      'from the line when no file is written',
      { FAKE_GATE_FIRST_OUTPUT: 'frontier-gate: hold budget spent — frontier ticket #1 — after poll 4' },
      FROM_LINE,
    ],
  ];
  for (const [what, env, source] of spent) {
    it(`tells the operator once and keeps waiting when the hold budget is spent, ${what}`, () => {
      const work = scratchWorktree();
      seedHeld(work);
      const run = runSupervisor(work, ['1'], {
        ...GATED,
        ...env,
        // The iteration after the re-gate refuses #1, so the record stays.
        FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
      });
      expect(run.status).toBe(0);
      expect(pushes(run)).toHaveLength(1);
      expect(pushes(run)[0]).toContain(`--occurrence gate-hold-exhausted:frontier-ticket:1:${FIRST}`);
      expect(heldRecord(work)).toMatchObject({ ticket: 1, first: FIRST, notified: true });
      expect(firstRound(run).filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
      expect(turns(run)).toHaveLength(1);
      expect(run.argv.filter((line) => line.startsWith('gate polls='))).toEqual(['gate polls=unset', 'gate polls=4']);
      expect(run.stdout).toContain('the operator is notified, and the loop keeps holding');
      expect(supervisorLog(work, run)).toContain(source);
    });
  }

  const released: [string, Record<string, string>, string][] = [
    [
      'from the fields while the line says work',
      { FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=hold-released', 'reason=the frontier moved on']) },
      FROM_FILE('hold-released'),
    ],
    [
      'from the line when no file is written',
      { FAKE_GATE_FIRST_OUTPUT: 'frontier-gate: hold released — the frontier moved on' },
      FROM_LINE,
    ],
  ];
  for (const [what, env, source] of released) {
    it(`marks the record released and asks again when the hold is released, ${what}`, () => {
      const work = scratchWorktree();
      seedHeld(work);
      const run = runSupervisor(work, ['1'], {
        ...GATED,
        ...env,
        FAKE_GATE_SEES_HELD: '1',
        FAKE_SIGIL: '<ralph>DONE</ralph>',
      });
      expect(run.status).toBe(0);
      expect(run.stdout).toContain("the gate's hold is released — the frontier moved on.");
      const asked = run.argv.filter((l) => l.startsWith('gate held='));
      expect(asked[0]).not.toContain('"released":true');
      expect(asked[1]).toContain('"released":true');
      expect(firstRound(run).filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
      expect(firstRound(run)).toContain('ralph/claims/gate-verdict-store.ts release');
      expect(supervisorLog(work, run)).toContain(source);
    });
  }
});

describe('the lost claim race against a described case', () => {
  const RACE = { ...GATED, FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>', FAKE_CLAIM_RACE: '0' };
  const raceAsks = (run: Run): string[] => run.argv.filter((line) => line.startsWith('ralph/claims/claim-race.ts'));

  it('checks the ticket the fields name, not the one in the line', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...RACE,
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=work', 'case=frontier ticket #9 — Nine', 'fields=yes', 'ticket=9']),
    });
    expect(run.status).toBe(0);
    expect(raceAsks(run)).toEqual(['ralph/claims/claim-race.ts 9']);
  });

  // The coder's gate describes its work since #324: a frontier ticket whose
  // title reads like a PR to shepherd is the ticket, and no PR is watched.
  it('checks the described ticket and watches no PR when its title reads like a shepherd case', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...RACE,
      FAKE_GATE_OUTCOME_SEQUENCE: outcome([
        'outcome=work',
        'case=frontier ticket #9 — Ralph PR #5 to shepherd',
        'fields=yes',
        'ticket=9',
      ]),
    });
    expect(run.status).toBe(0);
    expect(cases(run)).toEqual(['frontier ticket #9 — Ralph PR #5 to shepherd']);
    expect(raceAsks(run)).toEqual(['ralph/claims/claim-race.ts 9']);
    expect(run.argv.filter((line) => line.includes('backoff.ts fingerprint'))).toEqual([]);
  });

  it('checks the described ticket when its title reads like another ticket or a held claim', () => {
    for (const title of ['frontier ticket #9', 'Fix x — claim held by this loop']) {
      const run = runSupervisor(scratchWorktree(), ['1'], {
        ...RACE,
        FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=work', `case=frontier ticket #3 — ${title}`, 'fields=yes', 'ticket=3']),
      });
      expect(run.status).toBe(0);
      expect(raceAsks(run)).toEqual(['ralph/claims/claim-race.ts 3']);
    }
  });

  it('never asks about a ticket the fields say the gate claimed', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...RACE,
      FAKE_GATE_OUTCOME_SEQUENCE: outcome([
        'outcome=work',
        'case=frontier ticket #9 — Nine',
        'fields=yes',
        'ticket=9',
        'claimed=yes',
      ]),
    });
    expect(run.status).toBe(0);
    expect(raceAsks(run)).toEqual([]);
  });

  it('parses the case text of an undescribed case, as before', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...RACE,
      FAKE_GATE_OUTPUT: 'frontier-gate: work available — frontier ticket #5',
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=work', 'case=frontier ticket #1 — x', 'fields=no']),
    });
    expect(run.status).toBe(0);
    expect(raceAsks(run)).toEqual(['ralph/claims/claim-race.ts 1']);
  });
});

describe('a usage drain against a described case', () => {
  const FAST = { RALPH_CONTROL_POLL_SECONDS: '1', RALPH_USAGE_STOP_RECHECK_SECONDS: '1' };
  const DRAIN = 'drain\\t900\\tseven_day:1794841200\\tseven_day 81% ≥ 80% — no new work until Tue 17 11:02; parks at 95%';

  it('spawns on held work whose case reads like new work', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      FAKE_USAGE_STOP: DRAIN,
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=work', 'case=frontier ticket #3 — x', 'fields=yes', 'held=yes']),
    });
    expect(run.status).toBe(0);
    expect(events(run)).toContain('usage-drain');
    expect(events(run)).not.toContain('usage-stop');
    expect(cases(run)).toEqual(['frontier ticket #3 — x']);
  });

  it('parks on work not held whose case reads like a held pull request', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      FAKE_USAGE_STOP: DRAIN,
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=work', 'case=Ralph PR #7 to shepherd', 'fields=yes']),
    });
    expect(run.status).toBe(0);
    expect(events(run)).toContain('usage-stop');
    // The one session is the one after the window reset, on the line's work.
    expect(cases(run)).toEqual(['frontier ticket #1']);
  });

  it('parks on a described frontier ticket, which is not held', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      FAKE_USAGE_STOP: DRAIN,
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=work', 'case=frontier ticket #3 — x', 'fields=yes', 'ticket=3']),
    });
    expect(run.status).toBe(0);
    expect(events(run)).toContain('usage-stop');
    expect(cases(run)).toEqual(['frontier ticket #1']);
  });

  it('still judges an undescribed case by its text', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      FAKE_USAGE_STOP: DRAIN,
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=work', 'case=Ralph PR #7 to shepherd', 'fields=no']),
    });
    expect(run.status).toBe(0);
    expect(events(run)).not.toContain('usage-stop');
    expect(cases(run)).toEqual(['Ralph PR #7 to shepherd']);
  });
});

describe('the intake fields of a described case', () => {
  it('reach that session only, and never feed the backoff', () => {
    const run = runSupervisor(scratchWorktree(), ['2'], {
      ...GATED,
      FAKE_GATE_OUTCOME_SEQUENCE: `${outcome([
        'outcome=work',
        'case=frontier ticket #9 — Nine',
        'fields=yes',
        'intake.build=42',
        'intake.pr=77',
      ])}|`,
    });
    expect(run.status).toBe(0);
    const [first, second] = sessions(run);
    expect(first).toContain('claude intake-env=RALPH_INTAKE_BUILD=42');
    expect(first).toContain('claude intake-pr=77');
    expect(second).toBeDefined();
    expect(second!.filter((line) => line.startsWith('claude intake-env='))).toEqual([]);
    expect(second).toContain('claude intake-pr=');
    expect(run.argv.filter((line) => line.includes('backoff.ts fingerprint'))).toEqual([]);
  });

  it('has the backoff watch the PR the watch_pr field names', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...GATED,
      FAKE_GATE_OUTCOME_SEQUENCE: outcome(['outcome=work', 'case=Ralph PR #12 to shepherd', 'fields=yes', 'watch_pr=12']),
    });
    expect(run.status).toBe(0);
    expect(run.argv.some((line) => line.includes('backoff.ts fingerprint 12'))).toBe(true);
  });
});

// The ci-doctor's gate describes every work case in fields (#320): its own PR
// as `watch_pr` + `held`, its own unfinished claim as `held`, a regression,
// flake or parked ticket as `fields=yes` alone. Each case runs twice, once
// described and once with the same text left to `ralph.sh`'s patterns, and
// the supervisor must do the same on both.
describe("the ci-doctor's cases, described and undescribed", () => {
  const FAST = { RALPH_CONTROL_POLL_SECONDS: '1', RALPH_USAGE_STOP_RECHECK_SECONDS: '1' };
  const DRAIN = 'drain\\t900\\tseven_day:1794841200\\tseven_day 81% ≥ 80% — no new work until Tue 17 11:02; parks at 95%';
  const doctor = (lines: string[]): string =>
    ['version=1', 'gate=ci-doctor-gate', ...lines, 'end', ''].join('\\n');
  const fingerprints = (run: Run): string[] => run.argv.filter((line) => line.includes('backoff.ts fingerprint'));

  const doctorCases: { what: string; text: string; fields: string[]; watched: string | null; held: boolean }[] = [
    {
      what: 'its own PR',
      text: 'Rafa PR #12 to shepherd',
      fields: ['watch_pr=12', 'held=yes'],
      watched: '12',
      held: true,
    },
    {
      what: 'its own unfinished claim',
      text: "issue #901 carries this loop's unfinished claim — an iteration resumes it under §0's recovery",
      fields: ['held=yes'],
      watched: null,
      held: true,
    },
    {
      what: 'a regression',
      text: 'regression on main — unit › a test has no open ci-health issue',
      fields: [],
      watched: null,
      held: false,
    },
  ];

  for (const { what, text, fields, watched, held } of doctorCases) {
    // One supervisor run per test, so each stays well inside its timeout on a
    // loaded host; both runs pin the same expected result.
    const files = [
      ['described', doctor(['outcome=work', `case=${text}`, 'fields=yes', ...fields])],
      ['undescribed', doctor(['outcome=work', `case=${text}`, 'fields=no'])],
    ] as const;
    for (const [mode, file] of files) {
      it(`watches ${watched === null ? 'no PR' : `PR #${watched}`} on ${what}, ${mode}`, () => {
        const run = runSupervisor(scratchWorktree(), ['1'], { ...GATED, FAKE_GATE_OUTCOME_SEQUENCE: file });
        expect(run.status).toBe(0);
        expect(cases(run)).toEqual([text]);
        const calls = fingerprints(run);
        if (watched === null) expect(calls).toEqual([]);
        else expect(calls.some((line) => line.includes(`backoff.ts fingerprint ${watched}`))).toBe(true);
      });

      it(`${held ? 'spawns' : 'parks'} under a usage drain on ${what}, ${mode}`, () => {
        const run = runSupervisor(scratchWorktree(), ['1'], { ...FAST, FAKE_USAGE_STOP: DRAIN, FAKE_GATE_OUTCOME_SEQUENCE: file });
        expect(run.status).toBe(0);
        expect(events(run)).toContain('usage-drain');
        if (held) {
          expect(events(run)).not.toContain('usage-stop');
          expect(cases(run)).toEqual([text]);
        } else {
          expect(events(run)).toContain('usage-stop');
          // The one session is the one after the window reset, on the line's work.
          expect(cases(run)).toEqual(['frontier ticket #1']);
        }
      });
    }
  }
});
