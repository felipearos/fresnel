import { describe, expect, it } from "vitest";

import { createPageSession, SessionEndedError } from "./session-model";

/** What a browser answers a `redirect: "manual"` fetch that met a redirect: Node cannot build one. */
const redirected = (): Response => ({ type: "opaqueredirect", status: 0, ok: false }) as Response;

function setup() {
  let hidden = false;
  const visible = new Set<() => void>();
  const calls: { url: string; init: RequestInit | undefined; answer: (response: Response) => void; fail: (error: unknown) => void }[] = [];
  const session = createPageSession({
    fetch: (url, init) => new Promise((answer, fail) => calls.push({ url, init, answer, fail })),
    visibility: {
      hidden: () => hidden,
      onChange: (listener) => {
        visible.add(listener);
        return () => visible.delete(listener);
      },
    },
    checkUrl: "/api/check",
  });
  const heard: boolean[] = [];
  session.onChange(() => heard.push(session.ended()));
  const turn = (next: boolean) => {
    hidden = next;
    for (const listener of visible) listener();
  };
  return { session, calls, heard, show: () => turn(false), hide: () => turn(true) };
}

/** End the session by answering one read with the login's redirect. */
async function end({ session, calls }: ReturnType<typeof setup>): Promise<void> {
  const read = session.fetch("/api/a");
  calls.at(-1)!.answer(redirected());
  await expect(read).rejects.toBeInstanceOf(SessionEndedError);
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("the page's session", () => {
  it("sends a request as it came, without following redirects, and hands back its answer", async () => {
    const { session, calls, heard } = setup();
    const read = session.fetch("/api/a", { method: "POST", body: "{}" });
    expect(calls[0]).toMatchObject({ url: "/api/a", init: { method: "POST", body: "{}", redirect: "manual" } });
    const answer = new Response("no", { status: 503 });
    calls[0]!.answer(answer);
    expect(await read).toBe(answer);
    expect(heard).toEqual([]);
  });

  it("ends on a redirect, says so once, and sends nothing more", async () => {
    const page = setup();
    const other = page.session.fetch("/api/b");
    await end(page);
    page.calls[0]!.answer(redirected());
    await expect(other).rejects.toBeInstanceOf(SessionEndedError);
    await expect(page.session.fetch("/api/c")).rejects.toThrow("your session has ended");
    expect(page.heard).toEqual([true]);
    expect(page.calls).toHaveLength(2);
  });

  it("does not take a network failure for an ended session", async () => {
    const { session, calls } = setup();
    const read = session.fetch("/api/a");
    calls[0]!.fail(new TypeError("Failed to fetch"));
    await expect(read).rejects.toThrow("Failed to fetch");
    expect(session.ended()).toBe(false);
  });

  it("is not brought back by an answer to a request sent before it ended", async () => {
    const page = setup();
    const held = page.session.fetch("/api/versions");
    await end(page);
    page.calls[0]!.answer(new Response("{}"));
    await held;
    expect(page.session.ended()).toBe(true);
  });

  it("asks once each time the page shows, and only while ended", async () => {
    const page = setup();
    page.show();
    expect(page.calls).toHaveLength(0);
    await end(page);
    page.hide();
    expect(page.calls).toHaveLength(1);
    page.show();
    expect(page.calls.slice(1).map((call) => call.url)).toEqual(["/api/check"]);
    page.calls[1]!.answer(redirected());
    await settle();
    page.show();
    expect(page.calls).toHaveLength(3);
    page.calls[2]!.fail(new TypeError("Failed to fetch"));
    await settle();
    expect(page.session.ended()).toBe(true);
    expect(page.heard).toEqual([true]);
  });

  it("is back once the check gets any answer from past the login", async () => {
    const page = setup();
    await end(page);
    page.show();
    page.calls[1]!.answer(new Response("down", { status: 503 }));
    await settle();
    expect(page.heard).toEqual([true, false]);
    void page.session.fetch("/api/a");
    expect(page.calls.at(-1)!.url).toBe("/api/a");
  });

  it("does not end again on a redirect to a request from before the sign-in", async () => {
    const page = setup();
    const late = page.session.fetch("/api/slow");
    await end(page);
    page.show();
    page.calls[2]!.answer(new Response("{}"));
    await settle();
    page.calls[0]!.answer(redirected());
    await expect(late).rejects.toBeInstanceOf(SessionEndedError);
    expect(page.session.ended()).toBe(false);
  });
});
