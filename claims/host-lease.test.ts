// @vitest-environment node
/**
 * The host lease: a quiet host for a heavy command an acceptance criterion
 * needs and CI does not produce (loggd #1604 / PR #1809, 2026-09-29).
 *
 * These pin the part that matters most: it is NOT something loops race for.
 * Every limit below is enforced by the store, whatever the prompt says.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { ghFailed, ghOk } from '../test-support/gh-run';
import { subprocessSuite } from '../test-support/test-timeouts';

import {
  acquire,
  admit,
  emptyStore,
  grant,
  grantDevice,
  HELD_CONTROL_EXIT,
  heldBack,
  holderLapsed,
  leaseInUse,
  main,
  othersInTurn,
  parsePolicy,
  parseRequest,
  promote,
  prune,
  readCi,
  readMergeQueue,
  CI_READ_GH_CALLS,
  readStore,
  releaseLease,
  releaseRun,
  resumePrompt,
  withStore,
  yieldDrain,
  type AcquireDeps,
  type CiRead,
  type LeaseRequest,
  type Party,
  type Policy,
} from './host-lease';
import { requiredFromEnv } from '../ci/check-reading';
import type { Fence, FenceHold } from './buildkite-fence';

// `main` resolves the store by shelling out to `git rev-parse`, and the held
// `turn-begin` below waits a real control-poll slice, so this file's runtime
// follows the host's load — the 5 s default is what #187 showed stretching to
// 13 s on the box that also runs the loops and CI.
subprocessSuite('resolves the lease store with git rev-parse, waits a real control slice, and reads CI through a fake gh');

const T0 = Date.parse('2026-09-29T10:40:00Z');
const policy: Policy = parsePolicy({});
const alive = (): boolean => true;

const party = (loop: string, run = `${loop}-run`): Party => ({ run, loop, pid: 4242, host: 'box' });
const request = (ticket = 1604): LeaseRequest => ({
  ticket,
  command: 'bun run build at origin/main and at HEAD',
  criterion: 'AC5: before/after raw and gzip -9 client JS for /show/[id]',
  whyNotCi: 'no CI job emits client-reference manifest sizes',
  fenceEvidence: 'buildkite-agent busy at 08:47, 08:49, 08:52, 10:36',
});

const scratch: string[] = [];
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const storePath = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ralph-host-lease-'));
  scratch.push(dir);
  return join(dir, 'ralph-host-lease.json');
};

describe('the policy knobs', () => {
  it('defaults every limit on', () => {
    expect(policy).toMatchObject({ perTicket: 2, queueMax: 2, loopCooldownSeconds: 21600, spacingSeconds: 1800 });
  });

  it('gives the wait for turns its own deadline, refused like the others when it is invalid (#650)', () => {
    expect(policy.turnDrainSeconds).toBe(1200);
    expect(parsePolicy({ RALPH_HOST_LEASE_TURN_DRAIN_SECONDS: '600' }).turnDrainSeconds).toBe(600);
    expect(() => parsePolicy({ RALPH_HOST_LEASE_TURN_DRAIN_SECONDS: '0' })).toThrow(/TURN_DRAIN_SECONDS must be positive/);
    expect(() => parsePolicy({ RALPH_HOST_LEASE_TURN_DRAIN_SECONDS: 'soon' })).toThrow(/whole number/);
  });

  it('refuses a zero that would switch a limit off', () => {
    expect(() => parsePolicy({ RALPH_HOST_LEASE_PER_TICKET: '0' })).toThrow(/must be positive/);
    expect(() => parsePolicy({ RALPH_HOST_LEASE_QUEUE_MAX: 'lots' })).toThrow(/whole number/);
  });
});

describe('the request a session writes', () => {
  it('reads a complete request', () => {
    expect(parseRequest(JSON.stringify(request()))).toEqual(request());
  });

  it.each([
    ['not JSON', '{', /not JSON/],
    ['no ticket', JSON.stringify({ ...request(), ticket: 0 }), /no ticket/],
    ['an empty criterion', JSON.stringify({ ...request(), criterion: '' }), /criterion/],
    ['a token why-not-CI', JSON.stringify({ ...request(), whyNotCi: 'it cannot' }), /whyNotCi/],
    ['no fence evidence', JSON.stringify({ ...request(), fenceEvidence: undefined }), /fenceEvidence/],
  ])('refuses %s', (_, raw, why) => {
    expect(parseRequest(raw)).toMatch(why);
  });
});

describe('who may queue', () => {
  it('queues the claimed ticket', () => {
    const store = emptyStore();
    expect(admit(store, party('testo'), request(), 1604, policy, T0)).toEqual({ ok: true });
    expect(store.queue).toHaveLength(1);
  });

  it('refuses a loop with no claim, or a request for someone else\'s ticket', () => {
    expect(admit(emptyStore(), party('testo'), request(), null, policy, T0)).toMatchObject({ ok: false, why: /no claimed ticket/ });
    expect(admit(emptyStore(), party('testo'), request(1604), 1630, policy, T0)).toMatchObject({ ok: false, why: /#1630/ });
  });

  it('gives a run one place, not one per retry', () => {
    const store = emptyStore();
    admit(store, party('testo'), request(), 1604, policy, T0);
    expect(admit(store, party('testo'), request(), 1604, policy, T0)).toMatchObject({ ok: false, why: /already/ });
    expect(store.queue).toHaveLength(1);
  });

  it('caps grants per ticket, ever', () => {
    const store = emptyStore();
    store.tickets['1604'] = { grants: 2, lastGrantAt: '2026-09-20T00:00:00Z' };
    expect(admit(store, party('testo'), request(), 1604, policy, T0)).toMatchObject({ ok: false, why: /PER_TICKET/ });
  });

  it('counts a refused ask against the ticket, so knocking every iteration runs out', () => {
    const store = emptyStore();
    store.queue = [
      { ...party('ralph'), ticket: 1, command: 'x', queuedAt: 'x' },
      { ...party('remo'), ticket: 2, command: 'x', queuedAt: 'x' },
    ];
    for (let ask = 0; ask < policy.asksPerTicket; ask++) {
      expect(admit(store, party('testo'), request(), 1604, policy, T0)).toMatchObject({ ok: false, why: /QUEUE_MAX/ });
    }
    store.queue = [];
    expect(admit(store, party('testo'), request(), 1604, policy, T0)).toMatchObject({ ok: false, why: /ASKS_PER_TICKET/ });
  });

  it('cools a loop down after its grant', () => {
    const store = emptyStore();
    store.loops.testo = { lastGrantAt: new Date(T0 - 3600_000).toISOString() };
    expect(admit(store, party('testo'), request(), 1604, policy, T0)).toMatchObject({ ok: false, why: /COOLDOWN/ });
    expect(admit(store, party('testo'), request(), 1604, policy, T0 + 6 * 3600_000)).toEqual({ ok: true });
  });

  it('refuses rather than piles up past the queue limit', () => {
    const store = emptyStore();
    admit(store, party('ralph'), request(1), 1, policy, T0);
    admit(store, party('remo'), request(2), 2, policy, T0);
    expect(admit(store, party('rulo'), request(3), 3, policy, T0)).toMatchObject({ ok: false, why: /QUEUE_MAX/ });
  });
});

describe('who holds the host, in what order', () => {
  it('serves the queue first-come, first-served', () => {
    const store = emptyStore();
    admit(store, party('ralph'), request(1), 1, policy, T0);
    admit(store, party('remo'), request(2), 2, policy, T0);
    expect(promote(store, 'remo-run', policy, T0)).toBe(false);
    expect(promote(store, 'ralph-run', policy, T0)).toBe(true);
    expect(store.holder).toMatchObject({ loop: 'ralph', state: 'draining' });
    expect(promote(store, 'remo-run', policy, T0)).toBe(false);
  });

  it('spaces one lease from the next', () => {
    const store = emptyStore();
    store.lastReleasedAt = new Date(T0 - 60_000).toISOString();
    admit(store, party('remo'), request(2), 2, policy, T0);
    expect(promote(store, 'remo-run', policy, T0)).toBe(false);
    expect(promote(store, 'remo-run', policy, T0 + policy.spacingSeconds * 1000)).toBe(true);
  });

  it('holds back everyone but the holder, and counts a grant against both limits', () => {
    const store = emptyStore();
    admit(store, party('testo'), request(), 1604, policy, T0);
    promote(store, 'testo-run', policy, T0);
    expect(heldBack(store, 'remo-run')).toMatchObject({ loop: 'testo' });
    expect(heldBack(store, 'testo-run')).toBeNull();
    grant(store, 'testo-run', policy, T0);
    expect(store.tickets['1604']?.grants).toBe(1);
    expect(store.loops.testo?.lastGrantAt).toBe(new Date(T0).toISOString());
    expect(releaseRun(store, 'testo-run', T0 + 1000)).toBe(true);
    expect(heldBack(store, 'remo-run')).toBeNull();
  });

  it('clears a holder whose supervisor died, or whose grant ran out', () => {
    const dead = emptyStore();
    admit(dead, party('testo'), request(), 1604, policy, T0);
    promote(dead, 'testo-run', policy, T0);
    dead.turns['remo-run'] = { loop: 'remo', pid: 1, host: 'box', since: 'x' };
    expect(prune(dead, T0, () => false).length).toBe(2);
    expect(dead.holder).toBeNull();
    expect(dead.turns).toEqual({});

    const late = emptyStore();
    admit(late, party('testo'), request(), 1604, policy, T0);
    promote(late, 'testo-run', policy, T0);
    grant(late, 'testo-run', policy, T0);
    prune(late, T0 + policy.grantSeconds * 1000, alive);
    expect(late.holder).toBeNull();
  });
});

describe('the supervisor\'s wait', () => {
  const deps = (path: string, overrides: Partial<AcquireDeps> & { reads?: CiRead[] } = {}): AcquireDeps => {
    let now = T0;
    const reads = overrides.reads ?? [{ busy: false, detail: 'idle' }];
    let read = 0;
    return {
      path,
      party: party('testo'),
      policy: { ...policy, pollSeconds: 60 },
      now: () => now,
      sleep: async (ms) => { now += ms; },
      alive,
      ci: () => reads[Math.min(read++, reads.length - 1)]!,
      log: () => {},
      ...overrides,
    };
  };

  it('drains until no other loop is in a turn and CI is idle twice running, then grants', async () => {
    const path = storePath();
    writeFileSync(path, JSON.stringify({ ...emptyStore(), turns: { 'remo-run': { loop: 'remo', pid: 7, host: 'box', since: 'x' } } }));
    let turnsLeft = 2;
    const d = deps(path, {
      reads: [{ busy: true, detail: 'pending: #1810 buildkite/loggd' }, { busy: false, detail: 'idle' }, { busy: false, detail: 'idle' }],
      // remo's turn ends after two polls.
      alive: (p) => (p.pid === 7 ? turnsLeft-- > 0 : true),
    });
    const result = await acquire(request(), 1604, d);
    expect(result.outcome).toBe('granted');
    expect(result.expiresAt).not.toBeNull();
    const store = readStore(path);
    expect(store.holder).toMatchObject({ state: 'granted', loop: 'testo' });
    expect(store.tickets['1604']?.grants).toBe(1);
  });

  it('gives up and releases the others when the host never goes quiet', async () => {
    const path = storePath();
    const result = await acquire(request(), 1604, deps(path, { reads: [{ busy: true, detail: 'pending' }] }));
    expect(result.outcome).toBe('drain-timeout');
    expect(readStore(path).holder).toBeNull();
    expect(readStore(path).tickets['1604']).toMatchObject({ grants: 0, asks: 1 });
  });

  describe('with a CI fence (#90)', () => {
    // 2026-12-01, loggd #3863: the merge queue kept a required check pending
    // for the whole 5400 s drain, from PRs approved before it began. The
    // checks never go idle here; only the fence can drain the host.
    const mergeQueue: CiRead[] = [{ busy: true, detail: 'pending: #4108 buildkite/acme, main buildkite/acme' }];
    const inTurn = { ...emptyStore(), turns: { 'remo-run': { loop: 'remo', pid: 7, host: 'box', since: 'x' } } };
    const fakeFence = (opts: { busyReads?: number; pause?: FenceHold | string; takingJobs?: boolean } = {}) => {
      let busyLeft = opts.busyReads ?? 2;
      const calls: string[] = [];
      const fence: Fence = {
        takingJobs: async () => opts.takingJobs ?? true,
        pause: async (note, minutes) => { calls.push(`pause ${minutes}m ${note}`); return opts.pause ?? { agents: ['a1', 'a2'], paused: ['a1'] }; },
        busy: async (agents) => { calls.push(`busy ${agents.join(',')}`); return busyLeft-- > 0 ? { busy: true, detail: 'acme-a1 running quality' } : { busy: false, detail: 'paused and idle' }; },
        resume: async (agents) => { calls.push(`resume ${agents.join(',')}`); return []; },
      };
      return { fence, calls };
    };

    it('pauses the agents, drains on their running jobs rather than the pending checks, and grants', async () => {
      const path = storePath();
      const { fence, calls } = fakeFence();
      const result = await acquire(request(), 1604, deps(path, { reads: mergeQueue, fence }));
      expect(result.outcome).toBe('granted');
      expect(calls[0]).toBe('pause 210m host lease: testo for #1604');
      expect(calls.filter((c) => c.startsWith('busy'))).toHaveLength(4);
      expect(calls).not.toContain('resume a1');
      // `release`, in another process, reads which agents to resume from here.
      expect(readStore(path).holder).toMatchObject({ state: 'granted', fence: { agents: ['a1', 'a2'], paused: ['a1'] } });
    });

    it('leaves the agents alone while another loop is inside a turn, and pauses them on the first pass after it (#649)', async () => {
      const path = storePath();
      writeFileSync(path, JSON.stringify(inTurn));
      const { fence, calls } = fakeFence();
      const d = deps(path, { reads: mergeQueue, fence, log: (line) => { if (line.includes('still inside a turn')) calls.push('wait for remo'); } });
      const { sleep } = d;
      let polls = 0;
      d.sleep = async (ms) => {
        await sleep(ms);
        if (++polls === 3) await withStore(path, (store) => { delete store.turns['remo-run']; });
      };
      const result = await acquire(request(), 1604, d);
      expect(result.outcome).toBe('granted');
      // Two reads find the agents' own jobs running, then two in a row idle.
      expect(calls).toEqual([
        'wait for remo', 'wait for remo', 'wait for remo',
        'pause 210m host lease: testo for #1604',
        'busy a1,a2', 'busy a1,a2', 'busy a1,a2', 'busy a1,a2',
      ]);
      // Buildkite's timeout runs from the pause, not from when the drain began.
      expect(readStore(path).holder?.fenceUntil).toBe(new Date(T0 + 3 * 60_000 + 210 * 60_000).toISOString());
    });

    it('neither pauses nor resumes while a turn outlasts every try (#649)', async () => {
      const path = storePath();
      writeFileSync(path, JSON.stringify(inTurn));
      const { fence, calls } = fakeFence();
      const result = await acquire(request(), 1604, deps(path, { reads: mergeQueue, fence }));
      expect(result.outcome).toBe('queue-timeout');
      expect(calls).toEqual([]);
      expect(readStore(path).holder).toBeNull();
    });

    it('neither pauses nor resumes when the holder is cleared with a turn still running (#649)', async () => {
      const path = storePath();
      writeFileSync(path, JSON.stringify(inTurn));
      const { fence, calls } = fakeFence();
      const d = deps(path, { reads: mergeQueue, fence });
      d.sleep = async () => { await withStore(path, (store) => { store.holder = null; }); };
      expect(await acquire(request(), 1604, d)).toMatchObject({ outcome: 'refused', detail: expect.stringMatching(/left the queue/) });
      expect(calls).toEqual([]);
    });

    it('without the fence the same host times out, as it did on 2026-12-01', async () => {
      const result = await acquire(request(), 1604, deps(storePath(), { reads: mergeQueue }));
      expect(result.outcome).toBe('drain-timeout');
    });

    it('resumes only the agents it paused when the drain still times out', async () => {
      const path = storePath();
      const { fence, calls } = fakeFence({ busyReads: Number.POSITIVE_INFINITY });
      const result = await acquire(request(), 1604, deps(path, { reads: mergeQueue, fence }));
      expect(result.outcome).toBe('drain-timeout');
      expect(calls.at(-1)).toBe('resume a1');
      expect(readStore(path).holder).toBeNull();
    });

    it('falls back to reading the checks when the pause does not take', async () => {
      const lines: string[] = [];
      const { fence, calls } = fakeFence({ pause: 'Buildkite 401 on listing agents' });
      const result = await acquire(request(), 1604, deps(storePath(), { fence, log: (line) => lines.push(line) }));
      expect(result.outcome).toBe('granted');
      expect(calls).toEqual(['pause 210m host lease: testo for #1604']);
      expect(lines).toContain('could not pause the CI agents (Buildkite 401 on listing agents); draining on the checks instead');
    });

    describe('and an unfinished merge-queue build (#660)', () => {
      const unfinished: CiRead = { busy: true, detail: 'merge-queue build #821 is unfinished (buildkite/acme)' };
      const waiting = 'draining: merge-queue build #821 is unfinished (buildkite/acme); the CI agents are paused once it ends';

      const idle: CiRead = { busy: false, detail: 'no merge-queue build is unfinished' };
      const between = 'draining: no merge-queue build is unfinished; the CI agents are paused if no other one starts';

      it('lets the build finish before it pauses the agents, and says so', async () => {
        const path = storePath();
        const { fence, calls } = fakeFence({ busyReads: 0 });
        let polls = 0;
        const d = deps(path, {
          reads: mergeQueue, fence,
          mergeQueue: () => (polls++ < 3 ? unfinished : idle),
          log: (line) => { if (line.includes('merge-queue')) calls.push(line); },
        });
        expect((await acquire(request(), 1604, d)).outcome).toBe('granted');
        expect(calls).toEqual([
          waiting, waiting, waiting, between,
          'pause 210m host lease: testo for #1604',
          'busy a1,a2', 'busy a1,a2',
        ]);
        expect(readStore(path).holder?.fenceUntil).toBe(new Date(T0 + 4 * 60_000 + 210 * 60_000).toISOString());
      });

      it('does not take the moment between two batches for an empty queue', async () => {
        const path = storePath();
        const { fence, calls } = fakeFence({ busyReads: 0 });
        const seen = [unfinished, idle, unfinished, idle, idle];
        const d = deps(path, {
          reads: mergeQueue, fence,
          mergeQueue: () => seen.shift()!,
          log: (line) => { if (line.includes('merge-queue')) calls.push(line); },
        });
        expect((await acquire(request(), 1604, d)).outcome).toBe('granted');
        expect(calls.slice(0, 5)).toEqual([waiting, between, waiting, between, 'pause 210m host lease: testo for #1604']);
      });

      it('pauses anyway once the merge queue could not be read three times in a row', async () => {
        const path = storePath();
        const unread: CiRead = { busy: true, detail: 'could not list open pull requests', unread: true };
        const lines: string[] = [];
        // One hiccup is forgotten by the next answer; only the last three count.
        const seen = [unfinished, unread, unfinished, unread, unread, unread];
        const { fence, calls } = fakeFence({ busyReads: 0 });
        const d = deps(path, { reads: mergeQueue, fence, mergeQueue: () => seen.shift()!, log: (line) => lines.push(line) });
        expect((await acquire(request(), 1604, d)).outcome).toBe('granted');
        expect(seen).toEqual([]);
        expect(calls[0]).toBe('pause 210m host lease: testo for #1604');
        expect(lines).toContain('draining: could not list open pull requests; the CI agents are not paused yet (unreadable 2/3)');
        expect(lines).toContain('could not read the merge queue (could not list open pull requests); pausing the CI agents anyway');
      });

      it('pauses on the first pass when only ordinary pull requests are building', async () => {
        const path = storePath();
        const { fence, calls } = fakeFence();
        const prs = JSON.stringify([{ number: 820, headRefName: 'testo/820', statusCheckRollup: [{ context: 'buildkite/acme', state: 'PENDING' }] }]);
        const d = deps(path, { reads: mergeQueue, fence, mergeQueue: () => readMergeQueue('acme/web', ['buildkite/acme'], () => ghOk(prs)) });
        expect((await acquire(request(), 1604, d)).outcome).toBe('granted');
        expect(calls[0]).toBe('pause 210m host lease: testo for #1604');
        expect(readStore(path).holder?.fenceUntil).toBe(new Date(T0 + 210 * 60_000).toISOString());
      });

      it('times out inside the same drain deadline, with nothing paused, when the build never ends', async () => {
        const path = storePath();
        const { fence, calls } = fakeFence();
        const d = deps(path, { reads: mergeQueue, fence, mergeQueue: () => unfinished });
        expect((await acquire(request(), 1604, d)).outcome).toBe('drain-timeout');
        expect((d.now() - T0) / 1000).toBe(policy.drainSeconds);
        expect(calls).toEqual([]);
        expect(readStore(path).holder).toBeNull();
      });

      it('does not wait for a build that cannot run, every agent being paused already', async () => {
        const path = storePath();
        const { fence, calls } = fakeFence({ takingJobs: false, busyReads: 0, pause: { agents: ['a1', 'a2'], paused: [] } });
        const d = deps(path, { reads: mergeQueue, fence, mergeQueue: () => unfinished });
        expect((await acquire(request(), 1604, d)).outcome).toBe('granted');
        expect(calls).toEqual(['pause 210m host lease: testo for #1604', 'busy a1,a2', 'busy a1,a2']);
      });

      it('is not read without a fence', async () => {
        const read = vi.fn(() => unfinished);
        expect((await acquire(request(), 1604, deps(storePath(), { mergeQueue: read }))).outcome).toBe('granted');
        expect(read).not.toHaveBeenCalled();
      });
    });
  });

  describe('behind another loop\'s long turn (#650)', () => {
    const inTurn = { ...emptyStore(), turns: { 'remo-run': { loop: 'remo', pid: 7, host: 'box', since: 'x' } } };
    /** Runs `at(seconds)` after every poll, on the injected clock. */
    const polled = (d: AcquireDeps, at: (seconds: number) => Promise<void> | void): AcquireDeps => {
      const { sleep } = d;
      return { ...d, sleep: async (ms) => { await sleep(ms); await at((d.now() - T0) / 1000); } };
    };

    it('stops holding the other loops once the turn deadline passes, and is granted after the turn ends', async () => {
      const path = storePath();
      writeFileSync(path, JSON.stringify(inTurn));
      const held: number[] = [];
      const result = await acquire(request(), 1604, polled(deps(path), async (seconds) => {
        if (heldBack(readStore(path), 'rulo-run') !== null) held.push(seconds);
        if (seconds === 2400) await withStore(path, (store) => { delete store.turns['remo-run']; });
      }));
      expect(result.outcome).toBe('granted');
      // Held for the 20 minutes, let go for the 30, then held again to drain.
      expect(held.filter((seconds) => seconds <= 1200)).toHaveLength(20);
      expect(held.filter((seconds) => seconds > 1200 && seconds <= 3000)).toEqual([]);
      const store = readStore(path);
      expect(store.tickets['1604']).toMatchObject({ asks: 1, grants: 1 });
      expect(store.holder?.since).toBe(new Date(T0 + 3000_000).toISOString());
      expect(store.holder?.queuedAt).toBe(new Date(T0).toISOString());
      expect(store.holder).not.toHaveProperty('notBefore');
    });

    it('is still ended by the queue limit, counted from the first request', async () => {
      const path = storePath();
      writeFileSync(path, JSON.stringify(inTurn));
      const d = deps(path);
      const result = await acquire(request(), 1604, d);
      expect(result).toMatchObject({ outcome: 'queue-timeout', detail: expect.stringMatching(/another loop's long turn/) });
      // The limit is read between drains, so at most one more turn wait and poll.
      expect((d.now() - T0) / 1000).toBeLessThanOrEqual(policy.queueSeconds + policy.turnDrainSeconds + 60);
      expect(readStore(path)).toMatchObject({ holder: null, queue: [], tickets: { '1604': { asks: 1, grants: 0 } } });
    });

    it('does not block the requests behind it', () => {
      const store = emptyStore();
      admit(store, party('testo'), request(1), 1, policy, T0);
      admit(store, party('remo'), request(2), 2, policy, T0);
      promote(store, 'testo-run', policy, T0);
      const later = T0 + 1200_000;
      expect(yieldDrain(store, 'testo-run', policy, later)).toBe(new Date(later + 1800_000).toISOString());
      expect(promote(store, 'testo-run', policy, later)).toBe(false);
      expect(promote(store, 'remo-run', policy, later)).toBe(true);
      expect(store.queue.map((waiter) => waiter.run)).toEqual(['testo-run']);
    });

    it('lets the held loops go for a poll even with no spacing between leases', async () => {
      const path = storePath();
      writeFileSync(path, JSON.stringify(inTurn));
      let free = 0;
      const result = await acquire(request(), 1604, polled(deps(path, { policy: { ...policy, spacingSeconds: 0 } }), () => {
        if (heldBack(readStore(path), 'rulo-run') === null) free++;
      }));
      expect(free).toBeGreaterThanOrEqual(1);
      // And the queue limit still ends it, though it drains again every time.
      expect(result.outcome).toBe('queue-timeout');
    });

    it('leaves a drain that waits only on CI its whole deadline', async () => {
      const path = storePath();
      writeFileSync(path, JSON.stringify(inTurn));
      const d = polled(deps(path, { reads: [{ busy: true, detail: 'pending' }] }), async (seconds) => {
        if (seconds === 600) await withStore(path, (store) => { delete store.turns['remo-run']; });
      });
      const result = await acquire(request(), 1604, d);
      expect(result.outcome).toBe('drain-timeout');
      expect((d.now() - T0) / 1000).toBe(policy.drainSeconds);
    });

    it('resumes the agents it paused when it yields, and pauses again on the next try', async () => {
      const path = storePath();
      const calls: string[] = [];
      const fence: Fence = {
        takingJobs: async () => true,
        pause: async () => { calls.push('pause'); return { agents: ['a1'], paused: ['a1'] }; },
        busy: async () => ({ busy: calls.length === 1, detail: 'acme-a1 running quality' }),
        resume: async (agents) => { calls.push(`resume ${agents.join(',')}`); return []; },
      };
      // `turn-begin` starts no turn under a holder, so a turn after the pause
      // should not happen; if one is there, no agent may stay paused behind it.
      const d = polled(deps(path, { fence }), async (seconds) => {
        await withStore(path, (store) => {
          if (seconds === 300) store.turns = structuredClone(inTurn.turns);
          if (seconds === 1500) store.turns = {};
        });
      });
      expect((await acquire(request(), 1604, d)).outcome).toBe('granted');
      expect(calls).toEqual(['pause', 'resume a1', 'pause']);
    });
  });

  it('refuses an invalid request without touching the store', async () => {
    const path = storePath();
    expect(await acquire('the request is not JSON', 1604, deps(path))).toMatchObject({ outcome: 'refused' });
    expect(readStore(path)).toEqual(emptyStore());
  });

  it('times out in the queue behind another holder', async () => {
    const path = storePath();
    const other = emptyStore();
    admit(other, party('remo'), request(2), 2, policy, T0);
    promote(other, 'remo-run', policy, T0);
    writeFileSync(path, JSON.stringify(other));
    const result = await acquire(request(), 1604, deps(path, { policy: { ...policy, queueSeconds: 600 } }));
    expect(result.outcome).toBe('queue-timeout');
    expect(readStore(path).queue).toEqual([]);
  });
});

describe('a device lease (#651)', () => {
  const deviceRequest = (ticket = 651): LeaseRequest => ({ ...request(ticket), needs: 'device', command: 'three screenshots in the shared emulator' });
  const deps = (path: string, loop: string, overrides: Partial<AcquireDeps> = {}): AcquireDeps => {
    let now = T0;
    return {
      path, party: party(loop), policy, now: () => now, sleep: async (ms) => { now += ms; }, alive,
      ci: () => { throw new Error('a device lease reads no CI'); },
      mergeQueue: () => { throw new Error('a device lease reads no merge queue'); }, log: () => {}, ...overrides,
    };
  };
  const quietHolder = (state: 'draining' | 'granted') => {
    const store = emptyStore();
    admit(store, party('remo'), request(2), 2, policy, T0);
    promote(store, 'remo-run', policy, T0);
    if (state === 'granted') grant(store, 'remo-run', policy, T0);
    return store;
  };
  const deviceStore = (loop: string, store = emptyStore()) => {
    admit(store, party(loop), deviceRequest(), 651, policy, T0);
    grantDevice(store, `${loop}-run`, policy, T0);
    return store;
  };

  it('holds no other loop, pauses no agent and waits for neither turns nor CI', async () => {
    const path = storePath();
    writeFileSync(path, JSON.stringify({ ...emptyStore(), turns: { 'remo-run': { loop: 'remo', pid: 7, host: 'box', since: 'x' } } }));
    const calls: string[] = [];
    const fence: Fence = {
      takingJobs: async () => true,
      pause: async () => { calls.push('pause'); return { agents: ['a1'], paused: ['a1'] }; },
      busy: async () => { calls.push('busy'); return { busy: false, detail: 'idle' }; },
      resume: async () => { calls.push('resume'); return []; },
    };
    const d = deps(path, 'testo', { fence });
    expect(await acquire(deviceRequest(), 651, d)).toMatchObject({ outcome: 'granted', needs: 'device' });
    expect(d.now()).toBe(T0);
    expect(calls).toEqual([]);
    const store = readStore(path);
    expect(store.device?.holder).toMatchObject({ loop: 'testo', ticket: 651 });
    expect(heldBack(store, 'remo-run')).toBeNull();
    expect(heldBack(store, 'rulo-run')).toBeNull();
  });

  it('goes to one loop at a time, in the order they asked', async () => {
    const path = storePath();
    writeFileSync(path, JSON.stringify(deviceStore('testo')));
    const d = deps(path, 'remo');
    let polls = 0;
    const { sleep } = d;
    d.sleep = async (ms) => {
      await sleep(ms);
      expect(readStore(path).device?.holder?.loop).toBe('testo');
      if (++polls === 3) await withStore(path, (store) => releaseRun(store, 'testo-run', d.now()));
    };
    expect((await acquire(deviceRequest(652), 652, d)).outcome).toBe('granted');
    expect(polls).toBe(3);
    expect(readStore(path).device?.holder?.loop).toBe('remo');

    const store = emptyStore();
    admit(store, party('testo'), deviceRequest(1), 1, policy, T0);
    admit(store, party('remo'), deviceRequest(2), 2, policy, T0);
    expect(grantDevice(store, 'remo-run', policy, T0)).toBeNull();
    expect(grantDevice(store, 'testo-run', policy, T0)).not.toBeNull();
  });

  it('waits for a quiet-host lease that is granted, and not for one that only drains', async () => {
    const granted = storePath();
    writeFileSync(granted, JSON.stringify(quietHolder('granted')));
    expect(await acquire(deviceRequest(), 651, deps(granted, 'testo', { policy: { ...policy, queueSeconds: 600 } })))
      .toMatchObject({ outcome: 'queue-timeout', detail: expect.stringMatching(/remo has a quiet host for #2/) });
    expect(readStore(granted).device?.queue).toEqual([]);

    const draining = storePath();
    writeFileSync(draining, JSON.stringify(quietHolder('draining')));
    expect((await acquire(deviceRequest(), 651, deps(draining, 'testo'))).outcome).toBe('granted');
    // Its turn is let past the drain; everyone else's is still held.
    expect(heldBack(readStore(draining), 'testo-run')).toBeNull();
    expect(heldBack(readStore(draining), 'rulo-run')).toMatchObject({ loop: 'remo' });
  });

  it('keeps a draining quiet-host lease from its grant until it is released, turn begun or not', async () => {
    const path = storePath();
    writeFileSync(path, JSON.stringify(deviceStore('testo')));
    const d = deps(path, 'remo', { ci: () => ({ busy: false, detail: 'idle' }) });
    const { sleep } = d;
    d.sleep = async (ms) => {
      await sleep(ms);
      if (d.now() === T0 + 600_000) await withStore(path, (store) => releaseRun(store, 'testo-run', d.now()));
    };
    expect((await acquire(request(2), 2, d)).outcome).toBe('granted');
    expect(d.now()).toBeGreaterThanOrEqual(T0 + 600_000);
  });

  it('given out between the last idle read and the grant still stops that grant', async () => {
    const path = storePath();
    let reads = 0;
    const d = deps(path, 'remo', {
      ci: () => {
        if (++reads === policy.idleReads) writeFileSync(path, JSON.stringify(deviceStore('testo', readStore(path))));
        return { busy: false, detail: 'idle' };
      },
    });
    const { sleep } = d;
    let blocked = 0;
    d.sleep = async (ms) => {
      await sleep(ms);
      if (readStore(path).device?.holder && ++blocked === 2) await withStore(path, (store) => releaseRun(store, 'testo-run', d.now()));
    };
    expect((await acquire(request(2), 2, d)).outcome).toBe('granted');
    expect(blocked).toBe(2);
    expect(readStore(path).device?.holder).toBeNull();
  });

  it('uses up none of the quiet host\'s spacing, cooldown, asks or grants, and has its own', () => {
    const store = deviceStore('testo');
    expect(releaseRun(store, 'testo-run', T0)).toBe(true);
    expect(store).toMatchObject({ lastReleasedAt: null, loops: {}, tickets: {}, device: { tickets: { '651': { asks: 1, grants: 1 } } } });
    // A quiet-host cooldown does not bind it, and its own count per ticket does.
    store.loops.testo = { lastGrantAt: new Date(T0).toISOString() };
    expect(admit(store, party('testo'), deviceRequest(), 651, policy, T0)).toEqual({ ok: true });
    grantDevice(store, 'testo-run', policy, T0);
    releaseRun(store, 'testo-run', T0);
    expect(admit(store, party('testo'), deviceRequest(), 651, policy, T0)).toMatchObject({ ok: false, why: /2 device lease\(s\).*PER_TICKET/ });
  });

  it('gives a run one place across both kinds', () => {
    const store = deviceStore('testo');
    expect(admit(store, party('testo'), request(651), 651, policy, T0)).toMatchObject({ ok: false, why: /already/ });
  });

  it('is released by its turn\'s end, and pruned when its supervisor is gone or its time is up', async () => {
    const path = storePath();
    writeFileSync(path, JSON.stringify(deviceStore('testo')));
    const lines: string[] = [];
    await releaseLease(path, party('testo'), T0, null, (line) => lines.push(line));
    expect(lines).toEqual(['released by testo']);
    expect(readStore(path).device?.holder).toBeNull();

    const gone = deviceStore('testo');
    admit(gone, party('remo'), deviceRequest(2), 2, policy, T0);
    expect(prune(gone, T0, () => false)).toHaveLength(2);
    expect(gone.device).toMatchObject({ holder: null, queue: [] });

    const late = deviceStore('testo');
    expect(prune(late, T0 + policy.grantSeconds * 1000, alive)).toEqual(['device lease of testo for #651 (past its deadline)']);
  });

  it('is asked for by name, and an unknown kind is refused with the ones there are', () => {
    expect(parseRequest(JSON.stringify(deviceRequest()))).toEqual(deviceRequest());
    expect(parseRequest(JSON.stringify({ ...request(), needs: 'quiet-host' }))).toMatchObject({ needs: 'quiet-host' });
    expect(parseRequest(JSON.stringify(request()))).not.toHaveProperty('needs');
    for (const needs of ['emulator', '', null, 3]) {
      expect(parseRequest(JSON.stringify({ ...request(), needs }))).toMatch(/`needs` is .*`quiet-host`, `device`/);
    }
  });

  it('is shown by status, holder and queue', async () => {
    const root = join(storePath(), '..');
    const store = deviceStore('testo');
    admit(store, party('remo'), deviceRequest(2), 2, policy, T0);
    writeFileSync(join(root, '.ralph-host-lease.json'), JSON.stringify(store));
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await main(['status'], { RALPH_STATE_ROOT: root })).toBe(0);
      expect(said.mock.calls.map(([line]) => line)).toEqual([
        'no host lease held',
        `device: granted to testo for #651 until ${store.device!.holder!.expiresAt}`,
        `device: queued: remo for #2 since ${new Date(T0).toISOString()}`,
      ]);
    } finally { said.mockRestore(); }
  });

  it('tells the session the host is not quiet and the project\'s rules still apply', () => {
    const text = resumePrompt({ outcome: 'granted', needs: 'device', ticket: 651, command: 'three screenshots', expiresAt: '2026-12-22T12:00:00Z', detail: 'idle' });
    expect(text).toContain('Device lease GRANTED for #651 until 2026-12-22T12:00:00Z');
    expect(text).toContain('The host is NOT quiet');
    expect(text).toContain("The project's own host rules still apply, and this lease lifts none of them");
    expect(resumePrompt({ outcome: 'queue-timeout', needs: 'device', ticket: 651, command: 'x', expiresAt: null, detail: 'testo has the device' }))
      .toContain('Device lease NOT granted (queue-timeout): testo has the device');
  });
});

describe('the other supervisors', () => {
  it('registers a turn only when nobody else holds the host', async () => {
    const path = storePath();
    const env = { RALPH_RUN_ID: 'remo-run', RALPH_LOOP_NAME: 'remo', RALPH_SUPERVISOR_PID: String(process.pid), RALPH_STATE_ROOT: join(path, '..') };
    // Not a git worktree, so the store falls back to `.ralph-host-lease.json` under the root.
    const fallback = join(path, '..', '.ralph-host-lease.json');
    expect(await main(['turn-begin'], env)).toBe(0);
    expect(othersInTurn(readStore(fallback), 'testo-run').map((t) => t.loop)).toEqual(['remo']);
    expect(await main(['turn-end'], env)).toBe(0);
    expect(readStore(fallback).turns).toEqual({});
  });

  it('registers a turn behind the lock a killed writer left, instead of starting it unseen (#1255)', async () => {
    const root = join(storePath(), '..');
    const fallback = join(root, '.ralph-host-lease.json');
    const env = { RALPH_RUN_ID: 'remo-run', RALPH_LOOP_NAME: 'remo', RALPH_SUPERVISOR_PID: String(process.pid), RALPH_STATE_ROOT: root };
    vi.useFakeTimers();
    try {
      writeFileSync(`${fallback}.lock`, '');
      const turn = main(['turn-begin'], env);
      const settled = expect(turn).resolves.toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      await settled;
    } finally { vi.useRealTimers(); }
    expect(othersInTurn(readStore(fallback), 'testo-run').map((t) => t.loop)).toEqual(['remo']);
    expect(existsSync(`${fallback}.lock`)).toBe(false);
  });

  // `ralph.sh` lets the turn through on every status but the held one
  // (`ralph-orchestrator.test.ts`), so failing here is what lets it through.
  it.each([['malformed', '{ torn'], ['newer', '{"version":2}']])('fails without waiting on a %s store, and leaves it as it was', async (_kind, text) => {
    const root = join(storePath(), '..');
    const fallback = join(root, '.ralph-host-lease.json');
    writeFileSync(fallback, text);
    const env = { RALPH_RUN_ID: 'remo-run', RALPH_LOOP_NAME: 'remo', RALPH_SUPERVISOR_PID: String(process.pid), RALPH_STATE_ROOT: root };
    await expect(main(['turn-begin'], env)).rejects.toThrow();
    expect(readFileSync(fallback, 'utf8')).toBe(text);
    expect(existsSync(`${fallback}.lock`)).toBe(false);
  });

  it('hands an operator command back instead of sleeping on it while held', async () => {
    const path = storePath();
    const root = join(path, '..');
    // Not a git worktree, so `main` reads and writes the same fallback store
    // the test above does, rather than `storePath()`'s own file.
    const fallback = join(root, '.ralph-host-lease.json');
    const project = join(root, 'project');
    mkdirSync(join(project, '.ralph', 'control', 'inbox'), { recursive: true });
    // A holder has the host, so this run is held before its turn. Built on the
    // real clock, not `T0`: `main` prunes against `Date.now()`, and a holder
    // dated to the fixture's day would be past its deadline before it is read.
    const now = Date.now();
    const other = emptyStore();
    admit(other, party('remo'), request(2), 2, policy, now);
    promote(other, 'remo-run', policy, now);
    writeFileSync(fallback, JSON.stringify(other));
    const env = {
      RALPH_RUN_ID: 'testo-run', RALPH_LOOP_NAME: 'testo', RALPH_SUPERVISOR_PID: String(process.pid),
      RALPH_STATE_ROOT: root, RALPH_PROJECT: project, RALPH_CONTROL_POLL_SECONDS: '1',
    };
    // The command lands after the hold begins, within the first slice.
    setTimeout(() => writeFileSync(join(project, '.ralph', 'control', 'inbox', 'stop-1.json'),
      JSON.stringify({ version: 1, id: 'stop-1', command: 'stop', why: 'from the test' })), 300);
    expect(await main(['turn-begin'], env)).toBe(HELD_CONTROL_EXIT);
    // No turn registered: the supervisor applies the command and asks again.
    expect(readStore(fallback).turns).toEqual({});
  });

  it('does not look at the inbox when it is not held', async () => {
    const path = storePath();
    const root = join(path, '..');
    const project = join(root, 'project');
    mkdirSync(join(project, '.ralph', 'control', 'inbox'), { recursive: true });
    writeFileSync(join(project, '.ralph', 'control', 'inbox', 'stop-1.json'),
      JSON.stringify({ version: 1, id: 'stop-1', command: 'stop', why: 'from the test' }));
    const env = { RALPH_RUN_ID: 'remo-run', RALPH_LOOP_NAME: 'remo', RALPH_SUPERVISOR_PID: String(process.pid), RALPH_STATE_ROOT: root, RALPH_PROJECT: project };
    // The checkpoint before the turn already answered it; a turn is not refused
    // for it, and it is registered as usual — a holder must still see it.
    expect(await main(['turn-begin'], env)).toBe(0);
    expect(readStore(join(root, '.ralph-host-lease.json')).turns).toHaveProperty('remo-run');
  });
});

describe('reading CI', () => {
  const gh = (answers: Record<string, string | null>) => (args: string[]) => {
    const key = args[0] === 'pr' ? 'prs' : args[1]!.includes('/status?') ? 'status' : 'runs';
    const out = answers[key];
    return out === null ? ghFailed('gh: HTTP 502') : ghOk(out ?? '');
  };
  const quiet = { runs: '{"check_runs":[]}', status: '{"statuses":[]}' };

  it('counts only required checks that have reported as pending', () => {
    const prs = JSON.stringify([
      { number: 1810, statusCheckRollup: [{ __typename: 'StatusContext', context: 'buildkite/loggd', state: 'PENDING' }] },
      { number: 1811, statusCheckRollup: [{ name: 'Mergify Merge Queue', status: 'IN_PROGRESS' }] },
      { number: 1812, statusCheckRollup: [] },
    ]);
    expect(readCi('o/r', 'main', ['buildkite/loggd', 'Vercel'], gh({ prs, ...quiet }))).toMatchObject({ busy: true, detail: /#1810 buildkite\/loggd/ });
    expect(readCi('o/r', 'main', ['Vercel'], gh({ prs, ...quiet }))).toMatchObject({ busy: false });
  });

  it('looks at the base branch too, and calls an unreadable answer busy', () => {
    const status = '{"statuses":[{"context":"buildkite/loggd","state":"pending"}]}';
    expect(readCi('o/r', 'main', ['buildkite/loggd'], gh({ prs: '[]', runs: quiet.runs, status }))).toMatchObject({ busy: true, detail: /main buildkite/ });
    expect(readCi('o/r', 'main', [], gh({ prs: null }))).toMatchObject({ busy: true });
    for (const broken of [{ runs: null }, { status: null }, { runs: 'not json' }, { status: '{}' }]) {
      expect(readCi('o/r', 'main', [], gh({ prs: '[]', ...quiet, ...broken }))).toEqual({ busy: true, detail: "could not read main's checks" });
    }
  });

  it('counts a check that failed and is running again', () => {
    const runs = JSON.stringify({ check_runs: [
      { name: 'test', status: 'completed', conclusion: 'failure' },
      { name: 'test', status: 'in_progress', conclusion: null },
    ] });
    expect(readCi('o/r', 'main', ['test'], gh({ prs: '[]', ...quiet, runs }))).toEqual({ busy: true, detail: 'pending: main test' });
  });

  it('is busy when GitHub shows only part of the base branch’s checks', () => {
    const detail = "GitHub showed only part of main's checks";
    const runs = '{"check_runs":[],"total_count":101}';
    const status = '{"statuses":[],"total_count":101}';
    expect(readCi('o/r', 'main', [], gh({ prs: '[]', ...quiet, runs }))).toEqual({ busy: true, detail });
    expect(readCi('o/r', 'main', [], gh({ prs: '[]', ...quiet, status }))).toEqual({ busy: true, detail });
  });

  it('is busy on a pull request with as many checks as the list can show', () => {
    const rollup = (length: number) =>
      JSON.stringify([{ number: 1810, statusCheckRollup: Array.from({ length }, (_, i) => ({ name: `job ${i}`, status: 'COMPLETED', conclusion: 'SUCCESS' })) }]);
    expect(readCi('o/r', 'main', [], gh({ prs: rollup(100), ...quiet }))).toEqual({ busy: true, detail: "GitHub may have shown only part of #1810's checks" });
    expect(readCi('o/r', 'main', [], gh({ prs: rollup(99), ...quiet }))).toMatchObject({ busy: false });
  });

  it('is busy, and does not throw, on a pull request list of another shape', () => {
    for (const prs of ['{"message":"moved"}', 'null', '[null]', '[{"number":1,"statusCheckRollup":{}}]']) {
      expect(readCi('o/r', 'main', [], gh({ prs, ...quiet }))).toEqual({ busy: true, detail: 'unreadable pull request list', unread: true });
    }
  });

  it('costs the gh calls a caller on a budget reserves', () => {
    const calls: string[][] = [];
    const answer = gh({ prs: '[]', ...quiet });
    readCi('o/r', 'main', [], (args) => (calls.push(args), answer(args)));
    expect(calls).toHaveLength(3);
    expect(CI_READ_GH_CALLS).toBe(3);
  });

  // spawnSync keeps 1 MB unless told otherwise, and a cut-off list was unreadable on a busy repository.
  it('reads a pull request list past 1 MB to its end through the real runner', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-lease-gh-'));
    try {
      const passed = Array.from({ length: 50 }, (_, i) => ({
        name: `job ${i}`, status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: `https://ci.example/${'x'.repeat(200)}/${i}`,
      }));
      const prs = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, statusCheckRollup: passed as object[] }));
      prs[99]!.statusCheckRollup = [...passed, { name: 'test', status: 'IN_PROGRESS' }];
      const list = join(dir, 'prs.json');
      writeFileSync(list, JSON.stringify(prs));
      expect(statSync(list).size).toBeGreaterThan(1024 * 1024);
      writeFileSync(join(dir, 'gh'), [
        '#!/usr/bin/env bash',
        'case "$*" in',
        `  "pr list "*) cat "${list}" ;;`,
        `  *"/check-runs?"*) echo '${quiet.runs}' ;;`,
        `  *"/status?"*) echo '${quiet.status}' ;;`,
        '  *) exit 1 ;;',
        'esac',
        '',
      ].join('\n'));
      chmodSync(join(dir, 'gh'), 0o755);
      vi.stubEnv('PATH', `${dir}:${process.env.PATH ?? ''}`);
      expect(readCi('o/r', 'main', ['test'])).toEqual({ busy: true, detail: 'pending: #100 test' });
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('reading the merge queue (#660)', () => {
  const queued = (statusCheckRollup: unknown, number = 821) => ({ number, headRefName: 'mergify/merge-queue/0a1b2c', statusCheckRollup });
  const status = (state: string, context = 'buildkite/acme') => ({ __typename: 'StatusContext', context, state });
  const read = (prs: unknown, required = ['buildkite/acme']) =>
    readMergeQueue('acme/web', required, () => ghOk(typeof prs === 'string' ? prs : JSON.stringify(prs)));
  const clear = { busy: false, detail: 'no merge-queue build is unfinished' };
  const unfinished = { busy: true, detail: 'merge-queue build #821 is unfinished (buildkite/acme)' };
  const unreadable: CiRead = { busy: true, detail: 'unreadable pull request list', unread: true };
  const passed = (length: number) => Array.from({ length }, (_, i) => ({ name: `job ${i}`, status: 'COMPLETED', conclusion: 'SUCCESS' }));

  it.each<[string, unknown, CiRead]>([
    ['pending', [queued([status('PENDING')])], unfinished],
    ['unreported', [queued([])], unfinished],
    ['unreported beside a check that is not required', [queued([status('SUCCESS', 'Vercel')])], unfinished],
    ['green', [queued([status('SUCCESS')])], clear],
    ['green beside a pending check that is not required', [queued([status('SUCCESS'), status('PENDING', 'Vercel')])], clear],
    ['failed', [queued([status('FAILURE')])], clear],
    ['failed and running again', [queued([status('FAILURE'), status('PENDING')])], unfinished],
    ['no pull request', [], clear],
    ['an ordinary pull request pending', [{ number: 820, headRefName: 'testo/820', statusCheckRollup: [status('PENDING')] }], clear],
    ['an ordinary pull request with a partial list', [{ number: 820, headRefName: 'testo/820', statusCheckRollup: passed(100) }], clear],
    ['two builds', [queued([status('PENDING')]), queued([], 822)], { busy: true, detail: `${unfinished.detail}, merge-queue build #822 is unfinished (buildkite/acme)` }],
    ['not JSON', 'not json', unreadable],
    ['another shape', { message: 'moved' }, unreadable],
    ['an empty entry', [null], unreadable],
    ['an entry without its branch', [{ number: 821, statusCheckRollup: [] }], unreadable],
    ['checks of another shape', [queued({})], unreadable],
    ['partial', [queued([status('SUCCESS'), ...passed(99)])], { busy: true, detail: "GitHub may have shown only part of #821's checks" }],
  ])('%s', (_name, prs, expected) => {
    expect(read(prs)).toEqual(expected);
  });

  it('judges every check when none is configured as required', () => {
    expect(read([queued([])], [])).toEqual({ busy: true, detail: 'merge-queue build #821 is unfinished (no check has reported yet)' });
    expect(read([queued([status('SUCCESS'), status('PENDING', 'Vercel')])], [])).toEqual({ busy: true, detail: 'merge-queue build #821 is unfinished (Vercel)' });
    expect(read([queued([status('SUCCESS')])], [])).toEqual(clear);
  });

  it('costs one gh call, and is busy when it fails', () => {
    const calls: string[][] = [];
    expect(readMergeQueue('acme/web', [], (args) => (calls.push(args), ghFailed('gh: HTTP 502')))).toEqual({ busy: true, detail: 'could not list open pull requests', unread: true });
    expect(calls).toEqual([['pr', 'list', '--repo', 'acme/web', '--state', 'open', '--limit', '200', '--json', 'number,headRefName,statusCheckRollup']]);
  });
});

describe('what the resumed session is told', () => {
  it('names the grant, the deadline and the one command', () => {
    const text = resumePrompt({ outcome: 'granted', ticket: 1604, command: 'bun run build twice', expiresAt: '2026-09-29T12:00:00Z', detail: 'idle' });
    expect(text).toContain('GRANTED for #1604 until 2026-09-29T12:00:00Z');
    expect(text).toContain('run only what your request named — bun run build twice');
    expect(text).toContain('Do not end with AWAIT_HOST again');
  });

  it('sends a refusal to the blocked path, quoting it', () => {
    const text = resumePrompt({ outcome: 'refused', ticket: 1604, command: null, expiresAt: null, detail: 'PER_TICKET' });
    expect(text).toContain('NOT granted (refused): PER_TICKET');
    expect(text).toContain('blocked path in §6');
  });
});

describe('leaseInUse — the question a READER asks (#161)', () => {
  const holderAt = (over: Partial<Parameters<typeof leaseInUse>[0]['holder'] & object> = {}) => ({
    ...party('rulo'),
    ticket: 1809,
    command: 'bun run build',
    queuedAt: new Date(T0 - 60_000).toISOString(),
    state: 'granted' as const,
    since: new Date(T0 - 60_000).toISOString(),
    drainDeadline: new Date(T0 + 300_000).toISOString(),
    expiresAt: new Date(T0 + 600_000).toISOString(),
    ...over,
  });

  it('a live granted holder is in use, and names who has it', () => {
    const store = emptyStore();
    store.holder = holderAt();
    expect(leaseInUse(store, T0, alive)).toMatchObject({ busy: true, detail: /rulo for #1809/ });
  });

  it('a holder past its deadline is NOT in use, which is the whole point', () => {
    // `prune` runs on acquire and release alone, so on a host with no lease
    // traffic — the quiet host the retry exists for — a leaked holder would
    // otherwise read as in use for ever and the doctor would never retry.
    const expired = emptyStore();
    expired.holder = holderAt({ expiresAt: new Date(T0 - 1000).toISOString() });
    expect(leaseInUse(expired, T0, alive).busy).toBe(false);

    const draining = emptyStore();
    draining.holder = holderAt({ state: 'draining', drainDeadline: new Date(T0 - 6 * 60_000).toISOString() });
    expect(leaseInUse(draining, T0, alive).busy).toBe(false);

    // And the same two predicates `prune` clears on, so a reader and the
    // sweeper cannot disagree about what a live lease is.
    expect(holderLapsed(expired.holder!, T0)).toBe(true);
    expect(holderLapsed(draining.holder!, T0)).toBe(true);
    expect(holderLapsed(holderAt(), T0)).toBe(false);
  });

  it('a holder whose supervisor is gone is not in use either', () => {
    const store = emptyStore();
    store.holder = holderAt();
    expect(leaseInUse(store, T0, () => false).busy).toBe(false);
  });

  it('counts live waiters and ignores dead ones', () => {
    const store = emptyStore();
    store.queue = [
      { ...party('ralph'), ticket: 1, command: 'x', queuedAt: 'x' },
      { ...party('remo'), ticket: 2, command: 'x', queuedAt: 'x' },
    ];
    expect(leaseInUse(store, T0, alive)).toMatchObject({ busy: true, detail: /2 waiting/ });
    expect(leaseInUse(store, T0, () => false).busy).toBe(false);
  });

  it('an empty store is not in use', () => {
    expect(leaseInUse(emptyStore(), T0, alive)).toMatchObject({ busy: false });
  });
});

describe('the names readCi is asked about', () => {
  it('is what readCi counts on: an untrimmed name would make a pending check invisible', () => {
    const rollup = [{ __typename: 'CheckRun', name: 'buildkite/loggd', status: 'IN_PROGRESS' }];
    const gh = (args: string[]) =>
      args.includes('pr')
        ? ghOk(JSON.stringify([{ number: 7, statusCheckRollup: rollup }]))
        : ghOk(JSON.stringify({ check_runs: [], statuses: [] }));
    const required = requiredFromEnv({ RALPH_REQUIRED_CHECKS: '  buildkite/loggd  ' });
    expect(readCi('o/r', 'main', required, gh).busy).toBe(true);
    // The pre-fix spelling, for contrast: the same busy host reads as idle.
    expect(readCi('o/r', 'main', ['  buildkite/loggd  '], gh).busy).toBe(false);
  });
});
