/**
 * The host's push devices, from the page's side of the process boundary (#871).
 *
 * The page never reads or writes `~/.config/ralph/push/` itself: it runs the
 * harness's `push/push.ts`, which owns the files, their modes and which
 * address is a push service's.
 *
 * An endpoint and its keys are secrets, so they go to the CLI on stdin (argv
 * is readable by every local user through `ps`), and nothing here says them
 * back. Only the contract's fields are copied out of an answer, and a CLI that
 * failed without a refusal of its own is reported by its exit alone: its
 * stderr is not repeated, since a crash can quote its input.
 */
import { join, resolve } from "node:path";

import { defaultBunPath, isRecord } from "./adapter";
import type { Env, PushAlertsView, PushChoices, PushDeviceRequest, PushDeviceResult, PushDeviceView, PushOutcomeView, PushView } from "./contracts";
import { guarded, type ExecResult, type Executor } from "./executor";

export const PUSH_SCRIPT = "push/push.ts";

/**
 * Every verb the page runs, one script. `register`, `rename` and `choose` take
 * their fields on stdin; `rename`, `choose` and `remove` take the device's id
 * as their one argument. The read-only suite pins this list.
 */
export const PUSH_SURFACE = {
  view: { script: PUSH_SCRIPT, args: ["view"] },
  register: { script: PUSH_SCRIPT, args: ["register"] },
  rename: { script: PUSH_SCRIPT, args: ["rename"] },
  choose: { script: PUSH_SCRIPT, args: ["choose"] },
  remove: { script: PUSH_SCRIPT, args: ["remove"] },
  test: { script: PUSH_SCRIPT, args: ["test"] },
} as const;

/** `refused`: the CLI said no, in words safe to show. Otherwise it did not answer. */
export type PushAnswer<T> = { ok: true; value: T } | { ok: false; refused: boolean; message: string };

export interface PushAdapter {
  view(): Promise<PushAnswer<PushView>>;
  act(request: PushDeviceRequest): Promise<PushAnswer<PushDeviceResult>>;
}

export interface PushAdapterConfig {
  /** The harness checkout `push/push.ts` is run from. */
  cliDir: string;
  bunPath?: string;
  env?: Env;
  exec: Executor;
}

/** The argv and stdin of one request. */
export function pushInvocation(request: PushDeviceRequest): { args: string[]; input?: string } {
  switch (request.action) {
    case "register": {
      const { endpoint, keys, name, origin } = request;
      return { args: [...PUSH_SURFACE.register.args], input: JSON.stringify({ endpoint, keys, name, origin }) };
    }
    case "rename":
      return { args: [...PUSH_SURFACE.rename.args, request.device], input: JSON.stringify({ name: request.name }) };
    case "choose": {
      // `stringify` leaves out what is undefined, so the CLI sees the same patch.
      const { kinds, projects } = request;
      return { args: [...PUSH_SURFACE.choose.args, request.device], input: JSON.stringify({ kinds, projects }) };
    }
    case "remove":
      return { args: [...PUSH_SURFACE.remove.args, request.device] };
    case "test":
      return { args: [...PUSH_SURFACE.test.args] };
  }
}

/** Not the shape the contract names: caught below, so no part of the output is shown. */
class Unexpected extends Error {}

const text = (value: unknown): string => {
  if (typeof value !== "string") throw new Unexpected();
  return value;
};
const flag = (value: unknown): boolean => {
  if (typeof value !== "boolean") throw new Unexpected();
  return value;
};
const textOrNull = (value: unknown): string | null => (value === null ? null : text(value));
const record = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) throw new Unexpected();
  return value;
};
const list = <T>(value: unknown, entry: (fields: Record<string, unknown>) => T): T[] => {
  if (!Array.isArray(value)) throw new Unexpected();
  return value.map((item) => entry(record(item)));
};

const alertsOf = (value: unknown): PushAlertsView => {
  const { on, why } = record(value);
  return { on: flag(on), why: textOrNull(why) };
};
const problemOf = ({ id, why }: Record<string, unknown>): { id: string; why: string } => ({ id: text(id), why: text(why) });

const idsOrNull = (value: unknown): string[] | null => {
  if (value === null) return null;
  if (!Array.isArray(value)) throw new Unexpected();
  return value.map(text);
};
const choicesOf = (value: unknown): PushChoices => {
  const { kinds, projects } = record(value);
  return { kinds: Object.fromEntries(Object.entries(record(kinds)).map(([kind, on]) => [kind, flag(on)])), projects: idsOrNull(projects) };
};

const deviceOf = ({ id, name, origin, addedAt, updatedAt, last, choices }: Record<string, unknown>): PushDeviceView => {
  const sent = last === null ? null : record(last);
  return {
    id: text(id),
    name: text(name),
    origin: text(origin),
    addedAt: text(addedAt),
    updatedAt: text(updatedAt),
    last: sent === null ? null : { at: text(sent.at), ok: flag(sent.ok), why: textOrNull(sent.why) },
    choices: choicesOf(choices),
  };
};

const outcomeOf = ({ id, name, outcome, why }: Record<string, unknown>): PushOutcomeView => {
  if (outcome !== "delivered" && outcome !== "failed" && outcome !== "gone") throw new Unexpected();
  return { id: text(id), name: text(name), outcome, why: textOrNull(why) };
};

const viewOf = (fields: Record<string, unknown>): PushView => ({
  publicKey: textOrNull(fields.publicKey),
  keyProblem: textOrNull(fields.keyProblem),
  alerts: alertsOf(fields.alerts),
  kinds: list(fields.kinds, ({ id, name, on }) => ({ id: text(id), name: text(name), on: flag(on) })),
  projects: idsOrNull(fields.projects),
  devices: list(fields.devices, deviceOf),
  malformed: list(fields.malformed, problemOf),
});

const resultOf = (action: PushDeviceRequest["action"], fields: Record<string, unknown>): PushDeviceResult => {
  switch (action) {
    case "register":
      return { action, device: text(fields.id), created: flag(fields.created), alerts: alertsOf(fields.alerts) };
    case "rename":
      return { action, device: text(fields.id) };
    case "choose":
      return { action, device: text(fields.id), choices: choicesOf(fields.choices) };
    case "remove":
      return { action, device: text(fields.id), removed: flag(fields.removed), alerts: alertsOf(fields.alerts) };
    case "test":
      return { action, sent: list(fields.sent, outcomeOf), skipped: list(fields.skipped, problemOf) };
  }
};

/** What the CLI answered, narrowed; anything off-shape is a failure that quotes nothing. */
function answerOf<T>(verb: string, result: ExecResult, narrow: (fields: Record<string, unknown>) => T): PushAnswer<T> {
  const failed = (why: string): PushAnswer<T> => ({ ok: false, refused: false, message: `push.ts ${verb} ${why}` });
  if (result.status === null) return failed("did not finish");
  let fields: unknown;
  try {
    fields = JSON.parse(result.stdout);
  } catch {
    return failed(result.status === 0 ? "did not print JSON" : `exited ${result.status} without saying why`);
  }
  if (isRecord(fields) && fields.ok === false && typeof fields.message === "string") {
    return { ok: false, refused: true, message: fields.message };
  }
  if (result.status !== 0) return failed(`exited ${result.status} without saying why`);
  try {
    return { ok: true, value: narrow(record(fields)) };
  } catch (error) {
    if (error instanceof Unexpected) return failed("printed an unexpected shape");
    throw error;
  }
}

export function createPushAdapter(config: PushAdapterConfig): PushAdapter {
  const cliDir = resolve(config.cliDir);
  const bunPath = config.bunPath ?? defaultBunPath();
  const exec = guarded(config.exec);
  const run = (args: readonly string[], input?: string): Promise<ExecResult> =>
    exec({
      command: bunPath,
      args: [join(cliDir, PUSH_SCRIPT), ...args],
      cwd: cliDir,
      env: { ...process.env, ...config.env },
      ...(input === undefined ? {} : { input }),
    });
  return {
    view: async () => answerOf("view", await run(PUSH_SURFACE.view.args), viewOf),
    act: async (request) => {
      const { args, input } = pushInvocation(request);
      return answerOf(request.action, await run(args, input), (fields) => resultOf(request.action, fields));
    },
  };
}
