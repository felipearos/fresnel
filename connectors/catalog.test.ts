import { describe, expect, it } from "vitest";

import { CONNECTORS, SLOTS } from "./catalog";

describe("the Connector catalog", () => {
  it("lists the Slots in their fixed order", () => {
    expect(SLOTS.map((slot) => slot.id)).toEqual(["issue-tracker", "error-monitoring", "deploys", "ci", "chat", "secrets", "code-review"]);
    expect(SLOTS.map((slot) => slot.title)).toEqual(["Issue tracker", "Error monitoring", "Deploys", "CI", "Chat and notifications", "Secrets", "Code review"]);
  });

  it("lets several Connectors be on at once only in the chat Slot (ADR 0001)", () => {
    expect(SLOTS.filter((slot) => slot.several).map((slot) => slot.id)).toEqual(["chat"]);
  });

  it("gives every Slot at least one Connector", () => {
    for (const slot of SLOTS) expect(CONNECTORS.some((entry) => entry.slot === slot.id), slot.id).toBe(true);
  });

  it("puts each Connector in one Slot: ids are unique and every slot is a known one", () => {
    const ids = CONNECTORS.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    const slots = new Set<string>(SLOTS.map((slot) => slot.id));
    for (const entry of CONNECTORS) expect(slots.has(entry.slot), entry.id).toBe(true);
  });

  it("carries every built-in", () => {
    const builtins = CONNECTORS.filter((entry) => entry.builtin).map((entry) => entry.id);
    expect(builtins.sort()).toEqual(["dotenv", "github-deployments", "github-issues", "local"]);
  });
});
