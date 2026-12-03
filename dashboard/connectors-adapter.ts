/**
 * The project's Connectors (#159), from the page's side of the process
 * boundary: it runs the harness's `connectors.ts --json` in the checkout
 * holding the project's config and narrows what it prints, never importing
 * `connectors/` — the CLI owns which credentials and sign-ins it reads.
 *
 * One read, and three writes (#160) through the host connector store's CLI,
 * `connectors/store.ts`: test, save and remove a Connector's token. The
 * writes go through that CLI rather than the page's own fs because the store
 * owns the file's place, its 0600 mode and the vendor check before a save;
 * the page only carries the token across, on stdin and never in argv (argv
 * is readable by every local user through `ps`).
 *
 * It owns the executor behind `guarded()`, so a timeout, a missing `bun`, a
 * non-zero exit or output of the wrong shape all read as a view with no
 * slots and a problem, or a write's `{ok:false}`, never a throw into the
 * route. Only the contract's fields are copied: anything else the CLI prints
 * (a future field, or something it should never have printed) stays here.
 * A write's message is redacted of the token it carried, whatever the CLI
 * already did, because a vendor error may echo it back.
 */
import { join, resolve } from "node:path";

import { ADAPTER_ENV, configCheckout, defaultBunPath, isRecord } from "./adapter";
import {
  CONNECTOR_STATES,
  type ConnectorRemoveResult,
  type ConnectorSaveResult,
  type ConnectorTestResult,
  type ConnectorTokenRequest,
  type StorableConnectorId,
  type ConnectorSlotView,
  type ConnectorState,
  type ConnectorsView,
  type ConnectorView,
  type Env,
} from "./contracts";
import { guarded, type ExecResult, type Executor } from "./executor";

export const CONNECTORS_SCRIPT = "connectors/connectors.ts";
export const CONNECTOR_STORE_SCRIPT = "connectors/store.ts";

/**
 * The argv the page runs; the read-only suite pins them. A store verb is
 * followed by the connector id and `--project <id>`, nothing else: the token
 * goes on stdin.
 */
export const CONNECTORS_SURFACE = {
  view: { script: CONNECTORS_SCRIPT, args: ["--json"] },
  test: { script: CONNECTOR_STORE_SCRIPT, args: ["test"] },
  save: { script: CONNECTOR_STORE_SCRIPT, args: ["save"] },
  remove: { script: CONNECTOR_STORE_SCRIPT, args: ["remove"] },
} as const;

/** The flag naming the project whose store a verb acts on. */
export const CONNECTOR_STORE_PROJECT_FLAG = "--project";

/**
 * The CLI runs `gh`, `doppler`, `op` and Slack's status hook together, each
 * bounded at 10s by the CLI itself; this leaves room for them and bun's
 * start on a loaded host.
 */
export const CONNECTORS_TIMEOUT_MS = 30_000;

export interface ConnectorsAdapter {
  view(): Promise<ConnectorsView>;
  test(connector: StorableConnectorId, request: ConnectorTokenRequest): Promise<ConnectorTestResult>;
  save(connector: StorableConnectorId, request: ConnectorTokenRequest): Promise<ConnectorSaveResult>;
  remove(connector: StorableConnectorId): Promise<ConnectorRemoveResult>;
}

export interface ConnectorsAdapterConfig {
  /** The harness checkout `connectors.ts` is run from. */
  cliDir: string;
  /** The project's registered checkout. */
  root: string;
  /** The project's id, named in a view the CLI could not produce. */
  project: string;
  bunPath?: string;
  env?: Env;
  exec: Executor;
  /** Which checkout holds the project's config; the page's own lookup unless a test pins it. */
  configCheckout?: (root: string) => string;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
const defined = <T,>(value: T | null): value is T => value !== null;

function connector(value: unknown): ConnectorView | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  const slot = text(value.slot);
  const name = text(value.name);
  if (id === null || slot === null || name === null) return null;
  // A state this page does not know is one it cannot vouch for.
  const state: ConnectorState = (CONNECTOR_STATES as readonly unknown[]).includes(value.state) ? (value.state as ConnectorState) : "unknown";
  const via = text(value.via);
  return {
    id,
    slot,
    name,
    builtin: value.builtin === true,
    state,
    as: text(value.as),
    detail: text(value.detail) ?? "",
    ...(via === null ? {} : { via }),
    // Only a literal true: a stored-not-chosen tracker gets a Disconnect and
    // holds a switch, so an off-shape value must not grant either.
    ...(value.stored === true ? { stored: true } : {}),
  };
}

/**
 * A slot, its malformed connectors left out with one problem each. The
 * problem names the entry's place, never its content: a dropped entry is
 * exactly the one whose fields cannot be vouched for.
 */
function slot(value: unknown, problems: string[]): ConnectorSlotView | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  if (id === null) return null;
  const connectors: ConnectorView[] = [];
  if (Array.isArray(value.connectors)) {
    for (const [index, entry] of value.connectors.entries()) {
      const narrowed = connector(entry);
      if (narrowed === null) problems.push(`connectors.ts printed a malformed connector in slot ${id} (entry ${index + 1}) and left it out`);
      else connectors.push(narrowed);
    }
  }
  // Anything but a literal true reads as one-at-a-time: a report from before
  // the field (or a malformed one) must not offer a second chat Connector.
  return { id, title: text(value.title) ?? id, several: value.several === true, connectors };
}

/** Narrow `connectors.ts --json`; anything off-shape is a problem, never a throw. */
export function parseConnectorsView(result: ExecResult, project: string): ConnectorsView {
  const failed = (problem: string): ConnectorsView => ({ project, slots: [], problems: [problem] });
  if (result.status !== 0) {
    const status = result.status === null ? "did not finish" : `exited ${result.status}`;
    return failed(`connectors.ts ${status}: ${text(result.stderr) ?? "it said nothing about why"}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(result.stdout);
  } catch {
    return failed(`connectors.ts did not print JSON: ${result.stdout.trim().slice(0, 200)}`);
  }
  if (!isRecord(value) || !Array.isArray(value.slots)) {
    return failed(`connectors.ts printed an unexpected shape: ${JSON.stringify(value)?.slice(0, 200)}`);
  }
  const problems = Array.isArray(value.problems) ? value.problems.map(text).filter(defined) : [];
  // A dropped entry says so: a silently missing row would read as a
  // Connector the project does not have.
  const slots: ConnectorSlotView[] = [];
  for (const [index, entry] of value.slots.entries()) {
    const narrowed = slot(entry, problems);
    if (narrowed === null) problems.push(`connectors.ts printed a malformed slot (entry ${index + 1}) and left it out`);
    else slots.push(narrowed);
  }
  return { project: text(value.project) ?? project, slots, problems };
}

type StoreVerb = "test" | "save" | "remove";

/** The token taken out of a message, wherever the CLI or a vendor put it. */
function redact(message: string, token: string | null): string {
  return token === null || token === "" ? message : message.split(token).join("<redacted>");
}

/**
 * One JSON line from `connectors/store.ts <verb>`, narrowed to the verb's
 * contract. Exit 0 and 1 both print a report; anything else (exit 64's usage,
 * a run that never finished, output of the wrong shape) is the harness
 * failing, said as `connectors/store.ts <verb>: <reason>`.
 */
export function parseStoreResult(verb: "test", result: ExecResult): ConnectorTestResult;
export function parseStoreResult(verb: "save", result: ExecResult): ConnectorSaveResult;
export function parseStoreResult(verb: "remove", result: ExecResult): ConnectorRemoveResult;
export function parseStoreResult(verb: StoreVerb, result: ExecResult): ConnectorTestResult | ConnectorSaveResult | ConnectorRemoveResult {
  const failed = (reason: string) => ({ ok: false as const, message: `${CONNECTOR_STORE_SCRIPT} ${verb}: ${reason}` });
  if (result.status !== 0 && result.status !== 1) {
    const status = result.status === null ? "did not finish" : `exited ${result.status}`;
    return failed(`${status}: ${text(result.stderr) ?? "it said nothing about why"}`);
  }
  const line = result.stdout.trim().split("\n").at(-1) ?? "";
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return failed(`did not print JSON (exit ${result.status})`);
  }
  if (!isRecord(value)) return failed("printed an unexpected shape");
  if (value.ok === false) return { ok: false, message: text(value.message) ?? "it refused without saying why" };
  if (verb === "test" && value.ok === true) {
    return { ok: true, as: text(value.as) ?? "", message: text(value.message) ?? "" };
  }
  if (verb === "save" && value.saved === true) {
    return { saved: true, as: text(value.as) ?? "", configured: value.configured === true, message: text(value.message) ?? "" };
  }
  if (verb === "remove" && typeof value.removed === "boolean") return { removed: value.removed };
  return failed("printed an unexpected shape");
}

/**
 * Every string in a result (its message, its `as`), redacted of every secret
 * the request carried: the token and Buildkite's retry token alike, since a
 * vendor error can echo either.
 */
function redacted<T extends object>(result: T, request: ConnectorTokenRequest): T {
  const secrets = [request.token, request.retryToken].filter((secret): secret is string => secret !== undefined && secret !== "");
  const scrub = (value: string) => secrets.reduce((message, secret) => redact(message, secret), value);
  return Object.fromEntries(Object.entries(result).map(([key, value]) => [key, typeof value === "string" ? scrub(value) : value])) as T;
}

export function createConnectorsAdapter(config: ConnectorsAdapterConfig): ConnectorsAdapter {
  const root = resolve(config.root);
  const bunPath = config.bunPath ?? defaultBunPath();
  const exec = guarded(config.exec);
  const script = join(resolve(config.cliDir), CONNECTORS_SCRIPT);
  const storeScript = join(resolve(config.cliDir), CONNECTOR_STORE_SCRIPT);
  // Found per call, as every other config read of the page does: a main
  // checkout on a branch without `.ralph/` leaves the config to the loops'
  // worktrees, and the CLIs read the config under their cwd.
  const where = (): { checkout: string; env: Env } => {
    const checkout = (config.configCheckout ?? configCheckout)(root);
    // `RALPH_PROJECT_ID` is load-bearing: the tracker credential and the
    // Slack settings are filed under the project id, and a checkout's own
    // guess could name another one.
    const env: Env = { ...process.env, ...config.env, [ADAPTER_ENV.loopStateRoot]: root, [ADAPTER_ENV.project]: checkout, RALPH_PROJECT_ID: config.project };
    // A page is not a run: the dashboard's own RALPH_PLUGINS (left over in its
    // service environment, or inherited from a loop's shell) says nothing about
    // what the loops run with, and the store's Disconnect guard would read it
    // as theirs and refuse forever. The checkout's config decides, as for the doctor.
    delete env.RALPH_PLUGINS;
    return { checkout, env };
  };
  /** One store verb; the request, if any, goes on stdin as one JSON object. */
  const store = async (verb: StoreVerb, connector: StorableConnectorId, request: ConnectorTokenRequest | null): Promise<ExecResult> => {
    const { checkout, env } = where();
    const args = [storeScript, ...CONNECTORS_SURFACE[verb].args, connector, CONNECTOR_STORE_PROJECT_FLAG, config.project];
    const input =
      request === null
        ? undefined
        : JSON.stringify({
            token: request.token,
            ...(request.org === undefined ? {} : { org: request.org }),
            ...(request.project === undefined ? {} : { project: request.project }),
            ...(request.host === undefined ? {} : { host: request.host }),
            ...(request.retryToken === undefined ? {} : { retryToken: request.retryToken }),
            ...(request.channel === undefined ? {} : { channel: request.channel }),
            ...(request.site === undefined ? {} : { site: request.site }),
          });
    return exec({ command: bunPath, args, cwd: checkout, env, timeoutMs: CONNECTORS_TIMEOUT_MS, ...(input === undefined ? {} : { input }) });
  };
  return {
    view: async () => {
      // Found per read, as every other config read of the page does: a main
      // checkout on a branch without `.ralph/` leaves the config to the
      // loops' worktrees, and the CLI reads the config under its cwd.
      const checkout = (config.configCheckout ?? configCheckout)(root);
      // `RALPH_PROJECT_ID` is load-bearing: the tracker credential and the
      // Slack settings are filed under the project id, and a checkout's own
      // guess could name another one.
      const env: Env = { ...process.env, ...config.env, [ADAPTER_ENV.loopStateRoot]: root, [ADAPTER_ENV.project]: checkout, RALPH_PROJECT_ID: config.project };
      const result = await exec({ command: bunPath, args: [script, ...CONNECTORS_SURFACE.view.args], cwd: checkout, env });
      return parseConnectorsView(result, config.project);
    },
    test: async (connector, request) => redacted(parseStoreResult("test", await store("test", connector, request)), request),
    save: async (connector, request) => redacted(parseStoreResult("save", await store("save", connector, request)), request),
    remove: async (connector) => parseStoreResult("remove", await store("remove", connector, null)),
  };
}
