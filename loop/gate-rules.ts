/**
 * The rules for a project's gates and its worktree setup, kept as a rule leaf:
 * a module that imports nothing, not even a node builtin or a type, and only
 * computes. That is what lets the harness's config check and the dashboard
 * (its server, and its page in a browser) judge a value by the same rule
 * without the dashboard reaching into the harness (house rule 3): there is no
 * file, process or loop state to reach from here. The harness's own command
 * still has the last word on a proposal; a form that asks these rules first
 * only spares the operator a refusal.
 */

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** Text with no newline: it becomes one line of a report or one shell word. */
const isOneLine = (value: unknown): value is string => isText(value) && !/[\n\r]/.test(value);

/** A gate's name, and a setup step's. */
const GATE_NAME = /^[a-z][a-z0-9-]*$/;

/**
 * Gate names whose `RALPH_GATE_<NAME>` export is one of the harness's own
 * settings (ralph.sh, frontier-gate.ts): a gate named `retry-max` would export
 * its command as the retry count and every loop would refuse to start, and
 * `names` would be overwritten by `RALPH_GATE_NAMES`. Refused, now that the
 * Settings page can add a gate in one Save (#692).
 */
export const RESERVED_GATE_NAMES: readonly string[] = ["env", "names", "rate-limit-max-seconds", "retry-max", "retry-max-seconds", "retry-seconds"];

/** The variable the harness exports a gate's command under. */
export const gateVar = (name: string): string => `RALPH_GATE_${name.toUpperCase().replace(/-/g, "_")}`;

/**
 * The keys that decide what a hand-off must pass (#692): the local gate
 * commands, the CI checks required green, and the files whose presence
 * refuses startup. The Settings page's Gates form edits exactly these, and
 * `settings-form-parity.test.ts` fails when the schema gains a key nobody
 * has classified, so a new gate-related key cannot silently miss the form.
 */
export const GATE_EDIT_KEYS: readonly string[] = ["gates", "requiredChecks", "refuseFiles"];

/**
 * The steps a new agent worktree runs after `git worktree add`. Kept out of
 * `GATE_EDIT_KEYS`: they decide how a checkout is prepared, not what a
 * hand-off must pass, and that list is pinned to the Gates form.
 */
export const WORKTREE_SETUP_EDIT_KEYS: readonly string[] = ["worktreeSetup"];

/**
 * The most the whole `worktreeSetup` may take, every step's limit summed. The
 * dashboard runs the steps inside the Add agent / Create checkout request,
 * and its server drops a request idle for 255 s. WHY 150 and not near 255:
 * the same Add agent request also fetches, edits the roster, runs `git
 * worktree add`, creates labels, pushes and runs `gh pr create`, each of
 * which can take minutes on a loaded host, so the setup gets 150 s and the
 * rest of the request ~100 s to answer.
 */
export const WORKTREE_SETUP_MAX_SECONDS = 150;
/** A step's limit when it does not set `timeoutSeconds`. */
export const WORKTREE_SETUP_DEFAULT_SECONDS = 120;

/** What `relativePathProblem` answers, named so a reader can match an answer without restating its text. */
export const PATH_PROBLEMS = {
  empty: "must be a non-empty string",
  whitespace: "must not contain whitespace",
  absolute: "must be relative to the project root",
  climbs: "must stay inside the project",
} as const;

/**
 * Whether a relative POSIX path climbs out of where it starts, as
 * `path.normalize` would show it. Written out because node:path is not there
 * in a browser.
 */
function climbsOut(value: string): boolean {
  const kept: string[] = [];
  for (const segment of value.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === ".." && kept.length > 0 && kept[kept.length - 1] !== "..") kept.pop();
    else kept.push(segment);
  }
  return kept[0] === "..";
}

/**
 * A project-relative path: not absolute, not climbing out, no whitespace or
 * control characters (these values become shell words in `--export`).
 */
export function relativePathProblem(value: unknown): string | null {
  if (!isText(value)) return PATH_PROBLEMS.empty;
  if (/[\s\0]/.test(value)) return PATH_PROBLEMS.whitespace;
  if (value.startsWith("/")) return PATH_PROBLEMS.absolute;
  if (climbsOut(value)) return PATH_PROBLEMS.climbs;
  return null;
}

/** Every problem with a `refuseFiles` list, in document order. */
export function refuseFilesProblems(value: unknown): string[] {
  if (!Array.isArray(value)) return ["'refuseFiles' must be an array of project-relative paths"];
  const problems: string[] = [];
  value.forEach((path, index) => {
    const problem = relativePathProblem(path);
    if (problem) problems.push(`'refuseFiles[${index}]' ${problem}`);
  });
  return problems;
}

/** The problem with a `requiredChecks` list: one message for the whole list, whichever entry is bad. */
export function requiredChecksProblems(value: unknown): string[] {
  return Array.isArray(value) && value.every(isOneLine) ? [] : ["'requiredChecks' must be an array of check names"];
}

/** One named gate's problems, the same whether it came from the config's object or a form's list. */
function gateProblems(name: string, command: unknown): string[] {
  const problems: string[] = [];
  if (!GATE_NAME.test(name)) problems.push(`gate name '${name}' must be lowercase kebab-case`);
  else if (RESERVED_GATE_NAMES.includes(name)) problems.push(`gate name '${name}' is reserved: the harness exports its own ${gateVar(name)}`);
  if (!isOneLine(command)) problems.push(`'gates.${name}' must be a one-line command`);
  return problems;
}

/** Every problem with the config's `gates`, an object of name → command. */
export function gatesProblems(value: unknown): string[] {
  if (!isObject(value)) return ["'gates' must be an object of name → command"];
  return Object.entries(value).flatMap(([name, command]) => gateProblems(name, command));
}

/**
 * The gate-name problems the config's name → command object cannot show: by
 * the time the config check sees it, an empty name is a key like any other,
 * and a repeated one has already been overwritten.
 */
export function gateNameProblems(gates: readonly { name: string }[]): string[] {
  const problems: string[] = [];
  gates.forEach((gate, index) => {
    if (gate.name.trim() === "") problems.push(`gate name ${index + 1} must not be empty`);
  });
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { name } of gates) {
    if (name.trim() === "") continue;
    if (seen.has(name)) repeated.add(name);
    seen.add(name);
  }
  for (const name of repeated) problems.push(`gate name '${name}' is listed more than once`);
  return problems;
}

/**
 * Every problem with gates still in an ordered list, as a form holds them.
 * Deduplicated: two rows sharing a bad name are one entry in the config's
 * object, which names the problem once, and so does this.
 */
export function gateListProblems(gates: readonly { name: string; command: string }[]): string[] {
  const problems = gateNameProblems(gates);
  for (const { name, command } of gates) {
    // An empty name is already refused above, by its position; the rest is about a named gate.
    if (name.trim() !== "") problems.push(...gateProblems(name, command));
  }
  return [...new Set(problems)];
}

const isStepLimit = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= WORKTREE_SETUP_MAX_SECONDS;

/**
 * What a step counts towards the setup's sum. A refused limit counts nothing:
 * it is already a problem of its own, and adding it would report a sum the
 * operator never asked for.
 */
export function setupStepSeconds(step: Record<string, unknown>): number {
  if (!("timeoutSeconds" in step)) return WORKTREE_SETUP_DEFAULT_SECONDS;
  return isStepLimit(step.timeoutSeconds) ? step.timeoutSeconds : 0;
}

/** Every problem with a `worktreeSetup` list, in document order. */
export function worktreeSetupProblems(value: unknown): string[] {
  if (!Array.isArray(value)) return ["'worktreeSetup' must be an array of steps, each with a 'name' and a 'command'"];
  const problems: string[] = [];
  const known = ["name", "command", "timeoutSeconds", "installsDependencies"];
  const seen = new Set<string>();
  let total = 0;
  value.forEach((step, index) => {
    const at = `worktreeSetup[${index}]`;
    if (!isObject(step)) {
      problems.push(`'${at}' must be an object with a 'name' and a 'command'`);
      return;
    }
    for (const key of Object.keys(step)) {
      if (!known.includes(key)) problems.push(`unknown key '${at}.${key}'`);
    }
    if (!(typeof step.name === "string" && GATE_NAME.test(step.name))) {
      problems.push(`'${at}.name' must be lowercase kebab-case; got ${JSON.stringify(step.name)}`);
    } else if (seen.has(step.name)) {
      problems.push(`'${at}.name' '${step.name}' is a duplicate; every step needs its own name`);
    } else {
      seen.add(step.name);
    }
    if (!isOneLine(step.command)) problems.push(`'${at}.command' must be a one-line command`);
    if ("timeoutSeconds" in step && !isStepLimit(step.timeoutSeconds)) {
      problems.push(
        `'${at}.timeoutSeconds' must be a whole number of seconds from 1 to ${WORKTREE_SETUP_MAX_SECONDS}; got ${JSON.stringify(step.timeoutSeconds)}`,
      );
    }
    total += setupStepSeconds(step);
    if ("installsDependencies" in step && typeof step.installsDependencies !== "boolean") {
      problems.push(`'${at}.installsDependencies' must be true or false; got ${JSON.stringify(step.installsDependencies)}`);
    }
  });
  // WHY a sum and not only a per-step cap: the dashboard runs every step inside
  // one Add agent / Create checkout request, and the server drops a request
  // idle for 255 s, so the whole setup must fit in that one request.
  if (total > WORKTREE_SETUP_MAX_SECONDS) {
    problems.push(
      `'worktreeSetup' may take at most ${WORKTREE_SETUP_MAX_SECONDS} s in all (every step's 'timeoutSeconds', ${WORKTREE_SETUP_DEFAULT_SECONDS} when unset), ` +
        `because the dashboard runs the steps inside one request and its server times out an idle request at 255 s; these add up to ${total} s`,
    );
  }
  return problems;
}
