/**
 * The project's Connectors over HTTP (#159, #160). `GET /api/connectors`
 * reads which Connector fills each Slot, whether it is connected and as
 * whom; the adapter turns any failure into a view with a problem, so the
 * route answers 200 with what it could tell.
 *
 * Three POSTs test, save and remove a Connector's token in the host
 * connector store (#160). They go through the store's CLI, which owns the
 * file and checks the token with the vendor before it keeps it; the route
 * only validates the body. A refused token is a 200 with `{ok:false}` and
 * the CLI's message, like the setup form's tracker test: the form shows it.
 * The token is never echoed back, in a 400 or anywhere else.
 */
import { ControlRouteError, invalid, json, readBody } from "./command-requests";
import {
  STORABLE_CONNECTOR_IDS,
  type ConnectorRemoveResult,
  type ConnectorSaveResult,
  type ConnectorsView,
  type ConnectorTestResult,
  type ConnectorTokenRequest,
  type StorableConnectorId,
} from "./contracts";
import type { ConnectorsAdapter } from "./connectors-adapter";

export const CONNECTORS_PATH = "/api/connectors";
export const CONNECTOR_TEST_PATH = "/api/connectors/test";
export const CONNECTOR_SAVE_PATH = "/api/connectors/save";
export const CONNECTOR_REMOVE_PATH = "/api/connectors/remove";

/** Longer than any vendor token; a bound so the page cannot pipe megabytes into the CLI. */
const MAX_TOKEN_LENGTH = 4096;
/** Longer than any Slack channel id; the store CLI judges the id itself. */
const MAX_CHANNEL_LENGTH = 64;
/** Longer than any Netlify site id (a UUID) or `*.netlify.app` name (63 + 12); Netlify judges the site itself. */
const MAX_SITE_LENGTH = 128;

const WRITE_PATHS = new Set([CONNECTOR_TEST_PATH, CONNECTOR_SAVE_PATH, CONNECTOR_REMOVE_PATH]);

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

/** The response for a connectors path, or null when the path is not one of its. */
export async function handleConnectorsRoute(request: Request, pathname: string, connectors: ConnectorsAdapter): Promise<Response | null> {
  if (pathname === CONNECTORS_PATH) {
    if (request.method !== "GET") return new Response("method not allowed", { status: 405, headers: { allow: "GET" } });
    return json((await connectors.view()) satisfies ConnectorsView);
  }
  if (!WRITE_PATHS.has(pathname)) return null;
  if (request.method !== "POST") return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
  try {
    const body = await readBody(request);
    if (!isObject(body)) throw invalid("the request body must be a JSON object");
    const connector = connectorOf(body);
    if (pathname === CONNECTOR_REMOVE_PATH) return json((await connectors.remove(connector)) satisfies ConnectorRemoveResult);
    const tokenRequest = tokenRequestOf(body);
    if (pathname === CONNECTOR_TEST_PATH) return json((await connectors.test(connector, tokenRequest)) satisfies ConnectorTestResult);
    return json((await connectors.save(connector, tokenRequest)) satisfies ConnectorSaveResult);
  } catch (error) {
    // Only the parsers above throw (the adapter never does); their messages
    // name fields, never values.
    if (error instanceof ControlRouteError) {
      return json({ error: error.name, message: error.message }, error.status);
    }
    throw error;
  }
}
