// @vitest-environment node
/**
 * The Connectors page's decisions. `.tsx` has no tests, so the order, each
 * state's tone and label, when "as" shows and the per-Slot count are pinned
 * here.
 */
import { describe, expect, it } from "vitest";

import type { ConnectorView, ConnectorsView } from "../contracts";
import { connectorsPage } from "./connectors-model";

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
