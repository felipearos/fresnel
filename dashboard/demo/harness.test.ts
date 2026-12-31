/**
 * The demo's Update button (#941) driven through the demo router, as a page
 * would: every state of the strip comes by, on a clock moved by hand.
 */
import { describe, expect, it } from "vitest";

import type { HarnessVersionView } from "../contracts";
import { harnessNotice, type HarnessNoticeView } from "../ui/harness-notice-model";
import { createDemoRouter, type DemoStore } from "./router";

const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);

function memoryStore(value: string | null = null): DemoStore {
  let kept = value;
  return { load: () => kept, save: (next) => void (kept = next), clear: () => void (kept = null) };
}

function visit(store = memoryStore()) {
  let at = T0;
  let router = createDemoRouter({ now: () => at, store });
  const ask = async (path: string, init?: RequestInit): Promise<{ status: number; body: unknown }> => {
    const response = await router(new Request(`http://demo.local${path}`, init));
    return { status: response.status, body: await response.json() };
  };
  return {
    step: (ms: number) => void (at += ms),
    reload: () => void (router = createDemoRouter({ now: () => at, store })),
    notice: async (): Promise<HarnessNoticeView> => harnessNotice((await ask("/api/harness-version")).body as HarnessVersionView)!,
    press: (body = "{}") => ask("/api/harness-update", { method: "POST", body }),
  };
}

describe("the demo's harness", () => {
  it("is ready, with an agent that needs a restart and a copy that cannot be updated", async () => {
    const notice = await visit().notice();
    expect(notice).toMatchObject({ kind: "ready", line: "Update ready · 3 changes", restarts: "14 in kitchen-sink", cannot: [{ loop: "ada" }] });
    expect(notice.problems).toEqual([expect.stringContaining("The new code cannot be installed in ")]);
  });

  it("updates agent by agent, also after a reload, and leaves what needs a person", async () => {
    const { notice, press, step, reload } = visit();
    const { status, body } = await press();
    expect([status, body]).toEqual([200, { startedAt: new Date(T0).toISOString() }]);
    expect((await notice()).kind).toBe("starting");
    // A second press is the same update.
    expect((await press()).body).toEqual(body);

    // Real time: the demo runs ten times as fast.
    step(5_000);
    expect(await notice()).toMatchObject({ kind: "updating", line: "Updating · 0 of 14 agents" });
    step(20_000);
    reload();
    const under = await notice();
    expect(under.progress!.done).toBeGreaterThan(0);
    expect(under.progress!.done).toBeLessThan(13);
    expect(under.progress!.rows[0]!.waiting).toContain("bo finishes #4102");

    step(120_000);
    const left = await notice();
    expect(left).toMatchObject({ kind: "blocked", cannot: [{ loop: "ada" }], progress: { done: 13, total: 14 } });
    expect(left.progress!.rows[0]!.waiting).toEqual(["fay is paused, and updates when you resume it"]);
    expect(await press()).toMatchObject({ status: 409, body: { error: "NothingToUpdate" } });
  });

  it("refuses a bad body as the live route does, and drops a stored press that is not one", async () => {
    expect((await visit().press("[]")).status).toBe(400);
    const stored = (edit: object): DemoStore => memoryStore(JSON.stringify({ seed: 1, origin: T0, commands: [], edits: [{ kind: "harness-update", at: 0, ...edit }] }));
    expect((await visit(stored({ pressedAt: T0 })).notice()).kind).toBe("starting");
    for (const pressedAt of ["now", 1e300, undefined]) expect((await visit(stored({ pressedAt })).notice()).kind).toBe("ready");
  });
});
