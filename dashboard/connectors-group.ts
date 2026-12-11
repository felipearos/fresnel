/**
 * The project's Connectors, answered by the registry (#159, #160, #351).
 * `GET /api/connectors` reads which Connector fills each Slot, whether it is
 * connected and as whom; the adapter turns any failure into a view with a
 * problem, so the row answers 200 with what it could tell.
 *
 * Three POSTs test, save and remove a Connector's token in the host
 * connector store (#160). They go through the store's CLI, which owns the
 * file and checks the token with the vendor before it keeps it; the handler
 * only validates the body. A refused token is a 200 with `{ok:false}` and
 * the CLI's message, like the setup form's tracker test: the form shows it.
 * The token is never echoed back, in a 400 or anywhere else.
 *
 * The dispatcher owns the path and the 405. Without an adapter the four rows
 * are not served, so the server answers its generic 404.
 */
import type { LocalContext } from "./local-world";
import { ControlRouteError, invalid, readBody } from "./command-requests";
import { STORABLE_CONNECTOR_IDS, type ConnectorTokenRequest, type StorableConnectorId } from "./contracts";
import type { ConnectorsAdapter } from "./connectors-adapter";
import { NOT_SERVED, type RouteRefusal, type RouteWorld } from "./route-table";

type ConnectorsRows = Pick<
  RouteWorld<LocalContext>,
  "GET /api/connectors" | "POST /api/connectors/test" | "POST /api/connectors/save" | "POST /api/connectors/remove"
>;

/** Longer than any vendor token; a bound so the page cannot pipe megabytes into the CLI. */
const MAX_TOKEN_LENGTH = 4096;
/** Longer than any Slack channel id; the store CLI judges the id itself. */
const MAX_CHANNEL_LENGTH = 64;
/** Longer than any Netlify site id (a UUID) or `*.netlify.app` name (63 + 12); Netlify judges the site itself. */
const MAX_SITE_LENGTH = 128;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function connectorOf(body: Record<string, unknown>): StorableConnectorId {
  const connector = body.connector;
  if (typeof connector !== "string" || !(STORABLE_CONNECTOR_IDS as readonly string[]).includes(connector)) {
    throw invalid(`'connector' must be one of ${STORABLE_CONNECTOR_IDS.join(", ")}`);
  }
  return connector as StorableConnectorId;
}

/** The token request, checked; no message here ever quotes the token. */
function tokenRequestOf(body: Record<string, unknown>): ConnectorTokenRequest {
  const { token, org, project, host, retryToken, channel, site } = body;
  if (typeof token !== "string" || token.trim() === "") throw invalid("'token' is required: paste the Connector's token");
  if (token.length > MAX_TOKEN_LENGTH) throw invalid(`'token' is longer than ${MAX_TOKEN_LENGTH} characters`);
  if (org !== undefined && typeof org !== "string") throw invalid("'org' must be a string");
  if (project !== undefined && typeof project !== "string") throw invalid("'project' must be a string");
  if (host !== undefined && typeof host !== "string") throw invalid("'host' must be a string");
  if (retryToken !== undefined && typeof retryToken !== "string") throw invalid("'retryToken' must be a string");
  if (typeof retryToken === "string" && retryToken.length > MAX_TOKEN_LENGTH) throw invalid(`'retryToken' is longer than ${MAX_TOKEN_LENGTH} characters`);
  if (channel !== undefined && typeof channel !== "string") throw invalid("'channel' must be a string");
  if (site !== undefined && typeof site !== "string") throw invalid("'site' must be a string");
  const optional = (value: string | undefined) => (value === undefined || value.trim() === "" ? undefined : value.trim());
  const narrowedOrg = optional(org);
  const narrowedProject = optional(project);
  const narrowedHost = optional(host);
  const narrowedRetryToken = optional(retryToken);
  const narrowedChannel = optional(channel);
  const narrowedSite = optional(site);
  // A Slack channel id is short; the cap keeps a pasted token or message out
  // of the settings the CLI writes. Its shape (C…) is the CLI's to refuse.
  if (narrowedChannel !== undefined && narrowedChannel.length > MAX_CHANNEL_LENGTH) throw invalid(`'channel' is longer than ${MAX_CHANNEL_LENGTH} characters`);
  if (narrowedSite !== undefined && narrowedSite.length > MAX_SITE_LENGTH) throw invalid(`'site' is longer than ${MAX_SITE_LENGTH} characters`);
  return {
    token: token.trim(),
    ...(narrowedOrg === undefined ? {} : { org: narrowedOrg }),
    ...(narrowedProject === undefined ? {} : { project: narrowedProject }),
    ...(narrowedHost === undefined ? {} : { host: narrowedHost }),
    ...(narrowedRetryToken === undefined ? {} : { retryToken: narrowedRetryToken }),
    ...(narrowedChannel === undefined ? {} : { channel: narrowedChannel }),
    ...(narrowedSite === undefined ? {} : { site: narrowedSite }),
  };
}

/** The body, checked as an object, with its Connector. */
async function writeOf(request: Request): Promise<{ body: Record<string, unknown>; connector: StorableConnectorId }> {
  const body = await readBody(request);
  if (!isObject(body)) throw invalid("the request body must be a JSON object");
  return { body, connector: connectorOf(body) };
}

/**
 * A control refusal thrown by the parsers becomes the refusal it names. Only
 * the parsers throw (the adapter never does); their messages name fields,
 * never values, so the token is not echoed.
 */
async function refusing<T>(work: () => Promise<T>): Promise<T | RouteRefusal> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
    throw error;
  }
}

export function connectorsGroup(connectors: ConnectorsAdapter | undefined): ConnectorsRows {
  if (connectors === undefined) {
    return {
      "GET /api/connectors": NOT_SERVED,
      "POST /api/connectors/test": NOT_SERVED,
      "POST /api/connectors/save": NOT_SERVED,
      "POST /api/connectors/remove": NOT_SERVED,
    };
  }
  return {
    "GET /api/connectors": async () => ({ body: await connectors.view() }),
    "POST /api/connectors/test": ({ context }) =>
      refusing(async () => {
        const { body, connector } = await writeOf(context.request);
        return { body: await connectors.test(connector, tokenRequestOf(body)) };
      }),
    "POST /api/connectors/save": ({ context }) =>
      refusing(async () => {
        const { body, connector } = await writeOf(context.request);
        return { body: await connectors.save(connector, tokenRequestOf(body)) };
      }),
    // Removing needs no token: the Connector alone names what to drop.
    "POST /api/connectors/remove": ({ context }) =>
      refusing(async () => {
        const { connector } = await writeOf(context.request);
        return { body: await connectors.remove(connector) };
      }),
  };
}
