// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { HistoryView, LoopRunView, NotificationFeed, NotificationView } from "../contracts";
import { ALERT_PULLS } from "../../test-support/alert-pulls";
import {
  alertFacet,
  alertKey,
  alertListView,
  alertMark,
  alertPull,
  alertPullPage,
  alertSections,
  deliveryLine,
  deliveryTone,
  emptyFeed,
  everyAlert,
  FEED_ONLY,
  filterAlerts,
  filterOn,
  findAlert,
  historyNotes,
  markAllLabel,
  markAllQuestion,
  moreOf,
  newestAt,
  NO_ALERT_FILTER,
  notDelivered,
  outcomeTone,
  runOutcome,
  unreadCounts,
  unreadMarks,
  updateLineOf,
} from "./feed-model";

describe("a loop's runs", () => {
  const run = (over: Partial<LoopRunView> = {}): LoopRunView => ({ run: "r", harness: null, startedAt: "T", endedAt: null, outcome: "open", why: null, iterations: null, ...over });
  const updated = (update: string): LoopRunView => run({ harness: { version: "v2", commit: "c", update } });

  it("take the loop's own liveness for the run with no ending", () => {
    expect(runOutcome(run(), "alive")).toEqual({ word: "running", tone: "info" });
    expect(runOutcome(run(), "dead")).toEqual({ word: "died", tone: "bad" });
    expect(runOutcome(run(), "unknown").word).toBe("no ending yet");
    // An older run is over, whatever the loop does now.
    expect(runOutcome(run({ outcome: "died" }), "alive")).toEqual({ word: "died", tone: "bad" });
    expect(runOutcome(run({ outcome: "failed" }), "alive")).toEqual({ word: "failed", tone: "bad" });
  });

  it("say what the update came to, but not that there was none to take", () => {
    expect(updateLineOf(run())).toBeNull();
    expect(updateLineOf(updated("current"))).toBeNull();
    expect(updateLineOf(updated("updated: from v1"))).toEqual({ text: "Updated from v1", tone: "neutral" });
    expect(updateLineOf(updated("held: its branch does not track origin/main"))).toEqual({ text: "Not updated: its branch does not track origin/main", tone: "warn" });
    expect(updateLineOf(updated("unknown: no network"))).toEqual({ text: "Could not check for updates: no network", tone: "warn" });
    expect(updateLineOf(updated("current: its packages could not be installed"))).toEqual({ text: "its packages could not be installed", tone: "warn" });
  });
});

const alert = (id: string, at: string, read = false, deliveries: NotificationView["deliveries"] = []): NotificationView => ({
  id,
  loop: "ralph",
  run: "run-1",
  kind: "gate-failure",
  subject: "Gate failed",
  body: "",
  priority: "high",
  ticket: 52,
  iteration: 2,
  at,
  read,
  deliveries,
  unsent: null,
});

const feed = (loop: string, notifications: NotificationView[]): NotificationFeed => ({
  loop,
  notifications,
  unread: notifications.filter((entry) => !entry.read).length,
  readThrough: null,
  problem: null,
});

describe("the feed's words", () => {
  it("says which channel did not take an alert, and why", () => {
    const failed = { channel: "plugin" as const, name: "orca", state: "failed" as const, why: "no Orca Run to send the alert to", at: null };
    expect(deliveryLine(failed)).toBe("orca: not delivered — no Orca Run to send the alert to");
    expect(deliveryLine({ channel: "github", name: "github", state: "delivered", why: null, at: null })).toBe("ticket comment: delivered");
  });

  it("warns of a channel that was not asked, and not of an alert nobody wanted", () => {
    expect(deliveryTone({ state: "skipped" })).toBe("warn");
    expect(deliveryTone({ state: "skipped", unasked: true })).toBe("neutral");
  });

  it("marks read through the newest unread alert of each loop that has one", () => {
    expect(newestAt([alert("a", "2026-09-22T10:00:00Z"), alert("b", "2026-09-22T12:00:00Z"), alert("c", "2026-09-22T11:00:00Z")])).toBe("2026-09-22T12:00:00Z");
    expect(
      unreadMarks([
        feed("ralph", [alert("a", "2026-09-22T10:00:00Z"), alert("b", "2026-09-22T09:00:00Z")]),
        feed("rafa", [alert("c", "2026-09-22T11:00:00Z", true)]),
      ]),
    ).toEqual([{ loop: "ralph", through: "2026-09-22T10:00:00Z" }]);
  });

  it("explains an empty feed by its cause", () => {
    expect(emptyFeed({ kind: "missing", detail: "" }).text).toMatch(/no alerts yet/);
    expect(emptyFeed({ kind: "unreadable", detail: "EACCES" })).toEqual({ text: "The feed could not be read: EACCES", tone: "warn" });
  });
});

describe("the pull request an alert is about", () => {
  // The web push plugin's copy of the rule runs the same cases (`plugins/webpush/plugin.test.ts`).
  it.each(ALERT_PULLS)("$what: $pull", ({ subject, body, pull }) => {
    expect(alertPull({ subject, body })).toBe(pull);
  });

  describe("in a project of several repositories", () => {
    const API = "https://github.com/example-org/acme-api";
    const WEB = "https://github.com/example-org/acme-web";
    const REPOS = [
      { key: "api", slug: "example-org/acme-api", home: true, url: API },
      { key: "web", slug: "example-org/acme-web", home: false, url: WEB },
      { key: "docs", slug: "example-org/acme-docs", home: false, url: null },
    ];
    const red = { subject: "CI failed for PR #41", body: "test  fail" };

    it("is in the one the loop works in, when only the subject names it", () => {
      expect(alertPullPage(red, WEB, REPOS)).toEqual({ pull: 41, href: `${WEB}/pull/41`, repo: "web" });
      expect(alertPullPage(red, API, REPOS)).toEqual({ pull: 41, href: `${API}/pull/41`, repo: "api" });
    });

    it("is in the one its link names, wherever the loop works", () => {
      expect(alertPullPage({ subject: "Opened", body: `${API}/pull/42` }, WEB, REPOS)).toEqual({ pull: 42, href: `${API}/pull/42`, repo: "api" });
      expect(alertPullPage({ subject: "Opened", body: `${WEB}/pull/42` }, API, REPOS)).toEqual({ pull: 42, href: `${WEB}/pull/42`, repo: "web" });
    });

    it("needs no list in a project of one, and is nowhere without a page or a number", () => {
      expect(alertPullPage(red, API, [])).toEqual({ pull: 41, href: `${API}/pull/41`, repo: undefined });
      expect(alertPullPage(red, null, REPOS)).toBeNull();
      expect(alertPullPage({ subject: "The gate failed", body: "" }, API, REPOS)).toBeNull();
    });
  });
});

describe("an alert's row and sheet", () => {
  const AT = "2026-09-22T10:00:00Z";
  const delivery = (state: NotificationView["deliveries"][number]["state"]): NotificationView["deliveries"][number] => ({
    channel: "plugin",
    name: "slack",
    state,
    why: null,
    at: null,
  });

  it("is not delivered when any channel failed, and only then", () => {
    expect(notDelivered({ deliveries: [delivery("delivered"), delivery("failed")] })).toBe(true);
    expect(notDelivered({ deliveries: [delivery("delivered"), delivery("skipped"), delivery("unconfirmed")] })).toBe(false);
    expect(notDelivered({ deliveries: [] })).toBe(false);
  });

  it("says its marks in words", () => {
    expect(alertMark({ priority: "high", read: false })).toBe("high priority, unread");
    expect(alertMark({ priority: "high", read: true })).toBe("high priority, read");
    expect(alertMark({ priority: "normal", read: false })).toBe("unread");
    expect(alertMark({ priority: "normal", read: true })).toBe("read");
  });

  it("says when the feed was the only channel", () => {
    expect(FEED_ONLY).toBe("Feed only: no plugin or ticket comment was due.");
  });

  it("tells two loops' alerts with one id apart", () => {
    const mine = alert("run-1:one", AT);
    const theirs = { ...mine, loop: "rafa" };
    expect(alertKey(mine)).toBe("ralph:run-1:one");
    expect(findAlert(alertKey(theirs), [feed("ralph", [mine]), feed("rafa", [theirs])], [])).toBe(theirs);
  });

  it("is found in the feeds first, else in the shown page, else nowhere", () => {
    const inFeed = alert("a", AT, true);
    const onPage = alert("a", AT);
    const older = alert("b", AT);
    const feeds = [feed("ralph", [inFeed])];
    expect(findAlert("ralph:a", feeds, [])).toBe(inFeed);
    expect(findAlert("ralph:a", feeds, [onPage])).toBe(inFeed);
    expect(findAlert("ralph:b", feeds, [onPage, older])).toBe(older);
    expect(findAlert("ralph:c", feeds, [onPage, older])).toBeNull();
  });
});

describe("marking every loop's alerts read", () => {
  it("counts the unread alerts of every loop, and the high ones among them", () => {
    const normal = (id: string, read = false): NotificationView => ({ ...alert(id, "2026-09-22T10:00:00Z", read), priority: "normal" });
    const high = (id: string, read = false): NotificationView => alert(id, "2026-09-22T10:00:00Z", read);
    expect(unreadCounts([feed("ralph", [high("a"), normal("b"), high("c", true)]), feed("rafa", [high("d"), normal("e", true)]), feed("remo", [])])).toEqual({
      total: 3,
      high: 2,
    });
    expect(unreadCounts([])).toEqual({ total: 0, high: 0 });
  });

  it("names the count on the button", () => {
    expect(markAllLabel(45)).toBe("Mark all 45 read");
    expect(markAllLabel(1)).toBe("Mark 1 read");
  });

  it("asks about many alerts, and says how many are high priority", () => {
    expect(markAllQuestion({ total: 45, high: 24 })).toEqual({
      title: "Mark all 45 alerts read?",
      description: "24 are high priority. They stay in the list, but this cannot be undone.",
    });
    expect(markAllQuestion({ total: 45, high: 1 }).description).toBe("1 is high priority. They stay in the list, but this cannot be undone.");
    expect(markAllQuestion({ total: 45, high: 0 }).description).toBe("They stay in the list, but this cannot be undone.");
  });

  it("asks about a single alert in the singular", () => {
    expect(markAllQuestion({ total: 1, high: 1 })).toEqual({
      title: "Mark 1 alert read?",
      description: "It is high priority. It stays in the list, but this cannot be undone.",
    });
    expect(markAllQuestion({ total: 1, high: 0 }).description).toBe("It stays in the list, but this cannot be undone.");
  });
});

describe("the history's words", () => {
  it("tones a refusal as bad and a pending command as waiting", () => {
    expect(outcomeTone("refused")).toBe("bad");
    expect(outcomeTone("needs-reconfirmation")).toBe("warn");
    expect(outcomeTone("pending")).toBe("info");
    expect(outcomeTone("something-new")).toBe("neutral");
  });

  it("warns only about records that exist and could not be read", () => {
    const view: HistoryView = {
      loop: "ralph",
      generatedAt: "2026-09-22T13:00:00Z",
      entries: [],
      problems: [
        { source: "command", problem: { kind: "missing", detail: "none" } },
        { source: "signal", problem: { kind: "unreadable", detail: "the Stop now audit could not be read: EACCES" } },
      ],
    };
    expect(historyNotes(view)).toEqual({
      empty: "No commands, signals or repairs have been recorded for this loop.",
      warnings: ["signals: the Stop now audit could not be read: EACCES"],
    });
  });
});

describe("the feed's filter", () => {
  const alerts: NotificationView[] = [
    { ...alert("a", "2026-12-01T10:00:00Z"), loop: "remo", kind: "pr-merged", subject: "PR merged", ticket: 7 },
    { ...alert("b", "2026-12-01T11:00:00Z", true), loop: "rafa", kind: "ticket-blocked", subject: "Blocked on #9" },
    { ...alert("c", "2026-12-01T12:00:00Z"), loop: "remo", kind: "ticket-blocked", subject: "Blocked again", body: "migration needed" },
  ];
  const ids = (list: NotificationView[]) => list.map((entry) => entry.id);

  it("passes everything with no filter", () => {
    expect(ids(filterAlerts(alerts, NO_ALERT_FILTER))).toEqual(["a", "b", "c"]);
  });

  it("narrows by unread, loop, kind and text together", () => {
    expect(ids(filterAlerts(alerts, { ...NO_ALERT_FILTER, unreadOnly: true }))).toEqual(["a", "c"]);
    expect(ids(filterAlerts(alerts, { ...NO_ALERT_FILTER, loop: "remo", kind: "ticket-blocked" }))).toEqual(["c"]);
    expect(ids(filterAlerts(alerts, { ...NO_ALERT_FILTER, query: "migration" }))).toEqual(["c"]);
    expect(ids(filterAlerts(alerts, { ...NO_ALERT_FILTER, query: "#7" }))).toEqual(["a"]);
  });

  it("lists a field's values most frequent first", () => {
    expect(alertFacet(alerts, "loop")).toEqual([
      { value: "remo", count: 2 },
      { value: "rafa", count: 1 },
    ]);
  });
});

describe("the list's view", () => {
  const many = Array.from({ length: 20 }, (_, index) => ({ ...alert(`a${index}`, "2026-12-01T10:00:00Z", index % 2 === 0), loop: index < 5 ? "remo" : "rafa" }));

  it("filters and pages the alerts itself when the server sent no page", () => {
    const view = alertListView(many, { ...NO_ALERT_FILTER, unreadOnly: true }, 0);
    expect(view.page.total).toBe(10);
    expect(view.page.rows).toHaveLength(10);
    expect(view).toMatchObject({ all: 20, unread: 10, narrowed: true });
  });

  it("draws the server's page as it is, with the server's counts", () => {
    const server = { total: 40, offset: 15, limit: 15, all: 700, unread: 600, loops: [{ value: "remo", count: 700 }], kinds: [] };
    const view = alertListView(many.slice(0, 15), NO_ALERT_FILTER, 1, server);
    expect(view.page).toMatchObject({ page: 1, pages: 3, from: 16, to: 30, total: 40 });
    expect(view).toMatchObject({ all: 700, unread: 600, narrowed: true });
  });
});

describe("the phone's sections", () => {
  const NOW = Date.parse("2026-12-24T12:00:00Z");
  const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
  const normal = (id: string, at: string, read = false): NotificationView => ({ ...alert(id, at, read), priority: "normal", subject: `${id} is slow` });
  const ids = (list: readonly NotificationView[]): string[] => list.map((entry) => entry.id);
  const shape = (alerts: NotificationView[]) => alertSections(alerts, NOW).map(({ id, startsOpen }) => ({ id, startsOpen }));

  it("split every loop's alerts by priority and read mark, each newest first", () => {
    const alerts = everyAlert([
      feed("ralph", [alert("high-old", ago(30)), normal("other-old", ago(40)), alert("read-high", ago(5), true)]),
      feed("rafa", [normal("other-new", ago(1)), alert("high-new", ago(20)), normal("read-normal", ago(2), true)]),
    ]);
    expect(alertSections(alerts, NOW).map((section) => [section.id, section.title, ids(section.alerts)])).toEqual([
      ["high", "High priority", ["high-new", "high-old"]],
      ["other", "Other alerts", ["other-new", "other-old"]],
      ["read", "Read", ["read-normal", "read-high"]],
    ]);
  });

  it("keep the order given for equal times, and put unreadable times last", () => {
    const feeds = [
      feed("ralph", [normal("bad-1", "not a time"), normal("same-1", ago(5)), normal("old", ago(9))]),
      feed("rafa", [normal("bad-2", ""), normal("same-2", ago(5)), normal("new", ago(1))]),
    ];
    expect(ids(everyAlert(feeds))).toEqual(["new", "same-1", "same-2", "old", "bad-1", "bad-2"]);
    // The feeds are the page's own state: merging must not reorder them.
    expect(ids(feeds[0]!.notifications)).toEqual(["bad-1", "same-1", "old"]);
  });

  it("leave out the empty ones, and start only the first open", () => {
    const high = alert("h", ago(1));
    const other = normal("o", ago(2));
    const read = normal("r", ago(3), true);
    expect(shape([high, other, read])).toEqual([
      { id: "high", startsOpen: true },
      { id: "other", startsOpen: false },
      { id: "read", startsOpen: false },
    ]);
    expect(shape([high, read])).toEqual([
      { id: "high", startsOpen: true },
      { id: "read", startsOpen: false },
    ]);
    expect(shape([other, read])).toEqual([
      { id: "other", startsOpen: true },
      { id: "read", startsOpen: false },
    ]);
    expect(shape([read])).toEqual([{ id: "read", startsOpen: true }]);
    expect(shape([])).toEqual([]);
  });

  it("sum up the newest alert, but not of the high priority ones", () => {
    const [high, other, read] = alertSections([alert("h", ago(0)), normal("ori", ago(1)), normal("older", ago(9)), normal("rosa", ago(180), true)], NOW);
    expect(high).not.toHaveProperty("summary");
    expect(other?.summary).toBe("1m: ori is slow");
    expect(read?.summary).toBe("3h: rosa is slow");
  });

  it("sum up with the subject alone when the time cannot be read", () => {
    expect(alertSections([normal("ori", "not a time")], NOW)[0]?.summary).toBe("ori is slow");
  });
});

describe("whether a filter is on", () => {
  it("is on for each field alone, and off for a blank search", () => {
    expect(filterOn(NO_ALERT_FILTER)).toBe(false);
    expect(filterOn({ ...NO_ALERT_FILTER, query: "  " })).toBe(false);
    expect(filterOn({ ...NO_ALERT_FILTER, unreadOnly: true })).toBe(true);
    expect(filterOn({ ...NO_ALERT_FILTER, loop: "remo" })).toBe(true);
    expect(filterOn({ ...NO_ALERT_FILTER, kind: "pr-merged" })).toBe(true);
    expect(filterOn({ ...NO_ALERT_FILTER, query: "gate" })).toBe(true);
  });
});

describe("showing more alerts", () => {
  it("is not offered when all are shown", () => {
    expect(moreOf(0, 8)).toBeNull();
    expect(moreOf(5, 8)).toBeNull();
    expect(moreOf(8, 8)).toBeNull();
  });

  it("shows the rest when at most 50 are left, else 50 more", () => {
    expect(moreOf(9, 8)).toEqual({ label: "Show all 9", next: 9 });
    expect(moreOf(58, 8)).toEqual({ label: "Show all 58", next: 58 });
    expect(moreOf(59, 8)).toEqual({ label: "Show 50 more of 59", next: 58 });
  });

  it("steps through to the end", () => {
    const steps: number[] = [];
    for (let more = moreOf(130, 8); more !== null; more = moreOf(130, more.next)) steps.push(more.next);
    expect(steps).toEqual([58, 108, 130]);
  });
});
