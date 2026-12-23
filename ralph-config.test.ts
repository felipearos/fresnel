// @vitest-environment node
/**
 * What the supervisor reads from its configuration: the model lineup, plugins, the project seam.
 *
 * Drives `ralph.sh` against the scratch worktree in test-support/test-ralph-fixture.ts;
 * its header says what these suites guard and how.
 */
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXTURE_CONFIG, scratchWorktree, type Run, runSupervisor } from './test-support/test-ralph-fixture';
import { subprocessSuite } from './test-support/test-timeouts';

subprocessSuite('runs ralph.sh through bash against fixture repos');

/**
 * The model lineup.
 *
 * Which model runs which stage used to be spread over four files and a
 * paragraph of prose, so switching one meant editing all of them and hoping
 * the flag and the prose still agreed. `ralph/models/models.json` is now the only
 * place it is written down; what this file pins is the supervisor's half of
 * that — that it asks the resolver, refuses to run without an answer, applies
 * the answer to its own `claude` invocation, and renders the subagent models
 * into the prompt rather than leaving them as prose the iteration may ignore.
 * The resolver's own rules (env wins, a loop block is complete, unpriced is a
 * warning) are `models/models.test.ts`.
 */
describe('the model lineup', () => {
  const claudeArgv = (run: Run): string =>
    run.argv.find((line) => line.startsWith('claude argv=')) ?? '';

  it("moves the project's auto blocks before it resolves the lineup, and logs each change (#851)", () => {
    const work = scratchWorktree();
    const change = 'model-updates: loggd.nova orchestrator: claude-opus-5 → claude-opus-5-5 (auto)';
    const run = runSupervisor(work, ['1'], { FAKE_MODEL_UPDATES: change, FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(0);
    const updates = run.argv.findIndex((line) => line.startsWith('ralph/models/model-updates.ts --apply-auto --project '));
    const lineup = run.argv.findIndex((line) => line.startsWith('ralph/models/models.ts --export'));
    expect(updates).toBeGreaterThanOrEqual(0);
    expect(updates).toBeLessThan(lineup);
    const log = readFileSync(join(work.root, '.ralph', 'logs', run.supervisorLogs[0]!), 'utf8');
    expect(log).toContain(change);
  });

  it('starts on the lineup as configured when the auto updates fail, and says why', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], { FAKE_MODEL_UPDATES_STATUS: '1', FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(0);
    expect(claudeArgv(run)).toContain('--model claude-opus-5');
    const log = readFileSync(join(work.root, '.ralph', 'logs', run.supervisorLogs[0]!), 'utf8');
    expect(log).toContain('auto model updates were skipped this start: model-updates: cannot read models.json');
  });

  it('runs the iteration on the orchestrator model and effort it resolved', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(0);
    expect(claudeArgv(run)).toContain('--model claude-opus-5');
    expect(claudeArgv(run)).toContain('--effort medium');
    expect(claudeArgv(run)).toContain('--dangerously-skip-permissions');
    expect(claudeArgv(run)).toContain('--output-format stream-json');
    expect(claudeArgv(run)).toContain('--verbose');
    expect(claudeArgv(run)).not.toContain('--include-partial-messages');
    expect(claudeArgv(run)).not.toContain('--permission-mode acceptEdits');
  });

  it('defines the named stage agents on the orchestrator session, and only when there are some', () => {
    // The resolver builds the definitions (models.test.ts); the supervisor's
    // half is to hand them to `claude --agents` and to add no flag without them.
    const agents = '{"ralph-review-spec":{"model":"claude-opus-5-5","effort":"medium"}}';
    const withAgents = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_LINEUP_EXPORTS: [
        "export RALPH_MODEL_ORCHESTRATOR='claude-opus-5'",
        "export RALPH_RUNNER_ORCHESTRATOR='claude'",
        "export RALPH_MODEL_EXECUTOR='opencode-go/kimi-k3'",
        "export RALPH_RUNNER_EXECUTOR='opencode'",
        "export RALPH_MODEL_MAPPER='opencode-go/kimi-k3'",
        "export RALPH_RUNNER_MAPPER='opencode'",
        "export RALPH_MODEL_REVIEW_STANDARDS='opencode-go/kimi-k3'",
        "export RALPH_RUNNER_REVIEW_STANDARDS='opencode'",
        "export RALPH_MODEL_REVIEW_SPEC='claude-opus-5-5'",
        "export RALPH_RUNNER_REVIEW_SPEC='claude'",
        "export RALPH_MODEL_STAGE_VARS='RALPH_MODEL_ORCHESTRATOR RALPH_MODEL_EXECUTOR RALPH_MODEL_MAPPER RALPH_MODEL_REVIEW_STANDARDS RALPH_MODEL_REVIEW_SPEC'",
        "export RALPH_RUNNER_STAGE_VARS='RALPH_RUNNER_ORCHESTRATOR RALPH_RUNNER_EXECUTOR RALPH_RUNNER_MAPPER RALPH_RUNNER_REVIEW_STANDARDS RALPH_RUNNER_REVIEW_SPEC'",
        `RALPH_CLAUDE_AGENTS='${agents}'`,
      ].join('\n'),
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(withAgents.status).toBe(0);
    expect(claudeArgv(withAgents)).toContain(`--agents ${agents}`);

    const without = runSupervisor(scratchWorktree(), ['1'], {
      RALPH_CLAUDE_AGENTS: '',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });
    expect(claudeArgv(without)).not.toContain('--agents');
  });

  it('hands `claude` the RENDERED prompt, not the file', () => {
    // The substitution itself is the resolver's and is pinned in
    // models.test.ts; what matters here is that the supervisor asks for it and
    // passes on what came back.
    const work = scratchWorktree();
    writeFileSync(join(work.home, 'prompts', 'prompt.md'), 'mapper={{RALPH_MODEL_MAPPER}}\n');

    const run = runSupervisor(work, ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(0);
    expect(run.argv.some((l) => l.includes('--render-prompt --role coder'))).toBe(true);
    expect(claudeArgv(run)).toContain('rendered:mapper={{RALPH_MODEL_MAPPER}}');
  });

  it("renders the template its ROLE declares, not the coder's", () => {
    // Which file that is belongs to `roles/roles.ts`; the supervisor's half is to
    // pass the role and hand on what came back.
    const mixed = () => {
      const work = scratchWorktree();
      writeFileSync(
        join(work.root, '.ralph', 'config.json'),
        JSON.stringify({ ...FIXTURE_CONFIG, loops: ['nova', { name: 'tria', role: 'triager' }] }),
      );
      return work;
    };

    const triager = runSupervisor(mixed(), ['1'], { RALPH_LOOP_NAME: 'tria', FAKE_SIGIL: '<ralph>DONE</ralph>' });
    expect(triager.status).toBe(0);
    expect(triager.argv.some((l) => l.includes('--render-prompt --role triager'))).toBe(true);
    expect(claudeArgv(triager)).toContain('rendered:a stub triager prompt');

    const coder = runSupervisor(mixed(), ['1'], { RALPH_LOOP_NAME: 'nova', FAKE_SIGIL: '<ralph>DONE</ralph>' });
    expect(coder.argv.some((l) => l.includes('--render-prompt --role coder'))).toBe(true);
    expect(claudeArgv(coder)).toContain('rendered:a stub prompt');
  });

  it("stops rather than render a role whose template the harness does not carry", () => {
    // A harness checkout from before a role landed: preflight names the missing
    // template (`HARNESS_FILES`), and if it is reached anyway the render fails
    // instead of handing `claude` a stub.
    const work = scratchWorktree();
    writeFileSync(
      join(work.root, '.ralph', 'config.json'),
      JSON.stringify({ ...FIXTURE_CONFIG, loops: ['nova', { name: 'tria', role: 'triager' }] }),
    );
    rmSync(join(work.home, 'prompts', 'triager.md'));

    const run = runSupervisor(work, ['1'], { RALPH_LOOP_NAME: 'tria', FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(1);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  });

  it('does not spend an iteration when the prompt will not render', () => {
    // The resolver refuses a placeholder nothing fills — shipping literal
    // `{{RALPH_MODEL_JUDGE}}` is how a stage silently loses its configuration.
    // The supervisor's half is to stop rather than spend a fresh-context turn.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_RENDER_STATUS: '1',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });

    expect(run.status).toBe(1);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  });

  it('refuses an empty rendered prompt', () => {
    // A renderer that exits 0 with nothing would otherwise buy a whole
    // fresh-context turn on `claude -p ""`.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_RENDERED_PROMPT: '',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('rendered prompt is empty');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  });

  it('refuses to start when the lineup cannot be resolved', () => {
    // A lineup that will not resolve is not a run: starting anyway would spend
    // a fresh-context turn on whatever model the account happens to default to.
    const run = runSupervisor(scratchWorktree(), ['1'], { FAKE_LINEUP_STATUS: '1' });

    expect(run.status).toBe(1);
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(0);
  });

  it('lets the environment override a stage without touching the file', () => {
    // The resolver decides this; what matters here is that the supervisor does
    // not clobber an override on its way past — the one-off switch is the
    // whole point of the environment layer.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_LINEUP_EXPORTS: [
        "export RALPH_MODEL_ORCHESTRATOR='claude-sonnet-5'",
        "export RALPH_RUNNER_ORCHESTRATOR='claude'",
        "export RALPH_MODEL_EXECUTOR='opencode-go/kimi-k3'",
        "export RALPH_RUNNER_EXECUTOR='opencode'",
        "export RALPH_MODEL_MAPPER='haiku'",
        "export RALPH_RUNNER_MAPPER='claude'",
        "export RALPH_MODEL_REVIEW_STANDARDS='opus'",
        "export RALPH_RUNNER_REVIEW_STANDARDS='codex'",
        "export RALPH_MODEL_REVIEW_SPEC='opus'",
        "export RALPH_RUNNER_REVIEW_SPEC='claude'",
        'unset RALPH_MODEL_ORCHESTRATOR_EFFORT',
        "export RALPH_MODEL_STAGE_VARS='RALPH_MODEL_ORCHESTRATOR RALPH_MODEL_EXECUTOR RALPH_MODEL_MAPPER RALPH_MODEL_REVIEW_STANDARDS RALPH_MODEL_REVIEW_SPEC'",
        "export RALPH_RUNNER_STAGE_VARS='RALPH_RUNNER_ORCHESTRATOR RALPH_RUNNER_EXECUTOR RALPH_RUNNER_MAPPER RALPH_RUNNER_REVIEW_STANDARDS RALPH_RUNNER_REVIEW_SPEC'",
      ].join('\n'),
      // Set in the operator's shell, and NOT part of the resolved lineup: the
      // `unset` line above is what has to clear it. Left standing it would
      // reach `claude --effort` behind the resolver's back.
      RALPH_MODEL_ORCHESTRATOR_EFFORT: 'high',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });

    expect(claudeArgv(run)).toContain('--model claude-sonnet-5');
    // No effort in that lineup, so no flag — an empty `--effort` is not a
    // neutral default, it is an error at the CLI.
    expect(claudeArgv(run)).not.toContain('--effort');
  });

  it('renders the prompt before it evals its own exports', () => {
    // Both passes have to resolve from the same environment. Once the exports
    // are eval'd they ARE the environment, so a render after them would no
    // longer see `RALPH_MODEL_ORCHESTRATOR_EFFORT=` — the operator clearing the
    // effort for a model that takes none — and the prompt would name an effort
    // the CLI was never handed.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_ECHO_RENDER_ENV: '1',
      RALPH_MODEL_ORCHESTRATOR_EFFORT: '',
      FAKE_SIGIL: '<ralph>DONE</ralph>',
    });

    expect(claudeArgv(run)).toContain('effort=[]');
  });

  it('records the lineup in the supervisor log while the run is still going', () => {
    const work = scratchWorktree();
    runSupervisor(work, ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' });

    const log = readdirSync(join(work.root, '.ralph', 'logs')).find((f) =>
      f.startsWith('supervisor-'),
    )!;
    const text = readFileSync(join(work.root, '.ralph', 'logs', log), 'utf8');
    expect(text).toContain('models — orchestrator claude-opus-5 on claude');
    expect(text).toContain('executor opencode-go/deepseek-v4-flash on opencode');
    // The runner is half the lineup: a run that says only the model does not
    // say what actually ran it.
    expect(text).toContain('review.spec opus on claude');
    expect(text).toContain('(orchestrator effort medium)');
  });
});

describe('a half-resolved lineup', () => {
  it('is refused by name, not as an unbound variable a hundred lines later', () => {
    // `eval` can half-succeed where the resolver cannot half-answer: output
    // truncated, a stage renamed on one side of the seam only. Named here, it
    // is one line to fix; left to `set -u`, it surfaces from inside a sed.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_LINEUP_EXPORTS: [
        "export RALPH_MODEL_ORCHESTRATOR='claude-opus-5'",
        "export RALPH_MODEL_STAGE_VARS='RALPH_MODEL_ORCHESTRATOR RALPH_MODEL_EXECUTOR'",
        "export RALPH_RUNNER_ORCHESTRATOR='claude'",
        "export RALPH_RUNNER_STAGE_VARS='RALPH_RUNNER_ORCHESTRATOR'",
      ].join('\n'),
    });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('RALPH_MODEL_EXECUTOR');
    expect(run.stderr).toMatch(/bun \S*models\.ts --list/);
  });

  it('checks the runners too, because half a stage is not a stage', () => {
    // A stage with a model and no runner is as unrunnable as one with neither,
    // and it is the likelier half to lose: the runner roster is the newer of
    // the two seams.
    const run = runSupervisor(scratchWorktree(), ['1'], {
      FAKE_LINEUP_EXPORTS: [
        "export RALPH_MODEL_ORCHESTRATOR='claude-opus-5'",
        "export RALPH_MODEL_STAGE_VARS='RALPH_MODEL_ORCHESTRATOR'",
        "export RALPH_RUNNER_STAGE_VARS='RALPH_RUNNER_ORCHESTRATOR'",
      ].join('\n'),
    });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('RALPH_RUNNER_ORCHESTRATOR');
  });
});

describe('the plugin host', () => {
  /** The events the supervisor handed the host, as whole argv lines. */
  const offered = (run: Run): string[] =>
    run.argv.filter((line) => line.includes('plugins.ts event'));
  const on = { RALPH_PLUGINS: 'orca' };

  it('makes no plugin subprocess at all when none is enabled, which is the default', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(0);
    expect(offered(run)).toEqual([]);
    expect(run.argv.some((line) => line.includes('plugins.ts pulse'))).toBe(false);
  });

  it('hands enabled plugins the same events as the durable record', () => {
    // One call site for both, so the panel an operator reads in this worktree
    // and whatever a plugin shows cannot come to describe different runs.
    const run = runSupervisor(scratchWorktree(), ['1'], { ...on, FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(0);
    const events = (lines: string[]): string[] =>
      lines.map((line) => line.replace(/^.*(record|event) /, ''));
    expect(events(offered(run))).toEqual(
      events(run.argv.filter((line) => line.includes('loop-state.ts record'))),
    );
  });

  it('says at startup which plugins are on and how they are, because silence is their failure mode', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...on,
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_PLUGIN_LINE: 'Plugins: orca degraded (on-event) — lifecycle: no Orca CLI on PATH',
    });

    expect(run.stdout).toContain('Plugins: orca degraded (on-event) — lifecycle: no Orca CLI on PATH');
  });

  it('starts a pulse that runs while the runner does, only when a plugin is enabled', () => {
    // `record` only fires around `claude -p`, and that turn holds for tens of
    // minutes. Without a pulse in between, a healthy long iteration and a
    // supervisor that died after its first event look identical to a plugin.
    const run = runSupervisor(scratchWorktree(), ['1'], { ...on, FAKE_SIGIL: '<ralph>DONE</ralph>' });

    expect(run.status).toBe(0);
    expect(run.argv.some((line) => line.includes('plugins.ts pulse --watch'))).toBe(true);
  });

  it('takes the project\'s plugins unless the run overrides them', () => {
    const work = scratchWorktree();
    const config = join(work.root, '.ralph', 'config.json');
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), plugins: ['orca'] }));
    expect(offered(runSupervisor(work, ['1'], { FAKE_SIGIL: '<ralph>DONE</ralph>' })).length).toBeGreaterThan(0);

    const off = scratchWorktree();
    const offConfig = join(off.root, '.ralph', 'config.json');
    writeFileSync(offConfig, JSON.stringify({ ...JSON.parse(readFileSync(offConfig, 'utf8')), plugins: ['orca'] }));
    expect(offered(runSupervisor(off, ['1'], { RALPH_PLUGINS: '', FAKE_SIGIL: '<ralph>DONE</ralph>' }))).toEqual([]);
  });

  it('hands children the project\'s list and never sets RALPH_PLUGINS itself, which would shut out the host\'s list (#868)', () => {
    const handed = (plugins: string[], env: NodeJS.ProcessEnv): string[] => {
      const work = scratchWorktree();
      const config = join(work.root, '.ralph', 'config.json');
      writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), plugins }));
      const run = runSupervisor(work, ['1'], { ...env, FAKE_SIGIL: '<ralph>DONE</ralph>' });
      expect(run.status).toBe(0);
      return run.argv.filter((line) => line.startsWith('plugin env '));
    };
    expect(handed(['orca'], {})).toEqual(['plugin env run=unset project=orca']);
    expect(handed([], {})).toEqual(['plugin env run=unset project=']);
    // An operator's own value still reaches them, the empty one included.
    expect(handed(['orca'], { RALPH_PLUGINS: '' })).toEqual(['plugin env run= project=orca']);
    expect(handed(['orca'], { RALPH_PLUGINS: 'board' })).toEqual(['plugin env run=board project=orca']);
  });

  it('is never something a loop depends on, so a host that cannot run never stops it', () => {
    const run = runSupervisor(scratchWorktree(), ['1'], {
      ...on,
      FAKE_SIGIL: '<ralph>DONE</ralph>',
      FAKE_PLUGIN_STATUS: '3',
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('iteration cap (1) reached');
  });
});

/**
 * The project seam, at the supervisor. Everything project-specific reaches
 * `ralph.sh` through `.ralph/config.json`: these pin that the config is
 * required, that its values — not a hardcoded Loggd scope — decide how children
 * are wrapped and what refuses startup, and that a stale HARNESS (shared by
 * every loop) is a warning where a stale PROJECT worktree is a refusal.
 */
describe('the project seam', () => {
  const writeConfig = (work: ReturnType<typeof scratchWorktree>, over: Record<string, unknown>): void => {
    writeFileSync(join(work.root, '.ralph', 'config.json'), JSON.stringify({ ...FIXTURE_CONFIG, ...over }));
  };

  it('refuses to start without a valid .ralph/config.json, before any child', () => {
    const work = scratchWorktree();
    rmSync(join(work.root, '.ralph', 'config.json'));
    const run = runSupervisor(work, ['1']);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('.ralph/config.json');
    expect(run.argv.some((line) => line.startsWith('claude '))).toBe(false);
    expect(run.argv.some((line) => line.startsWith('run '))).toBe(false);
  });

  it('refuses a misspelt key rather than reading it as "withhold nothing"', () => {
    const work = scratchWorktree();
    const { withhold: _withhold, ...rest } = FIXTURE_CONFIG.secrets;
    writeConfig(work, { secrets: { ...rest, withold: FIXTURE_CONFIG.secrets.withhold } });
    const run = runSupervisor(work, ['1']);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("unknown key 'secrets.withold'");
    expect(run.argv.some((line) => line.startsWith('claude '))).toBe(false);
  });

  it('wraps every child in the configured Doppler scope, never a hardcoded one', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1']);
    expect(run.status).toBe(0);
    const scoped = run.argv.filter((line) => line.startsWith('run '));
    expect(scoped.length).toBeGreaterThan(0);
    expect(scoped.every((line) => line.startsWith('run -p loggd-web -c dev -- '))).toBe(true);
    // Every child runs under the filter; only the per-turn scope probe (#759)
    // runs bare, because the filter's envCheck is not the scope.
    const children = scoped.filter((line) => line !== 'run -p loggd-web -c dev -- true');
    expect(children.length).toBeGreaterThan(0);
    expect(children.every((line) => line.startsWith('run -p loggd-web -c dev -- env '))).toBe(true);
    // The withheld names reach the filter as `env -u NAME`, every one of them.
    for (const name of FIXTURE_CONFIG.secrets.withhold) {
      expect(children.every((line) => line.includes(`-u ${name}`))).toBe(true);
    }
  });

  it('strips a withheld secret the secrets manager injected from what the child sees', () => {
    // Control first: without the withhold, the fake doppler's injected
    // credential DOES reach the orchestrator — so the assertion below cannot
    // pass merely because nothing was ever injected.
    const control = runSupervisor(scratchWorktree(), ['1'], { FAKE_INJECTED_VALUE: 'withheld-value-0123456789' });
    expect(control.status).toBe(0);
    expect(control.argv).toContain('claude injected=set');

    const work = scratchWorktree();
    writeConfig(work, {
      secrets: { ...FIXTURE_CONFIG.secrets, withhold: [...FIXTURE_CONFIG.secrets.withhold, 'INJECTED_API_TOKEN'] },
    });
    const run = runSupervisor(work, ['1'], { FAKE_INJECTED_VALUE: 'withheld-value-0123456789' });
    expect(run.status).toBe(0);
    expect(run.argv).toContain('claude injected=');
    expect(run.argv).not.toContain('claude injected=set');
  });

  it('hands the iteration a Buildkite token only once it is proved read-only, and never logs it', () => {
    const secret = 'bkua_readonly0123456789abcdef0123456789';
    const armed = runSupervisor(scratchWorktree(), ['1'], { FAKE_BUILDKITE_SECRET: secret });
    expect(armed.status).toBe(0);
    // Read from the configured scope, by name, and checked before export.
    expect(armed.argv).toContain('secrets get RALPH_BUILDKITE_READ_TOKEN --plain -p loggd-web -c dev');
    // The project's withheld BUILDKITE_API_TOKEN is never read.
    expect(armed.argv.some((line) => line.includes('BUILDKITE_API_TOKEN') && !line.includes('-u BUILDKITE_API_TOKEN'))).toBe(false);
    expect(armed.argv).toContain('ralph/ci/bk-log.ts --check-token');
    expect(armed.argv).toContain(`claude buildkite=${secret}`);
    // The role declares the secret and its target, so the line names both
    // (#140); it is still the check's own verdict that decides.
    expect(armed.stdout).toContain('RALPH_BUILDKITE_READ_TOKEN is available to the iteration');
    expect(armed.stdout + armed.stderr).not.toContain(secret);
    // The supervisor half of the contract `loop/preflight.ts`'s `buildkite-retry`
    // reads. Without this the reader is fenced against a list no test pins,
    // which is how the first draft of that check shipped unable ever to
    // report a configured token as present (#158).
    expect(armed.argv).toContain('claude secrets-available=RALPH_BUILDKITE_READ_TOKEN');
    expect(armed.argv).toContain('claude secrets-withheld=');

    const writable = runSupervisor(scratchWorktree(), ['1'], { FAKE_BUILDKITE_SECRET: secret, FAKE_BK_CHECK_STATUS: '3' });
    expect(writable.status).toBe(0);
    expect(writable.argv).toContain('claude buildkite=');
    expect(writable.argv).not.toContain(`claude buildkite=${secret}`);
    expect(writable.stdout).toContain('RALPH_BUILDKITE_READ_TOKEN withheld: the Buildkite token is not read-only');
    // Stored but refused by its check: withheld, and NOT available. The two
    // lists are the whole difference between "store a token" and "the token
    // you stored was refused", which is what the preflight reports.
    expect(writable.argv).toContain('claude secrets-withheld=RALPH_BUILDKITE_READ_TOKEN');
    expect(writable.argv).toContain('claude secrets-available=');
    // Stripped after `doppler run` re-injects it, not merely left unexported.
    expect(writable.argv.some((line) => line.startsWith('run ') && line.includes('-u RALPH_BUILDKITE_READ_TOKEN'))).toBe(true);

    // No token in the scope: a warning, and the loop still runs.
    const none = runSupervisor(scratchWorktree(), ['1']);
    expect(none.status).toBe(0);
    expect(none.stdout).toContain('no RALPH_BUILDKITE_READ_TOKEN (RALPH_BUILDKITE_READ_TOKEN is not in the secrets scope)');
    expect(none.stdout + none.stderr).not.toContain('Could not find requested secret');
    expect(none.argv.some((line) => line.includes('ci/bk-log.ts'))).toBe(false);
    // Nothing in the scope: neither list names it, so the preflight's remedy
    // is the one that tells the operator to store a token.
    expect(none.argv).toContain('claude secrets-available=');
    expect(none.argv).toContain('claude secrets-withheld=');
    expect(none.argv.filter((line) => line.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('refuses a configured refuse file, by its configured name', () => {
    const work = scratchWorktree();
    writeConfig(work, { refuseFiles: ['.env.override'] });
    writeFileSync(join(work.root, '.env.override'), 'DATABASE_URL=invented\n');
    const run = runSupervisor(work, ['1']);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('.env.override exists and would override the injected environment');
    expect(run.argv.some((line) => line.startsWith('claude '))).toBe(false);
  });

  it('still refuses .env.local for loggd', () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, '.env.local'), 'DATABASE_URL=invented\n');
    const run = runSupervisor(work, ['1']);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('.env.local exists');
  });

  it('runs a project with no secrets manager without ever calling doppler', () => {
    const work = scratchWorktree();
    writeConfig(work, { secrets: { runner: 'none', withhold: [] }, envCheck: [] });
    // The fake doppler stays on PATH and records every call, so "never
    // called" is observed rather than inferred from an absent binary.
    const run = runSupervisor(work, ['1']);
    expect(run.status).toBe(0);
    expect(run.argv.some((line) => line.startsWith('run '))).toBe(false);
    expect(run.argv.filter((line) => line.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('never probes the secrets scope before a turn when the project has no secrets manager', () => {
    const work = scratchWorktree();
    writeConfig(work, { secrets: { runner: 'none', withhold: [] }, envCheck: [] });
    const run = runSupervisor(work, ['1'], {
      FAKE_SECRETS_ENV_FAIL_TIMES: '5',
      FAKE_SECRETS_ENV_FAILS_AFTER: '0',
      RALPH_PREFLIGHT_RETRY_SECONDS: '1',
    });

    expect(run.status).toBe(0);
    expect(run.argv.some((l) => l.startsWith('run '))).toBe(false);
    expect(run.stdout).not.toContain('the secrets scope could not be read');
    expect(run.argv.filter((l) => l.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('runs the configured envCheck, so a project check that fails stops the child', () => {
    const work = scratchWorktree();
    writeFileSync(join(work.root, 'scripts', 'always-fails.sh'), 'echo "project says no" >&2; exit 1\n');
    writeConfig(work, { envCheck: ['bash', 'scripts/always-fails.sh'] });
    const run = runSupervisor(work, ['1']);
    expect(run.status).not.toBe(0);
    expect(run.stderr + run.stdout).toContain('project says no');
    expect(run.argv.some((line) => line.startsWith('claude '))).toBe(false);
  });

  const startsOn = (env: Record<string, string>) => {
    const run = runSupervisor(scratchWorktree(), ['1'], { FAKE_SIGIL: '<ralph>COMPLETE</ralph>', ...env });
    expect(run.status).toBe(0);
    expect(run.argv.filter((line) => line.startsWith('claude run-id='))).toHaveLength(1);
    return run;
  };

  const COMMIT = 'c'.repeat(40);

  it('updates the harness first thing, and says which version the run is on', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1'], { FAKE_HARNESS_LINE: `updated\\tv412-abc1234\\t${COMMIT}\\tfrom v398-1234567` });
    expect(run.status).toBe(0);
    // Once: the second pass knows its own pid.
    expect(run.argv.filter((line) => /harness-update\.ts --home \S+$/.test(line))).toHaveLength(1);
    const said = /^(?:ralph\.sh|Ralph): harness v412-abc1234 at \S+, updated: from v398-1234567$/m;
    expect(run.stderr).toMatch(said);
    // The run's own log says it too, beside what the run then did.
    expect(readFileSync(join(work.root, '.ralph', 'logs', run.supervisorLogs[0]!), 'utf8')).toMatch(said);
  });

  it('runs the ralph.sh that the update brought in, with the arguments it was given', () => {
    const work = scratchWorktree();
    const next = join(work.root, 'next-ralph.sh');
    writeFileSync(next, 'echo "the new script: $* pid-kept=$([ "$RALPH_HARNESS_PID" = "$$" ] && echo yes) $RALPH_HARNESS_VERSION"\n');
    const run = runSupervisor(work, ['3'], { FAKE_HARNESS_SCRIPT: next });
    expect(run.status).toBe(0);
    expect(run.stdout).toBe('the new script: 3 pid-kept=yes v7-abc1234\n');
  });

  it('goes on with the script it has when the update brought one that does not parse', () => {
    const work = scratchWorktree();
    const broken = join(work.root, 'broken-ralph.sh');
    writeFileSync(broken, 'if then fi (\n');
    const run = runSupervisor(work, ['1'], { FAKE_HARNESS_SCRIPT: broken });
    expect(run.status).toBe(0);
    expect(run.argv.filter((line) => line.startsWith('claude run-id='))).toHaveLength(1);
  });

  it('names its version even when the start is then refused', () => {
    const work = scratchWorktree();
    rmSync(join(work.root, '.ralph', 'config.json'));
    const run = runSupervisor(work, ['1']);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('ralph.sh: harness v7-abc1234 at ');
  });

  it("updates and names itself anew when it inherits another supervisor's version", () => {
    const run = startsOn({ RALPH_HARNESS_PID: '1', RALPH_HARNESS_VERSION: 'v1-0000000', RALPH_HARNESS_UPDATE: 'held', FAKE_HARNESS_LINE: 'none\\t-\\t-\\t-' });
    expect(run.argv.some((line) => line.includes('harness-update.ts'))).toBe(true);
    expect(run.stderr).not.toContain('harness');
  });

  it.each([
    ['cannot take the changes', { FAKE_HARNESS_LINE: `held\\tv398-1234567\\t${COMMIT}\\tits branch does not track origin/main` }, /harness v398-1234567 at \S+ is missing merged changes and was not updated: its branch does not track origin\/main$/],
    ['cannot ask', { FAKE_HARNESS_LINE: `unknown\\tv398-1234567\\t${COMMIT}\\torigin/main could not be fetched, tried twice` }, /harness v398-1234567 at \S+ could not be checked for merged changes: origin\/main could not be fetched, tried twice$/],
    ['fails', { FAKE_HARNESS_EXIT: '1' }, /of an unknown version at \S+ could not be checked for merged changes: the update did not answer$/],
    ['prints nothing readable', { FAKE_HARNESS_LINE: 'Segmentation fault' }, /the update did not answer$/],
    ['hangs', { FAKE_HARNESS_HANG: '600', RALPH_HARNESS_UPDATE_TIMEOUT: '1' }, /the update did not answer$/],
  ])('starts, and warns in one line, when the update %s', (_, env, why) => {
    const said = startsOn(env as Record<string, string>).stderr.split('\n').filter((line) => line.includes('harness'));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^ralph\.sh: warning: harness /);
    expect(said[0]).toMatch(why);
  });

  it.each(['0', 'soon'])('keeps its bound on the update when RALPH_HARNESS_UPDATE_TIMEOUT is %s', (seconds) => {
    expect(startsOn({ RALPH_HARNESS_UPDATE_TIMEOUT: seconds }).stderr).toMatch(/harness v7-abc1234 at \S+, the newest$/m);
  });

  it('runs in the project and hands every child RALPH_HOME and RALPH_PROJECT', () => {
    const work = scratchWorktree();
    const run = runSupervisor(work, ['1']);
    expect(run.status).toBe(0);
    // State lands in the PROJECT's .ralph/logs, never in the harness checkout.
    expect(run.supervisorLogs).toHaveLength(1);
    expect(existsSync(join(work.home, '.ralph'))).toBe(false);
    expect(existsSync(join(work.home, 'logs'))).toBe(false);
  });
});
