/**
 * The demo's decision for every route-table row (#301), in one mapping the
 * compiler checks: a row the table gains is a type error here until the demo
 * says whether it answers it, the way `RouteWorld` makes every world decide.
 *
 * A row is answered or refused. A refusal carries the reason the visitor
 * reads (#106): the shell shows a failed write's `message`, so it says what
 * the live route would have done that a simulation in a browser cannot, not
 * just that it is refused. A handler answers its row, typed by it (the page
 * reads are `pages.ts`'s `DEMO_PAGE_READS`, the world's `world-reads.ts`'s
 * `DEMO_WORLD_READS`, the loop controls `controls.ts`'s
 * `DEMO_CONTROL_WRITES`, the roster and onboarding edits `edits.ts`'s
 * `DEMO_EDITS`, the lineup editor `lineup-routes.ts`'s `DEMO_LINEUP_ROUTES`,
 * the chat `chat.ts`'s `DEMO_CHAT_ROUTES`, the push devices `push.ts`'s
 * `DEMO_PUSH`, the harness and its update `harness.ts`'s `DEMO_HARNESS`), and the router dispatches it.
 * There is no third decision: a row the router itself answered until #311
 * has no "still answered by the router" to fall back on, so a row the table
 * gains does not compile here until it has a handler or a refusal. The demo keeps its own decision type rather than
 * `RouteWorld` because a refusal here carries the visitor's reason, which
 * `NOT_SERVED` has no room for.
 *
 * Browser-safe: it imports the route table and the page, world, control,
 * edit, lineup, chat and push handlers, and only types from the router's side.
 */
import type { RouteHandler, RouteId, RouteRow } from "../route-table";
import type { DemoPageContext } from "./page-context";
import type { NotificationsView, PendingAgentView } from "../contracts";
import { DEMO_PAGE_READS } from "./pages";
import type { DemoCommand } from "./bad-day";
import { SHOWCASE_ID } from "./page-context";
import { showcaseTicketWork } from "./showcase";
import { DEMO_CHAT_ROUTES, type DemoChats } from "./chat";
import { DEMO_CONTROL_WRITES } from "./controls";
import { DEMO_EDITS } from "./edits";
import { DEMO_HARNESS } from "./harness";
import { DEMO_LINEUP_ROUTES } from "./lineup-routes";
import { DEMO_PUSH } from "./push";
import type { DemoEdit, DemoProjectFacts, DemoWorld } from "./world";
import { DEMO_WORLD_READS } from "./world-reads";

/**
 * The router's simulated store, as the primitives a write needs: the store
 * itself stays the router's, so a handler can only re-read it, read its logs
 * and append to them, never swap the world under another write.
 */
export interface DemoLog {
  /** Re-read the store: another tab may have written since the request began, and a write must land on its world. */
  reload(nowMs: number): void;
  /** The world's simulated ms at real ms `nowMs`, on the visitor's clock (paused, sped up, capped). */
  simAt(nowMs: number): number;
  /** The simulated ms `facts`' alerts are aged against at real ms `nowMs`: `simAt`, or a constant 0 in a project of `fixedAges`. */
  alertSimAt(facts: DemoProjectFacts, nowMs: number): number;
  /** Whether `facts`' alerts stand still (paused, at the simulated cap, or of `fixedAges`): a Mark read then cannot date a stamp by the clock alone. */
  alertsStandStill(facts: DemoProjectFacts, nowMs: number): boolean;
  /** The world's seed, which the bad day's replay starts from. */
  seed(): number;
  /** The real ms the world began at, which names a fresh command key. */
  origin(): number;
  /** The operator's commands, oldest first: what the replay applies and a re-sent key is looked up in. */
  commands(): readonly DemoCommand[];
  /** Append one command and save the store, so it survives a reload. */
  appendCommand(command: DemoCommand): void;
  /** The operator's edits of every kind (`DemoEdit`), oldest first. */
  edits(): readonly DemoEdit[];
  /** When the next edit is stamped: now, never before the newest edit, so the log stays in time order. */
  editAt(nowMs: number): number;
  /** Append one edit and save the store. */
  appendEdit(edit: DemoEdit): void;
  /** Replace the edit at `index` and save the store: a mark moved forward keeps its slot. */
  replaceEdit(index: number, edit: DemoEdit): void;
  /** The world at simulated ms `simMs`, with every command and edit the log holds: what a write is judged against. */
  worldAt(simMs: number): DemoWorld;
  /** One project's facts in `world` at real ms `nowMs`, CI health folded in; undefined for an id it does not hold. */
  factsIn(world: DemoWorld, id: string, nowMs: number): DemoProjectFacts | undefined;
  /** The simulated ms of the alert a page's Mark read stamp names, by the feed read the router served it in; null for a read it never served. */
  servedMark(facts: DemoProjectFacts, loop: string, nowMs: number, throughMs: number): number | null;
  /** The simulated ms a stamp names while the world stands still: the loop's oldest alert it can name, else the pause. */
  pausedMark(facts: DemoProjectFacts, loop: string, elapsed: number, nowMs: number, throughMs: number): number;
}

/**
 * What a demo handler is called with, filled by the router. The accessors
 * are lazy, so a handler pays only for what it reads.
 */
export interface DemoContext {
  request: Request;
  /** Real ms of the request. */
  nowMs: number;
  /** The project the request is scoped to; a global row has none, so it throws there. */
  project: () => DemoProjectFacts;
  /** Every demo project's id, for the views that span the account. */
  projectIds: () => readonly string[];
  /** The project's page context at `nowMs`, so a page reads the same instant as every other view of the request. */
  page: () => DemoPageContext;
  /** Every project's facts at `nowMs`, for the views that list or span the projects (the rail, its health, Add project). */
  projects: () => DemoProjectFacts[];
  /** The project's agents added but not started, each with its card: the roster read and preflight's known names. */
  pending: () => PendingAgentView[];
  /** The project's merged alert feeds, remembered as served so a Mark read inverts its stamp by the read it came from. */
  feeds: () => NotificationsView;
  /** The simulated store a write reads and appends to. */
  log: DemoLog;
  /**
   * The router's chats, kept in memory and never in the store: a chat ends
   * with the page, as a live one ends with a dashboard restart.
   */
  chat: DemoChats;
}

/** A row the demo refuses, with the visitor's reason. */
export interface DemoRefusal {
  readonly refuse: string;
}

export const refuse = (reason: string): DemoRefusal => ({ refuse: reason });

export type DemoDecision<Id extends RouteId> = RouteHandler<Id, DemoContext> | DemoRefusal;

/** Some rows' handlers, each typed by its own row: a key that is no row, or a body of the wrong shape, fails to compile. */
export type DemoHandlers = { readonly [Id in RouteId]?: RouteHandler<Id, DemoContext> };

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
  "GET /api/dashboard": DEMO_WORLD_READS["GET /api/dashboard"],
  "GET /api/loops": DEMO_WORLD_READS["GET /api/loops"],
  "GET /api/ownership": DEMO_WORLD_READS["GET /api/ownership"],
  "GET /api/frontier": DEMO_WORLD_READS["GET /api/frontier"],
  "GET /api/controls": DEMO_WORLD_READS["GET /api/controls"],
  "GET /api/loops/<loop>": DEMO_WORLD_READS["GET /api/loops/<loop>"],
  "GET /api/loops/<loop>/control": DEMO_WORLD_READS["GET /api/loops/<loop>/control"],
  "GET /api/loops/<loop>/checkout": DEMO_WORLD_READS["GET /api/loops/<loop>/checkout"],
  "GET /api/loops/<loop>/history": DEMO_WORLD_READS["GET /api/loops/<loop>/history"],
  "GET /api/loops/<loop>/notifications": DEMO_WORLD_READS["GET /api/loops/<loop>/notifications"],
  "GET /api/loops/<loop>/output": refuse(
    "The live log tail streams from a running process; the loop page's activity shows what it does.",
  ),
  "GET /api/stream": refuse("The live event stream comes from running loops; the demo's pages refresh from its simulated clock instead."),
  "GET /api/notifications": DEMO_WORLD_READS["GET /api/notifications"],
  "GET /api/notifications/unread": DEMO_WORLD_READS["GET /api/notifications/unread"],
  "POST /api/notifications/read": DEMO_CONTROL_WRITES["POST /api/notifications/read"],

  // The loop controls (#103), answered on the bad day.
  "POST /api/control": DEMO_CONTROL_WRITES["POST /api/control"],
  "POST /api/start": DEMO_CONTROL_WRITES["POST /api/start"],
  "POST /api/restart": DEMO_CONTROL_WRITES["POST /api/restart"],
  "POST /api/stop-now": DEMO_CONTROL_WRITES["POST /api/stop-now"],
  "POST /api/resume-work": DEMO_CONTROL_WRITES["POST /api/resume-work"],
  "GET /api/sleep": DEMO_WORLD_READS["GET /api/sleep"],
  "POST /api/sleep": refuse("Putting a project to sleep goes through the harness on the machine, and the demo's loops follow its script."),

  // The roster: agents and their pages.
  "GET /api/agents": DEMO_WORLD_READS["GET /api/agents"],
  "POST /api/agents": DEMO_EDITS["POST /api/agents"],
  "POST /api/agents/delete": DEMO_EDITS["POST /api/agents/delete"],
  "GET /api/agents/preflight": DEMO_WORLD_READS["GET /api/agents/preflight"],
  "POST /api/agents/start": DEMO_CONTROL_WRITES["POST /api/agents/start"],
  "GET /api/agents/guide": DEMO_PAGE_READS["GET /api/agents/guide"],
  "GET /api/agents/progress": DEMO_PAGE_READS["GET /api/agents/progress"],
  "GET /api/agents/verifier": DEMO_PAGE_READS["GET /api/agents/verifier"],
  "POST /api/agents/verifier": refuse(CONFIG_PR),
  "GET /api/agents/sentinel": DEMO_PAGE_READS["GET /api/agents/sentinel"],
  "POST /api/agents/sentinel": refuse(CONFIG_PR),
  "GET /api/agents/reviewer": DEMO_PAGE_READS["GET /api/agents/reviewer"],
  "POST /api/agents/reviewer": refuse(CONFIG_PR),
  "POST /api/agents/merge": refuse(GITHUB_WRITE),
  "POST /api/agents/labels": refuse(GITHUB_WRITE),
  "POST /api/agents/roster-pr": refuse(GITHUB_WRITE),
  "POST /api/agents/checkout": refuse("It would create a git worktree on the machine, and the demo's projects have no checkout."),
  "POST /api/agents/setup": refuse(HOST_PROCESS),
  "GET /api/sentinel": DEMO_WORLD_READS["GET /api/sentinel"],
  "GET /api/reviewer": DEMO_WORLD_READS["GET /api/reviewer"],
  "GET /api/labels": DEMO_PAGE_READS["GET /api/labels"],
  "POST /api/doctor": DEMO_PAGE_READS["POST /api/doctor"],

  // Projects and onboarding (#104).
  "GET /api/projects": DEMO_WORLD_READS["GET /api/projects"],
  "POST /api/projects": DEMO_EDITS["POST /api/projects"],
  "GET /api/projects/health": DEMO_WORLD_READS["GET /api/projects/health"],
  "POST /api/projects/remove": refuse("It would unregister a project from the machine; the demo's Reset clears the projects you added."),
  "POST /api/projects/pick-folder": DEMO_EDITS["POST /api/projects/pick-folder"],
  "GET /api/projects/sources": DEMO_WORLD_READS["GET /api/projects/sources"],
  "GET /api/github/repos": DEMO_WORLD_READS["GET /api/github/repos"],
  "GET /api/roots": refuse("It lists the folders on the machine that hold project checkouts, and the demo has no machine behind it."),
  "GET /api/repos": DEMO_WORLD_READS["GET /api/repos"],
  "POST /api/repos": refuse("It would change the project's file on the machine and label tickets in its tracker, and the demo has neither."),
  "POST /api/repos/clone": refuse("It would clone a repository onto the machine, and the demo has none behind it."),
  "GET /api/setup": DEMO_WORLD_READS["GET /api/setup"],
  "POST /api/setup": DEMO_EDITS["POST /api/setup"],
  "GET /api/setup/defaults": DEMO_WORLD_READS["GET /api/setup/defaults"],
  "POST /api/setup/validate": DEMO_EDITS["POST /api/setup/validate"],
  "POST /api/setup/tracker/test": DEMO_EDITS["POST /api/setup/tracker/test"],
  "POST /api/setup/tracker/save": DEMO_EDITS["POST /api/setup/tracker/save"],
  "POST /api/setup/tracker/remove": DEMO_EDITS["POST /api/setup/tracker/remove"],
  "POST /api/setup/secrets/test": DEMO_EDITS["POST /api/setup/secrets/test"],

  // Settings, gates and worktrees.
  "GET /api/settings": DEMO_PAGE_READS["GET /api/settings"],
  "GET /api/settings/prompts": DEMO_PAGE_READS["GET /api/settings/prompts"],
  "GET /api/settings/suggestions": DEMO_PAGE_READS["GET /api/settings/suggestions"],
  "POST /api/settings/project": refuse(CONFIG_PR),
  "POST /api/settings/connector": refuse(CONFIG_PR),
  "GET /api/settings/gates/run": DEMO_PAGE_READS["GET /api/settings/gates/run"],
  "POST /api/settings/gates/run": refuse(HOST_PROCESS),
  "POST /api/settings/gates/stop": refuse("It would stop a gate's process on the machine, and the demo runs no gates."),
  "POST /api/settings/worktrees": refuse("It would change where the machine keeps the project's worktrees, and the demo's projects have no worktrees."),
  "GET /api/settings/worktrees/check": DEMO_PAGE_READS["GET /api/settings/worktrees/check"],
  "POST /api/settings/worktrees/cleanup": refuse("It would remove git worktrees on the machine, and the demo's projects have no worktrees."),
  "GET /api/host-settings": DEMO_WORLD_READS["GET /api/host-settings"],
  "POST /api/host-settings": refuse("It would change the machine's own settings, its time zone or its loops' memory limit; the demo's times follow your browser and its loops use no memory."),
  "GET /api/harness-version": DEMO_HARNESS["GET /api/harness-version"],
  "POST /api/harness-update": DEMO_HARNESS["POST /api/harness-update"],
  "GET /api/push": DEMO_PUSH["GET /api/push"],
  "POST /api/push/devices": DEMO_PUSH["POST /api/push/devices"],

  // Models: usage, the lineup, Jav and accounts.
  "GET /api/usage": DEMO_PAGE_READS["GET /api/usage"],
  "GET /api/lineup": DEMO_LINEUP_ROUTES["GET /api/lineup"],
  "POST /api/lineup/preview": DEMO_LINEUP_ROUTES["POST /api/lineup/preview"],
  "POST /api/lineup/save": DEMO_LINEUP_ROUTES["POST /api/lineup/save"],
  "POST /api/lineup/edit": refuse("It would rewrite the machine's model lineup file by hand; the lineup editor's Save shows the same change."),
  "GET /api/lineup/catalog": DEMO_WORLD_READS["GET /api/lineup/catalog"],
  "GET /api/lineup/updates": DEMO_WORLD_READS["GET /api/lineup/updates"],
  "POST /api/lineup/updates/answer": refuse("It would rewrite the machine's model lineup file, and the demo's model updates are a fixed example."),
  "GET /api/jav": DEMO_PAGE_READS["GET /api/jav"],
  "POST /api/jav/save": refuse("It would rewrite the machine's difficulty routing file, and the demo's routing is a fixed example."),
  "GET /api/claude-accounts": DEMO_PAGE_READS["GET /api/claude-accounts"],
  "POST /api/claude-accounts": refuse("It would change which real Claude account the machine's loops run on, and the demo signs in to none."),

  // Connectors.
  "GET /api/connectors": DEMO_WORLD_READS["GET /api/connectors"],
  "POST /api/connectors/test": refuse(CREDENTIAL),
  "POST /api/connectors/save": refuse(CREDENTIAL),
  "POST /api/connectors/remove": refuse(CREDENTIAL),

  // Evals: the recorded run is answered, every write refused.
  "GET /api/evals": DEMO_PAGE_READS["GET /api/evals"],
  "GET /api/evals/patches": DEMO_PAGE_READS["GET /api/evals/patches"],
  "GET /api/evals/patch": DEMO_PAGE_READS["GET /api/evals/patch"],
  "GET /api/evals/set": DEMO_PAGE_READS["GET /api/evals/set"],
  "GET /api/evals/set/case": DEMO_PAGE_READS["GET /api/evals/set/case"],
  "GET /api/evals/suggestions": DEMO_PAGE_READS["GET /api/evals/suggestions"],
  "GET /api/evals/inbox": DEMO_PAGE_READS["GET /api/evals/inbox"],
  "GET /api/evals/proposals": DEMO_PAGE_READS["GET /api/evals/proposals"],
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
  "GET /api/intake": DEMO_PAGE_READS["GET /api/intake"],
  "GET /api/intake/metrics": DEMO_PAGE_READS["GET /api/intake/metrics"],
  "GET /api/intake/session": DEMO_PAGE_READS["GET /api/intake/session"],
  "POST /api/intake/login": refuse(REMOTE_ONLY),
  "POST /api/intake/logout": refuse(REMOTE_ONLY),
  "GET /api/bridge": refuse(REMOTE_ONLY),
  "GET /api/versions": refuse(REMOTE_ONLY),
  "GET /api/commands/<id>": refuse(REMOTE_ONLY),

  // Pull requests and tickets live on GitHub and the tracker: a few are written out for the showcase, and any other number is refused.
  "GET /api/pull": DEMO_PAGE_READS["GET /api/pull"],
  "GET /api/pull/diff": DEMO_PAGE_READS["GET /api/pull/diff"],
  "GET /api/ticket": DEMO_PAGE_READS["GET /api/ticket"],
  // The demo has no machine, so no app on it.
  "GET /api/ticket/openers": () => ({ body: { openers: [], problem: null } }),
  "GET /api/ticket/work": ({ context }) => ({ body: { work: context.project().project.id === SHOWCASE_ID ? showcaseTicketWork(context.nowMs) : [], problem: null } }),
  "POST /api/ticket/open": refuse(HOST_PROCESS),

  // The chat panel (#105): questions answered, steering refused.
  "POST /api/chat": DEMO_CHAT_ROUTES["POST /api/chat"],
  "GET /api/chat/<id>": DEMO_CHAT_ROUTES["GET /api/chat/<id>"],
  "DELETE /api/chat/<id>": DEMO_CHAT_ROUTES["DELETE /api/chat/<id>"],
  "POST /api/chat/<id>/turn": DEMO_CHAT_ROUTES["POST /api/chat/<id>/turn"],
  "GET /api/chat/<id>/events": DEMO_CHAT_ROUTES["GET /api/chat/<id>/events"],
  "POST /api/chat/<id>/mode": refuse(CHAT_STEER),
  "POST /api/chat/<id>/stop-and-fix": refuse(CHAT_STEER),
  "POST /api/chat/<id>/handback": refuse(CHAT_STEER),

  // Automations: a fixed list, since the demo runs no timer.
  "GET /api/automations": DEMO_WORLD_READS["GET /api/automations"],
  "POST /api/automations": refuse(AUTOMATION_EDIT),
  "POST /api/automations/remove": refuse(AUTOMATION_EDIT),
  "POST /api/automations/enabled": refuse(AUTOMATION_EDIT),
  "POST /api/automations/run": refuse("Running an automation would start or stop real loops and agents on the machine."),
};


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
