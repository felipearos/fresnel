/**
 * The dashboard's pure modules the loops themselves import, which every copy
 * of the harness that leaves `dashboard/` out must still carry:
 * `loop/project-sleep.ts`, which every control poll reads, takes the host's
 * Time zone setting and the wake-time grammar from them (#133), and the
 * settings file's reader needs the memory limit's rule (#957). Without them
 * a staged iteration dies at its first poll.
 *
 * A leaf module on purpose: the test fixtures import this list, and importing
 * it from `trial-sandbox.ts` would make every module that file reaches
 * "related" to every suite built on the fixture.
 */
export const STAGED_DASHBOARD_MODULES: ReadonlySet<string> = new Set([
  "dashboard/host-settings.ts",
  "dashboard/loop-memory.ts",
  "dashboard/ui/host-settings-model.ts",
  "dashboard/ui/wake-time.ts",
]);
