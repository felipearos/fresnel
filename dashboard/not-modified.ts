/**
 * The 304 of a dashboard read: a page that already holds an answer is told so
 * instead of being sent it again.
 *
 * The tag is taken over the answer's content without its read times
 * (`read-times.ts`), which move on every read, and over the project, path and
 * query it answers. It is weak: the bytes on the wire differ by encoding and by
 * those times. The 304 carries the new times, so the page can still say how old
 * what it shows is.
 *
 * Only a request that sends `If-None-Match` is tagged, so nobody else pays for
 * the hash. The answer stays `no-store`: it is the operator's data, which the
 * browser must not keep on disk, so the page holds the tag and the body in its
 * own memory.
 */
import { createHash } from "node:crypto";

import { encodeReadTimes, READ_TIMES_HEADER, splitReadTimes } from "./read-times";

/** Whether an `If-None-Match` names the tag, compared weakly. `*` is not honoured: it does not say which answer is held. */
function names(header: string, tag: string): boolean {
  const opaque = (value: string): string => value.trim().replace(/^W\//, "");
  return header.split(",").some((held) => opaque(held) === opaque(tag));
}

/**
 * The tag headers of a good read's answer and whether the caller holds it
 * already, or null for an answer to send as it always was.
 */
export function taggedRead(request: Request, scope: string, text: string): { held: boolean; headers: Record<string, string> } | null {
  const wanted = request.headers.get("if-none-match");
  if (request.method !== "GET" || wanted === null) return null;
  const { content, times } = splitReadTimes(text);
  const readTimes = encodeReadTimes(times);
  if (readTimes === null) return null;
  const etag = `W/"${createHash("sha256").update(scope).update("\n").update(content).digest("base64url")}"`;
  if (!names(wanted, etag)) return { held: false, headers: { etag } };
  // `Vary` as the 200 would carry it (`compression.ts` adds it to a body only).
  return { held: true, headers: { etag, [READ_TIMES_HEADER]: readTimes, vary: "Accept-Encoding" } };
}
