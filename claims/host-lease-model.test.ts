// @vitest-environment node
/**
 * The host lease's paused Buildkite agents outlive the holder entry that
 * named them (#285): a prune that clears a lapsed lease keeps them for that
 * run's `release` or wait exit to resume, and a later lease takes over any it
 * finds still paused. Pure store logic: nothing here spawns a process.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import {
  acquire,
  admit,
  emptyStore,
  parsePolicy,
  promote,
  prune,
  readStore,
  releaseLease,
  withStore,
  type HostLeaseStore,
  type LeaseRequest,
  type Party,
  type Policy,
} from './host-lease';
import type { Fence, FenceHold } from './buildkite-fence';

const T0 = Date.parse('2026-12-11T10:00:00Z');
const policy: Policy = parsePolicy({});
const party = (loop: string, run = `${loop}-run`): Party => ({ run, loop, pid: 4242, host: 'box' });
const request = (ticket = 285): LeaseRequest => ({
  ticket,
  command: 'bun run build at origin/main and at HEAD',
  criterion: 'AC1: build sizes before and after',
  whyNotCi: 'no CI job emits client-reference manifest sizes',
  fenceEvidence: 'buildkite-agent busy at 08:47, 08:49',
});

const scratch: string[] = [];
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const storePath = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ralph-host-lease-model-'));
  scratch.push(dir);
  return join(dir, 'ralph-host-lease.json');
};

/** A store whose holder is `run`, granted with `fence`, its grant over by T0. */
const grantedStore = (who: Party, fence: FenceHold): HostLeaseStore => ({
  ...emptyStore(),
  holder: {
    ...who, ticket: 285, command: request().command, queuedAt: new Date(T0 - 7_200_000).toISOString(),
    state: 'granted', since: new Date(T0 - 7_200_000).toISOString(),
    drainDeadline: new Date(T0 - 3_600_000).toISOString(), expiresAt: new Date(T0 - 60_000).toISOString(),
    fence,
  },
});

const recorder = () => {
  const resumed: string[][] = [];
  const resume = async (paused: string[]): Promise<string[]> => { resumed.push([...paused]); return []; };
  return { resumed, resume };
};

describe('the paused Buildkite agents', () => {
  it('are resumed by release when the grant ran out before the turn ended', async () => {
    const path = storePath();
    writeFileSync(path, JSON.stringify(grantedStore(party('testo'), { agents: ['a1', 'a2'], paused: ['a1'] })));
    const cleared = await withStore(path, (store) => prune(store, T0, () => true));
    expect(cleared.join('\n')).toMatch(/kept for its release to resume/);
    expect(readStore(path).holder).toBeNull();
    expect(readStore(path).orphanFences?.['testo-run']?.fence.paused).toEqual(['a1']);

    const { resumed, resume } = recorder();
    const lines: string[] = [];
    await releaseLease(path, party('testo'), T0, resume, (line) => lines.push(line));
    expect(resumed).toEqual([['a1']]);
    expect(lines).toContain('resumed 1 Buildkite agent(s)');
    expect(readStore(path).orphanFences?.['testo-run']).toBeUndefined();
  });

  it('are resumed by the wait when its drain is cleared between two polls', async () => {
    const path = storePath();
    const calls: string[] = [];
    const fence: Fence = {
      takingJobs: async () => true,
      pause: async () => { calls.push('pause'); return { agents: ['a1', 'a2'], paused: ['a1'] }; },
      busy: async () => ({ busy: true, detail: 'acme-a1 running quality' }),
      resume: async (agents) => { calls.push(`resume ${agents.join(',')}`); return []; },
    };
    let now = T0;
    let slept = 0;
    const result = await acquire(request(), 285, {
      path, party: party('testo'), policy, fence,
      now: () => now,
      // The host was suspended past the drain deadline and its 5-minute grace.
      sleep: async (ms) => { now += slept++ === 0 ? policy.drainSeconds * 1000 + 6 * 60_000 : ms; },
      alive: () => true,
      ci: () => ({ busy: true, detail: 'pending' }),
      log: () => {},
    });
    expect(result.outcome).toBe('refused');
    expect(result.detail).toMatch(/left the queue/);
    expect(calls[0]).toBe('pause');
    expect(calls).toContain('resume a1');
    expect(readStore(path).orphanFences?.['testo-run']).toBeUndefined();

    // The later `release` resumes nothing a second time.
    const { resumed, resume } = recorder();
    await releaseLease(path, party('testo'), now, resume, () => {});
    expect(resumed).toEqual([]);
  });

  it('of a supervisor that is gone are dropped by the next prune', () => {
    const store = emptyStore();
    store.orphanFences = {
      'gone-run': { loop: 'gone', pid: 1, host: 'box', since: new Date(T0).toISOString(), fence: { agents: ['a1'], paused: ['a1'] } },
      'live-run': { loop: 'live', pid: 2, host: 'box', since: new Date(T0).toISOString(), fence: { agents: ['a2'], paused: ['a2'] } },
    };
    const cleared = prune(store, T0, (p) => p.pid !== 1);
    expect(Object.keys(store.orphanFences ?? {})).toEqual(['live-run']);
    expect(cleared.join('\n')).toMatch(/gone \(gone-run\), whose supervisor is gone; their pause times out on its own/);
  });

  it('past their own pause timeout are dropped even while the supervisor lives', async () => {
    const path = storePath();
    const store = grantedStore(party('testo'), { agents: ['a1'], paused: ['a1'] });
    store.holder!.fenceUntil = new Date(T0 + 60_000).toISOString();
    prune(store, T0, () => true);
    expect(store.orphanFences?.['testo-run']?.until).toBe(new Date(T0 + 60_000).toISOString());
    // Buildkite resumed a1 on its own at `until`; a pause of it since then is somebody else's.
    const cleared = prune(store, T0 + 60_000, () => true);
    expect(store.orphanFences).toBeUndefined();
    expect(cleared.join('\n')).toMatch(/past their pause's own timeout/);
    writeFileSync(path, JSON.stringify(store));
    const { resumed, resume } = recorder();
    await releaseLease(path, party('testo'), T0 + 60_000, resume, () => {});
    expect(resumed).toEqual([]);
  });

  it('a new holder still finds paused are taken over from the lapsed lease', async () => {
    const path = storePath();
    const store = grantedStore(party('testo'), { agents: ['a1', 'a2'], paused: ['a1'] });
    prune(store, T0, () => true);
    store.lastReleasedAt = new Date(T0 - policy.spacingSeconds * 1000).toISOString();
    writeFileSync(path, JSON.stringify(store));

    const calls: string[] = [];
    const fence: Fence = {
      takingJobs: async () => true,
      // a1 is still paused from testo's lease, so this lease pauses only a2.
      pause: async () => { calls.push('pause'); return { agents: ['a1', 'a2'], paused: ['a2'] }; },
      busy: async () => ({ busy: false, detail: 'paused and idle' }),
      resume: async (agents) => { calls.push(`resume ${agents.join(',')}`); return []; },
    };
    let now = T0;
    const result = await acquire(request(286), 286, {
      path, party: party('remo'), policy, fence,
      now: () => now, sleep: async (ms) => { now += ms; }, alive: () => true,
      ci: () => ({ busy: true, detail: 'pending' }), log: () => {},
    });
    expect(result.outcome).toBe('granted');
    expect([...(readStore(path).holder?.fence?.paused ?? [])].sort()).toEqual(['a1', 'a2']);
    expect(readStore(path).holder?.fenceUntil).toBeDefined();
    expect(readStore(path).orphanFences?.['testo-run']).toBeUndefined();

    // testo's late release must not unpause a1 under remo's lease.
    const late = recorder();
    await releaseLease(path, party('testo'), now, late.resume, () => {});
    expect(late.resumed).toEqual([]);
    // remo's own release resumes both.
    const own = recorder();
    await releaseLease(path, party('remo'), now, own.resume, () => {});
    expect(own.resumed.map((agents) => [...agents].sort())).toEqual([['a1', 'a2']]);
  });

  it('are none to resume for a run that neither holds nor left any', async () => {
    const path = storePath();
    const store = emptyStore();
    admit(store, party('remo'), request(286), 286, policy, T0);
    promote(store, 'remo-run', policy, T0);
    writeFileSync(path, JSON.stringify(store));
    const { resumed, resume } = recorder();
    const lines: string[] = [];
    await releaseLease(path, party('testo'), T0, resume, (line) => lines.push(line));
    expect(resumed).toEqual([]);
    expect(lines).toEqual([]);
    expect(readStore(path).holder?.run).toBe('remo-run');
  });

  it('are left to time out, and say so, when there is no token to resume them', async () => {
    const path = storePath();
    writeFileSync(path, JSON.stringify(grantedStore(party('testo'), { agents: ['a1'], paused: ['a1'] })));
    const lines: string[] = [];
    await releaseLease(path, party('testo'), T0, null, (line) => lines.push(line));
    expect(lines).toContain('released by testo');
    expect(lines.join('\n')).toMatch(/left 1 Buildkite agent\(s\) paused: no RALPH_HOST_LEASE_BUILDKITE_TOKEN/);
  });
});
