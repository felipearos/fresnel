/**
 * The demo's onboarding projects (#104): `new-docs`, seeded but not set up
 * yet, and any project the operator adds. Until its `setup` edit a project
 * runs nothing — the facts here are the empty read the live adapter gives a
 * folder without `.ralph/config.json` — and from then on the crew engine
 * runs it from a small `CrewSpec`.
 *
 * Browser-safe on purpose, as `world.ts`: it imports only `../contracts`,
 * erased types and the demo's own browser-safe modules.
 */
import type { FrontierView, ProjectView, RuntimeSnapshot } from "../contracts";
import type { CrewSpec } from "./crew";
import { stamperOf } from "./sim";
import type { DemoProjectFacts } from "./world";

/** The seeded project nobody has set up yet: a small documentation site. */
export const NEW_DOCS_ID = "new-docs";

/** Made-up work on a documentation site. Fictional by house rule 5: no real repo, person or company. */
const DOCS_TITLES: readonly string[] = [
  "Add a search box to the docs sidebar",
  "Fix broken anchors on the configuration page",
  "Add a copy button to every code block",
  "Show the page's last-updated date in the footer",
  "Split the getting-started guide into three pages",
  "Add a dark theme that follows the system setting",
  "Redirect the old /guide paths to /docs",
  "Number the steps in the install guide",
  "Add a 'was this page helpful?' widget",
  "Generate the CLI reference from the help text",
  "Warn on a link to a page that does not exist",
  "Add a table of contents to long pages",
];

const DOCS_ERRORS: readonly string[] = [
  "Search index fails to load on a slow connection",
  "Sidebar renders twice after a client-side navigation",
];

const DOCS_TESTS: readonly string[] = [
  "site/links.test.ts > every internal link resolves",
  "site/search.test.ts > finds a page by its heading",
  "site/build.test.ts > renders every page without warnings",
];

/** The small crew an onboarded project runs once set up: one coder and a triager. */
function onboardedSpec(id: string, path: string, repoUrl: string): CrewSpec {
  return {
    id,
    path,
    repoUrl,
    baseBranch: "main",
    tracker: { kind: "github", prefix: "#", link: `${repoUrl}/issues/{n}` },
    titles: DOCS_TITLES,
    errors: DOCS_ERRORS,
    tests: DOCS_TESTS,
    coders: ["ralph"],
    medic: null,
    doctor: null,
    triager: "tria",
    sentinel: null,
    verifier: null,
    initialReady: 4,
    initialUntriaged: 1,
    openBacklogCap: 8,
    firstIssue: 1,
    firstPr: 101,
    firstBuild: 1001,
  };
}

export const NEW_DOCS: CrewSpec = onboardedSpec(NEW_DOCS_ID, "/home/demo/new-docs", "https://github.com/example-org/new-docs");

/** The spec a project the operator added runs from: its own path, its repository or a made-up one. */
export function addedSpec(id: string, path: string, repo: string | null): CrewSpec {
  return onboardedSpec(id, path, repo === null ? `https://github.com/example-org/${id}` : `https://github.com/${repo}`);
}

/** No backlog at all: what the frontier reads for a project no loop works. */
const EMPTY_FRONTIER: FrontierView = {
  ready: [],
  occupied: [],
  specs: [],
  inFlight: [],
  blocked: [],
  gates: [],
  stuck: [],
  tree: [],
  stuckReasons: [],
  untriaged: [],
  triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
  human: [],
  dropped: [],
};

/**
 * A project before its setup: no roster, no loops, no claims and no backlog,
 * the setup reading `needs-setup`. `addedAt` is simulated ms since the world
 * began, `elapsed` how far it has run.
 */
export function needsSetupFacts(spec: CrewSpec, source: ProjectView["source"], addedAt: number, elapsed: number, nowMs: number): DemoProjectFacts {
  const stamp = stamperOf(elapsed, nowMs);
  const now = stamp(elapsed);
  const snapshot: RuntimeSnapshot = {
    roster: [],
    loops: [],
    reconciliation: { orphaned: [], prunable: [] },
    claims: { leases: [], github: [] },
    frontier: { readAt: now, view: EMPTY_FRONTIER, problem: null, prs: [] },
    tracker: spec.tracker,
    plugins: [],
  };
  return {
    project: { id: spec.id, path: spec.path, addedAt: stamp(addedAt), source },
    snapshot,
    controls: {},
    setup: { project: spec.id, status: "needs-setup", baseBranch: spec.baseBranch, pr: null },
    sleep: { asleep: false, since: null, why: null, by: null, until: null, problem: null },
    ciStore: null,
    notifications: {},
    sentinel: null,
    reviewer: null,
  };
}
