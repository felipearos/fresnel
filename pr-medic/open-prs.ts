/**
 * The open pull requests the medic's gate decides on: one GraphQL query and
 * the reading of its answer, both pure. `gh pr list --json commits` asks for a
 * hundred authors of every commit, which costs about forty points a read; this
 * query names only what the gate uses and costs about two (#1073).
 */

/**
 * How many open pull requests one read takes: the newest, in one page. A project
 * keeps about ten open, and every one more is paid for on every read.
 */
export const PR_LIST_LIMIT = 40;

/**
 * How many commits of each, the newest: enough to find the head and count the
 * medic pushes on top. It is also the most `prMedic.maxPushes` can mean
 * (`gate.ts`'s `pushCap`), so lowering it lowers that cap.
 */
export const PR_COMMITS = 20;

export interface PrCommit {
  oid?: string;
  committedDate?: string;
  messageHeadline?: string;
  messageBody?: string;
}

/** One open pull request, in the shape `gh pr list --json` and `gh pr view --json` give. */
export interface OperatorPr {
  number: number;
  isDraft: boolean;
  headRefName: string;
  headRefOid: string;
  mergeStateStatus?: string;
  labels?: { name: string }[];
  statusCheckRollup?: unknown[];
  /** Oldest first. */
  commits?: PrCommit[];
}

// One line: a call is logged and compared as one.
const QUERY = [
  "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {",
  `pullRequests(first: ${PR_LIST_LIMIT}, states: OPEN, orderBy: {field: CREATED_AT, direction: DESC}) { nodes {`,
  "number isDraft headRefName headRefOid mergeStateStatus",
  "labels(first: 100) { nodes { name } }",
  `commits(last: ${PR_COMMITS}) { nodes { commit { oid committedDate messageHeadline messageBody } } }`,
  // Its own alias: beside the commits above, every one of them would carry its checks.
  "head: commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes { __typename",
  "... on CheckRun { name status conclusion startedAt completedAt detailsUrl }",
  "... on StatusContext { context state targetUrl createdAt }",
  "} } } } } }",
  "} } } }",
].join(" ");

/** The `gh` argv of the read. gh fills `{owner}` and `{repo}` from the checkout's remote, as in `ci/merge-wait.ts`. */
export const openPrsArgs = (): string[] => ["api", "graphql", "-f", `query=${QUERY}`, "-F", "owner={owner}", "-F", "name={repo}"];

type Fields = Record<string, unknown>;

const fieldsOf = (value: unknown): Fields | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : null;

/** The objects in a connection's `nodes`; none when the connection is missing. */
function nodesOf(connection: unknown): Fields[] {
  const nodes = fieldsOf(connection)?.nodes;
  return Array.isArray(nodes) ? nodes.map(fieldsOf).filter((node): node is Fields => node !== null) : [];
}

const commitsOf = (connection: unknown): Fields[] =>
  nodesOf(connection)
    .map((node) => fieldsOf(node.commit))
    .filter((commit): commit is Fields => commit !== null);

const jsonOf = (raw: string): Fields | null => {
  try {
    return fieldsOf(JSON.parse(raw));
  } catch {
    return null;
  }
};

/** One check as `gh pr list` spells it: a status's `startedAt`, and `""` for a conclusion not reached. */
function flatCheck(node: Fields): Fields {
  if (node.__typename === "StatusContext") {
    const { createdAt, ...status } = node;
    return { ...status, startedAt: createdAt };
  }
  return { ...node, conclusion: node.conclusion ?? "" };
}

function flatCommit(commit: Fields): PrCommit {
  const flat: PrCommit = {};
  for (const key of ["oid", "committedDate", "messageHeadline", "messageBody"] as const) {
    const value = commit[key];
    if (typeof value === "string") flat[key] = value;
  }
  return flat;
}

function operatorPr(node: unknown): OperatorPr | null {
  const fields = fieldsOf(node);
  if (fields === null) return null;
  const { number, isDraft, headRefName, headRefOid, mergeStateStatus } = fields;
  if (typeof number !== "number" || !Number.isInteger(number) || typeof isDraft !== "boolean") return null;
  if (typeof headRefName !== "string" || typeof headRefOid !== "string") return null;
  return {
    number,
    isDraft,
    headRefName,
    headRefOid,
    ...(typeof mergeStateStatus === "string" ? { mergeStateStatus } : {}),
    labels: nodesOf(fields.labels).flatMap(({ name }) => (typeof name === "string" ? [{ name }] : [])),
    statusCheckRollup: commitsOf(fields.head).flatMap((commit) =>
      nodesOf(fieldsOf(commit.statusCheckRollup)?.contexts).map(flatCheck),
    ),
    commits: commitsOf(fields.commits).map(flatCommit),
  };
}

/**
 * What GitHub's `errors` say, joined, or null when the answer has none to
 * read. `gh` exits non-zero on them; an answer that arrives as a success with
 * errors in it must not be taken for one.
 */
export function answerErrors(raw: string): string | null {
  const errors = jsonOf(raw)?.errors;
  if (!Array.isArray(errors)) return null;
  const messages = errors.map((error) => fieldsOf(error)?.message).filter((message) => typeof message === "string" && message !== "");
  return messages.length === 0 ? null : messages.join("; ");
}

/**
 * The answer as pull requests, or null when it is not one. One bad entry
 * refuses the whole answer: a pull request left out would read as closed, and
 * its adoption or wait would end on it.
 */
export function parseOpenPrs(raw: string): OperatorPr[] | null {
  const answer = jsonOf(raw);
  // A partial answer beside errors is refused too, as `gh` itself does.
  if (answer === null || (Array.isArray(answer.errors) && answer.errors.length > 0)) return null;
  const nodes = fieldsOf(fieldsOf(fieldsOf(answer.data)?.repository)?.pullRequests)?.nodes;
  if (!Array.isArray(nodes)) return null;
  const prs: OperatorPr[] = [];
  for (const node of nodes) {
    const pr = operatorPr(node);
    if (pr === null) return null;
    prs.push(pr);
  }
  return prs;
}
