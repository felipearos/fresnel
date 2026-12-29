/**
 * The times a read stamps into its answer (`generatedAt`, `readAt`, at any
 * depth), apart from the content they describe.
 *
 * They move on every read, so an idle project's answer is never twice the same
 * text. The server leaves them out of an answer's tag (`not-modified.ts`) and
 * sends the new ones in a header of its 304; the page writes them into the body
 * it still holds (`ui/query-reads.ts`), which then equals the 200 it was
 * spared. Both sides walk them in document order, which `JSON.parse` keeps.
 *
 * The page's bundle holds this module, so it imports nothing.
 */

/** Carries the new times on a 304. */
export const READ_TIMES_HEADER = "x-ralph-read-times";

/**
 * The tag a page sends when it holds no answer yet. It matches nothing, and it
 * is how the page asks for a tag: the bridge, `curl` and a page from before
 * tags send none, and get the answer, and pay the cost, they always did.
 */
export const NO_TAG = 'W/"none"';

/** One entry per server reading, so a few hundred bytes. More than this and the full answer is sent, not a header a proxy may refuse. */
const MAX_HEADER_LENGTH = 4096;

/** No times at all: an empty header may be dropped on the way, and a missing one means "not from this server". */
const NONE = "none";

/** A time as a header can carry it: no separator of ours, nothing outside ASCII. */
const PLAIN_TIME = /^[0-9A-Za-z:.+-]+$/;

/** A read time in serialised JSON. Inside a string its quotes would be escaped, so it can only be a key. A `null` time is content and stays. */
const READ_TIME = /"(generatedAt|readAt)":(\s*)"([^"\\]*)"/g;

const isReadTime = (key: string): boolean => key === "generatedAt" || key === "readAt";

/** A serialised answer as its content and its times. */
export function splitReadTimes(text: string): { content: string; times: string[] } {
  const times: string[] = [];
  const content = text.replace(READ_TIME, (_match, key: string, space: string, time: string) => {
    times.push(time);
    return `"${key}":${space}""`;
  });
  return { content, times };
}

/** The header's value, a run of equal times written once (`<time>*14`), or null when a header cannot carry them. */
export function encodeReadTimes(times: readonly string[]): string | null {
  if (times.length === 0) return NONE;
  const runs: { time: string; count: number }[] = [];
  for (const time of times) {
    if (!PLAIN_TIME.test(time)) return null;
    const last = runs.at(-1);
    if (last?.time === time) last.count += 1;
    else runs.push({ time, count: 1 });
  }
  const value = runs.map(({ time, count }) => (count === 1 ? time : `${time}*${count}`)).join(",");
  return value.length > MAX_HEADER_LENGTH ? null : value;
}

interface Run {
  time: string;
  count: number;
}

function decodeRuns(value: string): Run[] | null {
  if (value === NONE) return [];
  const runs: Run[] = [];
  for (const part of value.split(",")) {
    const [time = "", count = "1", ...rest] = part.split("*");
    if (rest.length > 0 || !PLAIN_TIME.test(time) || !/^[1-9][0-9]{0,8}$/.test(count)) return null;
    runs.push({ time, count: Number(count) });
  }
  return runs;
}

/**
 * `data` with its read times replaced by the header's, or null when the header
 * is missing, malformed or counts other times than `data` holds. A part whose
 * times did not move is the same object. `data` itself is never written to.
 */
export function withReadTimes(data: unknown, header: string | null): { data: unknown } | null {
  const runs = header === null ? null : decodeRuns(header);
  if (runs === null) return null;
  let at = 0;
  let used = 0;
  let short = false;
  const next = (): string => {
    const run = runs[at];
    if (run === undefined) {
      short = true;
      return "";
    }
    used += 1;
    if (used === run.count) {
      at += 1;
      used = 0;
    }
    return run.time;
  };
  const walk = (value: unknown): unknown => {
    if (typeof value !== "object" || value === null) return value;
    if (Array.isArray(value)) {
      let copy: unknown[] | null = null;
      value.forEach((item, index) => {
        const walked = walk(item);
        if (walked !== item) (copy ??= [...value])[index] = walked;
      });
      return copy ?? value;
    }
    const fields = value as Record<string, unknown>;
    let copy: Record<string, unknown> | null = null;
    for (const key of Object.keys(fields)) {
      const field = fields[key];
      const walked = typeof field === "string" ? (isReadTime(key) ? next() : field) : walk(field);
      if (walked !== field) (copy ??= { ...fields })[key] = walked;
    }
    return copy ?? value;
  };
  const patched = walk(data);
  return short || at !== runs.length ? null : { data: patched };
}
