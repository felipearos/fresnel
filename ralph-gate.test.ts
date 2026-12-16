// @vitest-environment node
/**
 * The gated and ungated supervisor: waiting on the gate, stopping without it.
 *
 * Drives `ralph.sh` against the scratch worktree in test-support/test-ralph-fixture.ts;
 * its header says what these suites guard and how.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scratchWorktree, runSupervisor, gateCalls, gateAnswer, workAnswer } from './test-support/test-ralph-fixture';
import { subprocessSuite } from './test-support/test-timeouts';

subprocessSuite('runs ralph.sh through bash against fixture repos');

describe('the gated supervisor', () => {
  it('asks the gate, with its interval, before every iteration', () => {
    const run = runSupervisor(scratchWorktree(), ['2'], { RALPH_WAIT_FOR_WORK: '300' });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toEqual([
      'ralph/frontier/frontier-gate.ts 300 --claim',
      'ralph/frontier/frontier-gate.ts 300 --claim',
    ]);
  });

  it('records what the gate says while it waits, so an idle loop is legible', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], {
      RALPH_WAIT_FOR_WORK: '1',
      // The waiting line, then the work it waited for: the line is what the
      // log keeps, the outcome file what the supervisor acts on (#325).
      FAKE_GATE_OUTPUT: 'frontier-gate: the frontier is empty at 2026-08-20T11:15:00Z — waiting 1s (poll 4, idle 1h15m)\\n'
        + workAnswer('frontier ticket #1', { ticket: 1 }),
    });
    expect(run.supervisorLogs).toHaveLength(1);
    const log = readFileSync(join(work.root, '.ralph', 'logs', run.supervisorLogs[0]!), 'utf8');
    expect(log).toContain('poll 4, idle 1h15m');
    expect(log).toContain('frontier-gated — waits 1s between checks');
  });

  // A stop sent to an idle loop once sat unread for hours: the gate blocked
  // for as long as the frontier stayed empty, and the checkpoint only runs
  // between iterations. These pin the hand-back from every long wait.
  it('goes back to the checkpoint when the gate wakes for a control command', () => {
    const run = runSupervisor(scratchWorktree(), ['3'], {
      RALPH_WAIT_FOR_WORK: '300',
      FAKE_GATE_FIRST_OUTPUT: gateAnswer('frontier-gate: control command waiting — handing back to the supervisor', { outcome: 'control' }),
      FAKE_CONTROL_STOP_FROM: '2',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('stopped by an operator — stopped from the dashboard');
    expect(gateCalls(run.argv)).toEqual(['ralph/frontier/frontier-gate.ts 300 --claim']);
    expect(run.argv.filter((line) => line.startsWith('claude argv='))).toHaveLength(0);
  });

  it('cuts a blocked wait short when a command lands in the inbox', () => {
    const work = scratchWorktree();
    const inbox = join(work.root, '.ralph', 'control', 'inbox');
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(inbox, 'stop-1.json'), '{"version":1,"id":"stop-1","command":"stop"}\n');
    const started = Date.now();
    const run = runSupervisor(work, ['3'], {
      RALPH_WAIT_FOR_WORK: '120',
      RALPH_CONTROL_POLL_SECONDS: '1',
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
      FAKE_CONTROL_STOP_FROM: '2',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('stopped by an operator — stopped from the dashboard');
    // One iteration, then a 1s slice of the 120s wait, then the stop.
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(gateCalls(run.argv)).toHaveLength(1);
  });

  it('waits instead of exiting when an iteration comes back ALL_BLOCKED', () => {
    // The ungated supervisor stops here. This one goes back to the gate.
    const run = runSupervisor(scratchWorktree(), ['2'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('waiting for the frontier to widen');
    expect(gateCalls(run.argv)).toHaveLength(2);
  });

  it('waits instead of exiting when the backlog drains', () => {
    const run = runSupervisor(scratchWorktree(), ['2'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('waiting for new work');
    expect(gateCalls(run.argv)).toHaveLength(2);
  });

  it('stops on NEEDS_TRIAGE even though it is gated', () => {
    // The one sigil waiting cannot help with. A gated supervisor turns "nothing
    // right now" into a wait, but a broken environment is not a backlog state:
    // re-running it on a timer would fail the same way forever.
    const run = runSupervisor(scratchWorktree(), ['5'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>NEEDS_TRIAGE</ralph>',
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('halting for repair');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('stops once the gate and the iteration have disagreed twice running', () => {
    // A frontier ticket is self-limiting — the gate sees it, the iteration
    // claims it, the answer changes. A closable spec is not: if the iteration
    // declines it, nothing changes, and the pair would trade one Opus turn per
    // interval forever. The cap here is what makes a stable disagreement
    // different from a race.
    const run = runSupervisor(scratchWorktree(), ['20'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('disagree persistently');
    // Three iterations, not twenty — the cap never came into it. A coder holds
    // at the gate (#771): the first refusal writes the hold, and this fake
    // gate, which never reads the record, offers the same #1 again — so the
    // next two are the hold not taking, and those count as before.
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(3);
    // Each empty iteration asked whether the gate's ticket had been taken, and
    // nothing explained it, which is what makes these disagreements count.
    expect(run.argv.filter((l) => l === 'ralph/claims/claim-race.ts 1')).toHaveLength(3);
    expect(run.stdout).toContain('#1 is not claimed by another loop.');
  });

  it('goes back to the gate without counting a claim race it lost', () => {
    // #1397 and #1407: the gate named a ticket, another loop claimed it before
    // the iteration's real take-one, the iteration came back ALL_BLOCKED, and
    // two of those halted an idle loop for a human. A lost race says nothing
    // about the gate being wrong, so it must never reach the halt. Since #5
    // this is only the gate's unreadable-probe fallback: the fake gate's
    // default answer is not `claimed`, so the session is
    // the one that claims, as it did before, and these race tests hold.
    const run = runSupervisor(scratchWorktree(), ['4'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
      FAKE_CLAIM_RACE: '0',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).not.toContain('disagree persistently');
    expect(run.stdout).toContain(
      'lost the claim race for #1 to rafa (labeled rafa-wip) — back to the gate; not counted as a disagreement.',
    );
    expect(run.stdout).toContain('iteration cap (4) reached');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(4);
  }, 30_000);

  it('leaves the streak where it was across a lost race, so real disagreements still halt', () => {
    // Unexplained, lost, unexplained. The lost race neither counts nor resets:
    // resetting would let a loop that alternates a real disagreement with a
    // race run forever, and counting it is the bug. A coder's first
    // unexplained one is the hold (#771), so the halt is on the third
    // unexplained one, the fourth turn.
    const run = runSupervisor(scratchWorktree(), ['10'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
      FAKE_CLAIM_RACE: '1 0 1',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('lost the claim race for #1 to rafa');
    expect(run.stdout).toContain('2 iterations in a row found nothing');
    expect(run.stdout).toContain('disagree persistently');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(4);
  }, 30_000);

  it('does not count a disagreement it could not verify, and says so', () => {
    // A rate-limited or unreachable GitHub cannot tell a race from a real
    // disagreement. Halting on that would put a human on a network blip.
    const run = runSupervisor(scratchWorktree(), ['3'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
      FAKE_CLAIM_RACE: '3',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).not.toContain('disagree persistently');
    expect(run.stdout).toContain(
      'could not tell whether #1 was claimed by another loop: gh: API rate limit exceeded — not counted as a disagreement.',
    );
    expect(run.stdout).toContain('iteration cap (3) reached');
  }, 30_000);

  it('counts a check that could not run at all', () => {
    // A broken script is a harness fault, not a GitHub read. Excusing it would
    // switch the halt off for good, so it counts as it did before the check.
    const run = runSupervisor(scratchWorktree(), ['10'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
      FAKE_CLAIM_RACE: '2',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('the claim-race check for #1 failed (exit 2); counting the disagreement.');
    expect(run.stdout).toContain('disagree persistently');
    // The coder's first refusal is the hold (#771); the two after it count.
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(3);
  });

  it('asks about a claim race only when the gate named a frontier ticket', () => {
    // A closable spec is the stable disagreement the streak was built for:
    // no other loop can "win" it, so there is nothing to ask.
    const run = runSupervisor(scratchWorktree(), ['10'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
      FAKE_CLAIM_RACE: '0',
      // A closure parent names no ticket, so nothing can have raced for it.
      FAKE_GATE_OUTPUT: workAnswer('spec #5 has no open children left — closing it is the task'),
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('disagree persistently');
    expect(run.argv.filter((l) => l.includes('claims/claim-race.ts'))).toHaveLength(0);
  });

  it('does not ask about a claim race when the gate already held the claim (#5)', () => {
    // The coder's gate claimed #1 when it reported it, so no other loop can
    // have taken it in between: an empty iteration is a genuine disagreement,
    // counted through the streak as any other, with nothing to ask.
    const run = runSupervisor(scratchWorktree(), ['10'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
      FAKE_CLAIM_RACE: '0',
      FAKE_GATE_OUTPUT: workAnswer('frontier ticket #1 — Do it — claim held by this loop', { ticket: 1, claimed: true }),
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('disagree persistently');
    expect(run.argv.filter((l) => l.includes('claims/claim-race.ts'))).toHaveLength(0);
  });

  it('still asks about a race when only the title mentions the held-claim marker (#5)', () => {
    // The claim is the gate's `claimed` field, never the case text (#325): an
    // unclaimed verdict whose title quotes the marker must still be checked for a race.
    const run = runSupervisor(scratchWorktree(), ['3'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
      FAKE_CLAIM_RACE: '0',
      FAKE_GATE_OUTPUT: workAnswer('frontier ticket #1 — Document the "claim held by this loop" marker', { ticket: 1 }),
    });
    expect(run.status).toBe(0);
    expect(run.argv.filter((l) => l.includes('claims/claim-race.ts'))).not.toHaveLength(0);
    expect(run.stdout).not.toContain('disagree persistently');
  }, 30_000);

  it("asks the coder's gate to claim, both waiting and ungated (#5)", () => {
    const waiting = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: '<ralph>COMPLETE</ralph>',
    });
    expect(waiting.status).toBe(0);
    expect(gateCalls(waiting.argv)).not.toHaveLength(0);
    expect(gateCalls(waiting.argv).every((l) => l === 'ralph/frontier/frontier-gate.ts 1 --claim')).toBe(true);

    const once = runSupervisor(scratchWorktree(), ['1'], { FAKE_SIGIL: '<ralph>COMPLETE</ralph>' });
    expect(once.status).toBe(0);
    expect(gateCalls(once.argv)).toEqual(['ralph/frontier/frontier-gate.ts --once --claim']);
  });

  it('resets the disagreement streak when an iteration does work', () => {
    // Blocked, working, blocked, working. The two blocked iterations are not
    // consecutive, so the guard must not fire — otherwise a healthy loop that
    // merely passes through an empty frontier twice would stop for good.
    // Without the reset this run stops after the third iteration instead.
    const run = runSupervisor(scratchWorktree(), ['4'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL_ALTERNATE: '1',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).not.toContain('disagree persistently');
    expect(run.stdout).toContain('iteration cap (4) reached');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(4);
  });

  // #771: a holding role (the coder here) records the verdict an iteration
  // refuted, and its gate holds on it instead of spawning on it again.
  const heldRecord = (work: ReturnType<typeof scratchWorktree>, path = join(work.root, '.ralph', 'logs', 'gate-verdict.json')) =>
    existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>) : null;
  const seedHeld = (work: ReturnType<typeof scratchWorktree>, held: Record<string, unknown>) =>
    writeFileSync(join(work.root, '.ralph', 'logs', 'gate-verdict.json'), JSON.stringify({ version: 1, ...held }));
  const eventsOf = (argv: string[]): string[] =>
    argv.flatMap((l) => {
      const m = /^ralph\/loop\/loop-state\.ts record --event (\S+)/.exec(l);
      return m?.[1] ? [m[1]] : [];
    });
  /** The argv lines from the n-th coder gate call (1-based) up to the next one. */
  const afterGate = (argv: string[], n: number): string[] => {
    const at = argv.map((l, i) => (l.includes('frontier/frontier-gate.ts') ? i : -1)).filter((i) => i >= 0);
    return argv.slice(at[n - 1], at[n] ?? argv.length);
  };
  /** The argv lines before the n-th coder gate call (1-based), back to the previous one. */
  const beforeGate = (argv: string[], n: number): string[] => {
    const at = argv.map((l, i) => (l.includes('frontier/frontier-gate.ts') ? i : -1)).filter((i) => i >= 0);
    return argv.slice(n >= 2 ? at[n - 2] : 0, at[n - 1]);
  };

  it('holds at the gate on a refuted verdict, and clears the hold when the gate names another ticket', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['2'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_GATE_SEES_HELD: '1',
      // The second session ends the run before anything after it could touch
      // the record, so what is left on disk is what the gate's answer did.
      FAKE_SIGIL_SEQUENCE: '<ralph>ALL_BLOCKED</ralph>|<ralph>NEEDS_TRIAGE</ralph>',
      FAKE_GATE_NTH: '2',
      FAKE_GATE_NTH_OUTPUT: workAnswer('frontier ticket #2', { ticket: 2 }),
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('holding at the gate until its verdict changes (frontier ticket #1)');
    expect(run.stdout).not.toContain('disagree persistently');
    // The refusal is a hold, which the panel reads as idle — not a blocked wait.
    const firstRound = afterGate(run.argv, 1);
    expect(eventsOf(firstRound)).toContain('gate-hold');
    expect(eventsOf(firstRound)).not.toContain('blocked-wait');
    // The record the second gate was asked under: frontier ticket #1.
    const asked = run.argv.filter((l) => l.startsWith('gate held='));
    expect(asked[0]).toBe('gate held=none');
    expect(asked[1]).toContain('"kind":"frontier-ticket","ticket":1,');
    // The gate named #2, so the hold on #1 was cleared before that session.
    const secondRound = afterGate(run.argv, 2);
    const clearAt = secondRound.findIndex((l) => l.startsWith('ralph/claims/gate-verdict-store.ts clear --keep-if-case frontier ticket #2'));
    const sessionAt = secondRound.findIndex((l) => l.startsWith('claude run-id='));
    expect(clearAt).toBeGreaterThanOrEqual(0);
    expect(clearAt).toBeLessThan(sessionAt);
    expect(heldRecord(work)).toBeNull();
  }, 30_000);

  it('falls back to the disagreement streak when the hold cannot be written', () => {
    const work = scratchWorktree();
    // A regular file where the record's directory should be.
    writeFileSync(join(work.root, 'not-a-dir'), 'x');
    const run = runSupervisor(work, ['20'], {
      RALPH_WAIT_FOR_WORK: '1',
      RALPH_GATE_VERDICT_STORE: join(work.root, 'not-a-dir', 'gate-verdict.json'),
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('the gate verdict record could not be written (exit 1); the disagreement counts.');
    expect(eventsOf(run.argv)).toContain('blocked-wait');
    expect(eventsOf(run.argv)).not.toContain('gate-hold');
    expect(run.stdout).toContain('disagree persistently');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(2);
  }, 30_000);

  it('tells the operator once when the hold outlasts its budget, and keeps the loop on the needs-you list', () => {
    const work = scratchWorktree();
    const first = '2026-11-01T00:00:00.000Z';
    seedHeld(work, { kind: 'frontier-ticket', ticket: 1, first, notified: false });
    const run = runSupervisor(work, ['1'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_GATE_FIRST_OUTPUT: gateAnswer(
        `frontier-gate: hold budget spent — frontier ticket #1 held since ${first} (2d) — after poll 3`,
        { outcome: 'hold-budget', reason: `frontier ticket #1 held since ${first} (2d)`, poll: 3 },
      ),
      // The gate after the hand-back offers the held verdict again; the
      // iteration refuses it, which is the hold not taking — so the record
      // stays for this test to read.
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
    });
    expect(run.status).toBe(0);
    const pushes = run.argv.filter((l) => l.includes('push-notification.ts push --kind gate-hold-exhausted'));
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toContain(`--occurrence gate-hold-exhausted:frontier-ticket:1:${first}`);
    expect(pushes[0]).toContain('--subject ralph has held on one gate verdict past its budget');
    expect(pushes[0]).toContain(`frontier ticket #1, held since ${first}`);
    expect(pushes[0]).toContain('gate-verdict-store.ts clear (in ');
    expect(pushes[0]).toContain('--priority high');
    expect(heldRecord(work)).toMatchObject({ kind: 'frontier-ticket', ticket: 1, first, notified: true });
    // The hand-back spawned no session: the only one ran after the second gate.
    expect(afterGate(run.argv, 1).filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    expect(eventsOf(afterGate(run.argv, 1))).toContain('gate-hold-exhausted');
    // Before the re-gate, the wait re-records the exhausted hold, not a plain
    // wait: the panel reads only the last event, and this one reads blocked.
    const beforeRegate = eventsOf(beforeGate(run.argv, 2));
    expect(beforeRegate.at(-1)).toBe('gate-hold-exhausted');
    expect(beforeRegate).not.toContain('frontier-wait');
    expect(eventsOf(beforeGate(run.argv, 1)).at(-1)).toBe('frontier-wait');
    expect(run.stdout).toContain('the operator is notified, and the loop keeps holding');
  }, 30_000);

  it('marks the record released and re-gates without a session when the gate releases its hold', () => {
    const work = scratchWorktree();
    seedHeld(work, { kind: 'frontier-ticket', ticket: 1, first: '2026-11-01T00:00:00.000Z', notified: false });
    const run = runSupervisor(work, ['1'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_GATE_SEES_HELD: '1',
      FAKE_GATE_FIRST_OUTPUT: gateAnswer('frontier-gate: hold released — the frontier is empty', {
        outcome: 'hold-released',
        reason: 'the frontier is empty',
        poll: 0,
      }),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("the gate's hold is released — the frontier is empty.");
    // Released, not deleted, before the gate was asked again — its clock kept —
    // and nothing spawned in between.
    const asked = run.argv.filter((l) => l.startsWith('gate held='));
    expect(asked[0]).toContain('"ticket":1,');
    expect(asked[0]).not.toContain('"released":true');
    expect(asked[1]).toContain('"released":true');
    expect(asked[1]).toContain('"first":"2026-11-01T00:00:00.000Z"');
    expect(afterGate(run.argv, 1).filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
    expect(afterGate(run.argv, 1)).toContain('ralph/claims/gate-verdict-store.ts release');
    expect(afterGate(run.argv, 1)).not.toContain('ralph/claims/gate-verdict-store.ts clear');
  }, 30_000);

  const RELEASED_1 = gateAnswer('frontier-gate: hold released — every frontier candidate is held (#1)', {
    outcome: 'hold-released',
    reason: 'every frontier candidate is held (#1)',
    poll: 0,
  });
  const OFFERS_1 = workAnswer('frontier ticket #1', { ticket: 1 });

  it('re-holds a verdict that comes back after a flaky release on its original clock, without counting it', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['2'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_GATE_SEES_HELD: '1',
      FAKE_GATE_SEQUENCE: [OFFERS_1, RELEASED_1, OFFERS_1].join('|'),
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
    });
    expect(run.status).toBe(0);
    const asked = run.argv.filter((l) => l.startsWith('gate held='));
    // Held after the first refusal, then released — kept, not deleted — when
    // the next poll read every candidate as held.
    expect(asked[1]).toContain('"ticket":1,');
    expect(asked[1]).not.toContain('"released":true');
    expect(asked[2]).toContain('"released":true');
    const first = /"first":"([^"]+)"/.exec(asked[1] ?? '')?.[1];
    expect(first).toBeTruthy();
    // The release spawned nothing; #1's return did, and the record survived it.
    expect(afterGate(run.argv, 2).filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
    expect(afterGate(run.argv, 2)).toContain('ralph/claims/gate-verdict-store.ts release');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(2);
    // The second refusal re-holds on the original clock: a hold, not a disagreement.
    expect(eventsOf(afterGate(run.argv, 3))).toContain('gate-hold');
    expect(eventsOf(afterGate(run.argv, 3))).not.toContain('blocked-wait');
    expect(run.stdout.match(/holding at the gate until its verdict changes \(frontier ticket #1\)/g)).toHaveLength(2);
    expect(run.stdout).not.toContain('offered the verdict it was holding on again');
    expect(run.stdout).not.toContain('disagree persistently');
    expect(heldRecord(work)).toMatchObject({ kind: 'frontier-ticket', ticket: 1, first, released: false, reholds: 1 });
  }, 30_000);

  it('bounds a verdict that keeps flapping: the second return counts, the third halts', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['20'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_GATE_SEQUENCE: [OFFERS_1, RELEASED_1, OFFERS_1, RELEASED_1, OFFERS_1, RELEASED_1, OFFERS_1].join('|'),
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
    });
    // Four sessions, every one refusing #1: the first holds fresh, the first
    // return re-holds silently, the second return re-holds but counts (streak
    // 1), the third counts again (streak 2) and halts — not one per flap forever.
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(4);
    expect(run.stdout.match(/holding at the gate until its verdict changes/g)).toHaveLength(2);
    expect(run.stdout.match(
      /the gate offered the verdict it was holding on again \(frontier ticket #1\); the disagreement counts\./g,
    )).toHaveLength(2);
    expect(run.stdout).toContain('disagree persistently');
    expect(eventsOf(run.argv)).toContain('gate-disagreement');
    expect(heldRecord(work)).toMatchObject({ kind: 'frontier-ticket', ticket: 1, released: false, reholds: 3 });
  }, 30_000);

  it('stops for a human instead of spending a session each time the verdict changes back', () => {
    const work = scratchWorktree();
    const OFFERS_2 = workAnswer('frontier ticket #2', { ticket: 2 });
    // Two refuted tickets taking turns at the head of the frontier (#290):
    // each change clears the other's record, so every refusal is a fresh hold.
    const run = runSupervisor(work, ['20'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_GATE_SEQUENCE: Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? OFFERS_1 : OFFERS_2)).join('|'),
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
    });
    // Four sessions: #1 and #2 hold free, #1's return holds but counts
    // (streak 1), #2's return counts again (streak 2) and halts.
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(4);
    expect(run.stdout.match(/holding at the gate until its verdict changes/g)).toHaveLength(2);
    expect(run.stdout).toContain(
      '3 refuted verdicts in a row with no work between, the last frontier ticket #1; holding on it, and the disagreement counts.',
    );
    expect(run.stdout).toContain('disagree persistently');
    expect(eventsOf(run.argv)).toContain('gate-disagreement');
    // The record holds the last refuted verdict, so a restarted loop still holds on it.
    expect(heldRecord(work)).toMatchObject({ kind: 'frontier-ticket', ticket: 2, released: false });
  }, 30_000);

  it('starts the run of refuted verdicts again once work flows', () => {
    const work = scratchWorktree();
    const OFFERS_2 = workAnswer('frontier ticket #2', { ticket: 2 });
    const run = runSupervisor(work, ['5'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_GATE_SEQUENCE: [OFFERS_1, OFFERS_2, OFFERS_1, OFFERS_2, OFFERS_1].join('|'),
      // Two refusals, one session that did work, then two more: four holds,
      // none counted, because the work reset the run.
      FAKE_SIGIL_SEQUENCE: [
        '<ralph>ALL_BLOCKED</ralph>', '<ralph>ALL_BLOCKED</ralph>', '<ralph>DONE</ralph>',
        '<ralph>ALL_BLOCKED</ralph>', '<ralph>ALL_BLOCKED</ralph>',
      ].join('|'),
    });
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(5);
    expect(run.stdout.match(/holding at the gate until its verdict changes/g)).toHaveLength(4);
    expect(run.stdout).not.toContain('refuted verdicts in a row');
    expect(run.stdout).not.toContain('disagree persistently');
  }, 30_000);

  it('keeps the bound when a retry-later iteration falls between the refusals', () => {
    const work = scratchWorktree();
    const OFFERS_3 = workAnswer('frontier ticket #3', { ticket: 3 });
    const OFFERS_2 = workAnswer('frontier ticket #2', { ticket: 2 });
    const run = runSupervisor(work, ['20'], {
      RALPH_WAIT_FOR_WORK: '1',
      RALPH_BACKOFF_BASE_SECONDS: '1',
      RALPH_BACKOFF_POLL_SECONDS: '1',
      FAKE_GATE_SEQUENCE: [OFFERS_1, OFFERS_2, OFFERS_1, OFFERS_3, OFFERS_2, OFFERS_3, OFFERS_1, OFFERS_3].join('|'),
      FAKE_SIGIL_SEQUENCE: [
        '<ralph>ALL_BLOCKED</ralph>', '<ralph>ALL_BLOCKED</ralph>', '<ralph>ALL_BLOCKED</ralph>',
        '<ralph>RETRY_LATER</ralph>', '<ralph>ALL_BLOCKED</ralph>', '<ralph>RETRY_LATER</ralph>',
        '<ralph>ALL_BLOCKED</ralph>', '<ralph>RETRY_LATER</ralph>',
      ].join('|'),
    });
    // The third refusal counts (streak 1); the retry-later resets the streak,
    // but the fourth refusal is past the free holds by two and halts.
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(5);
    expect(run.stdout).toContain('4 refuted verdicts in a row with no work between');
    expect(run.stdout).toContain('disagree persistently');
  }, 30_000);

  it('after the budget hand-back, keeps holding without another push or session', () => {
    const work = scratchWorktree();
    const first = '2026-11-01T00:00:00.000Z';
    seedHeld(work, { kind: 'frontier-ticket', ticket: 1, first, notified: false });
    const holding =
      `frontier-gate: holding on an unchanged verdict (frontier ticket #1, held since ${first}): frontier ticket #1`
      + ' at 2026-11-11T00:00:00Z — waiting 1s (poll 4, idle 3s)';
    const run = runSupervisor(work, ['3'], {
      RALPH_WAIT_FOR_WORK: '1',
      REAL_CONTROLS: '1',
      RALPH_CONTROL_POLL_SECONDS: '1',
      FAKE_GATE_SEQUENCE: [
        gateAnswer(`frontier-gate: hold budget spent — frontier ticket #1 held since ${first} (10d) — after poll 3`, {
          outcome: 'hold-budget',
          reason: `frontier ticket #1 held since ${first} (10d)`,
          poll: 3,
        }),
        // The next gate run holds, then an operator's stop ends the run: the
        // only way out of a gate that keeps holding without a session.
        `STOP:${gateAnswer(`${holding}\\nfrontier-gate: control command waiting — handing back to the supervisor`, { outcome: 'control' })}`,
      ].join('|'),
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('stopped by an operator — that is enough for tonight');
    expect(run.argv.filter((l) => l.includes('push-notification.ts push --kind gate-hold-exhausted'))).toHaveLength(1);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
    expect(heldRecord(work)).toMatchObject({ kind: 'frontier-ticket', ticket: 1, first, notified: true });
  }, 30_000);

  it('keeps the hold across a retry-later iteration, and drops it after one that worked', () => {
    const held = { kind: 'frontier-ticket', ticket: 1, first: '2026-11-01T00:00:00.000Z', notified: false };
    // The gate offers the held #1 both times, so the clear before the session
    // keeps it: only what the iteration's ending does is under test.
    const later = scratchWorktree();
    seedHeld(later, held);
    const retry = runSupervisor(later, ['1'], { RALPH_WAIT_FOR_WORK: '1', FAKE_SIGIL: '<ralph>RETRY_LATER</ralph>' });
    expect(retry.status).toBe(0);
    expect(heldRecord(later)).toMatchObject(held);

    const worked = scratchWorktree();
    seedHeld(worked, held);
    const done = runSupervisor(worked, ['1'], { RALPH_WAIT_FOR_WORK: '1', FAKE_SIGIL: '<ralph>DONE</ralph>' });
    expect(done.status).toBe(0);
    expect(heldRecord(worked)).toBeNull();
  }, 30_000);

  it('never touches the record when ungated', () => {
    const run = runSupervisor(scratchWorktree(), ['3'], { FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>' });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('everything remaining is blocked; needs human triage.');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
    expect(run.argv.some((l) => l.includes('claims/gate-verdict-store.ts'))).toBe(false);
  });

  it('refuses to start on a hold budget that is not a positive whole number of hours', () => {
    for (const budget of ['0', 'x', '1.5']) {
      const run = runSupervisor(scratchWorktree(), ['1'], {
        RALPH_WAIT_FOR_WORK: '1',
        RALPH_GATE_HOLD_BUDGET_HOURS: budget,
      });
      expect(run.status, budget).toBe(1);
      expect(run.stderr).toContain(`RALPH_GATE_HOLD_BUDGET_HOURS must be a positive whole number of hours; got '${budget}'`);
      expect(run.argv.some((l) => l.startsWith('claude '))).toBe(false);
    }
  });

  it('still treats a missing sigil as fatal', () => {
    const run = runSupervisor(scratchWorktree(), ['5'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_SIGIL: 'the iteration wandered off',
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('without a sigil');
  });

  it('names a spent usage limit and its reset when the wait cannot be armed', () => {
    // 2026-10-21: thirteen loops read "ended without a sigil" on the dashboard
    // when every one of them had hit the five_hour window, and the reset time
    // was only in the iteration log. A rejection is now waited out (#407), so
    // the stop is left only for a reader that cannot arm the wait: a directory
    // where its state file goes makes `usage-limit.ts detect` fail.
    const root = scratchWorktree();
    mkdirSync(join(root.root, '.ralph', 'logs', 'usage-wait.json'));
    const stream = join(root.home, 'limit.jsonl');
    writeFileSync(stream, [
      JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: "You've hit your session limit · resets 10:30pm (America/Santiago)" }] } }),
      JSON.stringify({ type: 'result', subtype: 'success', result: "You've hit your session limit · resets 10:30pm (America/Santiago)", permission_denials: [] }),
    ].join('\n') + '\n');
    const run = runSupervisor(root, ['1'], { FAKE_STREAM_FILE: stream, FAKE_CLAUDE_STATUS: '1' });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain(
      'iteration 1 hit the Claude 5-hour session usage limit, which resets 10:30pm (America/Santiago) — stopping',
    );
    expect(run.stdout).not.toContain('ended without a sigil');
    const stop = run.argv.find((line) => line.includes('loop-state.ts record') && line.includes('--event usage-limit-stop --stop failed'));
    expect(stop).toContain('hit the Claude 5-hour session usage limit, which resets 10:30pm (America/Santiago)');
    expect(run.argv.some((line) => line.includes('loop-state.ts record') && line.includes('--event no-sigil'))).toBe(false);
  });

  it('keeps the missing-sigil reason when an earlier rejection was waited out', () => {
    const root = scratchWorktree();
    const stream = join(root.home, 'recovered.jsonl');
    writeFileSync(stream, [
      JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' } }),
      JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' } }),
      JSON.stringify({ type: 'result', subtype: 'success', result: 'wandered off', permission_denials: [] }),
    ].join('\n') + '\n');
    const run = runSupervisor(root, ['1'], { FAKE_STREAM_FILE: stream });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('ended without a sigil');
    expect(run.stdout).not.toContain('usage limit');
  });

  it('stops if the gate itself cannot run', () => {
    // Retried first, since exit 2 is also what a transient spawn failure looks
    // like (see "a gate that never reached a verdict"), so the waits are turned
    // down to keep this inside the spawn timeout.
    const run = runSupervisor(scratchWorktree(), ['2'], {
      RALPH_WAIT_FOR_WORK: '1',
      FAKE_GATE_STATUS: '2',
      RALPH_GATE_RETRY_SECONDS: '1',
    });
    expect(run.status).toBe(1);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  });

  it.each(['0', '-1', 'later', '5m'])('refuses to start on a bad interval (%s)', (interval) => {
    const run = runSupervisor(scratchWorktree(), ['1'], { RALPH_WAIT_FOR_WORK: interval });
    expect(run.status).toBe(1);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  });
});

describe('the ungated supervisor', () => {
  it('spawns when the pre-flight check says there is work', () => {
    // The gate's default fake answer is "work available", so the run proceeds
    // — the check decides between spawning and not, it never delays a spawn
    // that has work waiting.
    const run = runSupervisor(scratchWorktree(), ['1'], { FAKE_SIGIL: '<ralph>COMPLETE</ralph>' });
    expect(run.status).toBe(0);
    expect(gateCalls(run.argv)).toEqual(['ralph/frontier/frontier-gate.ts --once --claim']);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('still stops on ALL_BLOCKED', () => {
    const run = runSupervisor(scratchWorktree(), ['5'], {
      FAKE_SIGIL: '<ralph>ALL_BLOCKED</ralph>',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('needs human triage');
    // One iteration, not five: the sigil ended the run.
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('stops on NEEDS_TRIAGE', () => {
    const run = runSupervisor(scratchWorktree(), ['5'], {
      FAKE_SIGIL: '<ralph>NEEDS_TRIAGE</ralph>',
    });
    // Non-zero: unlike a drained backlog, this is a fault, and a supervisor
    // that exited 0 would look to a watcher like an orderly finish.
    expect(run.status).toBe(1);
    // Distinct wording from the streak-limit stop, which also asks for a
    // human: that one exits 0 after clean sigils, this one exits 1 because the
    // iteration never got started. A watcher grepping stdout has to be able to
    // tell them apart.
    expect(run.stdout).toContain('halting for repair');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('lets a fault outrank a soft stop when the final message carries both', () => {
    // The supervisor matches sigils as unanchored substrings, so the order the
    // greps are written IS the precedence. Reading this message as COMPLETE would
    // retire a loop that never reached the backlog, and retire it exit 0 — an
    // orderly finish, to anyone watching.
    const run = runSupervisor(scratchWorktree(), ['5'], {
      FAKE_SIGIL: '<ralph>COMPLETE</ralph> then <ralph>NEEDS_TRIAGE</ralph>',
    });

    expect(run.status).toBe(1);
    expect(run.stdout).toContain('halting for repair');
  });

  it('runs up to the cap and then stops', () => {
    const run = runSupervisor(scratchWorktree(), ['3']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('iteration cap (3) reached');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(3);
  });

  it('runs with no cap at 0, until something other than a count stops it', () => {
    // `roles/roles.ts`'s `maxIterations` is null for the event-driven roles,
    // which `start.sh` passes as 0. Four finished turns, then a fault: the
    // fault ends the run on the fifth turn — the cap never does.
    const run = runSupervisor(scratchWorktree(), ['0'], {
      FAKE_SIGIL_SEQUENCE: [...Array(4).fill('<ralph>DONE</ralph>'), '<ralph>NEEDS_TRIAGE</ralph>'].join('|'),
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('iteration 1/∞');
    expect(run.stdout).toContain('halting for repair');
    expect(run.stdout).not.toContain('iteration cap');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(5);
  }, 30_000);

  it('refuses a cap that is not a whole number', () => {
    const run = runSupervisor(scratchWorktree(), ['many']);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('max_iterations must be a whole number');
  });
});
