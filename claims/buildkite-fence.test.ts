// @vitest-environment node
/**
 * The host lease's CI fence (#90): pause a project's Buildkite agents so the
 * host can go quiet, against a fake Buildkite API.
 */
import { describe, expect, it } from 'vitest';

import { buildkiteFence, checkToken, fenceConfigFrom, MAX_PAUSE_MINUTES, pauseMinutes, type Fetcher } from './buildkite-fence';

interface FakeAgent {
  id: string;
  name: string;
  connection_state: string;
  meta_data: string[];
  job: { id: string; state: string; name: string } | null;
  paused?: boolean;
}

/** A Buildkite org of agents. Every call is recorded as `METHOD path`. */
function fakeBuildkite(agents: FakeAgent[], options: { failPause?: string; scopes?: string[] } = {}) {
  const calls: string[] = [];
  const bodies: unknown[] = [];
  const json = (status: number, body: unknown): Response =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetcher: Fetcher = async (url, init) => {
    const path = url.replace('https://api.buildkite.com/v2', '').replace(/\?.*$/, '');
    const method = init.method ?? 'GET';
    calls.push(`${method} ${path}`);
    if (init.body) bodies.push(JSON.parse(String(init.body)));
    if (path === '/access-token') return json(200, { scopes: options.scopes ?? [] });
    if (path === '/organizations/acme-org/agents') return json(200, agents);
    const match = /^\/organizations\/acme-org\/agents\/([^/]+)(?:\/(pause|resume))?$/.exec(path);
    const agent = agents.find((a) => a.id === match?.[1]);
    if (!match || !agent) return json(404, { message: 'No agent found' });
    if (match[2] === 'pause') {
      if (agent.id === options.failPause) return json(500, { message: 'boom' });
      if (agent.paused) return json(422, { message: 'Agent is already paused' });
      agent.paused = true;
      return json(204, null);
    }
    if (match[2] === 'resume') {
      if (!agent.paused) return json(422, { message: 'Agent is not paused' });
      agent.paused = false;
      return json(204, null);
    }
    return json(200, agent);
  };
  return { fetcher, calls, bodies };
}

const agent = (id: string, queue: string, overrides: Partial<FakeAgent> = {}): FakeAgent => ({
  id, name: `acme-${id}`, connection_state: 'connected', meta_data: [`queue=${queue}`, 'os=linux'], job: null, ...overrides,
});

const config = { token: 'bkua_test', org: 'acme-org', queues: ['acme', 'acme-migrate'] };

describe('the fence settings', () => {
  it('is on only with a token, an org and at least one queue', () => {
    const env = { RALPH_HOST_LEASE_BUILDKITE_TOKEN: 't', RALPH_HOST_LEASE_BUILDKITE_ORG: 'acme-org', RALPH_HOST_LEASE_BUILDKITE_QUEUES: 'acme acme-migrate' };
    expect(fenceConfigFrom(env)).toEqual({ token: 't', org: 'acme-org', queues: ['acme', 'acme-migrate'] });
    expect(fenceConfigFrom({ ...env, RALPH_HOST_LEASE_BUILDKITE_TOKEN: '' })).toBeNull();
    expect(fenceConfigFrom({ ...env, RALPH_HOST_LEASE_BUILDKITE_ORG: undefined })).toBeNull();
    expect(fenceConfigFrom({ ...env, RALPH_HOST_LEASE_BUILDKITE_QUEUES: ' ' })).toBeNull();
  });

  it('times the pause out after the whole drain and grant, within Buildkite\'s cap', () => {
    expect(pauseMinutes(5400, 3600)).toBe(210);
    expect(pauseMinutes(10_000_000, 3600)).toBe(MAX_PAUSE_MINUTES);
  });
});

describe('pausing', () => {
  it('pauses the connected agents on the fenced queues, and only those', async () => {
    const bk = fakeBuildkite([
      agent('a1', 'acme'),
      agent('a2', 'acme-migrate'),
      agent('o1', 'other-project'),
      agent('a3', 'acme', { connection_state: 'stopping' }),
    ]);
    const hold = await buildkiteFence(config, bk.fetcher).pause('host lease: testo for #1604', 210);
    expect(hold).toEqual({ agents: ['a1', 'a2'], paused: ['a1', 'a2'] });
    expect(bk.calls.filter((c) => c.endsWith('/pause'))).toEqual([
      'PUT /organizations/acme-org/agents/a1/pause',
      'PUT /organizations/acme-org/agents/a2/pause',
    ]);
    expect(bk.bodies[0]).toEqual({ note: 'host lease: testo for #1604', timeout_in_minutes: 210 });
  });

  it('watches an agent someone else already paused, but does not claim it', async () => {
    const bk = fakeBuildkite([agent('a1', 'acme', { paused: true }), agent('a2', 'acme')]);
    expect(await buildkiteFence(config, bk.fetcher).pause('n', 10)).toEqual({ agents: ['a1', 'a2'], paused: ['a2'] });
    expect(bk.calls).not.toContain('PUT /organizations/acme-org/agents/a1/pause');
    // And when the list was stale and the pause call is what finds it paused.
    const stale = fakeBuildkite([agent('a1', 'acme'), agent('a2', 'acme')]);
    const fetcher: Fetcher = async (url, init) => {
      const response = await stale.fetcher(url, init);
      if (url.endsWith('/agents?per_page=100&page=1')) (await stale.fetcher(`${url.split('/agents')[0]}/agents/a1/pause`, { method: 'PUT', body: '{}' }));
      return response;
    };
    expect(await buildkiteFence(config, fetcher).pause('n', 10)).toEqual({ agents: ['a1', 'a2'], paused: ['a2'] });
  });

  it('undoes a partial pause and says why, so the drain never trusts an agent still taking jobs', async () => {
    const agents = [agent('a1', 'acme'), agent('a2', 'acme')];
    const bk = fakeBuildkite(agents, { failPause: 'a2' });
    const hold = await buildkiteFence(config, bk.fetcher).pause('n', 10);
    expect(hold).toMatch(/Buildkite 500 on pausing acme-a2: boom/);
    expect(agents[0]!.paused).toBe(false);
  });

  it('refuses when no agent is on the queues', async () => {
    const bk = fakeBuildkite([agent('o1', 'other-project')]);
    expect(await buildkiteFence(config, bk.fetcher).pause('n', 10)).toMatch(/no connected agent on queue acme, acme-migrate/);
  });

  it('degrades to a reason, never a throw, when Buildkite is unreachable', async () => {
    const fence = buildkiteFence(config, async () => { throw new Error('ECONNREFUSED'); });
    expect(await fence.pause('n', 10)).toMatch(/ECONNREFUSED/);
    expect(await fence.busy(['a1'])).toMatchObject({ busy: true, detail: expect.stringMatching(/ECONNREFUSED/) });
    expect(await fence.resume(['a1'])).toEqual([expect.stringMatching(/ECONNREFUSED/)]);
  });
});

describe('asking whether any agent still takes jobs (#660)', () => {
  const takingJobs = (agents: FakeAgent[]) => buildkiteFence(config, fakeBuildkite(agents).fetcher).takingJobs();

  it('is yes while one connected agent on the queues is not paused', async () => {
    expect(await takingJobs([agent('a1', 'acme', { paused: true }), agent('a2', 'acme-migrate')])).toBe(true);
  });

  it('is no when all of them are paused, or the only others are another queue\'s or gone', async () => {
    expect(await takingJobs([agent('a1', 'acme', { paused: true }), agent('a2', 'acme', { paused: true })])).toBe(false);
    expect(await takingJobs([agent('o1', 'other-project')])).toBe(false);
    expect(await takingJobs([agent('a1', 'acme', { connection_state: 'disconnected' })])).toBe(false);
  });

  it('is yes, never a throw, when Buildkite refuses or is unreachable', async () => {
    const refused: Fetcher = async () => new Response('{"message":"Unauthorized"}', { status: 401 });
    expect(await buildkiteFence(config, refused).takingJobs()).toBe(true);
    expect(await buildkiteFence(config, async () => { throw new Error('ECONNREFUSED'); }).takingJobs()).toBe(true);
  });
});

describe('reading the paused agents', () => {
  it('is busy while any of them still runs a job, idle once none does', async () => {
    const agents = [agent('a1', 'acme', { job: { id: 'j1', state: 'running', name: 'quality' } }), agent('a2', 'acme')];
    const fence = buildkiteFence(config, fakeBuildkite(agents).fetcher);
    expect(await fence.busy(['a1', 'a2'])).toEqual({ busy: true, detail: 'paused agents still finishing: acme-a1 running quality' });
    agents[0]!.job = { id: 'j1', state: 'finished', name: 'quality' };
    expect(await fence.busy(['a1', 'a2'])).toEqual({ busy: false, detail: 'the acme, acme-migrate agents are paused and idle' });
  });

  it('counts an agent that disconnected as running nothing', async () => {
    expect(await buildkiteFence(config, fakeBuildkite([]).fetcher).busy(['gone'])).toMatchObject({ busy: false });
  });
});

describe('resuming', () => {
  it('resumes what it is given, and treats an agent already resumed or gone as done', async () => {
    const agents = [agent('a1', 'acme', { paused: true }), agent('a2', 'acme')];
    const fence = buildkiteFence(config, fakeBuildkite(agents).fetcher);
    expect(await fence.resume(['a1', 'a2', 'gone'])).toEqual([]);
    expect(agents[0]!.paused).toBe(false);
  });
});

describe('--check-token', () => {
  const check = (scopes: string[]) => checkToken('bkua_test', fakeBuildkite([], { scopes }).fetcher);

  it('passes exactly read_agents + write_agents', async () => {
    expect(await check(['write_agents', 'read_agents'])).toMatchObject({ code: 0 });
  });

  it('refuses anything wider or narrower', async () => {
    expect(await check(['read_agents', 'write_agents', 'write_builds'])).toMatchObject({ code: 3 });
    expect(await check(['read_agents'])).toMatchObject({ code: 3 });
    expect(await check([])).toMatchObject({ code: 3, message: expect.stringMatching(/no scopes/) });
  });

  it('tells Buildkite being down (75) from Buildkite refusing the token (2) (#653)', async () => {
    const answer = async (reply: number | Error) => {
      const result = await checkToken('bkua_test', async () => {
        if (reply instanceof Error) throw reply;
        return new Response('{}', { status: reply });
      });
      expect(result.message).not.toContain('bkua_test');
      return result.code;
    };
    for (const outage of [429, 500, 503, new Error('ECONNREFUSED')]) expect(await answer(outage), String(outage)).toBe(75);
    for (const refusal of [401, 403]) expect(await answer(refusal), String(refusal)).toBe(2);
    // A token no header can carry is never sent, so no retry would help.
    expect(await checkToken('bkua_••••', async () => { throw new Error('never asked'); })).toMatchObject({ code: 2 });
  });
});
