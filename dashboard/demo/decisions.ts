/**
 * The demo's decision for every route-table row (#301), in one mapping the
 * compiler checks: a row the table gains is a type error here until the demo
 * says whether it answers it, the way `RouteWorld` makes every world decide.
 *
 * A row is answered or refused. A refusal carries the reason the visitor
 * reads (#106): the shell shows a failed write's `message`, so it says what
 * the live route would have done that a simulation in a browser cannot, not
 * just that it is refused. `FALL_THROUGH` means the row is still answered by
 * `router.ts` and `pages.ts`; later tickets replace each with a handler.
 * The router does not call a handler yet: it answers only `FALL_THROUGH` and
 * refuses everything else, so the ticket that writes the first handler wires
 * its dispatch in `router.ts` too (`parity.test.ts` fails on a handler until
 * then). The demo keeps its own decision type rather than `RouteWorld`
 * because a refusal here carries the visitor's reason, which `NOT_SERVED`
 * has no room for.
 *
 * Browser-safe: it imports only the route table.
 */
import { FALL_THROUGH, type RouteHandler, type RouteId, type RouteRow } from "../route-table";

/**
 * What a demo handler will be called with. Minimal on purpose: no handler is
 * written yet, and the tickets that write them grow it with what they read.
 */
export interface DemoContext {
  request: Request;
  /** Real ms of the request. */
  nowMs: number;
}

/** A row the demo refuses, with the visitor's reason. */
export interface DemoRefusal {
  readonly refuse: string;
}

export const refuse = (reason: string): DemoRefusal => ({ refuse: reason });

export type DemoDecision<Id extends RouteId> = RouteHandler<Id, DemoContext> | DemoRefusal | typeof FALL_THROUGH;

/** Every row's decision: every identity is a required key, so leaving one out does not compile. */
export type DemoDecisions = { readonly [Id in RouteId]: DemoDecision<Id> };

export const isRefusal = (decision: unknown): decision is DemoRefusal =>
  typeof decision === "object" && decision !== null && typeof (decision as { refuse?: unknown }).refuse === "string";

/** The live route acts with this machine's GitHub CLI: a PR, a label, an issue. */
const GITHUB_WRITE = "It would act on a real GitHub repository with the machine's own credentials, and the demo has none.";
/** The live route runs a command or a process on the machine. */
const HOST_PROCESS = "It would run a command in a real checkout on the machine, and the demo's projects have no checkout.";
/** The live route writes a credential into the machine's store. */
const CREDENTIAL = "It would test or keep a real token on the machine, and the demo holds no credentials.";
/** The live route proposes a project config change as a pull request. */
const CONFIG_PR = "It would open a pull request against the project's real repository to change its config, and the demo has no repository.";
/** The eval CLI runs real trials, or edits a test set kept in a real repository. */
const REAL_EVAL = "It would run a real eval against a real repository, and the demo only shows a recorded one.";
const EVAL_SET_EDIT = "It would change the eval test set kept in the project's real repository, and the demo's test set is fixed.";
/** The remote dashboard's own routes, served by the hosted function alone. */
const REMOTE_ONLY = "Only the remote dashboard answers this, through its bridge to a machine, and the demo has no remote bridge.";
/** The unblocker chat's write that would steer a real agent. */
const CHAT_STEER = "It would hand the chat's agent control of a real loop, and the demo's chat only answers questions.";
/** Automations run on the machine's timer. */
const AUTOMATION_EDIT = "Automations run on the machine's timer, and the demo runs no timer, so it keeps a fixed list.";

export const DEMO_DECISIONS: DemoDecisions = {
  // The dashboard and the loops, derived from the simulated world.
  "GET /api/dashboard": FALL_THROUGH,
  "GET /api/loops": FALL_THROUGH,
  "GET /api/ownership": FALL_THROUGH,
  "GET /api/frontier": FALL_THROUGH,
  "GET /api/controls": FALL_THROUGH,
  "GET /api/loops/<loop>": FALL_THROUGH,
  "GET /api/loops/<loop>/control": FALL_THROUGH,
  "GET /api/loops/<loop>/checkout": FALL_THROUGH,
  "GET /api/loops/<loop>/history": FALL_THROUGH,
  "GET /api/loops/<loop>/notifications": FALL_THROUGH,
  "GET /api/loops/<loop>/output": refuse(
    "The live log tail streams from a running process; the loop page's activity shows what it does.",
  ),
  "GET /api/stream": refuse("The live event stream comes from running loops; the demo's pages refresh from its simulated clock instead."),
  "GET /api/notifications": FALL_THROUGH,
  "POST /api/notifications/read": FALL_THROUGH,

  // The loop controls (#103), answered on the bad day.
  "POST /api/control": FALL_THROUGH,
  "POST /api/start": FALL_THROUGH,
  "POST /api/restart": FALL_THROUGH,
  "POST /api/stop-now": FALL_THROUGH,
  "POST /api/resume-work": FALL_THROUGH,
  "GET /api/sleep": FALL_THROUGH,
  "POST /api/sleep": refuse("Putting a project to sleep goes through the harness on the machine, and the demo's loops follow its script."),

  // The roster: agents and their pages.
  "GET /api/agents": FALL_THROUGH,
  "POST /api/agents": FALL_THROUGH,
  "POST /api/agents/delete": FALL_THROUGH,
  "GET /api/agents/preflight": FALL_THROUGH,
  "POST /api/agents/start": FALL_THROUGH,
  "GET /api/agents/guide": FALL_THROUGH,
  "GET /api/agents/progress": FALL_THROUGH,
  "GET /api/agents/verifier": FALL_THROUGH,
  "POST /api/agents/verifier": refuse(CONFIG_PR),
  "GET /api/agents/sentinel": FALL_THROUGH,
  "POST /api/agents/sentinel": refuse(CONFIG_PR),
  "GET /api/agents/reviewer": FALL_THROUGH,
  "POST /api/agents/reviewer": refuse(CONFIG_PR),
  "POST /api/agents/merge": refuse(GITHUB_WRITE),
  "POST /api/agents/labels": refuse(GITHUB_WRITE),
  "POST /api/agents/roster-pr": refuse(GITHUB_WRITE),
  "POST /api/agents/checkout": refuse("It would create a git worktree on the machine, and the demo's projects have no checkout."),
  "POST /api/agents/setup": refuse(HOST_PROCESS),
  "GET /api/sentinel": FALL_THROUGH,
  "GET /api/reviewer": FALL_THROUGH,
  "GET /api/labels": FALL_THROUGH,
  "POST /api/doctor": FALL_THROUGH,

  // Projects and onboarding (#104).
  "GET /api/projects": FALL_THROUGH,
  "POST /api/projects": FALL_THROUGH,
  "GET /api/projects/health": FALL_THROUGH,
  "POST /api/projects/remove": refuse("It would unregister a project from the machine; the demo's Reset clears the projects you added."),
  "POST /api/projects/pick-folder": FALL_THROUGH,
  "GET /api/projects/sources": FALL_THROUGH,
  "GET /api/github/repos": FALL_THROUGH,
  "GET /api/roots": refuse("It lists the folders on the machine that hold project checkouts, and the demo has no machine behind it."),
  "GET /api/setup": FALL_THROUGH,
  "POST /api/setup": FALL_THROUGH,
  "GET /api/setup/defaults": FALL_THROUGH,
  "POST /api/setup/validate": FALL_THROUGH,
  "POST /api/setup/tracker/test": FALL_THROUGH,
  "POST /api/setup/tracker/save": FALL_THROUGH,
  "POST /api/setup/tracker/remove": FALL_THROUGH,
  "POST /api/setup/secrets/test": FALL_THROUGH,

  // Settings, gates and worktrees.
  "GET /api/settings": FALL_THROUGH,
  "GET /api/settings/prompts": FALL_THROUGH,
  "GET /api/settings/suggestions": FALL_THROUGH,
  "POST /api/settings/project": refuse(CONFIG_PR),
  "POST /api/settings/connector": refuse(CONFIG_PR),
  "GET /api/settings/gates/run": FALL_THROUGH,
  "POST /api/settings/gates/run": refuse(HOST_PROCESS),
  "POST /api/settings/gates/stop": refuse("It would stop a gate's process on the machine, and the demo runs no gates."),
  "POST /api/settings/worktrees": refuse("It would change where the machine keeps the project's worktrees, and the demo's projects have no worktrees."),
  "GET /api/settings/worktrees/check": FALL_THROUGH,
  "POST /api/settings/worktrees/cleanup": refuse("It would remove git worktrees on the machine, and the demo's projects have no worktrees."),
  "GET /api/host-settings": FALL_THROUGH,
  "POST /api/host-settings": refuse("It would change the time zone the machine shows; the demo's times follow your browser."),

  // Models: usage, the lineup, Jav and accounts.
  "GET /api/usage": FALL_THROUGH,
  "GET /api/lineup": FALL_THROUGH,
  "POST /api/lineup/preview": FALL_THROUGH,
  "POST /api/lineup/save": FALL_THROUGH,
  "POST /api/lineup/edit": refuse("It would rewrite the machine's model lineup file by hand; the lineup editor's Save shows the same change."),
  "GET /api/lineup/catalog": FALL_THROUGH,
  "GET /api/lineup/updates": FALL_THROUGH,
  "POST /api/lineup/updates/answer": refuse("It would rewrite the machine's model lineup file, and the demo's model updates are a fixed example."),
  "GET /api/jav": FALL_THROUGH,
  "POST /api/jav/save": refuse("It would rewrite the machine's difficulty routing file, and the demo's routing is a fixed example."),
  "GET /api/claude-accounts": FALL_THROUGH,
  "POST /api/claude-accounts": refuse("It would change which real Claude account the machine's loops run on, and the demo signs in to none."),

  // Connectors.
  "GET /api/connectors": FALL_THROUGH,
  "POST /api/connectors/test": refuse(CREDENTIAL),
  "POST /api/connectors/save": refuse(CREDENTIAL),
  "POST /api/connectors/remove": refuse(CREDENTIAL),

  // Evals: the recorded run is answered, every write refused.
  "GET /api/evals": FALL_THROUGH,
  "GET /api/evals/patches": FALL_THROUGH,
  "GET /api/evals/patch": FALL_THROUGH,
  "GET /api/evals/set": FALL_THROUGH,
  "GET /api/evals/set/case": FALL_THROUGH,
  "GET /api/evals/suggestions": FALL_THROUGH,
  "GET /api/evals/inbox": FALL_THROUGH,
  "GET /api/evals/proposals": FALL_THROUGH,
  "POST /api/evals/start": refuse(REAL_EVAL),
  "POST /api/evals/stop": refuse("It would stop a real eval run on the machine, and the demo runs none."),
  "POST /api/evals/set/add": refuse(EVAL_SET_EDIT),
  "POST /api/evals/set/edit": refuse(EVAL_SET_EDIT),
  "POST /api/evals/set/retire": refuse(EVAL_SET_EDIT),
  "POST /api/evals/set/check": refuse(REAL_EVAL),
  "POST /api/evals/set/keep": refuse(EVAL_SET_EDIT),
  "POST /api/evals/inbox/add": refuse(EVAL_SET_EDIT),
  "POST /api/evals/inbox/start": refuse(REAL_EVAL),
  "POST /api/evals/inbox/dismiss": refuse(EVAL_SET_EDIT),
  "POST /api/evals/improve/propose": refuse("It would ask a model to propose a real change to the harness, and the demo runs no model."),
  "POST /api/evals/set/calibrate": refuse(REAL_EVAL),
  "POST /api/evals/proposals/open-pr": refuse(GITHUB_WRITE),
  "POST /api/learnings/file": refuse(GITHUB_WRITE),

  // Intake, and the remote dashboard's own routes.
  "GET /api/intake": FALL_THROUGH,
  "GET /api/intake/metrics": FALL_THROUGH,
  "GET /api/intake/session": FALL_THROUGH,
  "POST /api/intake/login": refuse(REMOTE_ONLY),
  "POST /api/intake/logout": refuse(REMOTE_ONLY),
  "GET /api/bridge": refuse(REMOTE_ONLY),
  "GET /api/versions": refuse(REMOTE_ONLY),
  "GET /api/commands/<id>": refuse(REMOTE_ONLY),

  // Pull requests and tickets live on GitHub and the tracker.
  "GET /api/pull": refuse("A pull request's full view is read from GitHub on the machine, and the demo's pull requests are simulated."),
  "GET /api/pull/diff": refuse(
    "A pull request's patch is read from GitHub on the machine, and the demo's pull requests have no code behind them.",
  ),
  "GET /api/ticket": refuse("A ticket's full view is read from the project's tracker on the machine, and the demo's tickets are simulated."),

  // The chat panel (#105): questions answered, steering refused.
  "POST /api/chat": FALL_THROUGH,
  "GET /api/chat/<id>": FALL_THROUGH,
  "DELETE /api/chat/<id>": FALL_THROUGH,
  "POST /api/chat/<id>/turn": FALL_THROUGH,
  "GET /api/chat/<id>/events": FALL_THROUGH,
  "POST /api/chat/<id>/mode": refuse(CHAT_STEER),
  "POST /api/chat/<id>/stop-and-fix": refuse(CHAT_STEER),
  "POST /api/chat/<id>/handback": refuse(CHAT_STEER),

  // Automations: a fixed list, since the demo runs no timer.
  "GET /api/automations": FALL_THROUGH,
  "POST /api/automations": refuse(AUTOMATION_EDIT),
  "POST /api/automations/remove": refuse(AUTOMATION_EDIT),
  "POST /api/automations/enabled": refuse(AUTOMATION_EDIT),
  "POST /api/automations/run": refuse("Running an automation would start or stop real loops and agents on the machine."),
};

/** A doctor repair or Fix all: the one write on the pages `pages.ts` answers. */
export const DOCTOR_REPAIR_REFUSED = "A repair would change the project's plugins, and the demo only diagnoses them.";

/** For a refused row with no reason of its own: the mapping is total at compile time, but a refusal never throws. */
export const DEMO_REFUSED_FALLBACK = "The demo answers from a simulation, and this would act on a real machine.";

/** The decision for `row`, or undefined for a row the mapping lacks at runtime. */
export const decisionOf = (row: Pick<RouteRow, "method" | "path">): DemoDecision<RouteId> | undefined =>
  (DEMO_DECISIONS as Readonly<Record<string, DemoDecision<RouteId> | undefined>>)[`${row.method} ${row.path}`];

/** The reason the demo gives for refusing `row`: its own when the mapping refuses it, else the fallback. */
export const refusalReason = (row: Pick<RouteRow, "method" | "path">): string => {
  const decision = decisionOf(row);
  return isRefusal(decision) ? decision.refuse : DEMO_REFUSED_FALLBACK;
};
