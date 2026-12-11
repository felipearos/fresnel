// @vitest-environment node
/**
 * The gate's outcome file (#316, #325): the supervisor learns what a gate
 * said from its outcome file and its exit status alone. The printed line is
 * for the operator only, so every case here gives a line that is empty or
 * reads like a different outcome, and checks that the fields won. Exit 0
 * without a usable file is no verdict: the bounded retry, then the
 * broken-gate stop, and never a session on a guess.
 *
 * Drives `ralph.sh` against the scratch worktree in test-support/test-ralph-fixture.ts;
 * its header says what these suites guard and how. Each fake gate answer is a
 * `gateAnswer` (a line and, when given, the file written with it) or a
 * `workAnswer`.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  scratchWorktree,
  type Run,
  runSupervisor,
  gateCalls,
  gateAnswer,
  workAnswer,
  HARNESS,
} from './test-support/test-ralph-fixture';
import { subprocessSuite } from './test-support/test-timeouts';

subprocessSuite('runs ralph.sh through bash against fixture repos');

const GATED = { RALPH_WAIT_FOR_WORK: '1', RALPH_CONTROL_POLL_SECONDS: '1' };
// Two asks, one 1s wait between them: a gate with no verdict stops quickly.
const RETRY_FAST = { RALPH_GATE_RETRY_MAX: '2', RALPH_GATE_RETRY_SECONDS: '1', RALPH_GATE_RETRY_MAX_SECONDS: '1' };
const WORK_LINE = 'frontier-gate: work available — frontier ticket #1';
const CONTROL_LINE = 'frontier-gate: control command waiting — handing back to the supervisor';
const FROM_FILE = (outcome: string) => `gate outcome: read from the outcome file (${outcome})`;
const NO_FILE = 'gate outcome: no usable outcome file';

const records = (run: Run): string[] => run.argv.filter((line) => line.includes('loop-state.ts record'));
const events = (run: Run): string[] => records(run).map((line) => /--event ([^ ]+)/.exec(line)?.[1] ?? '');
const turns = (run: Run): string[] => run.argv.filter((line) => line.startsWith('claude run-id='));
const cases = (run: Run): string[] =>
  run.argv.filter((line) => line.startsWith('claude case=')).map((line) => line.slice('claude case='.length));
const observed = (run: Run): string[] => run.argv.filter((l) => l.includes('runner-failure.ts observe --stage gate'));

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

describe('each outcome, acted on from the fields whatever the line says', () => {
  it('spawns on the work case the file names, with the line empty', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      ...GATED,
      FAKE_GATE_OUTPUT: gateAnswer('', { outcome: 'work', case: 'frontier ticket #9 — from the file', described: true }),
    });
    expect(run.status).toBe(0);
    expect(run.argv).toContain('gate outcome-file=set');
    expect(run.argv).not.toContain('gate outcome-file=unset');
    expect(turns(run)).toHaveLength(1);
    expect(cases(run)).toEqual(['frontier ticket #9 — from the file']);
    expect(supervisorLog(work, run)).toContain(FROM_FILE('work'));
  });

  it('spawns on the work case the file names, not the one the line names', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      ...GATED,
      FAKE_GATE_OUTPUT: gateAnswer('frontier-gate: work available — frontier ticket #1 — from the line', {
        outcome: 'work',
        case: 'frontier ticket #9 — from the file',
        described: true,
      }),
    });
    expect(run.status).toBe(0);
    expect(cases(run)).toEqual(['frontier ticket #9 — from the file']);
    const log = supervisorLog(work, run);
    expect(log).toContain(FROM_FILE('work'));
    expect(log).not.toContain(NO_FILE);
  });

  it('goes back to the checkpoint on a control outcome while the line says work', () => {
    const run = runSupervisor(scratchWorktree(), ['3'], {
      ...GATED,
      FAKE_GATE_OUTPUT: gateAnswer(WORK_LINE, { outcome: 'control' }),
      FAKE_CONTROL_STOP_FROM: '2',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('stopped by an operator — stopped from the dashboard');
    expect(gateCalls(run.argv)).toHaveLength(1);
    expect(run.argv.filter((line) => line.startsWith('claude argv='))).toHaveLength(0);
    expect(turns(run)).toHaveLength(0);
  });

  it('re-reads the secrets and asks again on a secret-reread outcome while the line says work', () => {
    const work = scratchWorktree();
    const started = Date.now();
    // Only the fields can say to sleep 2s (the interval is 1s) and resume the
    // wait at poll 3; the line says work.
    const run = runSupervisor(work, ['1'], {
      ...GATED,
      FAKE_GATE_FIRST_OUTPUT: gateAnswer(WORK_LINE, { outcome: 'secret-reread', wait: 2, poll: 3 }),
    });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toHaveLength(2);
    expect(run.argv.filter((line) => line.startsWith('gate polls='))).toEqual(['gate polls=unset', 'gate polls=3']);
    expect((Date.now() - started) / 1000).toBeGreaterThanOrEqual(2);
    expect(turns(run)).toHaveLength(1);
    expect(supervisorLog(work, run)).toContain(FROM_FILE('secret-reread'));
  });

  it('stops without a session when a single ask\'s file says nothing while the line says work', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      FAKE_GATE_OUTPUT: gateAnswer(WORK_LINE, { outcome: 'nothing', reason: 'the frontier is empty' }),
    });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toEqual(['ralph/frontier/frontier-gate.ts --once --claim']);
    expect(run.stdout).toContain('nothing for an iteration to do');
    expect(turns(run)).toHaveLength(0);
    expect(supervisorLog(work, run)).toContain(FROM_FILE('nothing'));
  });

  it('stops on "nothing" when a single ask exits 1 with no file, whatever its line says', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_GATE_OUTPUT: gateAnswer(WORK_LINE),
      FAKE_GATE_STATUS: '1',
    });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toHaveLength(1);
    expect(run.stdout).toContain('nothing for an iteration to do');
    expect(events(run)).not.toContain('gate-retry');
    expect(turns(run)).toHaveLength(0);
  });

  it('spawns when a single ask\'s file says work while the line and status say nothing', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      FAKE_GATE_OUTPUT: gateAnswer('frontier-gate: nothing to do — the frontier is empty', {
        outcome: 'work',
        case: 'frontier ticket #4 — from the file',
        described: true,
      }),
      FAKE_GATE_STATUS: '1',
    });
    expect(run.status).toBe(0);
    expect(cases(run)).toEqual(['frontier ticket #4 — from the file']);
    expect(supervisorLog(work, run)).toContain(FROM_FILE('work'));
  });

  it('spawns on a work outcome while the line reads like a control hand-back', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...GATED,
      FAKE_GATE_OUTPUT: gateAnswer(CONTROL_LINE, { outcome: 'work', case: 'frontier ticket #4 — x', described: true }),
      FAKE_CONTROL_STOP_FROM: '2',
    });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toHaveLength(1);
    expect(cases(run)).toEqual(['frontier ticket #4 — x']);
  });

  it('spawns on a work case whose text holds the hand-back phrases', () => {
    const text = 'frontier ticket #1 — control command waiting and secret re-read due';
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...GATED,
      FAKE_GATE_OUTPUT: workAnswer(text, { ticket: 1 }),
      FAKE_CONTROL_STOP_FROM: '2',
    });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toHaveLength(1);
    expect(cases(run)).toEqual([text]);
  });
});

// The hold hand-backs (#771), from the fields since #324. Each run seeds the
// coder's verdict record, as ralph-gate.test.ts does, and the gate after the
// hand-back answers work.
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

  it('tells the operator once and keeps waiting when the hold budget is spent, while the line says work', () => {
    const work = scratchWorktree();
    seedHeld(work);
    const run = runSupervisor(work, ['1'], {
      ...GATED,
      FAKE_GATE_FIRST_OUTPUT: gateAnswer(WORK_LINE, { outcome: 'hold-budget', reason: 'frontier ticket #1', poll: 4 }),
      // The iteration after the re-gate refuses #1, so the record stays.
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
    });
    expect(run.status).toBe(0);
    expect(pushes(run)).toHaveLength(1);
    expect(pushes(run)[0]).toContain(`--occurrence gate-hold-exhausted:frontier-ticket:1:${FIRST}`);
    expect(heldRecord(work)).toMatchObject({ ticket: 1, first: FIRST, notified: true });
    expect(events(run)).toContain('gate-hold-exhausted');
    expect(firstRound(run).filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
    expect(turns(run)).toHaveLength(1);
    expect(run.argv.filter((line) => line.startsWith('gate polls='))).toEqual(['gate polls=unset', 'gate polls=4']);
    expect(run.stdout).toContain('the operator is notified, and the loop keeps holding');
    expect(supervisorLog(work, run)).toContain(FROM_FILE('hold-budget'));
  });

  it('marks the record released and asks again when the hold is released, while the line says work', () => {
    const work = scratchWorktree();
    seedHeld(work);
    const run = runSupervisor(work, ['1'], {
      ...GATED,
      FAKE_GATE_FIRST_OUTPUT: gateAnswer(WORK_LINE, { outcome: 'hold-released', reason: 'the frontier moved on' }),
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
    expect(supervisorLog(work, run)).toContain(FROM_FILE('hold-released'));
  });
});

// Exit 0 without a usable outcome file is no verdict (#325): whatever the
// line says, the supervisor takes the bounded retry and then stops broken,
// and never spawns a session on a guess.
describe('a gate that exits 0 without a usable outcome file', () => {
  const unusable: [string, string][] = [
    ['writes no file', gateAnswer(WORK_LINE)],
    ['writes a file with no end line', gateAnswer(WORK_LINE, { outcome: 'work', case: 'frontier ticket #1', ticket: 1, end: false })],
    ['writes a version 2 file', gateAnswer(WORK_LINE, { outcome: 'work', case: 'frontier ticket #1', ticket: 1, version: '2' })],
    ['names an unknown outcome', gateAnswer(WORK_LINE, { outcome: 'maybe' })],
  ];
  for (const [what, answer] of unusable) {
    it(`retries and then stops broken, with no session, when it ${what}`, () => {
      const work = scratchWorktree();
      const run = runSupervisor(work, ['1'], { ...GATED, ...RETRY_FAST, FAKE_GATE_OUTPUT: answer });
      expect(run.status).toBe(1);
      expect(gateCalls(run.argv)).toHaveLength(2);
      expect(events(run)).toContain('gate-retry');
      expect(events(run)).toContain('gate-broken');
      expect(run.stdout).toContain('did not reach a verdict (status 0)');
      expect(run.stdout).toContain('the intake gate failed to start; stopping.');
      expect(turns(run)).toHaveLength(0);
      const log = supervisorLog(work, run);
      expect(log).toContain(NO_FILE);
      expect(log).not.toContain('read from the outcome file');
      // The gate's line still reaches the operator: in the log, and quoted in
      // the retry's runner-failure note.
      expect(log).toContain(WORK_LINE);
      expect(observed(run)).toHaveLength(2);
      expect(observed(run)[0]).toContain('--exit 0');
      expect(observed(run)[0]).toContain(WORK_LINE);
    });
  }

  it('retries and then stops broken, with no session, on a single ask', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { ...RETRY_FAST, FAKE_GATE_OUTPUT: gateAnswer(WORK_LINE) });
    expect(run.status).toBe(1);
    expect(gateCalls(run.argv)).toHaveLength(2);
    expect(events(run)).toContain('gate-retry');
    expect(events(run)).toContain('gate-broken');
    expect(run.stdout).toContain('did not reach a verdict (status 0)');
    expect(run.stdout).not.toContain('nothing for an iteration to do');
    expect(turns(run)).toHaveLength(0);
    expect(observed(run)[0]).toContain(WORK_LINE);
  });

  it('spawns one session on the work a recovered gate names next', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...GATED,
      ...RETRY_FAST,
      FAKE_GATE_SEQUENCE: `${gateAnswer(WORK_LINE)}|${workAnswer('frontier ticket #7 — recovered', { ticket: 7 })}`,
    });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toHaveLength(2);
    expect(events(run)).toContain('gate-retry');
    expect(events(run)).not.toContain('gate-broken');
    expect(turns(run)).toHaveLength(1);
    expect(cases(run)).toEqual(['frontier ticket #7 — recovered']);
  });

  it('stops on an operator command that arrives during the retry wait', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...GATED,
      ...RETRY_FAST,
      // The control inbox for real, as the gate's broken-exit stop test runs it.
      REAL_CONTROLS: '1',
      // Drops the stop in the inbox, then answers with no file and exit 0.
      FAKE_GATE_SEQUENCE: `STOP:${gateAnswer(WORK_LINE)}`,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('stopped by an operator — that is enough for tonight');
    expect(gateCalls(run.argv)).toHaveLength(1);
    expect(events(run)).toContain('control-stop');
    expect(events(run)).not.toContain('gate-broken');
    expect(turns(run)).toHaveLength(0);
  });
});

// The supervisor reads no outcome off the gate's text (#325): neither the
// printed line (GATE_SAID, kept only to quote in a note) nor the case text
// (INTAKE_CASE, handed to the session as it is). A pattern over either would
// let a ticket's title steer the loop.
describe("ralph.sh's reading of the gate's text", () => {
  const code = readFileSync(join(HARNESS, 'ralph.sh'), 'utf8')
    .split('\n')
    .map((line, i) => ({ n: i + 1, line }))
    .filter(({ line }) => !line.trim().startsWith('#'));
  const offending = (test: (line: string) => boolean): string[] =>
    code.filter(({ line }) => test(line)).map(({ n, line }) => `${n}: ${line.trim()}`);

  it('never pipes, slices, matches or cases on GATE_SAID or INTAKE_CASE', () => {
    for (const name of ['GATE_SAID', 'INTAKE_CASE']) {
      const piped = new RegExp(`"\\$\\{?${name}\\}?"\\s*\\|`);
      const sliced = new RegExp(`\\$\\{${name}(#|%|/|:[0-9-])`);
      // `case` the statement, not a `--case` flag passing the text on.
      const cased = new RegExp(`(?:^|[\\s;(])case\\s+"?\\$\\{?${name}\\b`);
      const tested = (line: string) => line.includes('=~') && new RegExp(`\\$\\{?${name}\\b`).test(line);
      expect(offending((l) => piped.test(l) || sliced.test(l) || cased.test(l) || tested(l))).toEqual([]);
    }
  });

  it('matches none of the gate lines\' phrases in a grep, sed, case or =~', () => {
    const phrases = [
      'work available —',
      'to shepherd',
      'claim held by this loop',
      'control command waiting',
      'secret re-read due',
      'hold budget spent',
      'hold released —',
    ];
    const matcher = /\b(grep|sed|awk)\b|=~/;
    // A case pattern: the phrase inside `*…*)` or `"…"*)`.
    const pattern = (line: string, phrase: string) =>
      new RegExp(`[*"']?[^()]*${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^()]*\\*?\\)`).test(line) &&
      !/\b(say|record|printf|echo|bun)\b/.test(line);
    expect(
      offending((l) => phrases.some((p) => l.includes(p) && (matcher.test(l) || pattern(l, p)))),
    ).toEqual([]);
  });
});

describe('the lost claim race against a described case', () => {
  const RACE = { ...GATED, FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>', FAKE_CLAIM_RACE: '0' };
  const raceAsks = (run: Run): string[] => run.argv.filter((line) => line.startsWith('ralph/claims/claim-race.ts'));

  it('checks the ticket the fields name, not the one in the line', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...RACE,
      FAKE_GATE_OUTPUT: gateAnswer('frontier-gate: work available — frontier ticket #5', {
        outcome: 'work',
        case: 'frontier ticket #9 — Nine',
        described: true,
        ticket: 9,
      }),
    });
    expect(run.status).toBe(0);
    expect(raceAsks(run)).toEqual(['ralph/claims/claim-race.ts 9']);
  });

  // The coder's gate describes its work since #324: a frontier ticket whose
  // title reads like a PR to shepherd is the ticket, and no PR is watched.
  it('checks the described ticket and watches no PR when its title reads like a shepherd case', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...RACE,
      FAKE_GATE_OUTPUT: workAnswer('frontier ticket #9 — Ralph PR #5 to shepherd', { ticket: 9 }),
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
        FAKE_GATE_OUTPUT: workAnswer(`frontier ticket #3 — ${title}`, { ticket: 3 }),
      });
      expect(run.status).toBe(0);
      expect(raceAsks(run)).toEqual(['ralph/claims/claim-race.ts 3']);
    }
  });

  it('never asks about a ticket the fields say the gate claimed', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...RACE,
      FAKE_GATE_OUTPUT: workAnswer('frontier ticket #9 — Nine', { ticket: 9, claimed: true }),
    });
    expect(run.status).toBe(0);
    expect(raceAsks(run)).toEqual([]);
  });

  it('asks about no ticket when the fields name none, whatever the case text says', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...RACE,
      FAKE_GATE_OUTPUT: workAnswer('frontier ticket #5 — x'),
    });
    expect(run.status).toBe(0);
    expect(raceAsks(run)).toEqual([]);
  });
});

describe('a usage drain against a described case', () => {
  const FAST = { RALPH_CONTROL_POLL_SECONDS: '1', RALPH_USAGE_STOP_RECHECK_SECONDS: '1' };
  const DRAIN = 'drain\\t900\\tseven_day:1794841200\\tseven_day 81% ≥ 80% — no new work until Tue 17 11:02; parks at 95%';

  it('spawns on held work whose case reads like new work', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      FAKE_USAGE_STOP: DRAIN,
      FAKE_GATE_FIRST_OUTPUT: workAnswer('frontier ticket #3 — x', { held: true }),
    });
    expect(run.status).toBe(0);
    expect(events(run)).toContain('usage-drain');
    expect(events(run)).not.toContain('usage-stop');
    expect(cases(run)).toEqual(['frontier ticket #3 — x']);
  });

  // A refused file's fields die with it: a single ask that exits 1 beside a
  // file of an unknown outcome is "nothing", and its `held` must not keep the
  // drain spawning, nor its `watch_pr` reach the backoff.
  it('parks on "nothing" whatever a refused file beside it says is held', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      FAKE_USAGE_STOP: DRAIN,
      FAKE_GATE_STATUS: '1',
      FAKE_GATE_OUTPUT: gateAnswer('frontier-gate: nothing to do — the frontier is empty', {
        outcome: 'maybe',
        case: 'Ralph PR #7 to shepherd',
        held: true,
        watchPr: 7,
      }),
    });
    expect(events(run)).toContain('usage-stop');
    expect(turns(run)).toHaveLength(0);
    expect(run.argv.filter((line) => line.includes('backoff.ts fingerprint'))).toEqual([]);
  });

  it('parks on work not held whose case reads like a held pull request', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      FAKE_USAGE_STOP: DRAIN,
      FAKE_GATE_FIRST_OUTPUT: workAnswer('Ralph PR #7 to shepherd'),
    });
    expect(run.status).toBe(0);
    expect(events(run)).toContain('usage-stop');
    // The one session is the one after the window reset, on the default work.
    expect(cases(run)).toEqual(['frontier ticket #1']);
  });

  it('parks on a described frontier ticket, which is not held', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...FAST,
      FAKE_USAGE_STOP: DRAIN,
      FAKE_GATE_FIRST_OUTPUT: workAnswer('frontier ticket #3 — x', { ticket: 3 }),
    });
    expect(run.status).toBe(0);
    expect(events(run)).toContain('usage-stop');
    expect(cases(run)).toEqual(['frontier ticket #1']);
  });
});

describe('the intake fields of a described case', () => {
  it('reach that session only, and never feed the backoff', () => {
    const run = runSupervisor(scratchWorktree(), ['2'], {
      ...GATED,
      FAKE_GATE_FIRST_OUTPUT: workAnswer('frontier ticket #9 — Nine', { intake: { build: '42', pr: '77' } }),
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
      FAKE_GATE_OUTPUT: workAnswer('Ralph PR #12 to shepherd', { watchPr: 12 }),
    });
    expect(run.status).toBe(0);
    expect(run.argv.some((line) => line.includes('backoff.ts fingerprint 12'))).toBe(true);
  });
});

// The ci-doctor's gate describes every work case in fields (#320): its own PR
// as `watch_pr` + `held`, its own unfinished claim as `held`, a regression,
// flake or parked ticket as `fields=yes` alone. The supervisor acts on those
// fields, never on the case text.
describe("the ci-doctor's described cases", () => {
  const FAST = { RALPH_CONTROL_POLL_SECONDS: '1', RALPH_USAGE_STOP_RECHECK_SECONDS: '1' };
  const DRAIN = 'drain\\t900\\tseven_day:1794841200\\tseven_day 81% ≥ 80% — no new work until Tue 17 11:02; parks at 95%';
  const fingerprints = (run: Run): string[] => run.argv.filter((line) => line.includes('backoff.ts fingerprint'));

  const doctorCases: { what: string; text: string; fields: { watchPr?: number; held?: boolean }; watched: string | null; held: boolean }[] = [
    {
      what: 'its own PR',
      text: 'Rafa PR #12 to shepherd',
      fields: { watchPr: 12, held: true },
      watched: '12',
      held: true,
    },
    {
      what: 'its own unfinished claim',
      text: "issue #901 carries this loop's unfinished claim — an iteration resumes it under §0's recovery",
      fields: { held: true },
      watched: null,
      held: true,
    },
    {
      what: 'a regression',
      text: 'regression on main — unit › a test has no open ci-health issue',
      fields: {},
      watched: null,
      held: false,
    },
  ];

  for (const { what, text, fields, watched, held } of doctorCases) {
    // One supervisor run per test, so each stays well inside its timeout on a
    // loaded host.
    const answer = workAnswer(text, fields, 'ci-doctor-gate');
    it(`watches ${watched === null ? 'no PR' : `PR #${watched}`} on ${what}`, () => {
      const run = runSupervisor(scratchWorktree(), ['1'], { ...GATED, FAKE_GATE_FIRST_OUTPUT: answer });
      expect(run.status).toBe(0);
      expect(cases(run)).toEqual([text]);
      const calls = fingerprints(run);
      if (watched === null) expect(calls).toEqual([]);
      else expect(calls.some((line) => line.includes(`backoff.ts fingerprint ${watched}`))).toBe(true);
    });

    it(`${held ? 'spawns' : 'parks'} under a usage drain on ${what}`, () => {
      const run = runSupervisor(scratchWorktree(), ['1'], { ...FAST, FAKE_USAGE_STOP: DRAIN, FAKE_GATE_FIRST_OUTPUT: answer });
      expect(run.status).toBe(0);
      expect(events(run)).toContain('usage-drain');
      if (held) {
        expect(events(run)).not.toContain('usage-stop');
        expect(cases(run)).toEqual([text]);
      } else {
        expect(events(run)).toContain('usage-stop');
        // The one session is the one after the window reset, on the default work.
        expect(cases(run)).toEqual(['frontier ticket #1']);
      }
    });
  }
});
