// @vitest-environment node
/** The 304 of a read, through the real handler over in-process adapters. */
import { brotliDecompressSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

import { coderRoster, type RuntimeSnapshot } from "./contracts";
import { NO_TAG, READ_TIMES_HEADER, withReadTimes } from "./read-times";
import { createHandler, type ProjectScope } from "./server";

afterEach(() => vi.restoreAllMocks());

const runtime = (loops: string[]): RuntimeSnapshot =>
  ({
    roster: coderRoster(...loops),
    loops: [],
    reconciliation: { orphaned: [], prunable: [] },
  }) as RuntimeSnapshot;

function world() {
  let nowMs = Date.parse("2026-12-28T10:00:00.000Z");
  const loops = { one: ["ralph"], two: ["ralph"] };
  const fail = { one: false, two: false };
  const scope = (id: "one" | "two"): ProjectScope => ({
    project: { id, path: `/srv/acme-${id}`, addedAt: "2026-01-01T00:00:00.000Z", source: "local" },
    adapter: {
      read: async () => {
        if (fail[id]) throw new Error("the adapter broke");
        return runtime(loops[id]);
      },
    },
  });
  const scopes = [scope("one"), scope("two")];
  const handler = createHandler({ projects: () => scopes, shell: "<html></html>", clock: () => ({ nowMs }), runtimeReuseMs: 0 });
  return { handler, loops, fail, tick: (ms: number) => void (nowMs += ms) };
}

const get = (path: string, tag: string | null = NO_TAG, headers: Record<string, string> = {}, method = "GET") =>
  new Request(`http://127.0.0.1${path}`, { method, headers: { ...headers, ...(tag === null ? {} : { "if-none-match": tag }) } });

const tagOf = (response: Response): string => {
  const tag = response.headers.get("etag");
  expect(tag).toMatch(/^W\/"[\w-]{43}"$/);
  return tag!;
};

const READS = ["loops", "dashboard", "controls", "frontier"];

describe("an unchanged read", () => {
  it.each(READS)("is a 304 whose times make the held body the full one: %s", async (read) => {
    const { handler, tick } = world();
    const path = `/api/p/one/${read}`;
    const first = await handler(get(path));
    const tag = tagOf(first);
    const held: unknown = await first.json();
    tick(5_000);
    const again = await handler(get(path, tag));
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
    expect(tagOf(again)).toBe(tag);
    expect(again.headers.get("cache-control")).toBe("no-store");
    expect(again.headers.get("vary")).toBe("Accept-Encoding");
    const full: unknown = await (await handler(get(path, null))).json();
    expect(withReadTimes(held, again.headers.get(READ_TIMES_HEADER))).toEqual({ data: full });
  });

  it("is sent in full once its content moves", async () => {
    const { handler, loops } = world();
    const tag = tagOf(await handler(get("/api/p/one/loops")));
    loops.one = ["ralph", "rafa"];
    const moved = await handler(get("/api/p/one/loops", tag));
    expect(moved.status).toBe(200);
    expect(tagOf(moved)).not.toBe(tag);
    expect(JSON.stringify(await moved.json())).toContain("rafa");
  });

  it("has the same tag however it is compressed", async () => {
    const { handler, loops } = world();
    loops.one = Array.from({ length: 200 }, (_, index) => `acme-loop-${index}`);
    const plain = await handler(get("/api/p/one/loops"));
    const brotli = await handler(get("/api/p/one/loops", NO_TAG, { "accept-encoding": "br" }));
    expect(brotli.headers.get("content-encoding")).toBe("br");
    expect(brotli.headers.get("vary")).toBe("Accept-Encoding");
    expect(brotliDecompressSync(new Uint8Array(await brotli.arrayBuffer())).toString()).toBe(await plain.text());
    expect(tagOf(brotli)).toBe(tagOf(plain));
    const again = await handler(get("/api/p/one/loops", tagOf(plain), { "accept-encoding": "br" }));
    expect(again.status).toBe(304);
    expect(again.headers.get("content-encoding")).toBeNull();
  });

  it("is found in a list of tags, weak or strong, and `*` names none", async () => {
    const { handler } = world();
    const tag = tagOf(await handler(get("/api/p/one/loops")));
    for (const [sent, status] of [
      [`"x", ${tag}`, 304],
      [tag.slice(2), 304],
      ["*", 200],
      ["", 200],
      ["garbage", 200],
    ] as const) {
      expect((await handler(get("/api/p/one/loops", sent))).status, sent).toBe(status);
    }
  });
});

describe("a tag", () => {
  it("names one project, route and query, though the answers are equal", async () => {
    const { handler } = world();
    const paths = ["/api/p/one/loops", "/api/p/two/loops", "/api/p/one/loops?x=1", "/api/p/one/dashboard", "/api/projects"];
    const tags = await Promise.all(paths.map(async (path) => tagOf(await handler(get(path)))));
    expect(new Set(tags).size).toBe(paths.length);
    expect((await handler(get("/api/p/two/loops", tags[0]))).status).toBe(200);
  });

  it("is given only to who asks: any other caller's answer is what it always was", async () => {
    const { handler } = world();
    const [asked, plain] = await Promise.all([handler(get("/api/p/one/loops")), handler(get("/api/p/one/loops", null))]);
    expect(plain.headers.get("etag")).toBeNull();
    expect([...plain.headers]).toEqual([
      ["cache-control", "no-store"],
      ["content-type", "application/json; charset=utf-8"],
    ]);
    expect(await plain.text()).toBe(await asked.text());
  });

  it("is never on a failure, a write, a HEAD or a refusal, and is judged after the Host check", async () => {
    const { handler, fail } = world();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const tag = tagOf(await handler(get("/api/p/one/loops")));
    const refused = await handler(get("/api/p/one/loops", tag, { host: "evil.example" }));
    expect(refused.status).toBe(403);
    const answers = [
      refused,
      await handler(get("/api/p/none/loops", tag)),
      await handler(get("/api/p/one/loops/nobody", tag)),
      await handler(get("/api/p/one/loops", tag, {}, "HEAD")),
      await handler(get("/api/p/one/loops", tag, {}, "POST")),
      await handler(get("/api/p/one/loops", tag, { "sec-fetch-site": "cross-site" }, "POST")),
    ];
    fail.one = true;
    answers.push(await handler(get("/api/p/one/loops", tag)));
    expect(answers.at(-1)!.status).toBe(500);
    for (const answer of answers) {
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.headers.get("etag")).toBeNull();
    }
  });
});
