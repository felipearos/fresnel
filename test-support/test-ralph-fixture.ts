/**
 * The scratch worktree the `ralph-*.test.ts` suites drive `ralph.sh` against.
 *
 * Those suites were one `ralph.test.ts` until it took 300 s of a 304 s CI run:
 * vitest runs files in parallel but a file's tests in series. Split by what
 * they cover, they share this fixture. Each importing file gets its own copy
 * of it (vitest's default per-file isolation), so its own `afterAll` removes
 * the worktrees that file made. What they cover, together:
 *
 * `ralph.sh` spends almost all of its wall-clock time inside one `claude -p`
 * call, and nothing about that call is testable. Everything around it is, and
 * it is the part that decides whether a loop left running overnight is still
 * running in the morning:
 *
 *   - *The gate is opt-in.* Adding a waiting mode to the supervisor that runs
 *     the backlog every night is only safe if the ungated path is untouched.
 *     "Untouched" is asserted, not assumed: the ungated supervisor must not
 *     call the gate at all, and must still stop on `ALL_BLOCKED`.
 *   - *Gated, `ALL_BLOCKED` is not the end.* A loop meant to be started once
 *     and left running has to treat "nothing right now" as a wait. The
 *     ungated supervisor treats the same sigil as a stop, and both are right.
 *   - *A missing sigil stays fatal in both modes.* It means the iteration died
 *     for an unknown reason; waiting would restart the same failure until the
 *     cap ran out.
 *   - *Each worktree is one named loop.* Two supervisors work one tracker, so
 *     everything an iteration leaves behind — the claim label, the branch, the
 *     PR stamp — has to say which one wrote it. The name comes from the
 *     worktree rather than from an exported variable an operator has to
 *     remember, and an unrecognised one is refused: a loop claiming under a
 *     label no other loop reads has no fence at all.
 *   - *Two supervisors get two run ids.* The id is what `usage/usage.py` totals by,
 *     so a collision reports one run whose tokens are secretly the sum of two,
 *     which is precisely what starting a second loop would produce, since the
 *     old id was a whole-second timestamp and nothing else.
 *
 * Driven against a scratch worktree with fake `doppler`, `claude`, `uuidgen`
 * and `bun` on PATH: the seams this script depends on are subprocesses, and a
 * fake binary tests the seam where a mock would test the mock. Nothing here
 * spawns a model, reads Doppler, or touches GitHub.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { STAGED_DASHBOARD_MODULES } from '../backtest/staged-dashboard-modules';
import { HELD_CONTROL_EXIT, HELD_CONTROL_LINE } from '../claims/host-lease';

export const HARNESS = join(__dirname, '..');

/**
 * An outcome file as a gate on the runner writes it (`loop/gate-runner.ts`,
 * #316): what the supervisor acts on since #325, the gate's printed line
 * being only for the operator. Each field is written only when given, so an
 * absent one is "not applicable", as the runner leaves it out. `version` and
 * `end: false` write a file the supervisor must refuse.
 */
export interface FakeGateOutcome {
  outcome: string;
  /** The `gate=` name; the supervisor never reads it. */
  gate?: string;
  case?: string;
  /** `fields=yes`, the runner's mark that a work outcome is described by fields. */
  described?: boolean;
  ticket?: number;
  claimed?: boolean;
  watchPr?: number;
  held?: boolean;
  reason?: string;
  wait?: number;
  poll?: number;
  /** Each `intake.<name>=<value>`, which reaches the session as RALPH_INTAKE_<NAME>. */
  intake?: Record<string, string>;
  version?: string;
  end?: boolean;
}

export const outcomeFileOf = (o: FakeGateOutcome): string => {
  const lines = [`version=${o.version ?? '1'}`, `gate=${o.gate ?? 'fake-gate'}`, `outcome=${o.outcome}`];
  if (o.case !== undefined) lines.push(`case=${o.case}`);
  if (o.described !== undefined) lines.push(`fields=${o.described ? 'yes' : 'no'}`);
  if (o.ticket !== undefined) lines.push(`ticket=${o.ticket}`);
  if (o.claimed) lines.push('claimed=yes');
  if (o.watchPr !== undefined) lines.push(`watch_pr=${o.watchPr}`);
  if (o.held) lines.push('held=yes');
  if (o.reason !== undefined) lines.push(`reason=${o.reason}`);
  if (o.wait !== undefined) lines.push(`wait=${o.wait}`);
  if (o.poll !== undefined) lines.push(`poll=${o.poll}`);
  for (const [key, value] of Object.entries(o.intake ?? {})) lines.push(`intake.${key}=${value}`);
  if (o.end !== false) lines.push('end');
  return `${lines.join('\n')}\n`;
};

/** Separates a fake gate answer's line from the outcome file it writes. */
const OUTCOME_MARK = '@@outcome@@';

/**
 * One fake gate answer (FAKE_GATE_OUTPUT, FAKE_GATE_SEQUENCE's entries,
 * FAKE_GATE_FIRST_OUTPUT, FAKE_GATE_NTH_OUTPUT): the line the gate prints, and
 * the outcome file it writes with it. With no outcome it writes no file, which
 * a supervisor since #325 reads as no verdict. The line may say anything: a
 * test that leaves it empty or misleading shows the supervisor never read it.
 */
export const gateAnswer = (line: string, outcome?: FakeGateOutcome): string =>
  outcome === undefined
    ? line
    : `${line}${OUTCOME_MARK}${outcomeFileOf(outcome).replace(/\\/g, '\\\\').replace(/\n/g, '\\n')}`;

/** Work on <caseText>, line and file as a role's gate gives them, `fields=yes`. */
export const workAnswer = (
  caseText: string,
  fields: Omit<FakeGateOutcome, 'outcome' | 'case'> = {},
  gate = 'frontier-gate',
): string =>
  gateAnswer(`${gate}: work available — ${caseText}`, { outcome: 'work', gate, case: caseText, described: true, ...fields });

/** The fake gate's answer when a test gives none: frontier ticket #1, unclaimed. */
export const DEFAULT_GATE_ANSWER = workAnswer('frontier ticket #1', { ticket: 1 });

/**
 * The real `bun`, resolved before any fake shadows it.
 *
 * `process.execPath` is whatever is running vitest, which is not necessarily
 * bun — and a stub that exec'd it produced an empty transcript and an empty
 * error capture, which every assertion below then passed against vacuously.
 * That is the failure mode worth naming: a redaction test that asserts a
 * secret is ABSENT passes perfectly when nothing was written at all.
 */
export const REAL_BUN = spawnSync('command', ['-v', 'bun'], { shell: true, encoding: 'utf8' }).stdout.trim();

const scratchRoots: string[] = [];
afterAll(() => scratchRoots.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

export const writeExecutable = (path: string, lines: string[]): void => {
  writeFileSync(path, [...lines, ''].join('\n'));
  chmodSync(path, 0o755);
};

/**
 * The fixture project's own environment check — what loggd commits as
 * `scripts/check-loop-env.ts` and names in `envCheck`. The harness no longer
 * knows what a safe database target is; it only has to RUN the project's check,
 * under the injected environment, before every child, and refuse when it
 * fails. This stand-in keeps the development credential fence tests meaningful:
 * it passes on the development project and fails, without printing the value,
 * on anything else.
 */
const FIXTURE_ENV_CHECK = [
  "const DEV = 'ovboxcgaezdrluuepdmg';",
  "const hostOk = (value: string): boolean => {",
  "  try { const url = new URL(value); return url.hostname === `db.${DEV}.supabase.co` || (url.hostname.endsWith('.pooler.supabase.com') && decodeURIComponent(url.username).endsWith(`.${DEV}`)); } catch { return false; }",
  "};",
  "try {",
  "  for (const name of ['DATABASE_URL', 'SUPABASE_DB_URL', 'DATABASE_DIRECT_URL']) {",
  "    const value = process.env[name];",
  "    if (!value && name === 'DATABASE_DIRECT_URL') continue;",
  "    if (!value) throw new Error(`${name} is required for the development loop`);",
  "    if (!hostOk(value)) throw new Error(`${name} must target Supabase project ${DEV}`);",
  "  }",
  "  if (process.env.NEXT_PUBLIC_SUPABASE_URL !== `https://${DEV}.supabase.co`) throw new Error(`NEXT_PUBLIC_SUPABASE_URL must target Supabase project ${DEV}`);",
  "} catch (error) { console.error(error instanceof Error ? error.message : 'verification failed'); process.exitCode = 1; }",
  "",
].join("\n");

/** Loggd's `.ralph/config.json`, which the scratch project commits. */
export const FIXTURE_CONFIG = {
  repo: 'felipearos/loggd',
  owner: 'felipearosr',
  baseBranch: 'main',
  displayName: 'Loggd',
  secrets: {
    runner: 'doppler',
    project: 'loggd-web',
    config: 'dev',
    withhold: [
      'PRODUCTION_MIGRATIONS_DATABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
      'SELF_HOSTED_RUNNER_GH_PAT',
      'BUILDKITE_AGENT_TOKEN',
      'BUILDKITE_API_TOKEN',
      'BUILDKITE_OPERATOR_TOKEN',
      'RENOVATE_TOKEN',
    ],
  },
  refuseFiles: ['.env.local'],
  envCheck: ['bun', '--no-env-file', 'scripts/check-loop-env.ts'],
  requiredChecks: ['buildkite/loggd', 'Vercel'],
  gates: { test: 'bun run test', typecheck: 'bun run typecheck', build: 'bun run build' },
  promptFragment: '.ralph/prompt.md',
  coderFragment: '.ralph/coder.md',
  plan: '.ralph/plan.md',
  journal: { dir: 'journal/loggd' },
  loops: ['ralph', 'rafa', 'remo', 'rulo'],
};

/** Where `ralph.sh` looks for a project's sleep marker, as a bash statement setting `$marker`. */
const SLEEP_MARKER =
  'common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null); marker="${common:+$common/ralph-sleep.json}"; marker="${marker:-$PWD/.ralph-sleep.json}"';

/**
 * A project worktree (`root`) with loggd's `.ralph/config.json`, and a
 * separate harness checkout (`home`) holding the real `ralph.sh` and
 * stand-ins for everything it shells out to. `ralph.sh` resolves RALPH_HOME
 * from its own location and the project from its cwd, so the two are wholly
 * separate directories — as `~/ralph` and a project worktree are.
 */
export function scratchWorktree(): { root: string; home: string; bin: string; argv: () => string[] } {
  const scratch = mkdtempSync(join(tmpdir(), 'loggd-ralph-'));
  scratchRoots.push(scratch);
  const root = join(scratch, 'project');
  const home = join(scratch, 'home');
  mkdirSync(join(root, '.ralph', 'logs'), { recursive: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(home, 'frontier'), { recursive: true });
  // The harness's folders (#organize-root): the copies below land in them.
  for (const dir of ['backtest', 'ci', 'claims', 'evals', 'loop', 'models', 'projects', 'prompts', 'records', 'review', 'roles', 'runners', 'test-support', 'tools', 'usage']) mkdirSync(join(home, dir), { recursive: true });
  mkdirSync(join(home, 'triage'), { recursive: true });
  mkdirSync(join(home, 'dashboard', 'ui'), { recursive: true });
  // The frontier reads every tracker through `tracker/` (#330), whole, so an
  // adapter added there cannot leave the scratch harness unable to load it.
  cpSync(join(HARNESS, 'tracker'), join(home, 'tracker'), { recursive: true });
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(join(root, '.ralph', 'config.json'), JSON.stringify(FIXTURE_CONFIG, null, 2));
  writeFileSync(join(root, 'scripts', 'check-loop-env.ts'), FIXTURE_ENV_CHECK);

  // The real redaction module and everything it imports, copied in so that
  // the pattern file it reads from its own location is the SCRATCH harness's.
  // Exec'ing the repo's copy instead meant a test that corrupted the scratch
  // `runners/runner-signals.json` was silently read against the real, valid one: the
  // drain path never ran and the assertion passed for the wrong reason.
  for (const file of [
    'runners/runner-failure.ts',
    'tools/development-env.sh',
    // Sourced by ralph.sh for its signal traps.
    'loop/reload.sh',
    'loop/signal-stop.sh',
    'loop/project.sh',
    'loop/paths.ts',
    'loop/project-config.ts',
    // It judges the gates, the worktree setup and the verifier, sentinel and
    // reviewer blocks by these leaves.
    'loop/gate-rules.ts',
    'loop/verifier-rules.ts',
    'loop/sentinel-rules.ts',
    'loop/reviewer-rules.ts',
    // It matches `ciDoctor.quarantine.file` against `neverTouch` with the diff
    // guard's own glob matcher, a leaf that imports nothing.
    'executor-guard/diff-guard.ts',
    'loop/project-id.ts',
    // Whether the checkout is one of a project's several repositories (#916), a
    // leaf the project id and the config are both read through.
    'projects/project-file.ts',
    'projects/repo-config.ts',
    'roles/roles.ts',
    // The supervisor evals this one at startup for the role's sigils, phases,
    // secrets, invariant and host lease (#140), so a scratch harness without
    // it refuses to start at all.
    'roles/role-behaviour.ts',
    'models/roster.ts',
    'claims/claim-lease.ts',
    // The loop's name, roster and labels, which most of these import at load (#1258).
    'claims/loop-name.ts',
    // Whether the lease's recorded pid is still its supervisor, imported at load (#771).
    'loop/process-start.ts',
    'prompts/ship-prompt.ts',
    'prompts/phase-prompt.ts',
    'loop/phase.ts',
    'runners/runner-signals.json',
    'runners/stream-render.py',
    'runners/codex-orchestrator.py',
    'runners/timeline.py',
    'models/jav.ts',
    'claims/block-reason.ts',
    // `frontier/next-tasks.ts` reads the triager's marker off an issue's
    // comments (#143), so a scratch harness without it cannot build the
    // frontier at all.
    'triage/triage-marker.ts',
    // And the Slack intake's labels, for a triager's bucket on a keyed
    // tracker (#396).
    'triage/intake.ts',
    // And it sizes a ticket by the section under one heading (#150's rescue
    // work moved that anchor to a leaf so three layers could share it).
    'prompts/sections.ts',
    // And it skips ticket keys a PR body quotes as code (#17).
    'prompts/markdown-code.ts',
    'runners/executor-budget.ts',
    'frontier/next-tasks.ts',
    'frontier/github-rate-limit.ts',
    // `frontier/next-tasks.ts` and the supervisor record into the speed
    // ledger (#578), so the copies cannot load without it.
    'loop/speed.ts',
    // It reads a live loop branch as a claim on its ticket (#480).
    'frontier/branch-claims.ts',
    // The rule it reads a ticket's parent and blockers by (#611).
    'frontier/relations.ts',
    // The census both readers produce and its frontier is read from (#612).
    'frontier/census.ts',
    // Where the plan lives and whose tickets its fences name (#613).
    'frontier/plan.ts',
    // Which of a project's repositories builds a ticket (#918).
    'frontier/repo-route.ts',
    // The cap on a project's open pull requests (#921), and whose they are.
    'frontier/pr-cap.ts',
    'frontier/pull-requests.ts',
    // The tracker, copied whole above, runs `gh` and `git` on it (#1250).
    'loop/bounded-run.ts',
    'loop/backoff.ts',
    // The backoff joins the shared blocker store on a settle (#430).
    'claims/blocker-store.ts',
    // The frontier reads the park store to withhold a live park (#776).
    'claims/park-store.ts',
    'usage/usage-limit.ts',
    // Which Claude account a loop runs on, run for real.
    'runners/claude-account.ts',
    'loop/control-inbox.ts',
    // Every wait between iterations asks it whether the project sleeps.
    'loop/project-sleep.ts',
    'ci/pr-wait.ts',
    // The reading of a pull request's checks behind it, imported at load (#604).
    'ci/check-reading.ts',
    // Its queued-build judgement, imported at load (#3451's learning); the
    // Buildkite probe beside it loads only when pr-wait runs as the CLI.
    'ci/ci-queue.ts',
    // Its cancelled-build wording, imported at load the same way.
    'ci/ci-cancelled.ts',
    'ci/merge-wait.ts',
    'claims/host-lease.ts',
    // The control slice the lease's hold waits in, the gate runner's (#326), imported at load.
    'loop/gate-runner.ts',
    // Asked by every gate, and for a session's environment in a project of several repositories (#919).
    'loop/push-fence.ts',
    // The loop's turn among its project's repositories (#920).
    'claims/loop-turn.ts',
    // Its record of gates that cannot read their source (#634).
    'loop/gate-blind.ts',
    'loop/locked-file.ts',
    // The lease's CI fence (#90), imported at load.
    'claims/buildkite-fence.ts',
    // The exit code its token check shares with the others (#653), imported at load.
    'secrets/check-exit.ts',
    // The heartbeat renews the lease store the loop's ROLE owns (#138), so the
    // scratch harness carries that module and the ci-doctor store it reaches.
    'roles/role-leases.ts',
    'ci-doctor/store.ts',
    // And the verifier's watch store, whose check-in leases it renews (#565).
    'verifier/watches.ts',
    // And the sentinel's issue store, whose issue leases it renews (#681).
    'sentinel/store.ts',
    // And the reviewer's pull request store, whose head leases it renews (loggd#3618).
    'reviewer/store.ts',
    // Every named secret is read through the secret-source seam (#759), run
    // for real so the fake doppler on PATH answers it.
    'secrets/read.ts',
    'secrets/source.ts',
    // The dotenv runner's source and its command wrapper (#49), real: the
    // wrapper is what `ralph.sh` runs every child under for a dotenv project,
    // and it parses the file through `dotenv.ts` beside it.
    'secrets/dotenv.ts',
    'secrets/dotenv-run.sh',
    // The 1password runner's source and its command wrapper (#166), real for
    // the same reason: the wrapper is what `ralph.sh` runs every child under
    // for a 1password project, and it reads the item through `onepassword.ts`
    // beside it, which asks the fake `op` below.
    'secrets/onepassword.ts',
    'secrets/onepassword-run.sh',
    // The record a holding role's gate holds on (#771), run for real: what it
    // writes and clears is what the hold tests read back.
    'claims/gate-verdict-store.ts',
    // A sleep's wake time (#133): `loop/project-sleep.ts`, which every poll
    // reads, takes the host's Time zone setting and the wake-time grammar
    // from the dashboard's pure modules, so the scratch harness needs them.
    ...STAGED_DASHBOARD_MODULES,
  ]) {
    cpSync(join(HARNESS, file), join(home, file));
  }

  cpSync(join(HARNESS, 'ralph.sh'), join(home, 'ralph.sh'));
  chmodSync(join(home, 'ralph.sh'), 0o755);
  writeFileSync(join(home, 'prompts', 'prompt.md'), 'a stub prompt\n');
  for (const role of ['triager', 'ci-doctor', 'pr-medic', 'clerk', 'sentinel']) {
    writeFileSync(join(home, 'prompts', `${role}.md`), `a stub ${role} prompt\n`);
  }
  // The orchestrator rails, both files, real rather than stubbed: whether
  // `ralph.sh` hands each to the session is what the rails tests below read,
  // and without the harness one every claude start refuses ("the orchestrator
  // rails … cannot be read").
  cpSync(join(HARNESS, 'runners/claude-orchestrator-settings.json'), join(home, 'runners/claude-orchestrator-settings.json'));
  mkdirSync(join(home, 'pr-medic'), { recursive: true });
  cpSync(join(HARNESS, 'pr-medic', 'orchestrator-settings.json'), join(home, 'pr-medic', 'orchestrator-settings.json'));
  mkdirSync(join(home, 'clerk'), { recursive: true });
  cpSync(join(HARNESS, 'clerk', 'orchestrator-settings.json'), join(home, 'clerk', 'orchestrator-settings.json'));
  // The sentinel's own rails, for its gate's re-read tests (#759); `sentinel/`
  // is already there for its issue store.
  cpSync(join(HARNESS, 'sentinel', 'orchestrator-settings.json'), join(home, 'sentinel', 'orchestrator-settings.json'));
  // The ci-doctor's own rails (#277): without them every doctor start refuses.
  mkdirSync(join(home, 'ci-doctor'), { recursive: true });
  cpSync(join(HARNESS, 'ci-doctor', 'orchestrator-settings.json'), join(home, 'ci-doctor', 'orchestrator-settings.json'));
  writeFileSync(join(root, '.env.test'), 'DATABASE_URL=postgresql://postgres@127.0.0.1:54322/postgres\n');
  const argvFile = join(root, 'argv.log');
  writeFileSync(argvFile, '');
  writeExecutable(join(home, 'usage/usage.py'), [
    '#!/bin/sh',
    `printf 'usage %s\n' "$*" >> ${JSON.stringify(argvFile)}`,
    'exit 0',
  ]);
  const record = `printf '%s\\n' "$*" >> ${JSON.stringify(argvFile)}`;

  // `doppler run -- <cmd>` is a pass-through here: the withheld-secret filter
  // it wraps is asserted by nothing in this file, and re-implementing it in a
  // fake would only test the fake.
  // FAKE_DOPPLER_LOCKED_READS=<n> fails the first n `secrets get` reads the way
  // a login keyring still locked at boot does (2026-10-29), counted in a file.
  // FAKE_DOPPLER_LOCKED_NAME narrows that to one secret's reads, so a role
  // with two secrets locks the one under test. FAKE_DOPPLER_LOCKED_UNTIL_TURN
  // fails every read until the fake claude's first turn unlocks the keyring:
  // the only shape that tells "read before this iteration" from "after".
  const dopplerLockedFile = join(root, 'doppler.locked');
  const dopplerUnlockedFile = join(root, 'doppler.unlocked');
  writeExecutable(join(bin, 'doppler'), [
    '#!/bin/sh',
    `${record}`,
    `if [ "$1 $2" = "secrets get" ] && [ -n "\${FAKE_DOPPLER_LOCKED_UNTIL_TURN:-}" ] && [ ! -f ${JSON.stringify(dopplerUnlockedFile)} ]; then`,
    '  echo "Doppler Error: failed to unlock correct collection \'/org/freedesktop/secrets/collection/login\'" >&2; exit 1',
    'fi',
    'if [ "$1 $2" = "secrets get" ] && [ -n "${FAKE_DOPPLER_LOCKED_READS:-}" ]'
      + ' && { [ -z "${FAKE_DOPPLER_LOCKED_NAME:-}" ] || [ "$3" = "$FAKE_DOPPLER_LOCKED_NAME" ]; }; then',
    `  locked=$(( $(cat ${JSON.stringify(dopplerLockedFile)} 2>/dev/null || echo 0) + 1 ))`,
    `  printf '%s' "$locked" > ${JSON.stringify(dopplerLockedFile)}`,
    '  [ "$locked" -le "$FAKE_DOPPLER_LOCKED_READS" ] && { echo "Doppler Error: failed to unlock correct collection \'/org/freedesktop/secrets/collection/login\'" >&2; exit 1; }',
    'fi',
    // FAKE_BUILDKITE_SECRET is the scope's RALPH_BUILDKITE_READ_TOKEN, read
    // once by the supervisor for CI log access; unset, the scope has none and
    // `secrets get` fails the way Doppler's not-found does.
    'if [ "$1 $2 $3" = "secrets get RALPH_BUILDKITE_READ_TOKEN" ]; then [ -n "${FAKE_BUILDKITE_SECRET:-}" ] || { echo "Doppler Error: Could not find requested secret: RALPH_BUILDKITE_READ_TOKEN" >&2; exit 1; }; printf "%s" "$FAKE_BUILDKITE_SECRET"; exit 0; fi',
    // FAKE_GATE_CREDENTIAL is a gate-scoped credential: read by name like the
    // one above, and injected into every child like the one above, which is
    // what makes "absent from the iteration" a claim about the STRIP rather
    // than about nobody having put it there. NOT spelt `FAKE_GATE_TOKEN_SECRET`:
    // `<NAME>_SECRET` renames the scope entry the supervisor reads, so that
    // spelling would be taken as the entry's NAME and the read would go looking
    // for a secret called after this value.
    'if [ "$1 $2 $3" = "secrets get FAKE_GATE_TOKEN" ]; then [ -n "${FAKE_GATE_CREDENTIAL:-}" ] || { echo "Doppler Error: Could not find requested secret: FAKE_GATE_TOKEN" >&2; exit 1; }; printf "%s" "$FAKE_GATE_CREDENTIAL"; exit 0; fi',
    // FAKE_CLERK_SLACK / FAKE_CLERK_JIRA are the clerk's two tokens, stored in
    // the scope only: the clerk's children are never wrapped in `doppler run`,
    // so a read by name is the one way they reach its gate (#358).
    'if [ "$1 $2 $3" = "secrets get RALPH_CLERK_SLACK_TOKEN" ] && [ -n "${FAKE_CLERK_SLACK:-}" ]; then printf "%s" "$FAKE_CLERK_SLACK"; exit 0; fi',
    'if [ "$1 $2 $3" = "secrets get RALPH_CLERK_JIRA_TOKEN" ] && [ -n "${FAKE_CLERK_JIRA:-}" ]; then printf "%s" "$FAKE_CLERK_JIRA"; exit 0; fi',
    // FAKE_SENTINEL_SENTRY is the sentinel's reporter token, read by name the
    // same way and handed to its gate alone (#759).
    'if [ "$1 $2 $3" = "secrets get RALPH_SENTINEL_SENTRY_TOKEN" ] && [ -n "${FAKE_SENTINEL_SENTRY:-}" ]; then printf "%s" "$FAKE_SENTINEL_SENTRY"; exit 0; fi',
    // FAKE_RETRY_SECRET is the ci-doctor's gate-only Buildkite retry token (#759).
    'if [ "$1 $2 $3" = "secrets get RALPH_BUILDKITE_RETRY_TOKEN" ] && [ -n "${FAKE_RETRY_SECRET:-}" ]; then printf "%s" "$FAKE_RETRY_SECRET"; exit 0; fi',
    'if [ "$1 $2" = "secrets get" ]; then exit 1; fi',
    'if [ "$1" = "secrets" ]; then exit 0; fi',
    // FAKE_INJECTED_VALUE stands in for an injected credential. Its own name
    // is deliberately NOT secret-shaped: as `…_SECRET` it matched the env-name
    // rules itself, so the redactor could credit either variable and the label
    // depended on `Object.entries` order — green here and red in CI. `doppler run`
    // scopes the command it wraps and NOT its pipeline siblings, so this is
    // what lets a test tell a redactor that was given the secrets from one
    // that was quietly running on the supervisor's own environment and
    // striking nothing but shapes.
    'if [ "$1" = "run" ]; then shift; [ "$1 $2 $3 $4" = "-p loggd-web -c dev" ] || exit 90; shift 4; [ "$1" = "--" ] && shift;',
    // FAKE_SECRETS_ENV_FAILS fails only the bare `… true` probe the supervisor
    // runs after the preflight, so its earlier `secrets get` reads still work.
    '  if [ -n "${FAKE_SECRETS_ENV_FAILS:-}" ]; then for a; do last="$a"; done; [ "$last" = true ] && exit 1; fi',
    // FAKE_SECRETS_ENV_FAIL_TIMES=<n> fails that same probe n times, after
    // FAKE_SECRETS_ENV_FAILS_AFTER=<k> passing ones (default 1, the startup
    // probe), then passes again: a scope that becomes unreadable between
    // startup and a turn, and reads again later (#759). Counted in a file.
    // FAKE_SECRETS_ENV_ERROR replaces its error text, e.g. an auth failure.
    '  if [ -n "${FAKE_SECRETS_ENV_FAIL_TIMES:-}" ]; then for a; do last="$a"; done; if [ "$last" = true ]; then',
    `    probes=$(( $(cat ${JSON.stringify(join(root, 'doppler.probes'))} 2>/dev/null || echo 0) + 1 ))`,
    `    printf '%s' "$probes" > ${JSON.stringify(join(root, 'doppler.probes'))}`,
    '    if [ "$probes" -gt "${FAKE_SECRETS_ENV_FAILS_AFTER:-1}" ] && [ "$probes" -le $(( ${FAKE_SECRETS_ENV_FAILS_AFTER:-1} + FAKE_SECRETS_ENV_FAIL_TIMES )) ]; then',
    '      [ -n "${FAKE_SECRETS_ENV_ERROR:-}" ] && { echo "$FAKE_SECRETS_ENV_ERROR" >&2; exit 1; }',
    '      echo "Doppler Error: failed to unlock correct collection \'/org/freedesktop/secrets/collection/login\'" >&2; echo "second line of detail" >&2; exit 1',
    '    fi; fi; fi',
    '  if [ -n "${FAKE_INJECTED_VALUE:-}" ]; then INJECTED_API_TOKEN="$FAKE_INJECTED_VALUE"; export INJECTED_API_TOKEN; fi',
    // Like the real `doppler run`, it injects every secret in the scope,
    // the CI-log token included, whatever the supervisor decided about it.
    '  if [ -n "${FAKE_BUILDKITE_SECRET:-}" ]; then RALPH_BUILDKITE_READ_TOKEN="$FAKE_BUILDKITE_SECRET"; export RALPH_BUILDKITE_READ_TOKEN; fi',
    '  if [ -n "${FAKE_GATE_CREDENTIAL:-}" ]; then FAKE_GATE_TOKEN="$FAKE_GATE_CREDENTIAL"; export FAKE_GATE_TOKEN; fi',
    '  export DATABASE_URL="${DATABASE_URL-postgresql://postgres:test@db.ovboxcgaezdrluuepdmg.supabase.co/postgres}"',
    '  export SUPABASE_DB_URL="${SUPABASE_DB_URL-postgresql://postgres.test.ovboxcgaezdrluuepdmg:test@aws-0-us-east-1.pooler.supabase.com/postgres}"',
    '  export NEXT_PUBLIC_SUPABASE_URL="${NEXT_PUBLIC_SUPABASE_URL-https://ovboxcgaezdrluuepdmg.supabase.co}"',
    '  exec "$@"; fi',
    'exit 0',
  ]);
  // The 1Password CLI (#166), recorded as `op <argv>` so a test can tell its
  // calls from doppler's. `op item get <item> --vault <vault> --format json
  // --reveal` answers with the JSON file FAKE_OP_ITEM names, and with `op`'s
  // own not-found error when none is named. FAKE_OP_LOCKED_READS=<n> fails n
  // of those reads the way a 1Password app still locked after a reboot does,
  // after FAKE_OP_LOCKED_AFTER=<k> passing ones (default 0, so the first n),
  // counted in a file: k=0 is a lock at start, k past the startup reads is a
  // lock that came back mid-run. `op read` (a named secret, #759) finds no
  // field, or, while the lock is on, fails signed out as the real one does
  // without counting a read. The whole-item read a named read falls back on
  // after a missed reference (the call right after its `op read`) is not
  // counted either: only the item reads the supervisor makes move the lock.
  // One byte appended per read, never a number rewritten: a turn starts three
  // wrappers at once, and a rewrite empties the file first, so a wrapper that
  // read it then counted itself as read 1 and locked the vault again mid-turn.
  const opReadsFile = join(root, 'op.reads');
  const opLocked = `[ -n "\${FAKE_OP_LOCKED_READS:-}" ] && next=$(( $(cat ${JSON.stringify(opReadsFile)} 2>/dev/null | wc -c) + 1 )) && [ "$next" -gt "\${FAKE_OP_LOCKED_AFTER:-0}" ] && [ "$next" -le $(( \${FAKE_OP_LOCKED_AFTER:-0} + FAKE_OP_LOCKED_READS )) ]`;
  writeExecutable(join(bin, 'op'), [
    '#!/bin/sh',
    `prev=$(tail -n 1 ${JSON.stringify(argvFile)} 2>/dev/null)`,
    `printf 'op %s\\n' "$*" >> ${JSON.stringify(argvFile)}`,
    'if [ "$1" = "read" ] && ' + opLocked + '; then',
    '  echo "[ERROR] 2026/12/02 10:00:00 You are not currently signed in. Please run \\`op signin --help\\` for instructions" >&2; exit 1',
    'fi',
    'if [ "$1 $2" = "item get" ]; then',
    '  case "$prev" in "op read "*) FAKE_OP_LOCKED_READS= ;; esac',
    '  if [ -n "${FAKE_OP_LOCKED_READS:-}" ]; then',
    `    printf x >> ${JSON.stringify(opReadsFile)}`,
    `    reads=$(( $(wc -c < ${JSON.stringify(opReadsFile)}) ))`,
    '    if [ "$reads" -gt "${FAKE_OP_LOCKED_AFTER:-0}" ] && [ "$reads" -le $(( ${FAKE_OP_LOCKED_AFTER:-0} + FAKE_OP_LOCKED_READS )) ]; then',
    '      echo "[ERROR] 2026/12/02 10:00:00 You are not currently signed in. Please run \\`op signin --help\\` for instructions" >&2; exit 1',
    '    fi',
    '  fi',
    '  [ -n "${FAKE_OP_ITEM:-}" ] || { echo "[ERROR] 2026/12/02 10:00:00 \\"$3\\" isn\'t an item in the \\"$5\\" vault" >&2; exit 1; }',
    '  cat "$FAKE_OP_ITEM"; exit 0',
    'fi',
    'echo "[ERROR] 2026/12/02 10:00:00 could not read secret \'$3\': isn\'t a field" >&2',
    'exit 1',
  ]);
  // FAKE_SIGIL_ALTERNATE makes the iteration report blocked, then working, then
  // blocked… — the only shape that can tell a streak counter that resets from
  // one that does not.
  const counterFile = join(root, 'iterations.count');
  const preflightOnceFile = join(root, 'preflight.once');
  const preflightAskedFile = join(root, 'preflight.asked');
  const viewCountFile = join(root, 'tracker-view.count');
  const controlOnceFile = join(root, 'control.once');
  const controlPollsFile = join(root, 'control.polls');
  const controlFailsFile = join(root, 'control.fails');
  const pushMissesFile = join(root, 'push.misses');
  const phaseHoldsFile = join(root, 'phase-control.holds');
  const phaseRetryFile = join(root, 'phase-control.retried');
  const leaseProbes = join(root, 'lease-probes');
  const gateAnsweredFile = join(root, 'gate.answered');
  const turnHeldFile = join(root, 'turn-held');
  const gateOnceFile = join(root, 'gate.once');
  const gateBrokenFile = join(root, 'gate.broken');
  const usageCommandFile = join(root, 'usage-command.once');
  writeExecutable(join(bin, 'claude'), [
    '#!/bin/sh',
    // ONE append per turn, and that is load-bearing rather than tidy. Two
    // supervisors run concurrently in the same scratch worktree — that is what
    // the run-identity test below exists to drive — and they share this file.
    // Four separate `>>` writes per turn gave them four windows to interleave
    // in, and an interleaved write splits a line, so a run id that WAS recorded
    // stops matching and the loop that wrote it reads as never having started.
    // A single `printf` is one `O_APPEND` write, which the two cannot tear.
    //
    // The whole invocation goes on one line with it: the model flags and the
    // rendered prompt are both arguments, and both are what this file pins.
    'argv_line="$(printf \'%s\' "$*" | tr -d \'\\n\')"',
    // `injected` says whether the injected credential REACHED this process —
    // recorded here, in a file no redactor touches, so a withhold that failed
    // cannot be hidden by the transcript redaction striking the value later.
    `printf 'claude run-id=%s\\nclaude loop=%s\\nclaude iteration=%s\\nclaude timeline=%s\\nclaude injected=%s\\nclaude buildkite=%s\\nclaude role=%s\\nclaude case=%s\\nclaude argv=%s\\n' `
      + `"$RALPH_RUN_ID" "$RALPH_LOOP_NAME" "$RALPH_ITERATION" "$RALPH_TIMELINE" "\${INJECTED_API_TOKEN:+set}" "\${RALPH_BUILDKITE_READ_TOKEN:-}" "\${RALPH_LOOP_ROLE:-}" "\${RALPH_INTAKE_CASE:-}" "$argv_line" >> ${JSON.stringify(argvFile)}`,
    // Separate from the line above so a test can read it without parsing prose:
    // whether a gate-scoped credential reached the model session at all.
    `printf 'claude gate-secret=%s\\n' "\${FAKE_GATE_TOKEN:-}" >> ${JSON.stringify(argvFile)}`,
    // Which Claude account the session ran on: the config directory it was handed.
    `printf 'claude config-dir=%s\\n' "\${CLAUDE_CONFIG_DIR:-unset}" >> ${JSON.stringify(argvFile)}`,
    // Whether the ci-doctor's gate-only retry token reached the session —
    // set or unset, never the value.
    `if [ -n "\${RALPH_BUILDKITE_RETRY_TOKEN:-}" ]; then t=set; else t=unset; fi; printf 'claude retry-token=%s\\n' "$t" >> ${JSON.stringify(argvFile)}`,
    // Whether a dotenv project's file variable reached the session (#49) —
    // set or unset, never the value, so this file never carries it.
    `if [ -n "\${DOTENV_APP_URL:-}" ]; then t=set; else t=unset; fi; printf 'claude dotenv-app-url=%s\\n' "$t" >> ${JSON.stringify(argvFile)}`,
    // And whether the file's path did: the supervisor keeps it from children.
    `if [ -n "\${RALPH_SECRETS_FILE:-}" ]; then t=set; else t=unset; fi; printf 'claude secrets-file=%s\\n' "$t" >> ${JSON.stringify(argvFile)}`,
    // The push fence of a project with several repositories (#919), and unset in every other.
    `printf 'claude push-fence=%s gh-repo=%s git-config=%s\\n' "\${RALPH_PUSH_FENCE_REPO-unset}" "\${GH_REPO-unset}" "\${GIT_CONFIG_VALUE_0-unset}" >> ${JSON.stringify(argvFile)}`,
    // The first turn unlocks the fake keyring, after this turn's environment
    // was recorded above.
    `[ -n "\${FAKE_DOPPLER_LOCKED_UNTIL_TURN:-}" ] && : > ${JSON.stringify(dopplerUnlockedFile)}`,
    // Likewise the clerk's two tokens, which are gate secrets too.
    `printf 'claude clerk-tokens=%s%s\\n' "\${RALPH_CLERK_SLACK_TOKEN:-}" "\${RALPH_CLERK_JIRA_TOKEN:-}" >> ${JSON.stringify(argvFile)}`,
    // The pr-medic's hand-over, as fields of their own (felipearos/ralph#246).
    `printf 'claude intake-pr=%s\\nclaude intake-reason=%s\\n' "\${RALPH_INTAKE_PR-unset}" "\${RALPH_INTAKE_REASON-unset}" >> ${JSON.stringify(argvFile)}`,
    // Every other intake field a described gate outcome exported (#316), one
    // line each, sorted: so a test sees them reach this session and be gone
    // from the next.
    `env | grep '^RALPH_INTAKE_' | grep -vE '^RALPH_INTAKE_(CASE|PR|REASON)=' | sort | sed 's/^/claude intake-env=/' >> ${JSON.stringify(argvFile)}`,
    // The supervisor's two name lists, which `loop/preflight.ts` reads to tell an
    // armed credential from a withheld one. Names only; no value appears here.
    `printf 'claude secrets-available=%s\\nclaude secrets-withheld=%s\\n' "\${RALPH_ROLE_SECRETS_AVAILABLE:-}" "\${RALPH_ROLE_SECRETS_WITHHELD:-}" >> ${JSON.stringify(argvFile)}`,
    // Whether a park hand-off (#776) was already lying in the worktree when
    // this turn began: one iteration's hand-off must never reach the next.
    `if [ -f .ralph/logs/block-park.json ]; then p=present; else p=absent; fi; printf 'claude block-park-at-start=%s\\n' "$p" >> ${JSON.stringify(argvFile)}`,
    // The park hand-off a blocked session writes before `tracker.ts blocked`
    // (#776), written before any stream so a rejected turn leaves one too.
    '[ -n "${FAKE_SESSION_BLOCK_PARK:-}" ] && printf \'%s\' "$FAKE_SESSION_BLOCK_PARK" > .ralph/logs/block-park.json',
    '[ -n "${FAKE_STREAM_FILE:-}" ] && { cat "$FAKE_STREAM_FILE"; exit ${FAKE_CLAUDE_STATUS:-0}; }',
    // FAKE_STREAM_SEQUENCE="a|b" cats the n-th file as the n-th turn's stream,
    // exiting FAKE_STREAM_SEQUENCE_STATUS; every turn past the list falls
    // through to the ordinary result below. The trailing `|` keeps `cut` from
    // printing a one-entry list for every n.
    'if [ -n "${FAKE_STREAM_SEQUENCE:-}" ]; then',
    `  n=$(cat ${JSON.stringify(counterFile)} 2>/dev/null || echo 0)`,
    `  n=$((n + 1)); printf '%s' "$n" > ${JSON.stringify(counterFile)}`,
    '  stream="$(printf \'%s|\' "$FAKE_STREAM_SEQUENCE" | cut -d \'|\' -f "$n")"',
    '  [ -n "$stream" ] && { cat "$stream"; exit ${FAKE_STREAM_SEQUENCE_STATUS:-0}; }',
    'fi',
    // Long enough for a background budget guard to act while the turn runs.
    '[ -n "${FAKE_TURN_DELAY:-}" ] && sleep "$FAKE_TURN_DELAY"',
    'emit_result() {',
    '  printf \'{"type":"result","subtype":"success","result":"%s","usage":{"input_tokens":1,"output_tokens":2,"cache_creation_input_tokens":3,"cache_read_input_tokens":4,"output_tokens_details":{"thinking_tokens":1}},"permission_denials":[]}\\n\' "$1"',
    '}',
    // FAKE_SIGIL_SEQUENCE="a|b|c" ends the n-th turn with the n-th entry,
    // and every turn past the list with no sigil at all.
    'if [ -n "${FAKE_SIGIL_SEQUENCE:-}" ]; then',
    `  n=$(cat ${JSON.stringify(counterFile)} 2>/dev/null || echo 0)`,
    `  n=$((n + 1)); printf '%s' "$n" > ${JSON.stringify(counterFile)}`,
    '  sigil="$(printf \'%s\' "$FAKE_SIGIL_SEQUENCE" | cut -d \'|\' -f "$n")"',
    '  emit_result "${sigil:-no sigil}"',
    '  exit 0',
    'fi',
    'if [ -n "${FAKE_FIRST_SIGIL:-}" ]; then',
    `  n=$(cat ${JSON.stringify(counterFile)} 2>/dev/null || echo 0)`,
    `  n=$((n + 1)); printf '%s' "$n" > ${JSON.stringify(counterFile)}`,
    '  if [ "$n" -eq 1 ]; then emit_result "$FAKE_FIRST_SIGIL"; else emit_result "${FAKE_RECOVERY_SIGIL:-no recovery sigil}"; fi',
    '  exit 0',
    'fi',
    'if [ -n "${FAKE_SIGIL_ALTERNATE:-}" ]; then',
    `  n=$(cat ${JSON.stringify(counterFile)} 2>/dev/null || echo 0)`,
    `  n=$((n + 1)); printf '%s' "$n" > ${JSON.stringify(counterFile)}`,
    '  if [ $((n % 2)) -eq 1 ]',
    '    then sigil="<ralph>ALL_BLOCKED</ralph>"',
    '    else sigil="<ralph>DONE</ralph>"',
    '  fi',
    '  emit_result "$sigil"',
    '  exit 0',
    'fi',
    // A runner that leaves a live descendant behind holding the inherited
    // stderr open after it exits — a dev server, a stray `runners/delegate.sh`, any
    // orphan. This is the shape that hangs a supervisor which `wait`s for its
    // stderr reader to see EOF, and it is entirely ordinary.
    // stdout CLOSED for the orphan (`1>/dev/null`), stderr inherited. With
    // stdout held too, `| tee` blocks for the orphan's whole life whatever the
    // stderr capture does — so the old version of this fake passed identically
    // under the unbounded `wait` it was written to catch.
    '[ -n "${FAKE_ORPHAN:-}" ] && { sleep "${FAKE_ORPHAN}" 1>/dev/null & }',
    // A runner that echoes its own environment back — which is exactly how a
    // credential reaches a transcript in the first place.
    '[ -n "${INJECTED_API_TOKEN:-}" ] && printf \'{"type":"assistant","message":{"content":[{"type":"text","text":"leaked %s"}]}}\\n\' "$INJECTED_API_TOKEN"',
    '[ -n "${INJECTED_API_TOKEN:-}" ] && printf \'stderr leaked %s\\n\' "$INJECTED_API_TOKEN" >&2',
    // A session that wrote to the worktree — the violation a read-only role's
    // post-iteration invariant exists to repair (#140). Written from the model
    // process, so the supervisor sees it exactly as it would in the wild.
    '[ -n "${FAKE_SESSION_WRITES:-}" ] && printf \'stray\\n\' > "${FAKE_SESSION_WRITES}"',
    // The blocker a RETRY_LATER iteration names for the backoff (#428),
    // written where the prompt tells the session to write it.
    '[ -n "${FAKE_SESSION_BLOCKER:-}" ] && printf \'%s\' "$FAKE_SESSION_BLOCKER" > .ralph/logs/retry-blocker.json',
    'emit_result "${FAKE_SIGIL:-<ralph>DONE</ralph>}"',
    // A `claude -p` that exits non-zero on an expired credential or a usage
    // limit is the case the supervisor used to lose entirely: the pipeline
    // discarded the status, and the failure arrived as a missing sigil.
    'exit ${FAKE_CLAUDE_STATUS:-0}',
  ]);
  writeExecutable(join(bin, 'uuidgen'), ['#!/bin/sh', 'echo 00000000-0000-4000-8000-000000000000']);
  // `gh pr view` answers with FAKE_PR_VIEW, the PR state the backoff
  // fingerprints; FAKE_PR_VIEW_MOVES gives every read a new head, which is
  // what an iteration that pushes looks like from outside.
  const prViewCount = join(root, 'pr-view.count');
  writeExecutable(join(bin, 'gh'), [
    '#!/bin/sh',
    'if [ "$1 $2" = "pr view" ]; then',
    '  [ -n "${FAKE_PR_VIEW:-}" ] || exit 1',
    '  if [ -n "${FAKE_PR_VIEW_MOVES:-}" ]; then',
    `    n=$(cat ${JSON.stringify(prViewCount)} 2>/dev/null || echo 0); n=$((n + 1)); printf '%s' "$n" > ${JSON.stringify(prViewCount)}`,
    '    printf \'%s\\n\' "$FAKE_PR_VIEW" | sed "s/HEADSHA/head$n/"',
    '  else printf \'%s\\n\' "$FAKE_PR_VIEW" | sed "s/HEADSHA/head0/"; fi',
    '  exit 0',
    'fi',
    // `gh pr list` answers with FAKE_PR_LIST, verbatim, when a test sets it:
    // the open pull requests a real reviewer gate lists (#317).
    'if [ "$1 $2" = "pr list" ] && [ -n "${FAKE_PR_LIST:-}" ]; then printf \'%s\\n\' "$FAKE_PR_LIST"; exit 0; fi',
    'if [ -n "${FAKE_OWN_CLAIM:-}" ]; then echo 1; else echo 0; fi',
  ]);

  // The scratch worktree is not a git repository, so `git` is a stand-in whose
  // answers the freshness guard is steered by. Defaults to "fresh": HEAD and
  // origin/main are the same sha, which is what every test that is not about
  // freshness needs to be true so the guard stays out of its way.
  writeExecutable(join(bin, 'git'), [
    '#!/bin/sh',
    // Recorded like every other fake, because the guard now MOVES the checkout
    // in one case and the only proof of that is the command it ran.
    `printf 'git %s\\n' "$*" >> ${JSON.stringify(argvFile)}`,
    // `git -C <harness> …` is the harness update asking for its git directory,
    // which does not exist here, so it takes no lock.
    'if [ "$1" = "-C" ]; then',
    '  case "$3 $4" in',
    '    "rev-parse --git-dir") echo .git; exit 0 ;;',
    '  esac',
    '  exit 0',
    'fi',
    // FAKE_COMMON_DIR is where a project's marker is looked for (#919); with it, `origin` has an address too.
    'if [ -n "${FAKE_COMMON_DIR:-}" ]; then',
    '  case "$*" in',
    '    *--git-common-dir) echo "$FAKE_COMMON_DIR"; exit 0 ;;',
    `    "remote get-url "*) echo "https://github.com/${FIXTURE_CONFIG.repo}.git"; exit 0 ;;`,
    '  esac',
    'fi',
    'if [ "$1 $2" = "status --porcelain" ]; then printf \'%s\\n\' "${FAKE_DIRTY:-}"; exit 0; fi',
    // A diff with a BODY, so a test can tell a patch that was written from an
    // empty file the shell redirection created on its own. Printed only once
    // something has been staged with `--intent-to-add`, which is the step that
    // puts a file the role CREATED into the patch — delete that step and this
    // prints nothing.
    `if [ "$1" = add ]; then : > ${JSON.stringify(join(root, 'git.staged'))}; exit 0; fi`,
    `if [ "$1" = diff ]; then [ -f ${JSON.stringify(join(root, 'git.staged'))} ] && printf '%s\\n' "diff --git a/stray.txt b/stray.txt" "+stray"; exit 0; fi`,
    // The branch a phase boundary records and a resume checks; detached unless
    // a test names one. FAKE_GONE_SHA is a commit no longer in HEAD's history.
    'if [ "$1 $2" = "branch --show-current" ]; then printf \'%s\\n\' "${FAKE_BRANCH:-}"; exit 0; fi',
    'if [ "$1 $2" = "merge-base --is-ancestor" ] && [ -n "${FAKE_GONE_SHA:-}" ] && [ "$3" = "$FAKE_GONE_SHA" ]; then exit 1; fi',
    'case "$1 $2" in',
    // `rev-parse --git-dir` decides whether the guard runs at all.
    '  "rev-parse --git-dir") [ -n "${FAKE_NOT_A_REPO:-}" ] && exit 1; echo .git; exit 0 ;;',
    '  "fetch --quiet") [ -n "${FAKE_FETCH_FAILS:-}" ] && exit 1; exit 0 ;;',
    // FAKE_BASE_CONFIG is the config the base branch carries: moving there brings it in.
    '  "checkout --detach") [ -n "${FAKE_CHECKOUT_FAILS:-}" ] && exit 1; [ -n "${FAKE_BASE_CONFIG:-}" ] && printf "%s" "$FAKE_BASE_CONFIG" > .ralph/config.json; exit 0 ;;',
    'esac',
    'case "$1" in',
    '  rev-parse)',
    '    case "$2" in',
    '      HEAD) echo "${FAKE_HEAD:-aaaa111}" ;;',
    '      origin/main) echo "${FAKE_MAIN:-aaaa111}" ;;',
    '    esac',
    '    exit 0 ;;',
    // Exit 0 means "HEAD is an ancestor of origin/main", i.e. behind with
    // nothing of its own — the only state the guard refuses.
    '  merge-base) [ -n "${FAKE_HAS_OWN_COMMITS:-}" ] && exit 1; exit 0 ;;',
    'esac',
    'exit 0',
  ]);
  // The gate itself is pinned by `frontier/frontier-gate.test.ts` and the resolver by
  // `models/models.test.ts`; what matters here is that the supervisor asks each one,
  // and what it does with the answer. One fake `bun` serves both, dispatching
  // on the script it was handed — the supervisor calls them the same way, so a
  // stub that ignored its arguments would answer the resolver with gate text.
  // Recorded with the harness prefix written as `ralph/`, so an assertion reads
  // `ralph/frontier/frontier-gate.ts --once` whatever temp directory the harness is in.
  writeExecutable(join(bin, 'bun'), [
    '#!/bin/bash',
    `args="$*"; printf '%s\\n' "\${args//\${RALPH_HOME:-/nonexistent}\\//ralph/}" >> ${JSON.stringify(argvFile)}`,
    `[ "$1" = "--no-env-file" ] && exec ${JSON.stringify(REAL_BUN)} "$@"`,
    'case "$1" in',
    // The project config is read for real: it is what ralph.sh evals, and a
    // stub could not prove the loggd values reach doppler and the env filter.
    `  *project-config.ts) exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    // The supervisor's own inline reads (the preflight's verdict file) run for
    // real: what they print is what is under test.
    `  -e) exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    // Read for real too, and for the same reason: `ralph.sh` EVALS what it
    // prints — the role's sigils, phases, secrets, invariant and host lease
    // (#140) — so a stub would be inventing the fence under test.
    `  *role-behaviour.ts) exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    // The secret-source seam, for real (#759): the fake doppler answers it.
    `  *secrets/read.ts) exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    `  *executor-budget.ts) exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    // The gate verdict record (#771), for real, in the scratch worktree's
    // `.ralph/logs/` unless a test points RALPH_GATE_VERDICT_STORE elsewhere.
    `  *gate-verdict-store.ts) exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    // The loop's open claims, through the project's tracker (#334): FAKE_OWN_CLAIM
    // is this loop holding #1, exactly as the `gh issue list` stub answered.
    '  *tracker.ts)',
    '    [ "$2" = claimed ] && [ -n "${FAKE_OWN_CLAIM:-}" ] && echo 1',
    // The ticket's state at a phase boundary (#809): `view <n> --json`
    // hangs, fails, prints FAKE_VIEW_RAW as given, or prints FAKE_VIEW_STATE
    // as the state. FAKE_VIEW_STATE_SEQUENCE="a|b" answers the n-th view with
    // the n-th entry, counted in a file, and FAKE_VIEW_STATE past the list.
    '    if [ "$2" = view ] && [ "${4:-}" = --json ]; then',
    '      [ -n "${FAKE_VIEW_HANG:-}" ] && exec sleep "$FAKE_VIEW_HANG"',
    '      [ -n "${FAKE_VIEW_EXIT:-}" ] && exit "$FAKE_VIEW_EXIT"',
    '      [ -n "${FAKE_VIEW_RAW:-}" ] && { printf \'%s\\n\' "$FAKE_VIEW_RAW"; exit 0; }',
    '      state="${FAKE_VIEW_STATE:-}"',
    '      if [ -n "${FAKE_VIEW_STATE_SEQUENCE:-}" ]; then',
    `        viewed=$(( $(cat ${JSON.stringify(viewCountFile)} 2>/dev/null || echo 0) + 1 ))`,
    `        printf '%s' "$viewed" > ${JSON.stringify(viewCountFile)}`,
    '        listed="$(printf \'%s|\' "$FAKE_VIEW_STATE_SEQUENCE" | cut -d \'|\' -f "$viewed")"',
    '        [ -n "$listed" ] && state="$listed"',
    '      fi',
    '      [ -n "$state" ] && printf \'{"number":%s,"state":"%s"}\\n\' "$3" "$state"',
    '    fi',
    '    exit 0 ;;',
    // The preflight's own checks are pinned by `loop/preflight.test.ts`; what
    // matters here is that the supervisor asks it before the gate, and what it
    // does with each of its three answers.
    '  *preflight.ts)',
    // The classifier the per-turn scope probe asks (#759), pinned for real by
    // `loop/preflight.test.ts`; here only whether the supervisor acts on its answer.
    // Outside the ask counter, so it never shifts a preflight test's count.
    '    if [ "${2:-}" = "--doppler-failure" ]; then grep -qi unauthorized && echo denied || echo unavailable; exit 0; fi',
    // FAKE_PREFLIGHT_UNAVAILABLE_ONCE is unavailable on the first ask and
    // ready afterwards — the only shape that can tell a supervisor that waits
    // and re-asks from one that waits forever.
    // FAKE_PREFLIGHT_UNAVAILABLE_TIMES=<n> is the same for the first n asks,
    // counted in a file, which is what a wait long enough to alert needs.
    // Either way the verdict file names doppler-scope, like the real one would.
    `    asked=$(( $(cat ${JSON.stringify(preflightAskedFile)} 2>/dev/null || echo 0) + 1 ))`,
    `    printf '%s' "$asked" > ${JSON.stringify(preflightAskedFile)}`,
    // FAKE_PREFLIGHT_BROKEN_TIMES=<n> is a preflight that could not run for
    // n asks — exit FAKE_PREFLIGHT_BROKEN_STATUS (126, the `Text file busy`
    // of #767, by default; 1 is a preflight.ts bun could not load), no
    // verdict file — and ready after. They follow the
    // FAKE_PREFLIGHT_UNAVAILABLE_TIMES asks, so one run can wait on both kinds.
    '    if [ "$asked" -gt "${FAKE_PREFLIGHT_UNAVAILABLE_TIMES:-0}" ] '
      + '&& [ "$asked" -le $(( ${FAKE_PREFLIGHT_UNAVAILABLE_TIMES:-0} + ${FAKE_PREFLIGHT_BROKEN_TIMES:-0} )) ]; then',
    '      printf \'%s\\n\' "bun: Text file busy"',
    '      exit ${FAKE_PREFLIGHT_BROKEN_STATUS:-126}',
    '    fi',
    '    if { [ -n "${FAKE_PREFLIGHT_UNAVAILABLE_ONCE:-}" ] && [ ! -f '
      + JSON.stringify(preflightOnceFile)
      + ' ]; } || [ "$asked" -le "${FAKE_PREFLIGHT_UNAVAILABLE_TIMES:-0}" ]; then',
    `      : > ${JSON.stringify(preflightOnceFile)}`,
    `      [ -n "\${RALPH_PREFLIGHT_JSON:-}" ] && printf '%s' '{"verdict":"unavailable","checks":[{"name":"doppler-scope","outcome":{"status":"unavailable","why":"the Doppler secrets could not be read"}}]}' > "$RALPH_PREFLIGHT_JSON"`,
    '      printf \'%s\\n\' "preflight: doppler-scope — the Doppler secrets could not be read (unavailable, not denied)"',
    '      exit 2',
    '    fi',
    // Like the real `checkClerkCredentials`: a secret the supervisor could not
    // read from Doppler is a wait, asked again once it has been re-read.
    '    if [ -n "${FAKE_PREFLIGHT_SEES_UNREAD:-}" ] && [ -n "${RALPH_ROLE_SECRETS_UNREAD:-}" ]; then',
    `      [ -n "\${RALPH_PREFLIGHT_JSON:-}" ] && printf '%s' '{"verdict":"unavailable","checks":[{"name":"clerk-credentials","outcome":{"status":"unavailable","why":"unread"}}]}' > "$RALPH_PREFLIGHT_JSON"`,
    '      printf \'%s\\n\' "preflight: clerk-credentials — unread (unavailable, not denied)"',
    '      exit 2',
    '    fi',
    // FAKE_PREFLIGHT_CHECKS is the verdict file's body, written as given: the
    // supervisor reads the failing checks' names from it. A denial without it
    // still writes a file naming no checks, as the real one always writes one
    // on reaching a verdict — no file at all is a preflight that never ran.
    '    [ -n "${RALPH_PREFLIGHT_JSON:-}" ] && [ -n "${FAKE_PREFLIGHT_CHECKS:-}" ] && printf \'%s\' "$FAKE_PREFLIGHT_CHECKS" > "$RALPH_PREFLIGHT_JSON"',
    '    [ -n "${RALPH_PREFLIGHT_JSON:-}" ] && [ -z "${FAKE_PREFLIGHT_CHECKS:-}" ] && [ "${FAKE_PREFLIGHT_STATUS:-0}" = 1 ] '
      + '&& printf \'%s\' \'{"verdict":"denied","checks":[]}\' > "$RALPH_PREFLIGHT_JSON"',
    '    printf \'%s\\n\' "${FAKE_PREFLIGHT_OUTPUT:-preflight: ready — 8 checks passed}"',
    '    exit ${FAKE_PREFLIGHT_STATUS:-0} ;;',
    '  *models.ts)',
    '    [ -n "${FAKE_LINEUP_STATUS:-}" ] && { echo "models: broken lineup" >&2; exit ${FAKE_LINEUP_STATUS}; }',
    // `--render-prompt` is the real renderer's job (models.test.ts pins it);
    // here it only has to prove the supervisor hands the RENDERED prompt to
    // `claude` rather than the file, and that a refusal stops the run.
    '    if [ "$2" = "--render-prompt" ]; then',
    '      [ -n "${FAKE_RENDER_STATUS:-}" ] && { echo "models: unrendered placeholder" >&2; exit ${FAKE_RENDER_STATUS}; }',
    // The render pass must see the operator's environment, not this script's
    // own exports — so a test can ask what it saw.
    '      [ -n "${FAKE_ECHO_RENDER_ENV:-}" ] && { printf \'effort=[%s]\' "${RALPH_MODEL_ORCHESTRATOR_EFFORT-<unset>}"; exit 0; }',
    // The supervisor names the ROLE, not the file (#134). This mirrors the
    // paths `roles/roles.ts` declares — `roles/roles.test.ts` is what pins them against the
    // descriptor; here they are copied, so a descriptor that moved would leave
    // this fake resolving the old path.
    '      template="$3"',
    '      if [ "$3" = "--role" ]; then',
    '        case "$4" in',
    '          coder) template="$(dirname "$(dirname "$1")")/prompts/prompt.md" ;;',
    '          *) template="$(dirname "$(dirname "$1")")/prompts/$4.md" ;;',
    '        esac',
    '      fi',
    // An unreadable template exits 1, like the real renderer: printing
    //`rendered:` and exiting 0 would get past the supervisor's empty-prompt
    // guard and buy a whole iteration on two words.
    '      if [ -z "${FAKE_RENDERED_PROMPT+set}" ] && ! [ -r "$template" ]; then',
    '        echo "models: cannot read $template" >&2; exit 1',
    '      fi',
    '      printf \'%s\' "${FAKE_RENDERED_PROMPT-rendered:$(cat "$template")}"',
    '      exit 0',
    '    fi',
    '    printf \'%s\\n\' "${FAKE_LINEUP_EXPORTS:-'
      + "export RALPH_MODEL_ORCHESTRATOR='claude-opus-5'\n"
      + "export RALPH_RUNNER_ORCHESTRATOR='claude'\n"
      + "export RALPH_MODEL_EXECUTOR='opencode-go/deepseek-v4-flash'\n"
      + "export RALPH_RUNNER_EXECUTOR='opencode'\n"
      + "export RALPH_MODEL_MAPPER='sonnet'\n"
      + "export RALPH_RUNNER_MAPPER='claude'\n"
      + "export RALPH_MODEL_REVIEW_STANDARDS='opus'\n"
      + "export RALPH_RUNNER_REVIEW_STANDARDS='claude'\n"
      + "export RALPH_MODEL_REVIEW_SPEC='opus'\n"
      + "export RALPH_RUNNER_REVIEW_SPEC='claude'\n"
      + "export RALPH_MODEL_ORCHESTRATOR_EFFORT='medium'\n"
      + "export RALPH_MODEL_STAGE_VARS='RALPH_MODEL_ORCHESTRATOR RALPH_MODEL_EXECUTOR RALPH_MODEL_MAPPER RALPH_MODEL_REVIEW_STANDARDS RALPH_MODEL_REVIEW_SPEC'\n"
      + "export RALPH_RUNNER_STAGE_VARS='RALPH_RUNNER_ORCHESTRATOR RALPH_RUNNER_EXECUTOR RALPH_RUNNER_MAPPER RALPH_RUNNER_REVIEW_STANDARDS RALPH_RUNNER_REVIEW_SPEC'"
      + '}"',
    '    exit 0 ;;',
    // The record's own shape is pinned by `loop/loop-state.test.ts`; what matters
    // here is WHICH events the supervisor writes and that a failure to write
    // one never reaches the loop. Without this branch it would fall through to
    // the gate stub below and answer bookkeeping with gate text.
    '  *loop-state.ts)',
    // FAKE_SCOPE_WAIT_RESTORES=<copy> puts the removed dotenv file back when
    // the supervisor records its secrets-scope wait: a file caught mid-save,
    // back before the next probe (#49).
    '    if [ -n "${FAKE_SCOPE_WAIT_RESTORES:-}" ]; then case " $* " in *" secrets-scope-wait "*) cp "$FAKE_SCOPE_WAIT_RESTORES" "$FAKE_GATE_REMOVES" ;; esac; fi',
    // FAKE_MEMORY_WAIT_ENDS=1 takes the stall away once the supervisor records
    // that it waits for memory, so the next look finds room.
    '    if [ -n "${FAKE_MEMORY_WAIT_ENDS:-}" ]; then case " $* " in *" memory-wait "*) echo "full avg10=0.00 avg60=4.20 avg300=50.00 total=1" > "$RALPH_LOOP_PRESSURE_FILE" ;; esac; fi',
    '    exit ${FAKE_RECORD_STATUS:-0} ;;',
    // Likewise: `runners/runner-failure.test.ts` pins what an observation contains,
    // and `runners/delegate.test.ts` pins that a denied runner produces one. What
    // matters HERE is that the supervisor observes the orchestrator's own turn
    // at all, and hands it the exit status the pipeline actually returned —
    // which this script used to throw away.
    '  *runner-failure.ts)',
    // `redact` is a FILTER standing between `claude` and the iteration log, so
    // a stub that swallows stdin empties the log and every sigil assertion in
    // this file fails at once. That is the right failure — it is what proves
    // the supervisor really pipes its transcript through the redactor — but
    // the stub has to pass the stream through to test anything past it.
    // `FAKE_REDACT_STATUS` drives the other half: a redactor that cannot run
    // must not leave a transcript on disk.
    '    if [ "$2" = "redact" ]; then',
    '      [ -n "${FAKE_REDACT_STATUS:-}" ] && exit "$FAKE_REDACT_STATUS"',
    // REAL_REDACT runs the actual filter instead of a pass-through, so a test
    // can assert on what it did rather than on the fact that it was called.
    // The SCRATCH copy, so the config it reads is the scratch's. `"$@"` from
    // `shift` onwards carries `--done`, which is what keeps the supervisor's
    // process substitution a single command.
    `      if [ -n "\${REAL_REDACT:-}" ]; then shift; exec ${JSON.stringify(REAL_BUN)} "\${RALPH_HOME}/runners/runner-failure.ts" "$@"; fi`,
    // `--done` has to be honoured even by the pass-through, because the
    // supervisor's wait for that marker is what BOUNDS it. A stub that
    // swallowed the flag made every iteration in this file pay the full 10s
    // cap, which read as the whole suite hanging.
    '      done_file=""; prev=""',
    '      for a in "$@"; do [ "$prev" = "--done" ] && done_file="$a"; prev="$a"; done',
    '      cat',
    '      [ -n "$done_file" ] && : > "$done_file"',
    '      exit 0',
    '    fi',
    // What ended the turn is read for real, from the signals the real renderer
    // wrote: the stop line quotes it.
    `    if [ "$2" = "turn-error" ]; then shift; exec ${JSON.stringify(REAL_BUN)} "\${RALPH_HOME}/runners/runner-failure.ts" "$@"; fi`,
    '    [ "$2" = "status" ] && printf \'%s\\n\' "${FAKE_FAILURE_LINE:-runner failures: none recorded for this run}"',
    '    exit ${FAKE_OBSERVE_STATUS:-0} ;;',
    // `ci/await-pr-check.test.ts` pins the judge; here FAKE_AWAIT_PR_CHECK is a
    // refusal (exit 3 with the message), and otherwise it passes or fails
    // with FAKE_AWAIT_PR_CHECK_STATUS, silently.
    '  *await-pr-check.ts)',
    '    if [ -n "${FAKE_AWAIT_PR_CHECK:-}" ]; then printf \'%s\\n\' "$FAKE_AWAIT_PR_CHECK"; exit 3; fi',
    '    exit ${FAKE_AWAIT_PR_CHECK_STATUS:-0} ;;',
    // `ci/pr-wait.test.ts` pins the waiter; here it answers with whatever the
    // test says the PR did, so the supervisor's handling of each outcome is
    // what is under test.
    '  *pr-wait.ts)',
    // FAKE_PR_WAIT_SEQUENCE: a file of results, one per line, answered in order.
    '    if [ -n "${FAKE_PR_WAIT_SEQUENCE:-}" ]; then n=$(( $(cat "$FAKE_PR_WAIT_SEQUENCE.n" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$FAKE_PR_WAIT_SEQUENCE.n"; sed -n "${n}p" "$FAKE_PR_WAIT_SEQUENCE"; exit 0; fi',
    '    if [ -n "${FAKE_PR_WAIT_RESULT:-}" ]; then printf \'%s\\n\' "$FAKE_PR_WAIT_RESULT"; else printf \'%s\\n\' \'{"outcome":"merged","mode":"merge","pr":"7"}\'; fi',
    '    exit 0 ;;',
    // `claims/host-lease.test.ts` pins the lease's policy; here `acquire` answers
    // FAKE_HOST_LEASE_RESULT, the resumed prompt is the real one, and the
    // turn bookkeeping is a no-op every other test walks through silently.
    '  *host-lease.ts)',
    '    case "$2" in',
    // What `acquire` and `release` were handed of the fake secret: the
    // host-lease target (#90) reaches these two and nothing else.
    `      acquire|release) printf 'host-lease %s secret=%s\\n' "$2" "\${FAKE_GATE_TOKEN:-}" >> ${JSON.stringify(argvFile)} ;;`,
    '    esac',
    '    case "$2" in',
    '      acquire) printf \'%s\\n\' "${FAKE_HOST_LEASE_RESULT:-{\\"outcome\\":\\"refused\\",\\"ticket\\":1604,\\"command\\":null,\\"expiresAt\\":null,\\"detail\\":\\"no request file\\"\\}}" ;;',
    `      prompt) exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    // FAKE_TURN_BEGIN_HOLD=<command>: the first turn is held with that operator
    // command in the inbox, which the real `turn-begin` answers by handing back
    // (exit 3). The marker file makes it happen once, so the supervisor's loop
    // gets past it when the checkpoint lets the turn through.
    // FAKE_TURN_BEGIN_STATUS is any other status, which must never fail a turn.
    `      turn-begin) if [ -n "\${FAKE_TURN_BEGIN_HOLD:-}" ] && [ ! -f ${JSON.stringify(turnHeldFile)} ]; then`,
    `        : > ${JSON.stringify(turnHeldFile)}`,
    // FAKE_TURN_BEGIN_SLEEP puts the project to sleep while the turn is held.
    `        [ -n "\${FAKE_TURN_BEGIN_SLEEP:-}" ] && { ${SLEEP_MARKER}; printf '{"version":1,"since":"2026-11-05T23:00:00.000Z"}' > "$marker"; }`,
    '        mkdir -p .ralph/control/inbox',
    `        printf '{"version":1,"id":"held-1","command":"%s","why":"from the test"}' "$FAKE_TURN_BEGIN_HOLD" > .ralph/control/inbox/held-1.json`,
    `        echo ${JSON.stringify(HELD_CONTROL_LINE)}; exit ${HELD_CONTROL_EXIT}; fi`,
    `      exit "\${FAKE_TURN_BEGIN_STATUS:-0}" ;;`,
    '    esac',
    '    exit 0 ;;',
    // The real prompt builder: it is pure, and the fresh session's prompt is
    // exactly what these tests read back out of the fake claude's argv.
    `  *ship-prompt.ts) exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    // The real phase ledger and resume prompt, for the same reason. FAKE_ENDING
    // spoils only the answer to `ending`, in the ways the supervisor must refuse
    // (#1263): `fail` exits 1 with nothing said, `cut` loses the last line (`end`),
    // `version` answers in a version this supervisor does not know, and `kind`
    // names a kind of ending it does not know. FAKE_ENDING_TIMES=<n> spoils only
    // the first n asks of the run, counted in a file; without it, every one.
    '  *phase.ts)',
    '    if [ "$2" = ending ]; then',
    `      endings=$(( $(cat ${JSON.stringify(join(root, 'ending.count'))} 2>/dev/null || echo 0) + 1 ))`,
    `      printf '%s' "$endings" > ${JSON.stringify(join(root, 'ending.count'))}`,
    '      [ "$endings" -gt "${FAKE_ENDING_TIMES:-$endings}" ] && FAKE_ENDING=""',
    '      case "${FAKE_ENDING:-}" in',
    '        fail) exit 1 ;;',
    `        cut) ${JSON.stringify(REAL_BUN)} "$@" | sed '$d'; exit 0 ;;`,
    `        version) ${JSON.stringify(REAL_BUN)} "$@" | sed 's/^version=.*/version=2/'; exit 0 ;;`,
    `        kind) ${JSON.stringify(REAL_BUN)} "$@" | sed 's/^kind=.*/kind=nap/'; exit 0 ;;`,
    '      esac',
    '    fi',
    `    exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    `  *phase-prompt.ts) exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    // The real backoff: its decisions are pinned by `loop/backoff.test.ts`, and
    // here the knobs are shrunk to seconds so a whole streak fits in a test.
    // FAKE_BACKOFF_EXHAUSTED=<text>: the wait is spent and leaves <text> as the
    // shared exhaustion record (#431), which is the CLI's job and pinned there.
    '  *backoff.ts)',
    '    if [ "$2" = wait ] && [ -n "${FAKE_BACKOFF_EXHAUSTED:-}" ]; then',
    '      printf \'%s\' "$FAKE_BACKOFF_EXHAUSTED" > .ralph/logs/backoff-exhausted.json',
    '      echo "backoff: spent the shared budget — escalating to a human."; exit 3',
    '    fi',
    `    exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    // The real usage-limit reader, pinned by `usage/usage-limit.test.ts`. With
    // FAKE_USAGE_WAIT_COMMAND (`stop` or `pause`) the first `remaining` drops
    // that operator command into the inbox, which is how one ARRIVES DURING
    // the wait for the reset rather than at a checkpoint.
    '  *usage-limit.ts)',
    `    if [ "$2" = remaining ] && [ -n "\${FAKE_USAGE_WAIT_COMMAND:-}" ] && [ ! -f ${JSON.stringify(usageCommandFile)} ]; then`,
    `      : > ${JSON.stringify(usageCommandFile)}`,
    '      mkdir -p .ralph/control/inbox',
    '      extra=""; [ "$FAKE_USAGE_WAIT_COMMAND" = stop ] && extra=\',"stop":"completed"\'',
    '      printf \'{"version":1,"id":"usage-1","command":"%s"%s,"why":"from the test"}\' "$FAKE_USAGE_WAIT_COMMAND" "$extra" > .ralph/control/inbox/usage-1.json',
    '    fi',
    // FAKE_USAGE_WAIT_SLEEP puts the project to sleep during the wait instead.
    `    if [ "$2" = remaining ] && [ -n "\${FAKE_USAGE_WAIT_SLEEP:-}" ] && [ ! -f ${JSON.stringify(usageCommandFile)} ]; then`,
    `      : > ${JSON.stringify(usageCommandFile)}; ${SLEEP_MARKER}`,
    '      printf \'{"version":1,"since":"2026-11-05T23:00:00.000Z","why":"bedtime"}\' > "$marker"',
    '    fi',
    `    exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    // The token check's own rules are pinned by `ci/bk-log.test.ts`; here it
    // answers FAKE_BK_CHECK_STATUS, and says which token it was handed.
    // `claims/claim-race.test.ts` pins how a lost race is recognised; here it answers
    // what the test says the gate's ticket looked like afterwards.
    // FAKE_CLAIM_RACE="0 1 1" answers the n-th ask with the n-th exit status —
    // 0 lost, 1 unexplained, 3 unreadable — and the last one thereafter.
    '  *claim-race.ts)',
    `    asks=$(( $(cat ${JSON.stringify(join(root, 'claim-race.count'))} 2>/dev/null || echo 0) + 1 ))`,
    `    printf '%s' "$asks" > ${JSON.stringify(join(root, 'claim-race.count'))}`,
    '    set -- ${FAKE_CLAIM_RACE:-1}; [ "$asks" -le $# ] && code="${!asks}" || code="${!#}"',
    '    case "$code" in',
    '      0) echo "lost the claim race for #1 to rafa (labeled rafa-wip)" ;;',
    '      1) echo "#1 is not claimed by another loop" ;;',
    '      3) echo "could not tell whether #1 was claimed by another loop: gh: API rate limit exceeded" ;;',
    '    esac',
    '    exit "$code" ;;',
    // FAKE_BK_CHECK_OUTAGES=<n>: the first n checks could not ask Buildkite and
    // exit FAKE_BK_CHECK_OUTAGE_STATUS (75; 124 is the supervisor's timeout).
    '  *bk-log.ts)',
    '    if [ -n "${FAKE_BK_CHECK_OUTAGES:-}" ]; then',
    `      bk_checks=$(( $(cat ${JSON.stringify(join(root, 'bk-checks.count'))} 2>/dev/null || echo 0) + 1 ))`,
    `      printf '%s' "$bk_checks" > ${JSON.stringify(join(root, 'bk-checks.count'))}`,
    '      if [ "$bk_checks" -le "$FAKE_BK_CHECK_OUTAGES" ]; then echo "bk-log: Buildkite unreachable: ECONNREFUSED Bearer ${RALPH_BUILDKITE_READ_TOKEN:-}${RALPH_BUILDKITE_RETRY_TOKEN:-}" >&2; exit "${FAKE_BK_CHECK_OUTAGE_STATUS:-75}"; fi',
    '    fi',
    '    if [ "${FAKE_BK_CHECK_STATUS:-0}" = 0 ]; then echo "bk-log: Buildkite token ok, read-only (read_builds)"; else echo "bk-log: the Buildkite token is not read-only (write_builds); refusing to use it" >&2; fi',
    '    exit ${FAKE_BK_CHECK_STATUS:-0} ;;',
    // FAKE_BUDGET_TRIP=<tokens> trips the cap once, at the first guard — or at
    // the FAKE_BUDGET_TRIP_ON-th: the marker is the supervisor's whole
    // interface to the real guard.
    // FAKE_BUDGET_STDERR is a line the guard complains with.
    '  *iteration-budget.ts)',
    '    [ -n "${FAKE_BUDGET_STDERR:-}" ] && printf \'%s\\n\' "$FAKE_BUDGET_STDERR" >&2',
    `    guards=$(( $(cat ${JSON.stringify(join(root, 'guards.count'))} 2>/dev/null || echo 0) + 1 ))`,
    `    printf '%s' "$guards" > ${JSON.stringify(join(root, 'guards.count'))}`,
    '    if [ -n "${FAKE_BUDGET_TRIP:-}" ] && [ "$guards" -ge "${FAKE_BUDGET_TRIP_ON:-1}" ] && [ ! -f '
      + JSON.stringify(join(root, 'budget.once'))
      + ' ]; then',
    `      : > ${JSON.stringify(join(root, 'budget.once'))}`,
    '      marker=""; prev=""; limit=""',
    '      for a in "$@"; do [ "$prev" = "--marker" ] && marker="$a"; [ "$prev" = "--limit" ] && limit="$a"; prev="$a"; done',
    '      printf \'{"session":"s","used":%s,"limit":%s}\\n\' "$FAKE_BUDGET_TRIP" "$limit" > "$marker"',
    '      exit 3',
    '    fi',
    '    exit 0 ;;',
    // The plugin host's own behaviour is pinned by `plugins/plugins.test.ts`; what
    // matters here is that the supervisor hands it the SAME events as the
    // durable record, makes no call to it at all when no plugin is enabled,
    // and that a host which cannot run never reaches the loop.
    '  *plugins.ts)',
    // Which list the loop's children are handed: a set RALPH_PLUGINS would shut
    // the host's own list out (#868), so "unset" has to be told from "empty".
    `    [ "$2" = "status" ] && printf 'plugin env run=%s project=%s\\n' "\${RALPH_PLUGINS-unset}" "\${RALPH_PROJECT_PLUGINS-unset}" >> ${JSON.stringify(argvFile)}`,
    '    [ "$2" = "status" ] && printf \'%s\\n\' "${FAKE_PLUGIN_LINE:-Plugins: none}"',
    '    exit ${FAKE_PLUGIN_STATUS:-0} ;;',
    // The real lease tool only when a test asks for it: every `record` pulses
    // it, and the rest of this file has no lease to renew.
    '  *claim-lease.ts)',
    // Where the watcher was told to log, and one line on its stderr, so a
    // test can see both reach the log file rather than /dev/null.
    `    [ "$2 $3" = "heartbeat --watch" ] && printf 'heartbeat-log=%s\\n' "\${RALPH_LEASE_HEARTBEAT_LOG:-}" >> ${JSON.stringify(argvFile)}`,
    `    [ -n "\${REAL_LEASE:-}" ] && exec ${JSON.stringify(REAL_BUN)} "$@"`,
    '    [ "$2 $3" = "heartbeat --watch" ] && echo "fake watcher stderr" >&2',
    '    exit 0 ;;',
    // The control channel's own behaviour is pinned by
    // `loop/controls.test.ts`; what matters here is what the SUPERVISOR does
    // with each of its three verdicts, and that a channel which cannot run
    // never holds or stops a loop. FAKE_CONTROL_HOLDS=<n> holds for the first
    // n polls and continues afterwards — a count rather than a flag, because
    // the supervisor's park loop does different work on its FIRST hold (say,
    // record) than on the ones after it (renew the lease), and only a hold
    // that lasts more than one poll reaches the second.
    // The real sleep reader, which `control_pending` asks once a marker is there.
    '  *project-sleep.ts)',
    `    exec ${JSON.stringify(REAL_BUN)} ${JSON.stringify(join(HARNESS, 'loop/project-sleep.ts'))} "\${@:2}" ;;`,
    // The harness update at start, pinned by its own suite: a current checkout
    // unless FAKE_HARNESS_LINE says otherwise. FAKE_HARNESS_HANG=<s> never
    // answers in time, FAKE_HARNESS_EXIT fails with nothing said.
    // FAKE_HARNESS_SCRIPT is a ralph.sh the update brings in.
    '  *harness-update.ts)',
    '    [ -n "${FAKE_HARNESS_SCRIPT:-}" ] && { cp "$FAKE_HARNESS_SCRIPT" "$3/ralph.sh.new"; mv "$3/ralph.sh.new" "$3/ralph.sh"; }',
    '    [ -n "${FAKE_HARNESS_HANG:-}" ] && exec sleep "$FAKE_HARNESS_HANG"',
    '    [ -n "${FAKE_HARNESS_EXIT:-}" ] && exit "$FAKE_HARNESS_EXIT"',
    `    printf '%b\\n' "\${FAKE_HARNESS_LINE-current\\tv7-abc1234\\t${'a'.repeat(40)}\\t-}"`,
    '    exit 0 ;;',
    // An alert whose sender asks whether it was raised. FAKE_PUSH_MISSES=<n>:
    // the first n reach nobody, and exit 0 all the same, as the real one does.
    '  *push-notification.ts)',
    '    if [[ " $* " == *" --sole-sender "* ]]; then',
    `      missed=$(cat ${JSON.stringify(pushMissesFile)} 2>/dev/null || echo 0)`,
    '      if [ "$missed" -lt "${FAKE_PUSH_MISSES:-0}" ]; then',
    `        printf '%s' "$((missed + 1))" > ${JSON.stringify(pushMissesFile)}`,
    '      else',
    '        echo raised',
    '      fi',
    '    fi',
    '    exit 0 ;;',
    '  *controls.ts)',
    // REAL_CONTROLS runs the real channel on the worktree's own inbox, for the
    // cases that need its rules and the supervisor's together. With
    // FAKE_GATE_ANSWER set (`approve` or `deny`), the first approval hold it
    // answers is then answered, as an operator on the dashboard would, so the
    // supervisor's next poll reads the answer.
    '    if [ -n "${REAL_CONTROLS:-}" ]; then',
    `      ${JSON.stringify(REAL_BUN)} ${JSON.stringify(join(HARNESS, 'loop/controls.ts'))} "\${@:2}"; code=$?`,
    // FAKE_WAKE_ON_HOLD wakes a sleeping project at its first hold, as an
    // operator would from the dashboard.
    `      if [ "$code" -eq 10 ] && [ -n "\${FAKE_WAKE_ON_HOLD:-}" ]; then ${SLEEP_MARKER}; rm -f "$marker"; fi`,
    `      if [ "$code" -eq 10 ] && [ -n "\${FAKE_GATE_ANSWER:-}" ] && [ ! -f ${JSON.stringify(gateAnsweredFile)} ]; then`,
    `        : > ${JSON.stringify(gateAnsweredFile)}`,
    `        printf '{"version":1,"id":"answer-1","command":"%s","why":"from the test"}' "$FAKE_GATE_ANSWER" > .ralph/control/inbox/answer-1.json`,
    '      fi',
    '      exit "$code"',
    '    fi',
    '    [ "$2" = "status" ] && { printf \'%s\\n\' "${FAKE_CONTROL_LINE:-Controls: running}"; exit 0; }',
    // A poll at a phase boundary (`--phase`) answers from its own knobs, so a
    // test can hold or stop there without touching the iteration's checkpoint.
    // FAKE_PHASE_HOLDS=<n> holds for the first n phase polls, and with
    // FAKE_LEASE_PROBE set each of those polls reads the REAL lease store —
    // what another loop deciding whether it may take the ticket would see.
    // FAKE_PHASE_STOP stops there; FAKE_PHASE_STATUS is a channel that broke.
    // FAKE_PHASE_RETRY=<phase> answers the first poll at the boundary after
    // <phase> with an operator's retry of it, once, as `loop/controls.ts` does.
    '    if [[ " $* " == *" --phase "* ]]; then',
    '      if [ -n "${FAKE_PHASE_HOLDS:-}" ]; then',
    `        held=$(cat ${JSON.stringify(phaseHoldsFile)} 2>/dev/null || echo 0)`,
    '        if [ "$held" -lt "$FAKE_PHASE_HOLDS" ]; then',
    `          printf '%s' "$((held + 1))" > ${JSON.stringify(phaseHoldsFile)}`,
    '          if [ -n "${FAKE_LEASE_PROBE:-}" ]; then',
    `            mkdir -p ${JSON.stringify(leaseProbes)}`,
    `            { date +%s%3N; ${JSON.stringify(REAL_BUN)} "\${RALPH_HOME}/claims/claim-lease.ts" status --json; } > ${JSON.stringify(leaseProbes)}/"$held".txt`,
    '          fi',
    '          printf \'%s\\n\' "hold\tpause\tpause after review"',
    '          exit 10',
    '        fi',
    '      fi',
    // FAKE_PHASE_FAILS=<n>: the n phase polls after those holds fail.
    '      if [ -n "${FAKE_PHASE_FAILS:-}" ]; then',
    `        failed=$(cat ${JSON.stringify(controlFailsFile)} 2>/dev/null || echo 0)`,
    '        if [ "$failed" -lt "$FAKE_PHASE_FAILS" ]; then',
    `          printf '%s' "$((failed + 1))" > ${JSON.stringify(controlFailsFile)}`,
    '          exit 137',
    '        fi',
    '      fi',
    '      [ -n "${FAKE_PHASE_STOP:-}" ] && { printf \'%s\\n\' "stop\t${FAKE_PHASE_STOP}\tstop before it opens a PR"; exit 20; }',
    '      [ -n "${FAKE_PHASE_STATUS:-}" ] && { echo "controls: broken"; exit "$FAKE_PHASE_STATUS"; }',
    `      if [ -n "\${FAKE_PHASE_RETRY:-}" ] && [[ " $* " == *" --after \${FAKE_PHASE_RETRY} "* ]] && [ ! -f ${JSON.stringify(phaseRetryFile)} ]; then`,
    `        : > ${JSON.stringify(phaseRetryFile)}`,
    '        printf \'%s\\n\' "retry\t${FAKE_PHASE_RETRY}\tnew reviewer model"',
    '        exit 30',
    '      fi',
    '      printf \'%s\\n\' "continue\t-\tnothing is holding this loop"',
    '      exit 0',
    '    fi',
    '    if [ -n "${FAKE_CONTROL_HOLDS:-}" ]; then',
    `      held=$(cat ${JSON.stringify(controlOnceFile)} 2>/dev/null || echo 0)`,
    '      if [ "$held" -lt "$FAKE_CONTROL_HOLDS" ]; then',
    `        printf '%s' "$((held + 1))" > ${JSON.stringify(controlOnceFile)}`,
    '        printf \'%s\\n\' "${FAKE_CONTROL_HOLD_LINE:-hold\thold\tan operator paused this loop}"',
    '        exit 10',
    '      fi',
    '    fi',
    // FAKE_CONTROL_FAILS=<n>: once the holds are spent, the next n polls fail
    // with FAKE_CONTROL_FAIL_STATUS (1) and no verdict, as a crashed poll does.
    // FAKE_CONTROL_HOLD_AGAIN=<n> then holds n polls more, and
    // FAKE_CONTROL_FAILS_AGAIN=<n> fails n after those: a second episode.
    '    if [ -n "${FAKE_CONTROL_FAILS:-}" ]; then',
    `      failed=$(cat ${JSON.stringify(controlFailsFile)} 2>/dev/null || echo 0)`,
    '      again=$(( FAKE_CONTROL_FAILS + ${FAKE_CONTROL_HOLD_AGAIN:-0} ))',
    '      if [ "$failed" -lt "$(( again + ${FAKE_CONTROL_FAILS_AGAIN:-0} ))" ]; then',
    `        printf '%s' "$((failed + 1))" > ${JSON.stringify(controlFailsFile)}`,
    '        if [ "$failed" -ge "$FAKE_CONTROL_FAILS" ] && [ "$failed" -lt "$again" ]; then',
    '          printf \'%s\\n\' "${FAKE_CONTROL_HOLD_LINE:-hold\thold\tan operator paused this loop}"',
    '          exit 10',
    '        fi',
    // Bun prints the source around a syntax error before the line naming it.
    '        printf \'%s\\n\' "12 | const root = ;" "controls: ENOSPC: no space left on device" >&2',
    '        exit "${FAKE_CONTROL_FAIL_STATUS:-1}"',
    '      fi',
    '    fi',
    // FAKE_CONTROL_STOP_FROM=<n>: polls before the n-th continue, and the
    // n-th and later stop — the shape of a stop that arrives while the loop
    // is somewhere other than its checkpoint.
    '    if [ -n "${FAKE_CONTROL_STOP_FROM:-}" ]; then',
    `      polls=$(( $(cat ${JSON.stringify(controlPollsFile)} 2>/dev/null || echo 0) + 1 ))`,
    `      printf '%s' "$polls" > ${JSON.stringify(controlPollsFile)}`,
    '      if [ "$polls" -ge "$FAKE_CONTROL_STOP_FROM" ]; then',
    '        printf \'%s\\n\' "stop\tblocked\tstopped from the dashboard"',
    '        exit 20',
    '      fi',
    '    fi',
    '    printf \'%s\\n\' "${FAKE_CONTROL_VERDICT:-continue\t-\tnothing is holding this loop}"',
    '    exit ${FAKE_CONTROL_STATUS:-0} ;;',
    // A role's secret checker, for the fake gate-scoped credential below: the
    // check passing or failing is the supervisor's decision to make, so the
    // checker itself is a stub with an exit code a test can set.
    '  *fake-check.ts) printf \'fake-check: ok\\n\'; exit ${FAKE_CHECK_STATUS:-0} ;;',
    // The clerk's two token checks (felipearos/ralph#317, #318), stubbed the
    // same way: whether the supervisor hands the tokens on is under test here,
    // and `clerk/slack.test.ts` and `clerk/jira.test.ts` pin the checks.
    '  *clerk/slack.ts|*clerk/jira.ts) printf \'clerk-check: ok\\n\'; exit 0 ;;',
    // The sentinel's Sentry token check, stubbed likewise; FAKE_SENTINEL_CHECK_STATUS
    // refuses the token the way a revoked or under-scoped one is refused.
    '  *sentinel/credentials.ts) printf \'sentinel-check: ok\\n\'; exit ${FAKE_SENTINEL_CHECK_STATUS:-0} ;;',
    // The real speed ledger only when a test asks for it, like the lease:
    // two writes per iteration in every test would be load for nothing.
    `  *speed.ts) [ -n "\${REAL_SPEED:-}" ] && exec ${JSON.stringify(REAL_BUN)} "$@"; exit 0 ;;`,
    // Who holds Resume work's ticket now (#281), whose reads
    // `claims/resume-holder.test.ts` pins: FAKE_RESUME_HOLDER is its line as
    // printed, FAKE_RESUME_HOLDER_EXIT a failed read. Unset, it prints nothing,
    // which the supervisor reads as unknown and resumes as it always did.
    '  *resume-holder.ts)',
    '    [ -n "${FAKE_RESUME_HOLDER:-}" ] && printf \'%s\\n\' "$FAKE_RESUME_HOLDER"',
    '    exit ${FAKE_RESUME_HOLDER_EXIT:-0} ;;',
    // The park sweep (#775), whose own behaviour `claims/park-probe.test.ts` pins:
    // here it only has to be called, and to be harmless however it ends.
    // REAL_PARK_SWEEP runs real bun on the scratch harness, which carries no
    // `claims/park-probe.ts` — a missing file; FAKE_PARK_SWEEP_CRASH dies on a signal.
    // The park of a PR the iteration could not move, pinned by
    // `claims/park-blocked-pr.test.ts`: FAKE_PARK_BLOCKED=1 parks it. Unset, it
    // refuses, which is the backoff as it was.
    '  *park-blocked-pr.ts)',
    '    [ -n "${FAKE_PARK_BLOCKED:-}" ] && { echo "park-blocked-pr: parked"; exit 0; }',
    '    echo "park-blocked-pr: not parked"; exit 1 ;;',
    // A pr-medic's spent backoff (#940), pinned by `pr-medic/put-down.test.ts`.
    // FAKE_PUT_DOWN="75 0" answers the n-th call with the n-th exit status, the
    // last one thereafter; FAKE_PUT_DOWN_SCRIPT runs that script for real. Unset,
    // it refuses, which is the halt as it was.
    '  *put-down.ts)',
    `    [ -n "\${FAKE_PUT_DOWN_SCRIPT:-}" ] && exec ${JSON.stringify(REAL_BUN)} "$FAKE_PUT_DOWN_SCRIPT"`,
    `    downs=$(( $(cat ${JSON.stringify(join(root, 'put-down.count'))} 2>/dev/null || echo 0) + 1 ))`,
    `    printf '%s' "$downs" > ${JSON.stringify(join(root, 'put-down.count'))}`,
    '    set -- ${FAKE_PUT_DOWN:-1}; [ "$downs" -le $# ] && code="${!downs}" || code="${!#}"',
    '    echo "put-down: status $code"; exit "$code" ;;',
    // A coder's spent backoff (#1413), pinned by `claims/block-spent-ticket.test.ts`.
    // FAKE_BLOCK_SPENT_HANG never answers, FAKE_BLOCK_SPENT_STATUS is its exit.
    // Unset, it leaves the label.
    '  *block-spent-ticket.ts)',
    '    [ -n "${FAKE_BLOCK_SPENT_HANG:-}" ] && exec sleep 600',
    '    echo "block-spent-ticket: status ${FAKE_BLOCK_SPENT_STATUS:-1}"; exit "${FAKE_BLOCK_SPENT_STATUS:-1}" ;;',
    // The merge hand-off sweep, pinned by `claims/merge-handoff.test.ts`: here
    // it only has to be called for a project that hands off, and be harmless.
    '  *merge-handoff.ts)',
    '    echo "merge-handoff: swept"',
    '    exit ${FAKE_HANDOFF_SWEEP_STATUS:-0} ;;',
    '  *park-probe.ts)',
    `    [ -n "\${REAL_PARK_SWEEP:-}" ] && exec ${JSON.stringify(REAL_BUN)} "$@"`,
    '    [ -n "${FAKE_PARK_SWEEP_CRASH:-}" ] && kill -SEGV $$',
    '    echo "park-probe: swept, nothing due"',
    '    exit ${FAKE_PARK_SWEEP_STATUS:-0} ;;',
    // The plan usage stop, whose verdicts `usage/usage-stop.test.ts` pins: here
    // FAKE_USAGE_STOP answers the n-th check with the n-th of its `|`-separated
    // lines (`\t` between fields), and `run` after the last — a stop that
    // clears is a sequence that ends.
    // The auto model updates (#851), pinned for real by `models/model-updates.test.ts`:
    // FAKE_MODEL_UPDATES is what it printed, FAKE_MODEL_UPDATES_STATUS a run
    // that failed with a reason on stderr.
    '  *model-updates.ts)',
    '    [ -n "${FAKE_MODEL_UPDATES_STATUS:-}" ] && { echo "model-updates: cannot read models.json" >&2; exit "$FAKE_MODEL_UPDATES_STATUS"; }',
    '    [ -n "${FAKE_MODEL_UPDATES:-}" ] && printf \'%s\\n\' "$FAKE_MODEL_UPDATES"',
    '    exit 0 ;;',
    '  *usage-stop.ts)',
    `    stops=$(( $(cat ${JSON.stringify(join(root, 'usage-stop.count'))} 2>/dev/null || echo 0) + 1 ))`,
    `    printf '%s' "$stops" > ${JSON.stringify(join(root, 'usage-stop.count'))}`,
    '    answer="$(printf \'%s\\n\' "${FAKE_USAGE_STOP:-}" | awk -F"|" -v n="$stops" \'{print $n}\')"',
    '    printf \'%b\\n\' "${answer:-run\\t0\\t-\\tno usage stop}"',
    '    exit 0 ;;',
    // The push fence, pinned by `loop/push-fence.test.ts`, run for real; FAKE_PUSH_FENCE_BROKEN is a bun that failed.
    `  *push-fence.ts) [ -n "\${FAKE_PUSH_FENCE_BROKEN:-}" ] && exit 1; exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    // The account choice, pinned by `runners/claude-account.test.ts`, run for real.
    `  *claude-account.ts) exec ${JSON.stringify(REAL_BUN)} "$@" ;;`,
    'esac',
    // FAKE_GATE_SCRIPT=<path> runs that script, for real, in place of the
    // coder's gate (#316): a gate on the real runner, asked by the real
    // supervisor, with the gate's own arguments. FAKE_GATE_SCRIPT_NO_OUTCOME
    // runs it as a supervisor from before #316 would, with no outcome path.
    // FAKE_GATE_SCRIPT_FOR=<path under the harness> stands it in for that
    // gate instead, such as `reviewer/gate.ts` (#317).
    'case "$1" in */"${FAKE_GATE_SCRIPT_FOR:-frontier-gate.ts}") gate_stand_in=1 ;; *) gate_stand_in= ;; esac',
    'if [ -n "${FAKE_GATE_SCRIPT:-}" ] && [ -n "$gate_stand_in" ]; then',
    '  shift',
    '  [ -n "${FAKE_GATE_SCRIPT_NO_OUTCOME:-}" ] && unset RALPH_GATE_OUTCOME_FILE',
    `  exec ${JSON.stringify(REAL_BUN)} "$FAKE_GATE_SCRIPT" "$@"`,
    'fi',
    // Whether the supervisor asked the blocking gate to sweep too (#775).
    `[ -n "\${RALPH_PARK_SWEEP_IN_GATE:-}" ] && printf 'gate park-sweep-in-gate=%s\\n' "$RALPH_PARK_SWEEP_IN_GATE" >> ${JSON.stringify(argvFile)}`,
    // Every gate call records whether the gate-scoped credential reached it:
    // written here, in the gate's own process, so a fence that leaked to the
    // iteration instead cannot be mistaken for one that worked.
    `printf 'gate secret=%s\\n' "\${FAKE_GATE_TOKEN:-}" >> ${JSON.stringify(argvFile)}`,
    // The sentinel's gate records only WHETHER its token arrived, never the
    // value: a test asserting the value appears nowhere reads this file too.
    `case "$1" in *sentinel/gate.ts) if [ -n "\${RALPH_SENTINEL_SENTRY_TOKEN:-}" ]; then t=set; else t=unset; fi; printf 'gate sentry-token=%s\\n' "$t" >> ${JSON.stringify(argvFile)} ;; esac`,
    // A PostHog sentinel's token (#163), the same way.
    `case "$1" in *sentinel/gate.ts) if [ -n "\${RALPH_SENTINEL_POSTHOG_TOKEN:-}" ]; then t=set; else t=unset; fi; printf 'gate posthog-token=%s\\n' "$t" >> ${JSON.stringify(argvFile)} ;; esac`,
    // The ci-doctor's retry token likewise: set or unset, never the value (#759).
    `case "$1" in *ci-doctor/gate.ts) if [ -n "\${RALPH_BUILDKITE_RETRY_TOKEN:-}" ]; then t=set; else t=unset; fi; printf 'gate retry-token=%s\\n' "$t" >> ${JSON.stringify(argvFile)} ;; esac`,
    // And an acting verifier's read token (#606), the same way.
    `case "$1" in *verifier/gate.ts) if [ -n "\${RALPH_BUILDKITE_READ_TOKEN:-}" ]; then t=set; else t=unset; fi; printf 'gate buildkite-token=%s\\n' "$t" >> ${JSON.stringify(argvFile)} ;; esac`,
    // How every answer below is given (#325): `gateAnswer` encodes a line and,
    // after OUTCOME_MARK, the outcome file the gate writes with it (`\n`
    // between the file's lines). The line is printed, `\n` inside it printing
    // a second one; the file is written only when the supervisor named one. An answer
    // without the mark writes no file, as a gate from before #316 writes none.
    'answer_gate() {',
    `  case "$1" in *${OUTCOME_MARK}*) ;; *) printf '%b\\n' "$1"; return ;; esac`,
    `  printf '%b\\n' "\${1%%${OUTCOME_MARK}*}"`,
    '  if [ -n "${RALPH_GATE_OUTCOME_FILE:-}" ]; then',
    `    printf '%b' "\${1#*${OUTCOME_MARK}}" > "$RALPH_GATE_OUTCOME_FILE"`,
    '  fi',
    '}',
    // FAKE_GATE_BROKEN_UNTIL=<n>: the first n gate calls never reach a verdict,
    // the way a spawn failure does not — the message is the one loggd's rafa
    // took on 2026-10-07 — and the (n+1)-th answers normally. Exit 2 is what
    // `frontier/frontier-gate.ts` itself uses for "it threw"; a real `ETXTBSY` is the
    // shell's own status, and the supervisor treats every non-verdict exit
    // alike, so one stands in for both.
    // FAKE_GATE_BROKEN_EVERY_OTHER breaks every second ask instead, which is
    // the only shape that can tell a streak counted per ask from one counted
    // for the whole run.
    'if [ "${1##*/}" = frontier-gate.ts ] &&'
      + ' { [ -n "${FAKE_GATE_BROKEN_UNTIL:-}" ] || [ -n "${FAKE_GATE_BROKEN_EVERY_OTHER:-}" ]; }; then',
    `  asked=$(( $(cat ${JSON.stringify(gateBrokenFile)} 2>/dev/null || echo 0) + 1 ))`,
    `  printf '%s' "$asked" > ${JSON.stringify(gateBrokenFile)}`,
    '  if [ "$asked" -le "${FAKE_GATE_BROKEN_UNTIL:-0}" ] ||'
      + ' { [ -n "${FAKE_GATE_BROKEN_EVERY_OTHER:-}" ] && [ $((asked % 2)) -eq 1 ]; }; then',
    // FAKE_GATE_STOP_ON_BREAK drops an operator's stop into the inbox as it
    // breaks, which is how a stop ARRIVES DURING the retry wait rather than at
    // a checkpoint the supervisor was already standing on.
    '    if [ -n "${FAKE_GATE_STOP_ON_BREAK:-}" ]; then',
    '      mkdir -p .ralph/control/inbox',
    '      printf \'{"version":1,"id":"stop-1","command":"stop","stop":"completed","why":"that is enough for tonight"}\''
      + ' > .ralph/control/inbox/stop-1.json',
    '    fi',
    "    printf 'ETXTBSY: text file is busy, posix_spawn %s\\n' \"'bun'\" >&2",
    '    exit 2',
    '  fi',
    'fi',
    // Every coder or clerk gate call records whether the supervisor named an
    // outcome file for it (#316): set or unset, never the path.
    'if [ "${1##*/}" = frontier-gate.ts ] || [ "${1##*/}" = gate.ts ]; then',
    '  if [ -n "${RALPH_GATE_OUTCOME_FILE:-}" ]; then t=set; else t=unset; fi',
    `  printf 'gate outcome-file=%s\\n' "$t" >> ${JSON.stringify(argvFile)}`,
    // And the poll count a resumed wait hands it (#759), so a test can see
    // the count the supervisor took from a secret re-read's `poll` field.
    `  printf 'gate polls=%s\\n' "\${RALPH_GATE_POLLS:-unset}" >> ${JSON.stringify(argvFile)}`,
    'fi',
    // FAKE_GATE_REMOVES=<path> deletes that file when the coder gate is asked:
    // a dotenv secrets file that goes away after the startup checks read it
    // and before the turn's own probe does (#49).
    'if [ -n "${FAKE_GATE_REMOVES:-}" ] && [ "${1##*/}" = frontier-gate.ts ]; then rm -f "$FAKE_GATE_REMOVES"; fi',
    // FAKE_GATE_SEES_HELD: each coder gate call logs the verdict record as it
    // stood when the gate was asked (#771), so a test can tell what the
    // supervisor cleared or kept BEFORE the next answer, not only at the end.
    'if [ -n "${FAKE_GATE_SEES_HELD:-}" ] && [ "${1##*/}" = frontier-gate.ts ]; then',
    `  held="$(tr -d ' \\n' < "\${RALPH_GATE_VERDICT_STORE:-.ralph/logs/gate-verdict.json}" 2>/dev/null)"`,
    `  printf 'gate held=%s\\n' "\${held:-none}" >> ${JSON.stringify(argvFile)}`,
    'fi',
    // FAKE_GATE_SEQUENCE answers the coder gate's n-th call with the n-th of its
    // `|`-separated answers, and with the default after the last (#771): a
    // hold, its release and the verdict's return are three answers in a row.
    // `\n` inside one prints a second line; one starting `STOP:` drops an
    // operator's stop into the inbox first, so a run can end without a session.
    'if [ -n "${FAKE_GATE_SEQUENCE:-}" ] && [ "${1##*/}" = frontier-gate.ts ]; then',
    `  seq_calls=$(( $(cat ${JSON.stringify(join(root, 'gate.seq'))} 2>/dev/null || echo 0) + 1 ))`,
    `  printf '%s' "$seq_calls" > ${JSON.stringify(join(root, 'gate.seq'))}`,
    '  answer="$(printf \'%s\\n\' "$FAKE_GATE_SEQUENCE" | awk -F"|" -v n="$seq_calls" \'{print $n}\')"',
    '  if [ -n "$answer" ]; then',
    '    case "$answer" in',
    '      STOP:*)',
    '        mkdir -p .ralph/control/inbox',
    '        printf \'{"version":1,"id":"stop-1","command":"stop","stop":"completed","why":"that is enough for tonight"}\''
      + ' > .ralph/control/inbox/stop-1.json',
    '        answer="${answer#STOP:}" ;;',
    '    esac',
    '    answer_gate "$answer"',
    '    exit 0',
    '  fi',
    'fi',
    // FAKE_GATE_FIRST_OUTPUT replaces the gate's answer on its first call only,
    // the coder's gate or the clerk's (`clerk/gate.ts`).
    `if [ -n "\${FAKE_GATE_FIRST_OUTPUT:-}" ] && { [ "\${1##*/}" = frontier-gate.ts ] || [ "\${1##*/}" = gate.ts ]; } && [ ! -f ${JSON.stringify(gateOnceFile)} ]; then`,
    `  : > ${JSON.stringify(gateOnceFile)}`,
    '  answer_gate "$FAKE_GATE_FIRST_OUTPUT"',
    '  exit 0',
    'fi',
    // FAKE_GATE_NTH=<n> answers FAKE_GATE_NTH_OUTPUT on the gate's n-th call
    // only, counted in a file: a hand-back that comes after an iteration (#759).
    'if [ -n "${FAKE_GATE_NTH:-}" ] && { [ "${1##*/}" = frontier-gate.ts ] || [ "${1##*/}" = gate.ts ]; }; then',
    `  gate_calls=$(( $(cat ${JSON.stringify(join(root, 'gate.calls'))} 2>/dev/null || echo 0) + 1 ))`,
    `  printf '%s' "$gate_calls" > ${JSON.stringify(join(root, 'gate.calls'))}`,
    '  [ "$gate_calls" = "$FAKE_GATE_NTH" ] && { answer_gate "$FAKE_GATE_NTH_OUTPUT"; exit 0; }',
    'fi',
    // Unset, the answer is work on frontier ticket #1, as the coder's gate
    // gives it: its line and its outcome file.
    `answer_gate "\${FAKE_GATE_OUTPUT:-${DEFAULT_GATE_ANSWER.replace(/\\/g, '\\\\')}}"`,
    'exit ${FAKE_GATE_STATUS:-0}',
  ]);

  return { root, home, bin, argv: () => readFileSync(argvFile, 'utf8').split('\n').filter(Boolean) };
}

export interface Run {
  status: number;
  stdout: string;
  /** The preflight guards refuse on stderr, before anything reaches the log. */
  stderr: string;
  argv: string[];
  supervisorLogs: string[];
}

// Fake Doppler owns the fixture credentials. CI's backup URL and a developer's
// shell environment must not become inputs to these subprocess tests.
export const supervisorEnvironment = (work: ReturnType<typeof scratchWorktree>): NodeJS.ProcessEnv => ({
  ...process.env,
  DATABASE_URL: undefined,
  SUPABASE_DB_URL: undefined,
  DATABASE_DIRECT_URL: undefined,
  NEXT_PUBLIC_SUPABASE_URL: undefined,
  // Plugins are off unless a test turns one on: that is the default under test.
  RALPH_PLUGINS: undefined,
  // No Buildkite token unless a test's fake secrets scope holds one.
  RALPH_BUILDKITE_READ_TOKEN: undefined,
  BUILDKITE_API_TOKEN: undefined,
  // Never the ledger of the checkout running this suite, nor of a live loop.
  RALPH_SPEED_DIR: join(work.root, '..', 'speed'),
  // The gate verdict record is the scratch worktree's own unless a test says
  // otherwise, and the hold budget is the default (#771).
  RALPH_GATE_VERDICT_STORE: undefined,
  RALPH_GATE_HOLD_BUDGET_HOURS: undefined,
  PATH: `${work.bin}:${process.env.PATH ?? ''}`,
});

export const runSupervisor = (
  work: ReturnType<typeof scratchWorktree>,
  args: string[],
  env: Record<string, string> = {},
): Run => {
  const result = spawnSync('bash', [join(work.home, 'ralph.sh'), ...args], {
    cwd: work.root,
    encoding: 'utf8',
    env: { ...supervisorEnvironment(work), ...env },
    timeout: 30_000,
  });
  return {
    status: result.status ?? -1,
    stdout: result.stdout,
    stderr: result.stderr,
    argv: work.argv(),
    supervisorLogs: readdirSync(join(work.root, '.ralph', 'logs')).filter((f) =>
      f.startsWith('supervisor-'),
    ),
  };
};

export const gateCalls = (argv: string[]): string[] =>
  argv.filter((line) => line.includes('frontier/frontier-gate.ts'));

/**
 * A loop's worktree does not update itself, and a stale one fails as anything
 * but staleness — the second loop's once sat three commits behind with no
 * `frontier/frontier-gate.ts` in it, so the gate died on a missing file. These pin the
 * one state that is refused, and the three that are not.
 */

/** What each turn found at its start: `present` means a park hand-off leaked into it (#776). */
export const parkAtStart = (run: Run): string[] =>
  run.argv.filter((l) => l.startsWith('claude block-park-at-start=')).map((l) => l.slice('claude block-park-at-start='.length));
