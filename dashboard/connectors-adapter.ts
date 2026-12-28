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
 * It asks through the harness (`cli-read.ts`), which never rejects, so a
 * timeout, a missing `bun`, a non-zero exit or output of the wrong shape all
 * read as a view with no slots and a problem, or a write's `{ok:false}`,
 * never a throw into the route. Only the contract's fields are copied:
 * anything else the CLI prints (a future field, or something it should never
 * have printed) stays here.
 * A write's message is redacted of the token it carried, whatever the CLI
 * already did, because a vendor error may echo it back.
 */
import { configCheckout, isRecord } from "./adapter";
import type { Harness, HarnessAnswer, HarnessSurface } from "./cli-read";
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
} from "./contracts";

/** The flag naming the project whose store a verb acts on. */
export const CONNECTOR_STORE_PROJECT_FLAG = "--project";

export interface ConnectorsAdapter {
  view(): Promise<ConnectorsView>;
  test(connector: StorableConnectorId, request: ConnectorTokenRequest): Promise<ConnectorTestResult>;
  save(connector: StorableConnectorId, request: ConnectorTokenRequest): Promise<ConnectorSaveResult>;
  remove(connector: StorableConnectorId): Promise<ConnectorRemoveResult>;
}

export interface ConnectorsAdapterConfig {
  harness: Harness;
  /** The project's registered checkout. */
  root: string;
  /** The project's id: its credentials are filed under it, and a view the CLI could not produce names it. */
  project: string;
  /** Which checkout holds the project's config; the page's own lookup unless a test pins it. */
  configCheckout?: (root: string) => string;
}

/** Ends a sentence that starts with the command; what was printed is never quoted, as it may hold a token. */
const UNEXPECTED = "printed an unexpected shape";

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

/** Narrow `connectors.ts --json`; a report that names no project is left for the adapter to name. */
function narrowView(value: unknown): Omit<ConnectorsView, "project"> & { project: string | null } {
  if (!isRecord(value) || !Array.isArray(value.slots)) throw new Error(UNEXPECTED);
  const problems = Array.isArray(value.problems) ? value.problems.map(text).filter(defined) : [];
  // A dropped entry says so: a silently missing row would read as a
  // Connector the project does not have.
  const slots: ConnectorSlotView[] = [];
  for (const [index, entry] of value.slots.entries()) {
    const narrowed = slot(entry, problems);
    if (narrowed === null) problems.push(`connectors.ts printed a malformed slot (entry ${index + 1}) and left it out`);
    else slots.push(narrowed);
  }
  return { project: text(value.project), slots, problems };
}

type Refused = { ok: false; message: string };

/**
 * One verb of `connectors/store.ts`: its report on success, or the refusal it
 * prints as `{ok:false}`. A report of another verb is an unexpected shape.
 */
const narrowStore =
  <T extends object>(report: (value: Record<string, unknown>) => T | null) =>
  (value: unknown): T | Refused => {
    if (!isRecord(value)) throw new Error(UNEXPECTED);
    if (value.ok === false) return { ok: false, message: text(value.message) ?? "it refused without saying why" };
    const narrowed = report(value);
    if (narrowed === null) throw new Error(UNEXPECTED);
    return narrowed;
  };

const SURFACE = {
  // `connectors.ts` runs `gh`, `doppler`, `op` and Slack's status hook
  // together, each bounded at 10s by the CLI itself; this leaves room for them
  // and bun's start on a loaded host.
  timeoutMs: 30_000,
  // A page is not a run: the dashboard's own RALPH_PLUGINS (left over in its
  // service environment, or inherited from a loop's shell) says nothing about
  // what the loops run with. The list would read it in place of the config's
  // plugins and call a chosen Slack or Discord not chosen, and the store's
  // Disconnect guard would refuse forever. The checkout's config decides, as
  // for the doctor.
  without: ["RALPH_PLUGINS"],
} as const;

// A refusal is a report too, and the store exits 1 with it.
const STORE = { ...SURFACE, script: "connectors/store.ts", answersOnFailure: true } as const;

/**
 * The commands the page runs; the read-only suite pins them. A store verb is
 * followed by the connector id and `--project <id>`, nothing else: the token
 * goes on stdin.
 */
export const CONNECTORS_SURFACE = {
  view: { ...SURFACE, script: "connectors/connectors.ts", args: ["--json"], narrow: narrowView },
  test: {
    ...STORE,
    args: ["test"],
    narrow: narrowStore<ConnectorTestResult>((value) =>
      value.ok === true ? { ok: true, as: text(value.as) ?? "", message: text(value.message) ?? "" } : null,
    ),
  },
  save: {
    ...STORE,
    args: ["save"],
    narrow: narrowStore<ConnectorSaveResult>((value) =>
      value.saved === true
        ? { saved: true, as: text(value.as) ?? "", configured: value.configured === true, message: text(value.message) ?? "" }
        : null,
    ),
  },
  remove: {
    ...STORE,
    args: ["remove"],
    narrow: narrowStore<ConnectorRemoveResult>((value) => (typeof value.removed === "boolean" ? { removed: value.removed } : null)),
  },
} satisfies Record<string, HarnessSurface<unknown>>;

/**
 * Every text a secret may be printed as: itself, as JSON would escape it, and
 * line by line, since a reason is one line of what the command printed.
 */
const spellings = (secret: string): string[] => [secret, JSON.stringify(secret).slice(1, -1), ...secret.split(/[\r\n]+/).map((line) => line.trim())];

/**
 * Every string in a result (its message, its `as`), redacted of every secret
 * the request carried: the token and Buildkite's retry token alike, since a
 * vendor error can echo either.
 */
function redacted<T extends object>(result: T, request: ConnectorTokenRequest): T {
  const secrets = [request.token, request.retryToken ?? ""]
    .flatMap(spellings)
    .filter((secret) => secret !== "")
    // The longest first: a secret inside another would leave the rest of that one on show.
    .sort((a, b) => b.length - a.length);
  const scrub = (value: string) => secrets.reduce((message, secret) => message.split(secret).join("<redacted>"), value);
  return Object.fromEntries(Object.entries(result).map(([key, value]) => [key, typeof value === "string" ? scrub(value) : value])) as T;
}

/** The token request as the store reads it on stdin: the contract's fields and no other. */
const stdinOf = ({ token, org, project, host, retryToken, channel, site }: ConnectorTokenRequest): string =>
  // JSON leaves out a field that is undefined.
  JSON.stringify({ token, org, project, host, retryToken, channel, site });

const reportOf = <T,>(answer: HarnessAnswer<T>): T | Refused => (answer.ok ? answer.value : { ok: false, message: answer.why });

export function createConnectorsAdapter(config: ConnectorsAdapterConfig): ConnectorsAdapter {
  const { harness, root, project } = config;
  // Found per call, as every other config read of the page does: a main
  // checkout on a branch without `.ralph/` leaves the config to the loops'
  // worktrees, and the CLIs read the config under their cwd. The id is
  // load-bearing: the tracker credential and the Slack settings are filed
  // under it, and a checkout's own guess could name another one.
  const at = () => {
    const checkout = (config.configCheckout ?? configCheckout)(root);
    return harness.at({ root, folder: checkout, config: checkout, id: project });
  };
  const naming = (connector: StorableConnectorId) => [connector, CONNECTOR_STORE_PROJECT_FLAG, project];
  return {
    view: async () => {
      const answer = await at().ask(CONNECTORS_SURFACE.view);
      return answer.ok ? { ...answer.value, project: answer.value.project ?? project } : { project, slots: [], problems: [answer.why] };
    },
    test: async (connector, request) =>
      redacted(reportOf(await at().ask(CONNECTORS_SURFACE.test, { args: naming(connector), input: stdinOf(request) })), request),
    save: async (connector, request) =>
      redacted(reportOf(await at().ask(CONNECTORS_SURFACE.save, { args: naming(connector), input: stdinOf(request) })), request),
    remove: async (connector) => reportOf(await at().ask(CONNECTORS_SURFACE.remove, { args: naming(connector) })),
  };
}
