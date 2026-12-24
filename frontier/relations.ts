/**
 * How a ticket relates to others: the one rule for reading its parent and its
 * blockers out of its body and its tracker's own link (#611).
 *
 * Stateless on purpose. The project whose issues are read is an argument
 * (`ProjectIdentity`), so a caller cannot read a body before some other module
 * has set the project up, and two projects can be read in one process.
 */
import { trackerKey, type ProjectConfig } from "../loop/project-config";
import { foreignRefKey, type ForeignRef } from "../tracker/types";

/** Which project's issues are being read. */
export type ProjectIdentity =
  /**
   * `repository` is `owner/name`, compared in any letter case. Null when it is
   * not known: an `owner/name#n` slug is then not judged, and counts as ours.
   */
  | { kind: "github"; repository: string | null }
  /**
   * Linear, Jira or a local tracker. ONLY `<KEY>-n` is a ticket: in such a body
   * `#73` is a GitHub pull request (AND-184 cites "PR #73"), and reading it as
   * ticket 73 would invent a blocker.
   */
  | { kind: "keyed"; key: string };

/** The identity a loaded project config describes. */
export function identityOf(config: Pick<ProjectConfig, "repo" | "tracker">): ProjectIdentity {
  const key = trackerKey(config.tracker);
  if (key !== null) return { kind: "keyed", key };
  // `#12` in a ticket is a ticket, wherever that ticket is built (#924).
  return { kind: "github", repository: (config.tracker.kind === "github" ? config.tracker.repo : undefined) ?? config.repo };
}

/**
 * What stands before a ticket's number in a pull request of this checkout, as a
 * pattern: `#`, or `owner/name#` when the tickets are another repository's
 * issues (`issuesElsewhere`, #924), where a bare `#12` is not ticket 12.
 */
export const ticketMark = (elsewhere: string | null): string => `${elsewhere === null ? "" : escapeKey(elsewhere)}#`;

/**
 * A reference written under a ticket's `## Blocked by` or `## Parent` that the
 * frontier does not count as an edge: another repository's `owner/repo#n`, or
 * another tracker's key. Kept rather than only said on stderr because a
 * dropped blocker makes a ticket look unblocked, and whoever reads the report
 * (the dashboard) never sees the supervisor's stderr.
 */
export interface DroppedReference {
  /** The section it sat under: "Blocked by" or "Parent". */
  heading: string;
  /** The reference as written, e.g. "example-org/other#15" or "OPS-12". */
  reference: string;
  /** Why it is not an edge, in one plain sentence. */
  reason: string;
}

/**
 * A line that says "None" and means it: the word alone or closed off by
 * punctuation, behind a list marker or in emphasis. `None of these: #12` is a
 * sentence about #12, so a plain word after it does not count.
 */
const OPENING_NONE =
  /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(\*{1,3}|_{1,3}|)none\1?\s*(?:$|[.,;:(\u2013\u2014-])/i;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])(?:\s|$)/;

/**
 * A `## Blocked by` section without the paragraph that opens it with "None":
 * "None. If #4748 merges first, check the status read" names a ticket and
 * declares no blocker, and reading it as an edge gated loggd#5117 on #4748.
 *
 * The exemption stops at the paragraph (a blank line or the next list item)
 * because a later blocker is still real: appending to a section that says
 * `None` (`applySection`, triage/body.ts) writes `None`, a blank line and the
 * new text, and that ticket must stay gated.
 */
function withoutOpeningNone(section: string): string {
  const lines = section.split("\n");
  const start = lines.findIndex((line) => line.trim() !== "");
  if (start === -1 || !OPENING_NONE.test(lines[start]!)) return section;
  const end = lines.findIndex(
    (line, index) => index > start && (line.trim() === "" || LIST_ITEM.test(line)),
  );
  return end === -1 ? "" : lines.slice(end).join("\n");
}

/**
 * The references under one `## heading` of a body: the project's own issues,
 * the ones dropped, and the blockers in another GitHub repository. `dropped`
 * is this body's own, on every call; saying it once is the caller's business.
 *
 * `prefix` lets the heading carry a trailing gloss (`## Out of scope — never
 * pick`), for the plan; see `readRefsUnderHeading` in `next-tasks.ts`.
 */
export function readReferences(
  body: string,
  heading: string,
  identity: ProjectIdentity,
  options: { prefix?: boolean } = {},
): { refs: number[]; dropped: DroppedReference[]; foreign: ForeignRef[] } {
  const tail = options.prefix === true ? ".*" : "\\s*";
  const section = body.split(new RegExp(`^##\\s+${escapeKey(heading)}${tail}$`, "im"))[1];
  if (!section) return { refs: [], dropped: [], foreign: [] };
  const wholeSection = section.split(/^##\s+/m)[0] ?? "";
  const untilNextHeading =
    heading === "Blocked by" ? withoutOpeningNone(wholeSection) : wholeSection;
  const dropped: DroppedReference[] = [];
  const drop = (reference: string, reason: string): void => {
    if (dropped.some((d) => d.reference === reference)) return;
    dropped.push({ heading, reference, reason });
  };
  // Only a blocker in another repository is read (#577); a `## Parent` or a
  // plan fence there is still no edge, and is dropped as before.
  const foreign: ForeignRef[] = [];
  const collect =
    heading === "Blocked by"
      ? (ref: ForeignRef): void => {
          if (!foreign.some((f) => foreignRefKey(f) === foreignRefKey(ref))) foreign.push(ref);
        }
      : null;
  const refs =
    identity.kind === "github"
      ? githubRefs(untilNextHeading, identity.repository?.toLowerCase() ?? null, drop, collect)
      : keyedRefs(untilNextHeading, identity.key, drop);
  return { refs: [...new Set(refs)], dropped, foreign };
}

export const escapeKey = (key: string): string => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function keyedPattern(key: string): RegExp {
  return new RegExp(`\\b${escapeKey(key)}-(\\d+)\\b`, "g");
}

/**
 * Keyed references in one section. Another key's reference names a ticket this
 * project cannot see, and its number would collide with one of ours, so it is
 * dropped.
 */
function keyedRefs(
  section: string,
  ownKey: string,
  drop: (reference: string, reason: string) => void,
): number[] {
  for (const [ref, key] of section.matchAll(/\b([A-Z][A-Z0-9_]+)-\d+\b/g)) {
    if (key !== ownKey) drop(ref, `not a ticket of ${ownKey}`);
  }
  return [...section.matchAll(keyedPattern(ownKey))].map((match) => Number(match[1]));
}

/**
 * GitHub references in one section: a bare `#n`, or `owner/name#n` naming
 * this project's own repository. A slug naming another repository is that
 * repository's issue, and binding its number to ours invents an edge — moved
 * tickets cite the private archive's numbers, which run far past this
 * repository's, so each would one day gate on (or count as progress from) an
 * unrelated local issue. Such a reference is dropped, like another tracker's
 * key. With no own repository known the slug is not judged, which is what this
 * parser always did (house rule 1).
 */
const GITHUB_REF = /(?:\b([\w.-]+\/[\w.-]+))?#(\d+)/g;
/** A full GitHub issue URL, read like `owner/name#n` (#577). */
const GITHUB_ISSUE_URL = /\bhttps?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)\b/gi;
function githubRefs(
  section: string,
  /** Lower-cased, or null when not known. */
  ownRepository: string | null,
  drop: (reference: string, reason: string) => void,
  /** Where a foreign reference goes when the section reads them (`## Blocked by`); null drops it. */
  collectForeign: ((ref: ForeignRef) => void) | null,
): number[] {
  const refs: number[] = [];
  // A URL is read only where foreign blockers are (`## Blocked by`); under
  // `## Parent` and the plan fences it is ignored, as it always was. It names
  // its repository, so with no own repository known it cannot be judged.
  if (ownRepository !== null && collectForeign !== null) {
    for (const [, slug, number] of section.matchAll(GITHUB_ISSUE_URL)) {
      if (slug!.toLowerCase() === ownRepository) refs.push(Number(number));
      else collectForeign({ repo: slug!, number: Number(number) });
    }
  }
  for (const [ref, slug, number] of section.matchAll(GITHUB_REF)) {
    if (slug !== undefined && ownRepository !== null && slug.toLowerCase() !== ownRepository) {
      if (collectForeign !== null) collectForeign({ repo: slug, number: Number(number) });
      else drop(ref, `not an issue of ${ownRepository}`);
      continue;
    }
    refs.push(Number(number));
  }
  return refs;
}

/** What an issue's relations are read from. */
export interface RelatedIssue {
  number: number;
  body: string | null;
  /** The tracker's own parent link (a sub-issue), when it has one. */
  parent?: number | null;
}

export interface TicketRelations {
  /** `## Parent` text first, else the tracker's own link, else null. */
  parent: number | null;
  /** This project's issues under `## Blocked by`. */
  blockers: number[];
  /** Issues of another GitHub repository under `## Blocked by` (#577). */
  foreignBlockers: ForeignRef[];
  /** References that are no edge: `## Blocked by`'s, then `## Parent`'s. */
  dropped: DroppedReference[];
}

export function relationsOf(issue: RelatedIssue, identity: ProjectIdentity): TicketRelations {
  const body = issue.body ?? "";
  const blockedBy = readReferences(body, "Blocked by", identity);
  const parent = readReferences(body, "Parent", identity);
  return {
    parent: parent.refs[0] ?? issue.parent ?? null,
    blockers: blockedBy.refs,
    foreignBlockers: blockedBy.foreign,
    dropped: [...blockedBy.dropped, ...parent.dropped],
  };
}

/**
 * Children by parent over a list, each in input order and named once. An issue
 * naming itself is not its own child: it would read as a spec that waits on
 * itself. What was dropped is not returned: the frontier reads the same bodies
 * and reports it (`relationsOf`).
 */
export function childrenByParent(
  issues: readonly RelatedIssue[],
  identity: ProjectIdentity,
): Map<number, number[]> {
  const children = new Map<number, number[]>();
  for (const issue of issues) {
    const { parent } = relationsOf(issue, identity);
    if (parent === null || parent === issue.number) continue;
    const siblings = children.get(parent);
    if (siblings === undefined) children.set(parent, [issue.number]);
    else if (!siblings.includes(issue.number)) siblings.push(issue.number);
  }
  return children;
}
