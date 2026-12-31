// @vitest-environment node
/**
 * A supervisor that replaces itself with the newest harness (`loop/reload.sh`),
 * on the `reload` command of `loop/controls.ts`: the same process, claim and
 * place in a fixed count under a new run, and the old one going on whenever it
 * cannot be replaced.
 *
 * Drives a real `ralph.sh` against the scratch worktree in
 * test-support/test-ralph-fixture.ts, with the real control channel, loop state
 * and claim lease.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ControlState } from './loop/controls';
import { reloadHarness } from './loop/harness-reload';
import { readLoops } from './loop/harness-version';
import type { LoopState } from './loop/loop-state';
import { parseRuns } from './loop/run-log';
import { FIXTURE_CONFIG, HARNESS, REAL_BUN, scratchWorktree, supervisorEnvironment, writeExecutable } from './test-support/test-ralph-fixture';
import { subprocessSuite } from './test-support/test-timeouts';

subprocessSuite('runs ralph.sh through bash against fixture repos');

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    if (child.pid === undefined) continue;
    // Its own group, so its helpers and a turn in progress go with it.
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // Ended by itself.
    }
  }
});

const COMMIT = 'b'.repeat(40);

/** A loop on the real channel, with a gate and a model a test lets go one step at a time. */
function reloadable(max: number) {
  const work = scratchWorktree();
  const file = (name: string): string => join(work.root, name);
  const read = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '');
  const front = join(work.root, '..', 'front');
  mkdirSync(front);
  const quoted = JSON.stringify;
  writeExecutable(join(front, 'bun'), [
    '#!/bin/bash',
    'case "$1" in',
    `  *loop-state.ts) exec ${quoted(REAL_BUN)} ${quoted(join(HARNESS, 'loop/loop-state.ts'))} "\${@:2}" ;;`,
    // A pulse that lives as long as its supervisor's, so one left behind is seen.
    '  *plugins.ts) if [ "$2" = pulse ]; then exec -a "ralph-test-pulse $RALPH_RUN_ID" sleep 600; fi ;;',
    '  *harness-update.ts) [ -x "$(dirname "$0")/version" ] && exec "$(dirname "$0")/version" ;;',
    'esac',
    `exec ${quoted(join(work.bin, 'bun'))} "$@"`,
  ]);
  // For the command's own update: this repository's script, on the scratch checkout.
  const updates = join(work.root, '..', 'updates');
  mkdirSync(updates);
  writeExecutable(join(updates, 'bun'), [
    '#!/bin/sh',
    `case "$1" in */loop/harness-update.ts) shift; exec ${quoted(REAL_BUN)} ${quoted(join(HARNESS, 'loop/harness-update.ts'))} "$@" ;; esac`,
  ]);
  // A turn says it started, with a setting ralph.sh resolved, and ends when it is let go.
  writeExecutable(join(front, 'claude'), [
    '#!/bin/bash',
    `printf '%s %s\\n' "$RALPH_RUN_ID" "\${RALPH_MERGE_HANDOFF_MAX:-none}" >> ${quoted(file('turns'))}`,
    `n=$(wc -l < ${quoted(file('turns'))})`,
    `until [ "$(cat ${quoted(file('go'))} 2>/dev/null || echo 0)" -ge "$n" ]; do sleep 0.05; done`,
    `exec ${quoted(join(work.bin, 'claude'))} "$@"`,
  ]);
  const gate = join(work.root, '..', 'gate.ts');
  writeFileSync(gate, [
    `import { existsSync, readFileSync } from "node:fs";`,
    `import { gateMain, realWorld } from ${quoted(join(HARNESS, 'loop', 'gate-runner.ts'))};`,
    // Work while there are fewer turns than were allowed; otherwise a real wait.
    `const count = (path: string): number => existsSync(path) ? readFileSync(path, "utf8").split("\\n").length - 1 : 0;`,
    `const allowed = (): number => existsSync(${quoted(file('allowed'))}) ? Number(readFileSync(${quoted(file('allowed'))}, "utf8")) : 0;`,
    'await gateMain({ name: "test-gate", defaultPollSeconds: 1,',
    `  poll: async () => count(${quoted(file('turns'))}) < allowed()`,
    '    ? { kind: "work", case: "ticket #41", fields: { ticket: 41, claimed: true } }',
    '    : { kind: "idle", reason: "nothing to do yet" },',
    '}, process.argv.slice(2), realWorld(process.cwd()));',
    '',
  ].join('\n'));
  const config = (over: Record<string, unknown>): void =>
    writeFileSync(join(work.root, '.ralph', 'config.json'), JSON.stringify({ ...FIXTURE_CONFIG, ...over }));

  let child: ChildProcess | undefined;
  const pid = (): number => child!.pid!;
  const start = (env: Record<string, string> = {}): void => {
    const base = supervisorEnvironment(work);
    child = spawn('bash', [join(work.home, 'ralph.sh'), String(max)], {
      cwd: work.root,
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore'],
      env: {
        ...base,
        PATH: `${front}:${base.PATH ?? ''}`,
        REAL_CONTROLS: '1',
        REAL_LEASE: '1',
        FAKE_GATE_SCRIPT: gate,
        FAKE_SIGIL: '<ralph>DONE</ralph>',
        RALPH_WAIT_FOR_WORK: '1',
        RALPH_CONTROL_POLL_SECONDS: '1',
        RALPH_LEASE_HEARTBEAT_SECONDS: '1',
        ...env,
      },
    });
    started.push(child);
  };
  const json = <T>(path: string): T | null => {
    try {
      return JSON.parse(readFileSync(join(work.root, path), 'utf8')) as T;
    } catch {
      return null;
    }
  };
  const state = (): LoopState | null => json('.ralph/logs/state.json');
  const inbox = join(work.root, '.ralph', 'control', 'inbox');
  return {
    ...work, front, updates, file,
    versionFrom: (home: string): void => {
      const real = spawnSync('command', ['-v', 'git'], { shell: true, encoding: 'utf8' }).stdout.trim();
      writeExecutable(join(front, 'version'), ['#!/bin/sh', `head=$(${quoted(real)} -C ${quoted(home)} rev-parse HEAD)`, "printf 'current\\tv1-%.7s\\t%s\\t-\\n' \"$head\" \"$head\""]);
    },
    config, start, pid, state,
    exited: (): boolean => child!.exitCode !== null || child!.signalCode !== null,
    exitCode: (): number | null => child!.exitCode,
    run: (): string => state()?.run ?? '',
    controls: (): ControlState | null => json('.ralph/logs/controls.json'),
    lease: () => json<{ leases: Record<string, { run: string; pid: number; expiresAt: string }> }>('.ralph-claim-leases.json')?.leases['41'],
    runs: () => parseRuns(read(join(work.root, '.ralph', 'logs', 'runs.jsonl'))),
    turns: (): string[] => read(file('turns')).split('\n').filter(Boolean),
    /** How many turns the gate may hand out, and how many of them may end. */
    allow: (turns: number): void => writeFileSync(file('allowed'), String(turns)),
    finish: (turns: number): void => writeFileSync(file('go'), String(turns)),
    log: (): string => readdirSync(join(work.root, '.ralph', 'logs')).filter((name) => name.startsWith('supervisor-'))
      .map((name) => read(join(work.root, '.ralph', 'logs', name))).join('\n'),
    send: (id: string, command: string, over: Record<string, unknown> = {}): void => {
      mkdirSync(inbox, { recursive: true });
      const temp = join(inbox, `.${id}.tmp`);
      writeFileSync(temp, JSON.stringify({ version: 1, id, command, why: `${command} from the test`, ...over }));
      renameSync(temp, join(inbox, `${id}.json`));
    },
    /** The loop's own helpers that run now, by command line. */
    helpers: (): { heartbeats: string[]; pulses: string[] } => {
      const listed = spawnSync('ps', ['-e', '-o', 'pgid=,args='], { encoding: 'utf8' }).stdout.split('\n')
        .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line)).filter((row) => row !== null && Number(row[1]) === pid()).map((row) => row![2]!);
      return {
        heartbeats: listed.filter((line) => line.includes('claim-lease.ts heartbeat --watch')),
        pulses: listed.filter((line) => line.startsWith('ralph-test-pulse')),
      };
    },
    environ: (): string[] => readFileSync(`/proc/${pid()}/environ`, 'utf8').split('\0'),
  };
}
type Loop = ReturnType<typeof reloadable>;

const until = async (predicate: () => boolean, forMs = 25_000): Promise<boolean> => {
  const deadline = Date.now() + forMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return predicate();
};

/** Started, and asking its gate. */
async function idle(loop: Loop, not = ''): Promise<string> {
  expect(await until(() => loop.run() !== '' && loop.run() !== not && loop.controls()?.ralphRun === loop.run()), loop.log()).toBe(true);
  return loop.run();
}

const claim = (loop: Loop, run: string): void => {
  const now = Date.now();
  writeFileSync(join(loop.root, '.ralph-claim-leases.json'), JSON.stringify({
    version: 1,
    leases: {
      41: {
        version: 1, issue: 41, run, owner: 'ralph@test', loop: 'ralph', pid: loop.pid(), host: process.env.HOSTNAME ?? hostname(),
        worktree: loop.root, branch: 'ralph/41', claim: 'ralph-wip', logs: '.ralph/logs', usageLedger: '.ralph/logs/usage-ledger.tsv',
        claimedAt: new Date(now).toISOString(), heartbeatAt: new Date(now).toISOString(), expiresAt: new Date(now + 60_000).toISOString(),
        leaseMs: 60_000, attempt: 1, history: [],
      },
    },
  }));
};

describe('a reload of an idle loop', () => {
  it('keeps the process and the claim, opens a new run, reads its settings again and leaves no helper behind', async () => {
    const loop = reloadable(0);
    loop.config({ mergeHandoff: { maxOpen: 2 } });
    loop.start({
      FAKE_HARNESS_LINE: `updated\\tv8-bbbbbbb\\t${COMMIT}\\t-`,
      // Set for this one start, as Resume work does; the run id with it.
      RALPH_PLUGINS: 'example', RALPH_RUN_ID: 'ralph-run-first', RALPH_SECRET_TEST: "two\nlines and 'quotes'",
    });
    const first = await idle(loop);
    expect(first).toBe('ralph-run-first');
    claim(loop, first);
    // One iteration first, so that the settings are resolved and used.
    loop.allow(1);
    loop.finish(1);
    expect(await until(() => loop.state()?.iteration?.index === 1 && loop.state()?.lastIterationEndAt !== undefined), loop.log()).toBe(true);

    loop.config({ mergeHandoff: { maxOpen: 5 } });
    loop.send('r-1', 'reload', { run: first });
    const second = await idle(loop, first);

    expect(second).toMatch(new RegExp(`^ralph-run-\\d{8}T\\d{6}-${loop.pid()}$`));
    expect(loop.exited()).toBe(false);
    expect(loop.state()?.owner.pid).toBe(loop.pid());
    expect(loop.state()?.harness).toMatchObject({ version: 'v8-bbbbbbb', commit: COMMIT });
    // What `loop/harness-version.ts` reads: the process says the commit it is on now.
    expect(loop.environ()).toContain(`RALPH_HARNESS_COMMIT=${COMMIT}`);
    // Exactly the launch environment again: nothing ralph.sh exported since.
    for (const name of ['RALPH_RUN_ID', 'RALPH_LOOP_ROLE', 'RALPH_MERGE_HANDOFF_MAX', 'RALPH_BACKOFF_BASE_SECONDS', 'RALPH_SUPERVISOR_PID']) {
      expect(loop.environ().some((entry) => entry.startsWith(`${name}=`)), name).toBe(false);
    }
    expect(loop.environ()).toContain("RALPH_SECRET_TEST=two\nlines and 'quotes'");

    expect(await until(() => loop.lease()?.run === second), JSON.stringify(loop.lease())).toBe(true);
    expect(loop.lease()?.pid).toBe(loop.pid());

    expect(await until(() => loop.helpers().heartbeats.length === 1 && loop.helpers().pulses.length === 1), JSON.stringify(loop.helpers())).toBe(true);
    expect(loop.helpers().pulses[0]).toContain(second);

    expect(loop.runs().map(({ run, end }) => [run, end?.kind])).toEqual([[first, 'completed'], [second, undefined]]);
    expect(loop.runs()[0]!.end?.why).toBe('went on as a new run, on harness v8-bbbbbbb');

    // Applied once: the new run works on, and does not reload again.
    loop.allow(2);
    loop.finish(2);
    expect(await until(() => loop.state()?.lastEvent?.name === 'iteration-end' || loop.turns().length === 2 && loop.state()?.iteration?.index === 1), loop.log()).toBe(true);
    expect(loop.turns()).toEqual([`${first} 2`, `${second} 5`]);
    expect(loop.run()).toBe(second);
    expect(loop.controls()?.reload).toEqual({ able: true, asked: null, handed: null, failed: null });
    expect(loop.runs()).toHaveLength(2);
  }, 90_000);

  it('keeps a stop that was sent to the run it came from while it was reloading', async () => {
    const loop = reloadable(0);
    loop.start();
    const first = await idle(loop);
    // It names the run that is about to end, as the dashboard's does: still this loop.
    loop.send('r-1', 'reload', { run: first });
    expect(await until(() => loop.log().includes('starting again on the newest harness')), loop.log()).toBe(true);
    loop.send('s-1', 'stop', { run: first, stop: 'completed' });
    expect(await until(loop.exited), loop.log()).toBe(true);
    expect(loop.exitCode()).toBe(0);
    expect(loop.state()?.stopReason).toMatchObject({ kind: 'completed', why: 'stop from the test' });
  }, 60_000);
});

describe('when it reloads', () => {
  it('never inside an iteration, and a fixed number of iterations is not started again', async () => {
    const loop = reloadable(2);
    loop.allow(5);
    loop.start();
    expect(await until(() => loop.turns().length === 1), loop.log()).toBe(true);
    const first = loop.run();
    loop.send('r-1', 'reload', { run: first });
    loop.finish(9);
    expect(await until(loop.exited), loop.log()).toBe(true);
    // Two in all: one before, one after.
    expect(loop.turns()).toHaveLength(2);
    expect(loop.turns()[0]).toContain(first);
    expect(loop.turns()[1]).not.toContain(first);
    const [before, after] = loop.runs();
    expect([before!.end?.iterations, after!.end?.iterations]).toEqual([1, 1]);
    // The first run finished its turn, which only came after the request.
    expect(loop.log()).toContain('Ralph: reloading');
    expect(Date.parse(after!.startedAt)).toBeGreaterThanOrEqual(Date.parse(before!.end!.at));
  }, 60_000);

  it('once resumed, when an operator has paused it', async () => {
    const loop = reloadable(0);
    loop.start();
    const first = await idle(loop);
    loop.send('p-1', 'pause');
    expect(await until(() => loop.state()?.stage === 'paused'), loop.log()).toBe(true);
    loop.send('r-1', 'reload', { run: first });
    expect(await until(() => loop.controls()?.reload?.asked != null)).toBe(true);
    // Several polls later it is still held, on the run it was.
    const polled = loop.controls()!.lastPolledAt;
    expect(await until(() => Date.parse(loop.controls()?.lastPolledAt ?? '') > Date.parse(polled!) + 2_000)).toBe(true);
    expect(loop.run()).toBe(first);
    expect(loop.controls()?.hold?.kind).toBe('pause');

    loop.send('p-2', 'resume');
    const second = await idle(loop, first);
    expect(loop.controls()?.hold).toBeNull();
    expect(loop.pid()).toBe(loop.state()?.owner.pid);
    expect(second).not.toBe(first);
  }, 60_000);

  it('while its project sleeps, and it is still asleep after', async () => {
    const loop = reloadable(0);
    writeFileSync(join(loop.root, '.ralph-sleep.json'), JSON.stringify({ version: 1, since: new Date().toISOString(), why: 'bedtime' }));
    loop.allow(1);
    loop.start();
    const first = await idle(loop);
    expect(await until(() => loop.state()?.stage === 'paused'), loop.log()).toBe(true);
    loop.send('r-1', 'reload', { run: first });
    const second = await idle(loop, first);
    expect(await until(() => loop.run() === second && loop.state()?.stage === 'paused'), loop.log()).toBe(true);
    expect(loop.state()?.lastEvent).toMatchObject({ name: 'control-hold', detail: expect.stringContaining('sleep') });
    expect(loop.turns()).toEqual([]);
  }, 60_000);
});

describe('a change merged after the agent was asked', () => {
  it('is tried before it is run, so one that would not start leaves the agent up', async () => {
    const loop = reloadable(0);
    const git = (cwd: string, ...args: string[]): string => {
      const run = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { encoding: 'utf8' });
      if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
      return run.stdout.trim();
    };
    const origin = join(loop.root, '..', 'origin.git');
    const dev = join(loop.root, '..', 'dev');
    git(loop.root, 'init', '-q', '--bare', '-b', 'main', origin);
    git(loop.home, 'init', '-q', '-b', 'main');
    git(loop.home, 'add', '-A');
    git(loop.home, 'commit', '-q', '-m', 'one');
    git(loop.home, 'remote', 'add', 'origin', origin);
    git(loop.home, 'push', '-q', '-u', 'origin', 'main');
    git(loop.root, 'clone', '-q', origin, dev);
    // Every update is the real one, with the real git, on the scratch checkout.
    writeExecutable(join(loop.front, 'version'), ['#!/bin/sh', `PATH=${JSON.stringify(process.env.PATH ?? '')} exec ${JSON.stringify(REAL_BUN)} ${JSON.stringify(join(HARNESS, 'loop/harness-update.ts'))} --home ${JSON.stringify(loop.home)}`]);
    loop.allow(1);
    loop.start();
    expect(await until(() => loop.turns().length === 1), loop.log()).toBe(true);
    const first = loop.run();
    loop.send('r-1', 'reload', { run: first });

    const script = readFileSync(join(dev, 'ralph.sh'), 'utf8');
    const anchor = '. "${RALPH_HOME}/loop/reload.sh"\n';
    expect(script).toContain(anchor);
    writeFileSync(join(dev, 'ralph.sh'), script.replace(anchor, `${anchor}echo "refused by the newer version" >&2; exit 1\n`));
    git(dev, 'commit', '-q', '-a', '-m', 'a start refuses this');
    git(dev, 'push', '-q', 'origin', 'main');

    loop.finish(1);
    expect(await until(() => loop.controls()?.reload?.failed != null), loop.log()).toBe(true);
    expect(git(loop.home, 'rev-parse', 'HEAD')).toBe(git(dev, 'rev-parse', 'HEAD'));
    expect(loop.controls()?.reload?.failed?.why).toContain('refused by the newer version');
    expect(loop.exited()).toBe(false);
    expect(loop.run()).toBe(first);
  }, 90_000);
});

describe('from an update to the agents on it', () => {
  it('the command moves the checkout, and the loop is on the new code in the same process', async () => {
    const loop = reloadable(0);
    const git = (cwd: string, ...args: string[]): string => {
      const run = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { encoding: 'utf8' });
      if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
      return run.stdout.trim();
    };
    // The scratch harness becomes a checkout that follows an origin.
    const origin = join(loop.root, '..', 'origin.git');
    const dev = join(loop.root, '..', 'dev');
    git(loop.root, 'init', '-q', '--bare', '-b', 'main', origin);
    git(loop.home, 'init', '-q', '-b', 'main');
    git(loop.home, 'add', '-A');
    git(loop.home, 'commit', '-q', '-m', 'one');
    git(loop.home, 'remote', 'add', 'origin', origin);
    git(loop.home, 'push', '-q', '-u', 'origin', 'main');
    git(loop.root, 'clone', '-q', origin, dev);
    writeFileSync(join(dev, 'loop', 'merged.ts'), 'export {};\n');
    git(dev, 'add', '-A');
    git(dev, 'commit', '-q', '-m', 'two');
    git(dev, 'push', '-q', 'origin', 'main');
    // What a start says of the checkout it finds, in place of the update itself.
    loop.versionFrom(loop.home);

    loop.start();
    const first = await idle(loop);
    const world = {
      env: { ...process.env, PATH: `${loop.updates}:${process.env.PATH ?? ''}` }, proc: '/proc', now: Date.now, limitMs: 60_000,
    };
    const done = await reloadHarness(loop.home, { world });
    expect(done).toMatchObject({ update: { state: 'updated' }, reason: null, current: 0, agents: [{ loop: 'ralph', pid: loop.pid(), result: 'asked' }] });
    expect(git(loop.home, 'rev-parse', 'HEAD')).toBe(git(dev, 'rev-parse', 'HEAD'));

    await idle(loop, first);
    expect(loop.state()?.owner.pid).toBe(loop.pid());
    const { checkouts } = await readLoops([loop.root], join(loop.home, 'ralph.sh'), world);
    expect(checkouts[0]).toMatchObject({ state: 'current', loops: [{ harness: 'current' }] });
    expect(await reloadHarness(loop.home, { world })).toMatchObject({ update: { state: 'current' }, current: 1, agents: [] });
  }, 90_000);
});

describe('a loop that cannot be replaced goes on as it was', () => {
  /** It takes work and finishes it, on the run it had. */
  const works = async (loop: Loop, run: string): Promise<void> => {
    loop.allow(1);
    loop.finish(1);
    expect(await until(() => loop.turns().length === 1 && loop.state()?.lastIterationEndAt !== undefined), loop.log()).toBe(true);
    expect(loop.turns()[0]).toContain(run);
    expect(loop.run()).toBe(run);
    expect(loop.exited()).toBe(false);
  };

  it('when the exec fails, with its helpers running again', async () => {
    const loop = reloadable(0);
    const bash = join(loop.front, 'bash');
    // Breaks itself at the rehearsal, so the exec that follows finds no interpreter.
    writeExecutable(bash, [
      '#!/bin/sh',
      `if [ -n "$RALPH_RELOAD_REHEARSAL" ]; then printf '#!/no/such/interpreter\\n' > ${JSON.stringify(`${bash}.new`)}; chmod +x ${JSON.stringify(`${bash}.new`)}; mv ${JSON.stringify(`${bash}.new`)} ${JSON.stringify(bash)}; fi`,
      'exec /usr/bin/env -u _ PATH="$PATH" /bin/bash "$@"',
    ]);
    loop.start();
    const first = await idle(loop);
    claim(loop, first);
    loop.send('r-1', 'reload', { run: first });
    expect(await until(() => loop.controls()?.reload?.failed != null), loop.log()).toBe(true);
    rmSync(bash);
    expect(loop.controls()?.reload?.failed?.why).toContain('bash could not be started');
    expect(loop.log()).toContain('Going on as it was.');
    expect(await until(() => loop.helpers().heartbeats.length === 1), JSON.stringify(loop.helpers())).toBe(true);
    await works(loop, first);
    expect(loop.lease()?.run).toBe(first);
    expect(loop.runs()).toHaveLength(1);
  }, 60_000);

  it('when the new version would refuse to start, which it finds out first', async () => {
    const loop = reloadable(0);
    loop.start();
    const first = await idle(loop);
    // Added since: a start refuses it, and this loop has started already.
    writeFileSync(join(loop.root, '.env.local'), '');
    loop.send('r-1', 'reload', { run: first });
    expect(await until(() => loop.controls()?.reload?.failed != null), loop.log()).toBe(true);
    expect(loop.controls()?.reload?.failed?.why).toContain('.env.local exists and would override');
    rmSync(join(loop.root, '.env.local'));
    await works(loop, first);
    // Asked again, it goes: the failed one is not in the way.
    loop.send('r-2', 'reload', { run: first });
    await idle(loop, first);
  }, 60_000);

  it('when its script has no reload: refused in plain words', async () => {
    const loop = reloadable(0);
    // What an older ralph.sh is to the control channel: a poller without the flag.
    writeExecutable(join(loop.front, 'env'), ['#!/bin/sh', '[ "$1" = -0 ] && exit 1', 'exec /usr/bin/env "$@"']);
    loop.start();
    const first = await idle(loop);
    loop.send('r-1', 'reload', { run: first });
    expect(await until(() => loop.controls()?.applied.some(({ key }) => key === 'r-1') === true), loop.log()).toBe(true);
    expect(loop.controls()?.applied.at(-1)).toMatchObject({ outcome: 'refused', why: expect.stringContaining('stop it and start it again') });
    expect(loop.controls()?.reload).toMatchObject({ able: false, asked: null });
    await works(loop, first);
  }, 60_000);
});
