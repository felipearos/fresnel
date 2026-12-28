/**
 * What a look at the tracker says about a write this side ended before it
 * answered (#1251): the write may have landed, and sending it again could make
 * a second comment or ticket. So the writer reads once, and these decide
 * whether what it reads is that write. Pure: the caller does the reading.
 */

/**
 * How far this host's clock may run ahead of the tracker's. Anything older is
 * not this write: loops post the same words again ("<loop> loop
 * starting on this"), and a closed ticket can carry the same marker.
 */
export const CLOCK_SKEW_MS = 60_000;

/** How many of the newest issues a look reads: the write is seconds old, so it is among the first. */
export const RECENT_ISSUES = 30;

/** An unreadable date is NaN, which no comparison accepts: unknown age is never taken for this write. */
const writtenAt = (item: { createdAt?: string }): number => Date.parse(item.createdAt ?? "");

const isRecent = (item: { createdAt?: string }, since: number): boolean => writtenAt(item) >= since - CLOCK_SKEW_MS;

/** GitHub may hand a body back with other line ends and without its outer whitespace. */
const folded = (body: string): string => body.replaceAll("\r\n", "\n").trim();

/** Whether a comment saying `body` was written since `since` (epoch ms, taken before the write). */
export function landedComment(comments: readonly { body: string; createdAt?: string }[], body: string, since: number): boolean {
  const wanted = folded(body);
  return comments.some((comment) => isRecent(comment, since) && folded(comment.body) === wanted);
}

/** The newest issue written since `since` (epoch ms, taken before the write) whose body carries `marker`, or null. */
export function landedIssue<T extends { body: string; createdAt?: string }>(issues: readonly T[], marker: string, since: number): T | null {
  const landed = issues.filter((issue) => isRecent(issue, since) && issue.body.includes(marker));
  return landed.sort((a, b) => writtenAt(b) - writtenAt(a))[0] ?? null;
}

/**
 * The stopped call's message plus what the look found. A failed look is not
 * quoted: its text could read as a throttle, and a throttled call is retried.
 */
export const inDoubt = (message: string, look: "missing" | "unread"): string =>
  `${message}; ${look === "missing" ? "looked again and did not find it" : "it could not be read back"}`;
