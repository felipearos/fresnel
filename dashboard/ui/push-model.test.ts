// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { PushDeviceView } from "../contracts";
import {
  alertsWarning,
  cannotTurnOn,
  choicePatch,
  choicesText,
  defaultName,
  deviceId,
  deviceState,
  isIos,
  keyBytes,
  outcomeText,
  REPAIR_TEXT,
  sameKey,
  storeOutdated,
  type Surface,
} from "./push-model";

const FINE: Surface = { demo: false, secure: true, ios: false, standalone: false, supported: true, installable: true, permission: "default" };
const KEYED = { publicKey: "BAEC", keyProblem: null };
const KEYLESS = { publicKey: null, keyProblem: "vapid.json has mode 644" };
const device = (id: string): PushDeviceView => ({ id, name: "Phone", origin: "https://dashboard.example.test", addedAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", last: null, choices: { kinds: {}, projects: null } });

describe("why alerts cannot be turned on", () => {
  // Each row breaks one more thing than the row under it, so the first reason must win.
  const ladder: [string, Partial<Surface>, RegExp][] = [
    ["the demo", { demo: true }, /Install Fresnel/],
    ["plain http", { secure: false }, /tailscale serve.*http:\/\/127\.0\.0\.1/],
    ["an iPhone's browser tab", { ios: true }, /Add to Home Screen/],
    ["a browser without push", { supported: false }, /private window/],
    ["a build without a worker", { installable: false }, /installed dashboard/],
    ["a blocked permission", { permission: "denied" }, /site settings.*reload/],
  ];

  it.each(ladder.map((row, index) => [...row, index] as const))("%s", (_, broken, fix, index) => {
    expect(cannotTurnOn({ ...FINE, ...broken }, KEYED)?.fix).toMatch(fix);
    const andAllBelow = Object.assign({}, FINE, ...ladder.slice(index).map(([, facts]) => facts)) as Surface;
    expect(cannotTurnOn(andAllBelow, KEYLESS)?.fix).toMatch(fix);
  });

  it("the host's keys, quoting their problem", () => {
    expect(cannotTurnOn(FINE, KEYLESS)?.why).toContain("vapid.json has mode 644");
  });

  it("nothing, on a browser that can, an app on an iPhone's home screen included", () => {
    expect(cannotTurnOn(FINE, KEYED)).toBeNull();
    expect(cannotTurnOn({ ...FINE, permission: "granted" }, KEYED)).toBeNull();
    expect(cannotTurnOn({ ...FINE, ios: true, standalone: true }, KEYED)).toBeNull();
  });

  it("each in words of its own, the outdated store's too", () => {
    const all = [...ladder.map(([, facts]) => cannotTurnOn({ ...FINE, ...facts }, KEYED)!), cannotTurnOn(FINE, KEYLESS)!, storeOutdated()];
    expect(new Set(all.map(({ why }) => why)).size).toBe(8);
    expect(new Set(all.map(({ fix }) => fix)).size).toBe(8);
    expect(storeOutdated().fix).toContain("dashboard/remote/migrations/20261223-push-device-command.sql");
  });
});

describe("whether this browser gets alerts", () => {
  const view = { devices: [device("aaaa")] };

  it("is on when the host lists it, or this page has just registered it", () => {
    expect(deviceState({ subscription: { id: "aaaa", sameKey: true }, view, registered: null })).toEqual({ kind: "on", id: "aaaa" });
    expect(deviceState({ subscription: { id: "bbbb", sameKey: true }, view, registered: "bbbb" })).toEqual({ kind: "on", id: "bbbb" });
  });

  it("is off without a subscription, whatever was registered", () => {
    expect(deviceState({ subscription: null, view, registered: "aaaa" })).toEqual({ kind: "off", repair: null });
  });

  it("is off and to repair when the host does not know it or uses another key", () => {
    expect(deviceState({ subscription: { id: "bbbb", sameKey: true }, view, registered: null })).toEqual({ kind: "off", repair: "unknown" });
    expect(deviceState({ subscription: { id: "aaaa", sameKey: false }, view, registered: null })).toEqual({ kind: "off", repair: "other-key" });
    expect(REPAIR_TEXT.unknown).not.toBe(REPAIR_TEXT["other-key"]);
  });
});

describe("ids and keys", () => {
  it("names a device by the start of its endpoint's SHA-256", async () => {
    // sha256("abc"), the standard's own example.
    expect(await deviceId("abc")).toBe("ba7816bf8f01cfea");
  });

  it("reads a base64url key, unpadded", () => {
    expect([...keyBytes("-_8")]).toEqual([251, 255]);
  });

  it("compares a subscription's key by its bytes, and takes an untold one as the same", () => {
    expect(sameKey(new Uint8Array([251, 255]).buffer, "-_8")).toBe(true);
    expect(sameKey(new Uint8Array([251, 254]).buffer, "-_8")).toBe(false);
    expect(sameKey(new Uint8Array([251]).buffer, "-_8")).toBe(false);
    expect(sameKey(null, "-_8")).toBe(true);
  });
});

describe("a device's first name", () => {
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
  const CHROME = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
  it.each([
    ["iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1", 5],
    ["iPad", "Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1", 5],
    ["iPad", `${MAC} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15`, 5],
    ["Safari on Mac", `${MAC} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15`, 0],
    ["Chrome on Mac", `${MAC} ${CHROME}`, 0],
    ["Android phone", "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36", 5],
    ["Android tablet", `Mozilla/5.0 (Linux; Android 10; K) ${CHROME}`, 5],
    ["Firefox on Linux", "Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0", 0],
    ["Edge on Windows", `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Edg/140.0.0.0`, 10],
    ["This browser", "something else", 0],
  ])("%s", (name, userAgent, touchPoints) => {
    expect(defaultName(userAgent, { ios: isIos(userAgent, touchPoints) })).toBe(name);
  });
});

describe("a device's choices", () => {
  const KINDS = [
    { id: "gate-failure", name: "Gate failed", on: true },
    { id: "pr-merged", name: "PR merged", on: false },
  ];
  const DEFAULTS = { kinds: {}, projects: null };

  it("send only what was changed, back to a default too, and nothing when nothing was", () => {
    const quiet = { kinds: { "gate-failure": false }, projects: ["acme-shop", "acme-blog"] };
    expect(choicePatch(KINDS, DEFAULTS, DEFAULTS)).toBeNull();
    // Ticked and unticked again, and the same projects in another order.
    expect(choicePatch(KINDS, quiet, { kinds: { "gate-failure": false, "pr-merged": false }, projects: ["acme-blog", "acme-shop"] })).toBeNull();
    expect(choicePatch(KINDS, DEFAULTS, { kinds: { "pr-merged": true }, projects: null })).toEqual({ kinds: { "pr-merged": true } });
    expect(choicePatch(KINDS, quiet, { kinds: { "gate-failure": true }, projects: null })).toEqual({ kinds: { "gate-failure": true }, projects: null });
    expect(choicePatch(KINDS, quiet, { ...quiet, projects: ["acme-shop"] })).toEqual({ projects: ["acme-shop"] });
  });

  it("are said in one line, which tells when they leave a device silent", () => {
    expect(choicesText(KINDS, DEFAULTS)).toEqual({ text: "Gets 1 of 2 kinds of alert, from all projects", silent: false });
    expect(choicesText(KINDS, { kinds: { "pr-merged": true }, projects: ["acme-shop"] })).toEqual({ text: "Gets 2 of 2 kinds of alert, from acme-shop", silent: false });
    expect(choicesText(KINDS, { kinds: { "gate-failure": false }, projects: null })).toMatchObject({ silent: true });
    expect(choicesText(KINDS, { kinds: {}, projects: [] })).toMatchObject({ silent: true });
  });

  it("are left out when the snapshot is from a bridge that did not send them", () => {
    expect(choicesText(undefined, undefined)).toBeNull();
  });
});

describe("what is said of the host's sends", () => {
  it("words each outcome of a test, with its reason", () => {
    expect(outcomeText({ outcome: "delivered", why: null })).toBe("Taken by its push service");
    expect(outcomeText({ outcome: "failed", why: "no answer within 8 s" })).toBe("Not taken: no answer within 8 s");
    expect(outcomeText({ outcome: "gone", why: "it answered 410" })).toBe("No longer registered: it answered 410");
  });

  it("warns when the host does not send to its devices, or cannot tell", () => {
    const devices = [device("aaaa")];
    expect(alertsWarning({ alerts: { on: true, why: null }, devices })).toBeNull();
    expect(alertsWarning({ alerts: { on: false, why: null }, devices: [] })).toBeNull();
    expect(alertsWarning({ alerts: { on: false, why: null }, devices })).toMatch(/not sending/);
    expect(alertsWarning({ alerts: { on: false, why: "plugins.json is not valid JSON" }, devices: [] })).toContain("plugins.json is not valid JSON");
  });
});
