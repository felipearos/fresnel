/**
 * The demo's push devices (#871) driven through the demo router, as a page
 * drives them: read, change one, read again. The clock is injected and moved
 * by hand, and the visitor's storage is in memory, so a second router over it
 * is a reload.
 */
import { describe, expect, it } from "vitest";
import type { PushView } from "../contracts";
import { createDemoRouter, DEMO_MAX_EDITS, DEMO_RESET_PATH, type DemoStore } from "./router";

const BASE = "http://demo.local";
const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);
const MINUTE = 60_000;
const UNKNOWN = "0123456789abcdef";

function memoryStore(value: string | null = null): DemoStore {
  let kept = value;
  return { load: () => kept, save: (next) => void (kept = next), clear: () => void (kept = null) };
}

/** A visit over `store`, with every answer's text kept so a test can search all of them. */
function visit(store = memoryStore()) {
  let at = T0;
  const router = createDemoRouter({ now: () => at, store });
  const answers: string[] = [];
  const ask = async (path: string, init?: RequestInit): Promise<{ status: number; body: unknown }> => {
    const response = await router(new Request(`${BASE}${path}`, init));
    const text = await response.text();
    answers.push(text);
    return { status: response.status, body: JSON.parse(text) };
  };
  return {
    answers,
    step: (ms: number) => void (at += ms),
    view: async (): Promise<PushView> => {
      const { status, body } = await ask("/api/push");
      expect(status).toBe(200);
      return body as PushView;
    },
    act: (body: unknown) => ask("/api/push/devices", { method: "POST", body: JSON.stringify(body) }),
    reset: () => ask(DEMO_RESET_PATH, { method: "POST" }),
  };
}

const REGISTER = {
  action: "register",
  endpoint: "https://fcm.googleapis.com/fcm/send/secret-address",
  keys: { p256dh: "secret-p256dh", auth: "secret-auth" },
  name: "Visitor's browser",
  origin: "https://dashboard.example.test",
};

describe("the demo's push devices", () => {
  it("shows a device that was reached, one that was not, a new one and one that cannot be used, dated by the demo's clock", async () => {
    const { view, step } = visit();
    const first = await view();
    expect(first.alerts).toEqual({ on: true, why: null });
    expect(first.devices).toMatchObject([
      { name: "Pixel phone", origin: "https://dashboard.example.test", last: { ok: true, why: null } },
      { name: "Work desktop", origin: "https://dashboard.example.test", last: { ok: false } },
      { name: "iPhone", origin: "https://dashboard.example.test", last: null },
    ]);
    expect(first.devices[1]!.last!.why).toBeTruthy();
    expect(first.malformed).toHaveLength(1);
    step(MINUTE);
    const later = await view();
    expect(Date.parse(later.devices[0]!.last!.at) - Date.parse(first.devices[0]!.last!.at)).toBe(MINUTE);
  });

  it("refuses to register this browser with a reason, and answers no address or key", async () => {
    const { view, act, answers } = visit();
    const refused = await act(REGISTER);
    expect(refused).toMatchObject({ status: 501, body: { error: "NotInDemo", message: expect.stringMatching(/this browser.*the demo has no machine/) } });
    expect((await view()).devices).toHaveLength(3);
    await act({ action: "test" });
    // A body the parser refuses must not be quoted back either.
    expect((await act({ ...REGISTER, extra: 1 })).status).toBe(400);
    expect(answers.join("\n")).not.toMatch(/secret|googleapis\.com|endpoint":|p256dh":|auth":/);
  });

  it("shows a rename and a remove in the next read and after a reload, until Reset", async () => {
    const store = memoryStore();
    const { view, act, step } = visit(store);
    const before = await view();
    const [phone, desktop, fresh] = before.devices;
    step(MINUTE);
    expect(await act({ action: "rename", device: phone!.id, name: " Old phone " })).toEqual({ status: 200, body: { action: "rename", device: phone!.id } });
    expect((await act({ action: "remove", device: desktop!.id })).body).toEqual({
      action: "remove",
      device: desktop!.id,
      removed: true,
      alerts: { on: true, why: null },
    });
    const after = await view();
    expect(after.devices).toMatchObject([{ id: phone!.id, name: "Old phone", updatedAt: new Date(T0 + MINUTE).toISOString() }, { id: fresh!.id, name: "iPhone" }]);

    const reloaded = visit(store);
    reloaded.step(MINUTE);
    expect(await reloaded.view()).toEqual(after);
    await reloaded.reset();
    expect((await reloaded.view()).devices.map(({ name }) => name)).toEqual(["Pixel phone", "Work desktop", "iPhone"]);
  });

  it("removes the entry that cannot be used, and turns the alerts off with the last one", async () => {
    const { view, act } = visit();
    const { devices, malformed } = await view();
    const broken = malformed[0]!;
    expect(await act({ action: "rename", device: broken.id, name: "Fixed" })).toMatchObject({ status: 409, body: { error: "PushRefused" } });
    for (const { id } of devices) expect((await act({ action: "remove", device: id })).body).toMatchObject({ removed: true, alerts: { on: true } });
    expect((await act({ action: "remove", device: broken.id })).body).toMatchObject({ removed: true, alerts: { on: false } });
    expect(await view()).toMatchObject({ devices: [], malformed: [], alerts: { on: false } });
  });

  it("answers a test with one outcome per device, and what it skipped", async () => {
    const { view, act } = visit();
    const { devices, malformed } = await view();
    const [phone, desktop, fresh] = devices;
    expect(await act({ action: "test" })).toEqual({
      status: 200,
      body: {
        action: "test",
        sent: [
          { id: phone!.id, name: "Pixel phone", outcome: "delivered", why: null },
          { id: desktop!.id, name: "Work desktop", outcome: "failed", why: desktop!.last!.why },
          { id: fresh!.id, name: "iPhone", outcome: "delivered", why: null },
        ],
        skipped: malformed,
      },
    });
  });

  it("answers an unknown device and a bad body as the live route does", async () => {
    const { act } = visit();
    expect(await act({ action: "rename", device: UNKNOWN, name: "Ghost" })).toEqual({
      status: 409,
      body: { error: "PushRefused", message: `there is no device ${UNKNOWN}` },
    });
    expect(await act({ action: "remove", device: UNKNOWN })).toMatchObject({ status: 200, body: { removed: false } });
    expect((await act({ action: "rename", device: "phone", name: "x" })).status).toBe(400);
    expect((await act({ action: "reboot" })).status).toBe(400);
  });

  it("drops a stored edit of the wrong shape, and refuses one more in a full log", async () => {
    const phone = (await visit().view()).devices[0]!;
    const stored = (edits: unknown[]): DemoStore => memoryStore(JSON.stringify({ seed: 1, origin: T0, commands: [], edits }));
    const damaged = visit(stored([{ kind: "push-rename", at: 0, device: phone.id, name: 7 }, { kind: "push-remove", at: 0 }]));
    expect((await damaged.view()).devices).toHaveLength(3);
    expect((await damaged.view()).devices[0]!.name).toBe("Pixel phone");

    const full = visit(stored(Array.from({ length: DEMO_MAX_EDITS }, () => ({ kind: "push-rename", at: 0, device: phone.id, name: "Phone" }))));
    expect(await full.act({ action: "remove", device: phone.id })).toMatchObject({ status: 409, body: { error: "DemoLogFull" } });
    expect((await full.view()).devices).toHaveLength(3);
  });
});
