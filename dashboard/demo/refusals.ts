/**
 * Why the demo refuses each route-table row it does not answer (#106). The
 * shell shows a failed write's `message` to the visitor, so a refusal says
 * what the live route would have done that a simulation in a browser cannot,
 * not just that it is refused. `router.ts` refuses through this table and
 * `pages.ts` through the doctor's own reason; it is its own module because
 * `router.ts` imports `pages.ts`, and the other way round would be a cycle.
 *
 * Browser-safe: it imports nothing.
 */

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

/**
 * One reason per refused row, keyed `"<METHOD> <path>"` in the route table's
 * spelling. `parity.test.ts` pins that the keys are exactly the rows the
 * demo refuses, so a new refused row fails until it says why.
 */
export const DEMO_REFUSED: Readonly<Record<string, string>> = {
  "POST /api/automations": "Automations run on the machine's timer, and the demo runs no timer, so it keeps a fixed list.",
  "POST /api/automations/remove": "Automations run on the machine's timer, and the demo runs no timer, so it keeps a fixed list.",
  "POST /api/automations/enabled": "Automations run on the machine's timer, and the demo runs no timer, so it keeps a fixed list.",
  "POST /api/automations/run": "Running an automation would start or stop real loops and agents on the machine.",
  "POST /api/evals/start": REAL_EVAL,
  "POST /api/evals/stop": "It would stop a real eval run on the machine, and the demo runs none.",
  "POST /api/evals/set/add": EVAL_SET_EDIT,
  "POST /api/evals/set/edit": EVAL_SET_EDIT,
  "POST /api/evals/set/retire": EVAL_SET_EDIT,
  "POST /api/evals/set/check": REAL_EVAL,
  "POST /api/evals/set/keep": EVAL_SET_EDIT,
  "POST /api/evals/inbox/add": EVAL_SET_EDIT,
  "POST /api/evals/inbox/start": REAL_EVAL,
  "POST /api/evals/inbox/dismiss": EVAL_SET_EDIT,
  "POST /api/evals/improve/propose": "It would ask a model to propose a real change to the harness, and the demo runs no model.",
  "POST /api/evals/set/calibrate": REAL_EVAL,
  "POST /api/evals/proposals/open-pr": GITHUB_WRITE,
  "POST /api/settings/project": CONFIG_PR,
  "GET /api/pull": "A pull request's full view is read from GitHub on the machine, and the demo's pull requests are simulated.",
  "GET /api/pull/diff": "A pull request's patch is read from GitHub on the machine, and the demo's pull requests have no code behind them.",
  "GET /api/ticket": "A ticket's full view is read from the project's tracker on the machine, and the demo's tickets are simulated.",
  "GET /api/stream": "The live event stream comes from running loops; the demo's pages refresh from its simulated clock instead.",
  "GET /api/loops/<loop>/output":
    "The live log tail streams from a running process; the loop page's activity shows what it does.",
  "GET /api/roots": "It lists the folders on the machine that hold project checkouts, and the demo has no machine behind it.",
  "GET /api/bridge": REMOTE_ONLY,
  "GET /api/versions": REMOTE_ONLY,
  "POST /api/intake/login": REMOTE_ONLY,
  "POST /api/intake/logout": REMOTE_ONLY,
  "POST /api/agents/verifier": CONFIG_PR,
  "POST /api/agents/sentinel": CONFIG_PR,
  "POST /api/agents/reviewer": CONFIG_PR,
  "POST /api/settings/gates/run": HOST_PROCESS,
  "POST /api/settings/gates/stop": "It would stop a gate's process on the machine, and the demo runs no gates.",
  "POST /api/settings/worktrees": "It would change where the machine keeps the project's worktrees, and the demo's projects have no worktrees.",
  "POST /api/settings/worktrees/cleanup": "It would remove git worktrees on the machine, and the demo's projects have no worktrees.",
  "POST /api/agents/merge": GITHUB_WRITE,
  "POST /api/agents/labels": GITHUB_WRITE,
  "POST /api/agents/roster-pr": GITHUB_WRITE,
  "POST /api/agents/checkout": "It would create a git worktree on the machine, and the demo's projects have no checkout.",
  "POST /api/agents/setup": HOST_PROCESS,
  "POST /api/lineup/edit": "It would rewrite the machine's model lineup file by hand; the lineup editor's Save shows the same change.",
  "POST /api/lineup/updates/answer": "It would rewrite the machine's model lineup file, and the demo's model updates are a fixed example.",
  "POST /api/jav/save": "It would rewrite the machine's difficulty routing file, and the demo's routing is a fixed example.",
  "POST /api/sleep": "Putting a project to sleep goes through the harness on the machine, and the demo's loops follow its script.",
  "POST /api/claude-accounts": "It would change which real Claude account the machine's loops run on, and the demo signs in to none.",
  "POST /api/connectors/test": CREDENTIAL,
  "POST /api/connectors/save": CREDENTIAL,
  "POST /api/connectors/remove": CREDENTIAL,
  "POST /api/settings/connector": CONFIG_PR,
  "POST /api/learnings/file": GITHUB_WRITE,
  "POST /api/chat/<id>/mode": CHAT_STEER,
  "POST /api/chat/<id>/stop-and-fix": CHAT_STEER,
  "POST /api/chat/<id>/handback": CHAT_STEER,
  "GET /api/commands/<id>": REMOTE_ONLY,
  "POST /api/projects/remove": "It would unregister a project from the machine; the demo's Reset clears the projects you added.",
  "POST /api/host-settings": "It would change the time zone the machine shows; the demo's times follow your browser.",
};

/** A doctor repair or Fix all: the one write on the pages `pages.ts` answers. */
export const DOCTOR_REPAIR_REFUSED = "A repair would change the project's plugins, and the demo only diagnoses them.";

/** For a refused key with no entry: `parity.test.ts` pins that none is missing, but a refusal never throws. */
export const DEMO_REFUSED_FALLBACK = "The demo answers from a simulation, and this would act on a real machine.";

/** The reason the demo gives for refusing `key` ("<METHOD> <path>"). */
export const refusalReason = (key: string): string => DEMO_REFUSED[key] ?? DEMO_REFUSED_FALLBACK;
