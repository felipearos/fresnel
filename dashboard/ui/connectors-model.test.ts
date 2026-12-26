// @vitest-environment node
/**
 * The Connectors page's decisions. `.tsx` has no tests, so the order, each
 * state's tone and label, when "as" shows and the per-Slot count are pinned
 * here.
 */
import { describe, expect, it } from "vitest";

import type { ConnectorView, ConnectorsView } from "../contracts";
import { connectorsPage, connectorsPhone } from "./connectors-model";

const connector = (id: string, fields: Partial<ConnectorView> = {}): ConnectorView => ({
  id,
  slot: "tracker",
  name: id,
  builtin: true,
  state: "not-connected",
  as: null,
  detail: "",
  ...fields,
});

const view = (fields: Partial<ConnectorsView> = {}): ConnectorsView => ({ project: "acme-app", slots: [], problems: [], ...fields });

describe("connectorsPage", () => {
  it("keeps the view's Slot and Connector order and drops an empty Slot", () => {
    const page = connectorsPage(
      view({
        slots: [
          { id: "issue-tracker", title: "Issue tracker", several: false, connectors: [connector("linear"), connector("github-issues"), connector("jira")] },
          { id: "errors", title: "Error monitoring", several: false, connectors: [] },
          { id: "ci", title: "CI", several: false, connectors: [connector("buildkite", { slot: "ci" }), connector("github-actions", { slot: "ci" })] },
        ],
      }),
    );
    expect(page.slots.map((slot) => slot.id)).toEqual(["issue-tracker", "ci"]);
    expect(page.slots[0]!.rows.map((row) => row.id)).toEqual(["linear", "github-issues", "jira"]);
    expect(page.slots[1]!.title).toBe("CI");
    expect(page.empty).toBe(false);
  });

  it("carries whether a Slot holds several Connectors at once", () => {
    const page = connectorsPage(
      view({
        slots: [
          { id: "chat", title: "Chat and notifications", several: true, connectors: [connector("slack", { slot: "chat" }), connector("discord", { slot: "chat" })] },
          { id: "ci", title: "CI", several: false, connectors: [connector("buildkite", { slot: "ci" })] },
        ],
      }),
    );
    expect(page.slots.map((slot) => [slot.id, slot.several])).toEqual([
      ["chat", true],
      ["ci", false],
    ]);
  });

  it("maps each state to its tone and label", () => {
    const page = connectorsPage(
      view({
        slots: [
          {
            id: "tracker",
            title: "Issue tracker",
            several: false,
            connectors: [connector("a", { state: "connected" }), connector("b", { state: "not-connected" }), connector("c", { state: "unknown" })],
          },
        ],
      }),
    );
    expect(page.slots[0]!.rows.map((row) => [row.tone, row.stateLabel])).toEqual([
      ["good", "Connected"],
      ["muted", "Not connected"],
      ["warn", "Unknown"],
    ]);
  });

  it("shows `as` only on a connected Connector", () => {
    const page = connectorsPage(
      view({
        slots: [
          {
            id: "tracker",
            title: "Issue tracker",
            several: false,
            connectors: [
              connector("a", { state: "connected", as: "acme-bot" }),
              connector("b", { state: "unknown", as: "stale-login" }),
              connector("c", { state: "not-connected", as: "stale-login" }),
              connector("d", { state: "connected", as: null }),
            ],
          },
        ],
      }),
    );
    expect(page.slots[0]!.rows.map((row) => row.as)).toEqual(["acme-bot", null, null, null]);
  });

  it("carries name, builtin and detail through", () => {
    const page = connectorsPage(
      view({
        slots: [{ id: "error-monitoring", title: "Error monitoring", several: true, connectors: [connector("sentry", { name: "Sentry", builtin: false, detail: "no token stored" })] }],
      }),
    );
    expect(page.slots[0]!.rows[0]).toMatchObject({ name: "Sentry", builtin: false, detail: "no token stored" });
  });

  it("counts the connected Connectors per Slot", () => {
    const page = connectorsPage(
      view({
        slots: [
          { id: "tracker", title: "Issue tracker", several: false, connectors: [connector("a", { state: "connected" }), connector("b", { state: "unknown" })] },
          { id: "ci", title: "CI", several: false, connectors: [connector("c", { state: "connected" }), connector("d", { state: "connected" })] },
          { id: "chat", title: "Chat and notifications", several: true, connectors: [connector("e")] },
        ],
      }),
    );
    expect(page.slots.map((slot) => slot.connected)).toEqual([1, 2, 0]);
  });

  it("is empty with no Slots, and keeps the problems", () => {
    expect(connectorsPage(view({ problems: ["connectors.ts exited 1"] }))).toEqual({ slots: [], problems: ["connectors.ts exited 1"], empty: true });
    expect(connectorsPage(view({ slots: [{ id: "ci", title: "CI", several: false, connectors: [] }] })).empty).toBe(true);
  });
});

describe("connectorsPhone", () => {
  const slot = (id: string, connectors: ConnectorView[]) => ({ id, title: id, several: true, connectors });
  const phone = (slots: ConnectorsView["slots"], problems: string[] = []) => connectorsPhone(connectorsPage(view({ slots, problems })));
  const github = connector("github-issues", { name: "GitHub issues", state: "connected", as: "example-bot" });
  const slack = connector("slack", { name: "Slack", state: "connected", as: "acme" });
  const discord = connector("discord", { name: "Discord", state: "connected" });
  const jira = connector("jira", { name: "Jira" });
  const vercel = connector("vercel", { name: "Vercel", state: "unknown" });
  const netlify = connector("netlify", { name: "Netlify", state: "unknown" });
  const sentry = connector("sentry", { name: "Sentry", state: "unknown" });

  it.each([
    ["one connected, with who as", [jira, github], "good", "GitHub issues as example-bot"],
    ["one connected, with no login", [discord, jira], "good", "Discord"],
    ["several connected, by name alone", [slack, jira, discord], "good", "Slack, Discord"],
    ["none connected", [jira], "muted", "Not connected"],
    ["one unreadable", [jira, vercel], "warn", "Vercel could not be read"],
    ["several unreadable", [vercel, netlify, sentry], "warn", "Vercel and 2 more could not be read"],
    ["one unreadable beside a connected one", [slack, vercel], "warn", "Vercel could not be read"],
  ])("says how a Slot stands: %s", (_case, connectors, tone, line) => {
    expect(phone([slot("a", connectors)]).rows[0]).toMatchObject({ tone, line });
  });

  it("puts the unreadable Slots first and keeps the page's order otherwise", () => {
    const { rows } = phone([slot("a", [jira]), slot("b", [vercel]), slot("c", [slack]), slot("d", [sentry, jira])]);
    expect(rows.map((row) => row.id)).toEqual(["b", "d", "a", "c"]);
    expect(rows[1]!.connectors.map((row) => row.id)).toEqual(["sentry", "jira"]);
  });

  it("moves a problem to the unreadable Connector it names, several joined by a newline", () => {
    const { rows, problems } = phone([slot("a", [vercel, netlify])], ["Vercel: 500", "the dotenv file is missing", "no answer from Vercel"]);
    expect(rows[0]!.connectors.map((row) => row.problem)).toEqual(["Vercel: 500\nno answer from Vercel", null]);
    expect(problems).toEqual(["the dotenv file is missing"]);
  });

  it("gives a problem that names several unreadable Connectors to each", () => {
    const { rows, problems } = phone([slot("a", [vercel]), slot("b", [sentry])], ["Vercel and Sentry timed out"]);
    expect(rows.map((row) => row.connectors[0]!.problem)).toEqual(["Vercel and Sentry timed out", "Vercel and Sentry timed out"]);
    expect(problems).toEqual([]);
  });

  it("keeps on top, in order, a problem that names a readable Connector or none", () => {
    const told = ["Slack: the token expires soon", "Jira has no site", "config: invalid JSON"];
    const { rows, problems } = phone([slot("a", [slack, jira, vercel])], told);
    expect(problems).toEqual(told);
    expect(rows[0]!.connectors.map((row) => row.problem)).toEqual([null, null, null]);
  });

  it("keeps on top the broken config that every Connector gives as its detail, though it names one", () => {
    const why = "the project config could not be loaded: verifier.deploy.project must be the Vercel project id or name";
    const unread = [vercel, sentry].map((each) => ({ ...each, detail: why }));
    const { rows, problems } = phone([slot("a", unread)], [why]);
    expect(problems).toEqual([why]);
    expect(rows[0]!.connectors.map((row) => row.problem)).toEqual([null, null]);
  });

  it("does not take a longer word or another case for the name", () => {
    const told = ["Vercelish failed", "MyVercel failed", "Vercel2 failed", "vercel failed"];
    expect(phone([slot("a", [vercel])], told).problems).toEqual(told);
  });

  it("reads a name with RegExp characters literally", () => {
    const odd = connector("odd", { name: "C.I (beta)", state: "unknown" });
    const { rows, problems } = phone([slot("a", [odd])], ["C.I (beta): 500", "CxI (beta): 500"]);
    expect(rows[0]!.connectors[0]!.problem).toBe("C.I (beta): 500");
    expect(problems).toEqual(["CxI (beta): 500"]);
  });
});
