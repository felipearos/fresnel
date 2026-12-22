// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeTracker } from "../tracker/fake";
import type { MirrorComparison } from "./fixture-mirror";
import { LABEL, MARKER, driftReport, main, reportComparison, timerUnits, withReport } from "./mirror-check";

const read = (drift: Partial<Extract<MirrorComparison, { kind: "read" }>> = {}): MirrorComparison => ({
  kind: "read",
  source: "/home/someone/loggd (origin/main)",
  files: 4,
  changed: [],
  missing: [],
  extra: [],
  ...drift,
});
const drifted = read({ changed: ["config.json"], missing: ["new.md"], extra: ["old.md"] });

let out: string[];
let err: string[];

beforeEach(() => {
  out = [];
  err = [];
  vi.spyOn(console, "log").mockImplementation((line) => void out.push(String(line)));
  vi.spyOn(console, "error").mockImplementation((line) => void err.push(String(line)));
});

describe("reportComparison", () => {
  it("opens one labelled ticket that names every file and the fix", async () => {
    const tracker = createFakeTracker();
    expect(await reportComparison(drifted, tracker)).toBe(0);
    expect(tracker.writes).toEqual(["create 1"]);
    const { body, labels } = tracker.issues.get(1)!;
    expect(labels).toEqual([LABEL]);
    expect(body).toContain(`<!-- ${MARKER} -->`);
    expect(body).toMatch(/Changed[^]*`config\.json`[^]*Missing[^]*`new\.md`[^]*Extra[^]*`old\.md`/);
    expect(body).toContain("```sh\nbun fixtures/sync-fixtures.ts\n```");
    expect(body).toContain("RALPH_MIRROR_SOURCE");
    // The ticket is public.
    expect(body).not.toContain("/home/");
    expect(out.join("\n")).toContain("opened #1");
  });

  it("writes nothing for the same drift, whatever a person added around the report", async () => {
    const tracker = createFakeTracker();
    await reportComparison(drifted, tracker);
    const issue = tracker.issues.get(1)!;
    issue.body = `${issue.body}\n\nWaiting for the release.`.replaceAll("\n", "\r\n");
    expect(await reportComparison(drifted, tracker)).toBe(0);
    expect(tracker.writes).toEqual(["create 1"]);
    expect(out.at(-1)).toContain("#1");
  });

  it("edits the same ticket when the drift changed", async () => {
    const tracker = createFakeTracker();
    await reportComparison(drifted, tracker);
    const now = { changed: ["plan.md"], missing: [], extra: [] };
    expect(await reportComparison(read(now), tracker)).toBe(0);
    expect(tracker.writes).toEqual(["create 1", "editBody 1"]);
    expect(tracker.issues.get(1)!.body).toBe(driftReport(now));
    expect(out.at(-1)).toContain("updated #1");
  });

  it("keeps a person's notes when the drift changed", async () => {
    const tracker = createFakeTracker();
    await reportComparison(drifted, tracker);
    const issue = tracker.issues.get(1)!;
    issue.body = `Asked in chat.\n\n${issue.body}\n\nWaiting for the release.`.replaceAll("\n", "\r\n");
    const now = { changed: ["plan.md"], missing: [], extra: [] };
    expect(await reportComparison(read(now), tracker)).toBe(0);
    expect(issue.body).toBe(`Asked in chat.\n\n${driftReport(now)}\n\nWaiting for the release.`);
  });

  it("keeps the whole body when the end of the report was edited away", () => {
    const report = driftReport({ changed: ["plan.md"], missing: [], extra: [] });
    const body = withReport(`<!-- ${MARKER} -->\nhalf a report\n\na note`, report);
    expect(body).toBe(`${report}\n\nhalf a report\n\na note`);
    expect(withReport(body, report)).toBe(body);
  });

  it("leaves alone an issue that only mentions the marker", async () => {
    const tracker = createFakeTracker({ issues: [{ number: 7, body: `the ${MARKER} ticket is wrong` }] });
    expect(await reportComparison(drifted, tracker)).toBe(0);
    expect(tracker.writes).toEqual(["create 8"]);
    // The mention is newer than the ticket, and the ticket is still found.
    tracker.put({ number: 9, body: `the ${MARKER} ticket is wrong` });
    expect(await reportComparison(read({ changed: ["plan.md"] }), tracker)).toBe(0);
    expect(tracker.writes).toEqual(["create 8", "editBody 8"]);
  });

  it("opens a new ticket when the last one is closed", async () => {
    const tracker = createFakeTracker({ issues: [{ number: 7, state: "closed", body: `<!-- ${MARKER} -->` }] });
    expect(await reportComparison(drifted, tracker)).toBe(0);
    expect(tracker.writes).toEqual(["create 8"]);
  });

  it("touches no ticket when there is no drift, and says what was compared", async () => {
    const tracker = createFakeTracker({ issues: [{ number: 7, body: `<!-- ${MARKER} -->` }] });
    expect(await reportComparison(read(), tracker)).toBe(0);
    expect(tracker.writes).toEqual([]);
    expect(out.join("\n")).toMatch(/no drift; compared 4 file\(s\), fixtures\/loggd\/\.ralph .*loggd/);
  });

  it("fails without touching a ticket when a side could not be read", async () => {
    const tracker = createFakeTracker();
    expect(await reportComparison({ kind: "unreadable", reason: "the fetch failed" }, tracker)).toBe(1);
    expect(tracker.writes).toEqual([]);
    expect(out).toEqual([]);
    expect(err.join("\n")).toMatch(/mirror check: could not read .*the fetch failed.* — this is not "no drift"/);
  });

  it.each(["findByBodyMarker", "issue", "editBody"] as const)("fails and opens no second ticket when %s fails", async (op) => {
    const tracker = createFakeTracker({ issues: [{ number: 7, body: `<!-- ${MARKER} -->` }] });
    tracker.failNext(op, new Error("tracker is down"));
    expect(await reportComparison(drifted, tracker)).toBe(1);
    expect(tracker.writes).toEqual([]);
    expect(err.join("\n")).toContain("tracker is down");
  });

  it("fails when the ticket could not be created", async () => {
    const tracker = createFakeTracker();
    tracker.failNext("create", new Error("tracker is down"));
    expect(await reportComparison(drifted, tracker)).toBe(1);
    expect(err.join("\n")).toContain("tracker is down");
  });

  it("opens the ticket without a label it could not ensure", async () => {
    const refused = createFakeTracker({ uncreatableLabels: [LABEL] });
    const throwing = createFakeTracker();
    throwing.failNext("ensureLabels", new Error("no permission"));
    for (const tracker of [refused, throwing]) {
      expect(await reportComparison(drifted, tracker)).toBe(0);
      expect(tracker.issues.get(1)!.labels).toEqual([]);
    }
    expect(err).toHaveLength(2);
  });
});

describe("the command line", () => {
  it.each([[["tick"]], [["run", "now"]], [["--help"]]])("refuses %j with the usage", async (argv) => {
    expect(await main(argv)).toBe(64);
    expect(err.join("\n")).toContain("usage: bun fixtures/mirror-check.ts");
  });
});

describe("timerUnits", () => {
  const units = timerUnits("/usr/bin/bun", "/opt/ralph/fixtures/mirror-check.ts", "/usr/bin:/odd%dir");

  it("runs daily, and catches up after a day the host was off", () => {
    expect(units.timer).toMatch(/^OnCalendar=\*-\*-\* \d\d:\d\d:\d\d$/m);
    expect(units.timer).toContain("Persistent=true");
  });

  it("tries a failed run a few times, with the limit where systemd reads it", () => {
    const [unit, service] = units.service.split("[Service]") as [string, string];
    // Longer than four tries take, far shorter than a night: a failed late
    // catch-up must not refuse the next morning's run.
    expect(unit).toMatch(/^StartLimitIntervalSec=150min$/m);
    expect(unit).toMatch(/^StartLimitBurst=/m);
    expect(service).toContain("Type=oneshot");
    expect(service).toContain("ExecStart=/usr/bin/bun /opt/ralph/fixtures/mirror-check.ts run");
    expect(service).toContain("Restart=on-failure");
    expect(service).toContain("RestartSec=20min");
    expect(service).toMatch(/^TimeoutStartSec=/m);
    expect(service).toContain("Environment=PATH=/usr/bin:/odd%%dir");
  });
});
