/**
 * Which test files each `vitest --shard=<n>/<count>` runs.
 *
 * CI splits the suite over jobs (.github/workflows/ci.yml). Vitest's own split
 * gives every shard the same number of files, in an order set by a hash of their
 * paths; but 41 of the 602 files are five sixths of the suite's time, so
 * where those land decides how long the longest job takes. This splits by time: the
 * heaviest file first, each to the shard with the least so far.
 *
 * The seconds are what a file took on GitHub's 4-core runner (the mean of five
 * full runs on 2026-12-22). They need not be exact, and a file missing here
 * counts as one second: a stale figure makes a shard longer, never drops a
 * test. Refresh them when one shard is regularly minutes behind the others, and
 * leave out a plugin's suites: the core names no plugin
 * (plugins/plugin-boundary.test.ts).
 */
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

export const SECONDS: Readonly<Record<string, number>> = {
  // 220 s, counted twice: it draws two pages at once in Chromium and so takes
  // two of the runner's cores while the other files take one.
  "dashboard/demo/click-through.e2e.test.ts": 440,
  "ralph-gate.test.ts": 122,
  "dashboard/remote/bridge.test.ts": 110,
  "ralph-identity.test.ts": 99,
  "runners/delegate.test.ts": 74,
  "ralph-preflight.test.ts": 66,
  "end-to-end.test.ts": 64,
  "dashboard/remote/relay.test.ts": 64,
  "ralph-usage.test.ts": 61,
  "ralph-phases.test.ts": 55,
  "ralph-gate-verdict.test.ts": 55,
  "ralph-orchestrator.test.ts": 54,
  "dashboard/agents-http.test.ts": 47,
  "ralph-gate-outcome.test.ts": 42,
  // The phone suite, one file per screen (#1155): what each took on CI on
  // 2026-12-26, its build of the demo not counted. Frame, loop, backlog, usage,
  // intake and evals gained tests after that run, and are scaled by their number of tests.
  // Factory accounts and notifications came after it too: estimates, from their number of tests.
  // Intake's was scaled again for Métricas (#1072), by the time its tests take on one host.
  "dashboard/demo/phone/tickets.e2e.test.ts": 211,
  "dashboard/demo/phone/agents.e2e.test.ts": 204,
  "dashboard/demo/phone/loop.e2e.test.ts": 300,
  "dashboard/demo/phone/frame.e2e.test.ts": 194,
  "dashboard/demo/phone/evals.e2e.test.ts": 196,
  "dashboard/demo/phone/factory.e2e.test.ts": 138,
  "dashboard/demo/phone/gallery.e2e.test.ts": 134,
  "dashboard/demo/phone/intake.e2e.test.ts": 130,
  "dashboard/demo/phone/backlog.e2e.test.ts": 126,
  "dashboard/demo/phone/ci.e2e.test.ts": 107,
  "dashboard/demo/phone/notifications.e2e.test.ts": 106,
  "dashboard/demo/phone/ownership.e2e.test.ts": 103,
  "dashboard/demo/phone/usage.e2e.test.ts": 92,
  "dashboard/demo/phone/factory-automations.e2e.test.ts": 86,
  "dashboard/demo/phone/learnings.e2e.test.ts": 75,
  "dashboard/demo/phone/factory-accounts.e2e.test.ts": 60,
  "dashboard/demo/phone/factory-notifications.e2e.test.ts": 55,
  "dashboard/demo/phone/reconciliation.e2e.test.ts": 43,
  "dashboard/demo/phone/settings-changes.e2e.test.ts": 42,
  // Its tests of #1041 came later: an estimate, from a run on a loop's host.
  "dashboard/demo/phone/settings-gates.e2e.test.ts": 40,
  // An estimate, from a run beside the Gates suite's on a loop's host (#1042).
  "dashboard/demo/phone/settings-worktrees.e2e.test.ts": 40,
  "dashboard/demo/phone/settings-agents.e2e.test.ts": 29,
  "dashboard/demo/phone/pages.e2e.test.ts": 27,
  "dashboard/demo/phone/labels.e2e.test.ts": 27,
  "dashboard/demo/phone/settings-general.e2e.test.ts": 25,
  // Estimates, from a run of both on a loop's host (#1044).
  "dashboard/demo/phone/settings-connectors.e2e.test.ts": 24,
  "dashboard/demo/phone/settings-prompts.e2e.test.ts": 12,
  // 39 s on CI before the cases behind a login (#859) and those whose session
  // ends (#860), scaled by their share of the file's time on a loop's host.
  "dashboard/remote/remote-ui.e2e.test.ts": 106,
  "backtest/backtest-score.test.ts": 36,
  "dashboard/chat-ui.e2e.test.ts": 35,
  "loop/push-notification.test.ts": 31,
  "loop/inspect.test.ts": 25,
  // Measured on a loop's host (#858): it starts the remote preview twice.
  "dashboard/app-worker.e2e.test.ts": 38,
  // Measured on a loop's host (#872): it starts the remote preview once.
  "dashboard/push-alerts.e2e.test.ts": 30,
  // Measured on a loop's host (#926): one browser flow over real clones.
  "dashboard/project-repos.e2e.test.ts": 25,
  "ralph-config.test.ts": 21,
  "triage/triage-apply.test.ts": 20,
  "dashboard/remote/e2e.test.ts": 20,
  "review/ui-shots.test.ts": 18,
  "dashboard/lifecycle-http.test.ts": 18,
  // Measured on a loop's host: its cases wait side by side since #777, and the
  // five runs above are from before that.
  "runners/opencode-run.test.ts": 16,
  "frontier/frontier-gate.test.ts": 16,
  "fake-gh/fake-gh.test.ts": 16,
  "dashboard/dev.test.ts": 15,
  "pr-medic/push.test.ts": 14,
  "start.test.ts": 13,
  "loop/controls.test.ts": 12,
  "loop/preflight.test.ts": 10,
  "evals/evals-set-cli.test.ts": 10,
  "dashboard/server.test.ts": 10,
  "records/publish-learning.test.ts": 9,
  "dashboard/remote/static-build.test.ts": 9,
  "dashboard/onboarding-http.test.ts": 9,
  "test-support/test-ralph-logs.global.test.ts": 8,
  "dashboard/cold-load.e2e.test.ts": 8,
  "claims/claim-lease.test.ts": 8,
};

const secondsOf = (path: string): number => SECONDS[path] ?? 1;

/** Heaviest first, then by path, so every shard's process works out the same split. */
const heaviestFirst = (a: string, b: string): number => secondsOf(b) - secondsOf(a) || (a < b ? -1 : a > b ? 1 : 0);

/** The `paths` that shard `index` of `count` runs (`index` from 1), heaviest first. */
export function shardOf(paths: readonly string[], index: number, count: number): string[] {
  const shards = Array.from({ length: count }, () => ({ seconds: 0, paths: [] as string[] }));
  for (const path of [...paths].sort(heaviestFirst)) {
    const lightest = shards.reduce((least, shard) => (shard.seconds < least.seconds ? shard : least));
    lightest.paths.push(path);
    lightest.seconds += secondsOf(path);
  }
  return shards[index - 1]?.paths ?? [];
}

/** Vitest's own sequencer, but for a sharded run. */
export class ShardSequencer extends BaseSequencer {
  private pathOf(file: TestSpecification): string {
    return relative(this.ctx.config.root, file.moduleId).replaceAll("\\", "/");
  }

  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { shard } = this.ctx.config;
    if (!shard) return files;
    const mine = new Set(shardOf(files.map((file) => this.pathOf(file)), shard.index, shard.count));
    return files.filter((file) => mine.has(this.pathOf(file)));
  }

  /** A long file started last leaves the other workers idle, and a CI runner has no timings cached. */
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    if (!this.ctx.config.shard) return super.sort(files);
    return [...files].sort((a, b) => heaviestFirst(this.pathOf(a), this.pathOf(b)));
  }
}
