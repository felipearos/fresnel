/**
 * The CLI read module: run a ralph CLI over the Executor port, parse what it
 * printed, narrow it, classify the failure, degrade by a named policy, and
 * cache the panel shape with a TTL and in-flight sharing on an injected clock.
 *
 * Every read the dashboard makes of a CLI used to re-decide these steps at its
 * own call site — which status counts as "unavailable", whether non-JSON is
 * drift, whether a failure blanks the panel or the whole snapshot. Declaring a
 * read as a `CliSurface` and running it here decides them once, and the
 * declarations are what a closed surface list will be built from (the
 * read-only test's rewrite is a later ticket of spec #601).
 *
 * `createHarness` is the narrower door for one question to a harness script:
 * `harness.at(place).ask(surface, call)`. The place sets the folder and the
 * variables the script finds its project by, and the answer is a value or one
 * sentence saying why there is none. It never throws, so no caller has to
 * decide again what a failed command means or which line of stderr to show.
 *
 * It spawns nothing itself — the injected executor does — and reaches the
 * executor port through `./executor`, which imports no adapter.
 */
import { basename, extname, join, resolve } from "node:path";

import type { Env } from "./contracts";
import { guarded, type Executor, type Invocation } from "./executor";

/** A CLI that could not be run, or exited non-zero. Degradable per worktree. */
export class RalphUnavailableError extends Error {
  constructor(
    readonly command: string,
    readonly detail: string,
  ) {
    super(`${command} unavailable: ${detail}`);
    this.name = "RalphUnavailableError";
  }
}

/** The CLI ran, but its JSON was not the shape the adapter was written against. */
export class RalphContractError extends Error {
  constructor(
    readonly contract: string,
    readonly detail: string,
  ) {
    super(`${contract} contract drift: ${detail}`);
    this.name = "RalphContractError";
  }
}

/**
 * How a failed read degrades. `loud`: every failure throws. `unavailable`: a
 * CLI that could not run degrades, drift still throws (the adapter is wrong,
 * and saying nothing would hide it). `any`: every failure degrades.
 */
export type DegradePolicy = "loud" | "unavailable" | "any";

/**
 * A declared read: what a closed surface list will be built from. Exactly one
 * of `command` / `script`, which the type enforces.
 */
export type CliSurface<T> = CliSurfaceBase<T> &
  (
    | {
        /** An executable, e.g. "gh", "git". */
        command: string;
        script?: never;
      }
    | {
        /** A ralph script relative to cliDir, run as `bunPath <cliDir>/<script>`. */
        script: string;
        command?: never;
      }
  );

interface CliSurfaceBase<T> {
  contract: string;
  /** Declared argv; per-call args are APPENDED, never replace. */
  args: readonly string[];
  /** "json" (default): stdout is JSON.parse'd, non-JSON is drift. "text": narrow gets the raw stdout string. */
  parse?: "json" | "text";
  /** Narrows the parsed value; any throw from it is contract drift. */
  narrow: (value: unknown) => T;
  ttlMs?: number;
  /**
   * With `ttlMs`: once a value exists, a get past the TTL serves it at once
   * and refreshes it in the background. A slow read (the frontier census
   * takes ~11 s) must not stall the page every time the TTL runs out.
   * Without `ttlMs` it has no effect.
   */
  staleWhileRevalidate?: boolean;
  degrade: DegradePolicy;
}

export interface CliCall {
  cwd: string;
  env: Env;
  /** Appended to the surface's declared argv. */
  args?: readonly string[];
  /** Written to stdin. */
  input?: string;
  /** Cache key; defaults to `cwd`. */
  key?: string;
}

/** The `{readAt, view, problem}` shape the frontier and Following panels already use. */
export interface CliRead<T> {
  readAt: string;
  view: T | null;
  problem: string | null;
}

export interface CliReaderConfig {
  exec: Executor;
  now: () => number;
  bunPath: string;
  cliDir: string;
  /** Passed on every Invocation as `timeoutMs`. */
  timeoutMs: number;
}

export interface CliReader {
  /**
   * Uncached. loud → T (every failure throws); unavailable → T | null
   * (unavailable → null, drift throws); any → T | null (every failure → null).
   */
  read<T>(surface: CliSurface<T> & { degrade: "loud" }, call: CliCall): Promise<T>;
  read<T>(surface: CliSurface<T>, call: CliCall): Promise<T | null>;
  /**
   * The panel shape. readAt is taken when the run STARTS. loud → failures
   * throw; unavailable → unavailable becomes {view:null, problem}, drift
   * throws; any → every failure becomes {view:null, problem}. With
   * `surface.ttlMs`, served from the shared TTL cache keyed by (surface
   * identity, call.key ?? cwd); with `surface.staleWhileRevalidate` too, a
   * view past its TTL is served stale while one background run refreshes it.
   */
  view<T>(surface: CliSurface<T>, call: CliCall): Promise<CliRead<T>>;
}

/**
 * The ONE TTL + in-flight cache. Overlapping get()s for a key share one load;
 * a RESOLVED value is kept for ttlMs, measured from when it settled; a
 * REJECTED load is not kept, so the next get re-runs it.
 *
 * With `staleWhileRevalidate`, a get past the TTL that still holds a value
 * returns it at once and starts one background load (overlapping gets share
 * it and get the stale value too): a slow CLI read — the frontier census
 * takes ~11 s — must not stall the page once a value exists. A background
 * load that rejects drops the value, so the next get loads in the foreground
 * and its caller sees the error; a key with no value always loads in the
 * foreground.
 *
 * `ttlMs` may be a function of the kept value, asked on every get: a value is
 * judged by the TTL of the moment, so a change of pace holds from the next get on.
 */
export function createTtlCache<V>(options: { ttlMs: number | ((value: V) => number); now: () => number; staleWhileRevalidate?: boolean }): {
  get(key: string, load: () => Promise<V>): Promise<V>;
} {
  const { ttlMs } = options;
  const ttl = typeof ttlMs === "function" ? ttlMs : () => ttlMs;
  const settled = new Map<string, { value: V; at: number }>();
  const inFlight = new Map<string, Promise<V>>();
  const start = (key: string, load: () => Promise<V>): Promise<V> => {
    // Wrapped so a load that throws synchronously still rejects this promise
    // and clears its in-flight slot, rather than escaping get().
    const run = (async () => load())().then(
      (value) => {
        settled.set(key, { value, at: options.now() });
        inFlight.delete(key);
        return value;
      },
      (error: unknown) => {
        settled.delete(key);
        inFlight.delete(key);
        throw error;
      },
    );
    inFlight.set(key, run);
    return run;
  };
  return {
    get(key, load) {
      const hit = settled.get(key);
      if (hit !== undefined && options.now() - hit.at < ttl(hit.value)) return Promise.resolve(hit.value);
      const pending = inFlight.get(key);
      if (hit !== undefined && options.staleWhileRevalidate === true) {
        // The background run's rejection is handled here: nobody awaits it,
        // and its handler above already dropped the stale value.
        if (pending === undefined) start(key, load).catch(() => undefined);
        return Promise.resolve(hit.value);
      }
      if (pending !== undefined) return pending;
      return start(key, load);
    },
  };
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Whether a failure degrades under a policy, or must reach the caller. */
const degrades = (policy: DegradePolicy, error: unknown): boolean =>
  policy === "any" || (policy === "unavailable" && error instanceof RalphUnavailableError);

/** The `problem` a degraded view carries: the detail for unavailable (what the frontier shows), the message otherwise. */
const problemOf = (error: unknown): string =>
  error instanceof RalphUnavailableError ? error.detail : messageOf(error);

export function createCliReader(config: CliReaderConfig): CliReader {
  const caches = new WeakMap<CliSurface<unknown>, ReturnType<typeof createTtlCache<CliRead<unknown>>>>();

  const invocationOf = (surface: CliSurface<unknown>, call: CliCall): Invocation => {
    const args = [...surface.args, ...(call.args ?? [])];
    const invocation: Invocation =
      surface.script !== undefined
        ? { command: config.bunPath, args: [join(config.cliDir, surface.script), ...args], cwd: call.cwd, env: call.env }
        : { command: surface.command, args, cwd: call.cwd, env: call.env };
    if (call.input !== undefined) invocation.input = call.input;
    invocation.timeoutMs = config.timeoutMs;
    return invocation;
  };

  // The executor made total: a rejection or a synchronous throw is a step
  // that never reached a status, so it classifies as unavailable.
  const run = guarded(config.exec);

  /** Runs the surface once; throws a classified error on any failure. */
  const strict = async <T>(surface: CliSurface<T>, call: CliCall): Promise<T> => {
    const invocation = invocationOf(surface as CliSurface<unknown>, call);
    const result = await run(invocation);
    if (result.status !== 0) {
      throw new RalphUnavailableError(
        `${invocation.command} ${invocation.args.join(" ")}`,
        result.stderr.trim() || `exited with status ${result.status}`,
      );
    }
    let value: unknown = result.stdout;
    if ((surface.parse ?? "json") === "json") {
      try {
        value = JSON.parse(result.stdout);
      } catch {
        throw new RalphContractError(surface.contract, "stdout was not JSON");
      }
    }
    try {
      return surface.narrow(value);
    } catch (error) {
      // A narrow's rejection is drift by definition, whatever it threw.
      if (error instanceof RalphContractError) throw error;
      throw new RalphContractError(surface.contract, messageOf(error));
    }
  };

  async function read<T>(surface: CliSurface<T>, call: CliCall): Promise<T | null> {
    try {
      return await strict(surface, call);
    } catch (error) {
      if (degrades(surface.degrade, error)) return null;
      throw error;
    }
  }

  const fresh = async <T>(surface: CliSurface<T>, call: CliCall): Promise<CliRead<T>> => {
    const readAt = new Date(config.now()).toISOString();
    try {
      return { readAt, view: await strict(surface, call), problem: null };
    } catch (error) {
      if (degrades(surface.degrade, error)) return { readAt, view: null, problem: problemOf(error) };
      throw error;
    }
  };

  const view = <T>(surface: CliSurface<T>, call: CliCall): Promise<CliRead<T>> => {
    if (surface.ttlMs === undefined) return fresh(surface, call);
    const identity = surface as CliSurface<unknown>;
    let cache = caches.get(identity);
    if (cache === undefined) {
      cache = createTtlCache<CliRead<unknown>>({
        ttlMs: surface.ttlMs,
        now: config.now,
        staleWhileRevalidate: surface.staleWhileRevalidate === true,
      });
      caches.set(identity, cache);
    }
    return cache.get(call.key ?? call.cwd, () => fresh(surface, call)) as Promise<CliRead<T>>;
  };

  return { read: read as CliReader["read"], view };
}

/**
 * Where a harness command looks. A place names only what its command needs: a
 * field that is left out sets no variable, so the command falls back to its own
 * way of finding it.
 */
export interface HarnessPlace {
  /** The checkout whose state is read: `RALPH_STATE_ROOT`, and the folder the command runs in unless `folder` names another. */
  root?: string;
  /**
   * The folder the command runs in when that is not a state root. It sets no
   * variable, so a command that is only run somewhere is not also told that
   * somewhere holds loop state.
   */
  folder?: string;
  /** The checkout whose committed config is read: `RALPH_PROJECT`. */
  config?: string;
  /** The project's id: `RALPH_PROJECT_ID`. */
  id?: string;
  /** The harness checkout whose journal and learnings are read: `RALPH_JOURNAL_HOME`. The command does not run there. */
  journal?: string;
}

/** One question a harness script answers, in JSON unless `parse` says otherwise. */
export interface HarnessSurface<T> {
  /** Relative to the harness checkout. */
  script: string;
  /** Fixed argv; a call's args are appended. */
  args: readonly string[];
  timeoutMs: number;
  /** "json" (default): stdout is parsed first. "text": narrow gets the raw stdout string. */
  parse?: "json" | "text";
  /**
   * Narrows the answer. A throw means an unexpected shape, and its
   * message ends a sentence that starts with the command: "printed an
   * unexpected shape".
   */
  narrow: (value: unknown) => T;
  /** Variables the command must not inherit. The place's own are set after these are removed. */
  without?: readonly string[];
  /** Variables the command is given on top of the inherited ones, such as a wait that must fit `timeoutMs`. The place's own win. */
  env?: Readonly<Record<string, string>>;
  /**
   * A non-zero exit may still carry an answer in stdout, such as a refusal in
   * JSON. Not for a "text" surface: nothing fails to parse there, so whatever
   * a failed command printed, even nothing, would be read as its answer unless
   * the narrow throws.
   */
  answersOnFailure?: boolean;
}

/**
 * The answer, or one sentence saying why there is none, with the exit status
 * (null: it never reached one). An answer carries it too: with
 * `answersOnFailure` it may come from a command that failed, or was killed
 * after printing, and only the status tells the caller.
 */
export type HarnessAnswer<T> = { ok: true; value: T; status: number | null } | { ok: false; why: string; status: number | null };

export interface HarnessCall {
  /** Appended to the surface's fixed argv. */
  args?: readonly string[];
  /** Written to stdin. */
  input?: string;
}

export interface Harness {
  at(place: HarnessPlace): {
    /** Never rejects: every failure is an answer with `ok: false`. */
    ask<T>(surface: HarnessSurface<T>, call?: HarnessCall): Promise<HarnessAnswer<T>>;
  };
}

/** The lines of a crash that do not say what went wrong. */
const CRASH_NOISE: readonly RegExp[] = [
  // Nothing to read: a blank line, or the caret under a code frame.
  /^[\s^]*$/,
  // A stack frame. Always indented, unlike a sentence that starts with "at".
  /^\s+at /,
  // A code frame: `12 | const x = 1;`.
  /^\s*\d+ \|( |$)/,
  // The runtime's version line.
  /^Bun v\S+ \(.*\)$/,
  /^Node\.js v\S+$/,
  // A property of the error, which Bun prints after its message: `    code: "ENOENT"`.
  /^\s+\w+: (".*"|-?\d+),?$/,
  // What the executor says for a child that ended or was killed in silence: the argv, not a reason.
  /^Command failed: /,
];

/** How a command is named to the operator: `project-sleep.ts status`, `connectors.ts`. */
const commandName = (surface: HarnessSurface<unknown>): string => {
  const [first] = surface.args;
  const script = basename(surface.script);
  return first === undefined || first.startsWith("-") ? script : `${script} ${first}`;
};

/**
 * Why a command failed, as one line. The harness scripts start their own
 * message with their name, some with its folder (`connectors/store:`), so that
 * line wins over progress before it and usage after it; without one, the last line that is not crash noise is the message.
 * Some scripts print `String(error)` after their name, so the `Error: ` that
 * adds goes too: it tells the operator nothing. A message that ends in a colon
 * is a heading, such as "config.json is invalid:", so the indented lines under
 * it come along.
 */
const reasonOf = (surface: HarnessSurface<unknown>, status: number | null, stderr: string): string => {
  const lines = stderr.split(/\r?\n/);
  const path = surface.script.slice(0, surface.script.length - extname(surface.script).length);
  const names = [`${basename(path)}:`, `${path}:`];
  const nameOf = (line: string): string | undefined => names.find((name) => line.startsWith(name));
  const textOf = (line: string): string => line.slice(nameOf(line)?.length ?? 0).trim().replace(/^Error:(\s+|$)/, "");
  // A name with nothing after it is no reason, neither here nor as the last line below.
  const saysNothing = (line: string): boolean => nameOf(line) !== undefined && textOf(line) === "";
  const at = lines.map((line) => nameOf(line) !== undefined && textOf(line) !== "").lastIndexOf(true);
  if (at !== -1) {
    const own = textOf(lines[at]!);
    if (!own.endsWith(":")) return own;
    const rest = lines.slice(at + 1);
    const end = rest.findIndex((line) => !/^\s+\S/.test(line) || CRASH_NOISE.some((noise) => noise.test(line)));
    const under = (end === -1 ? rest : rest.slice(0, end)).map((line) => line.trim().replace(/^- /, ""));
    return under.length === 0 ? own : `${own} ${under.join("; ")}`;
  }
  const last = lines.filter((line) => !saysNothing(line.trim()) && !CRASH_NOISE.some((noise) => noise.test(line))).at(-1);
  if (last !== undefined) return last.trim();
  const command = commandName(surface);
  return status === null ? `${command} did not finish` : `${command} exited ${status} without saying why`;
};

/**
 * Reads stdout as the surface's answer. Output that is not JSON is never
 * quoted, since it may carry a token; a narrow's message is shown as it is, so
 * a narrow whose answer may hold one must not quote it either.
 */
const answerOf = <T>(surface: HarnessSurface<T>, stdout: string): { ok: true; value: T } | { ok: false; why: string } => {
  let value: unknown = stdout;
  if ((surface.parse ?? "json") === "json") {
    try {
      value = JSON.parse(stdout);
    } catch {
      return { ok: false, why: `${commandName(surface)} answered something other than JSON` };
    }
  }
  try {
    return { ok: true, value: surface.narrow(value) };
  } catch (error) {
    const message = error instanceof RalphContractError ? error.detail : messageOf(error);
    return { ok: false, why: `${commandName(surface)} ${message}` };
  }
};

export function createHarness(config: { cliDir: string; bunPath: string; exec: Executor; env?: Env }): Harness {
  const run = guarded(config.exec);
  const home = resolve(config.cliDir);

  const invocationOf = (place: HarnessPlace, surface: HarnessSurface<unknown>, call: HarnessCall): Invocation => {
    const root = place.root === undefined ? undefined : resolve(place.root);
    const env: Env = { ...(config.env ?? process.env) };
    for (const name of surface.without ?? []) delete env[name];
    Object.assign(env, surface.env);
    // Literals, not the adapter's constants: `./adapter` imports this module.
    if (root !== undefined) env.RALPH_STATE_ROOT = root;
    if (place.config !== undefined) env.RALPH_PROJECT = resolve(place.config);
    if (place.id !== undefined) env.RALPH_PROJECT_ID = place.id;
    if (place.journal !== undefined) env.RALPH_JOURNAL_HOME = resolve(place.journal);
    const invocation: Invocation = {
      command: config.bunPath,
      args: [join(home, surface.script), ...surface.args, ...(call.args ?? [])],
      cwd: place.folder === undefined ? (root ?? home) : resolve(place.folder),
      env,
      timeoutMs: surface.timeoutMs,
    };
    if (call.input !== undefined) invocation.input = call.input;
    return invocation;
  };

  return {
    at: (place) => ({
      async ask(surface, call = {}) {
        const { status, stdout, stderr } = await run(invocationOf(place, surface, call));
        if (status === 0) return { ...answerOf(surface, stdout), status };
        if (surface.answersOnFailure === true) {
          const answer = answerOf(surface, stdout);
          if (answer.ok) return { ...answer, status };
        }
        return { ok: false, why: reasonOf(surface, status, stderr), status };
      },
    }),
  };
}
