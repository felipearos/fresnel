/**
 * The project's Connectors (#159), from the page's side of the process
 * boundary: it runs the harness's `connectors.ts --json` in the checkout
 * holding the project's config and narrows what it prints, never importing
 * `connectors/` — the CLI owns which credentials and sign-ins it reads.
 *
 * One read and nothing else. It owns the executor behind `guarded()`, so a
 * timeout, a missing `bun`, a non-zero exit or output of the wrong shape all
 * read as a view with no slots and a problem, never a throw into the route.
 * Only the contract's fields are copied: anything else the CLI prints (a
 * future field, or something it should never have printed) stays here.
 */
import { join, resolve } from "node:path";

import { ADAPTER_ENV, configCheckout, defaultBunPath, isRecord } from "./adapter";
import { CONNECTOR_STATES, type ConnectorSlotView, type ConnectorState, type ConnectorsView, type ConnectorView, type Env } from "./contracts";
import { guarded, type ExecResult, type Executor } from "./executor";

export const CONNECTORS_SCRIPT = "connectors/connectors.ts";

/** The one argv the page runs; the read-only suite pins it. */
export const CONNECTORS_SURFACE = {
  view: { script: CONNECTORS_SCRIPT, args: ["--json"] },
} as const;

/**
 * The CLI runs `gh`, `doppler` and Slack's status hook together, each
 * bounded at 10s by the CLI itself; this leaves room for them and bun's
 * start on a loaded host.
 */
export const CONNECTORS_TIMEOUT_MS = 30_000;

export interface ConnectorsAdapter {
  view(): Promise<ConnectorsView>;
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
  return { id, slot, name, builtin: value.builtin === true, state, as: text(value.as), detail: text(value.detail) ?? "" };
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
  return { id, title: text(value.title) ?? id, connectors };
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

export function createConnectorsAdapter(config: ConnectorsAdapterConfig): ConnectorsAdapter {
  const root = resolve(config.root);
  const bunPath = config.bunPath ?? defaultBunPath();
  const exec = guarded(config.exec);
  const script = join(resolve(config.cliDir), CONNECTORS_SCRIPT);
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
  };
}
