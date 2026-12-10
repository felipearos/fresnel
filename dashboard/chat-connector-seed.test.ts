// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildConnectorSeed,
  CONNECTOR_ADR,
  CONNECTOR_SLOTS,
  connectorAppName,
  connectorBranch,
  connectorSeedTitle,
  connectorSlug,
  isConnectorSlot,
  SLOT_GUIDES,
} from "./chat-connector-seed";

const ROOT = join(import.meta.dirname, "..");
const BRANCH = "connector/acme-crm-0123abcd";
const WORKTREE = "/tmp/acme-worktrees/connector-acme-crm";
const HARNESS = "/home/acme/ralph";

describe("buildConnectorSeed", () => {
  it.each(CONNECTOR_SLOTS.map((slot) => [slot.id, slot.title] as const))("seeds the %s Slot", (id, title) => {
    const seed = buildConnectorSeed({ app: "Acme CRM", slot: id, branch: BRANCH, worktree: WORKTREE, harness: HARNESS });
    const guide = SLOT_GUIDES[id];
    expect(seed).toContain(`fills the ${title} Slot`);
    expect(seed).toContain("Acme CRM");
    expect(seed).toContain(guide.interface);
    expect(seed).toContain(guide.contract);
    expect(seed).toContain(guide.example);
    expect(seed).toContain("docs/adr/0001-connectors-fill-slots-not-agent-tools.md");
    // The one command its sandbox lets out, spelled exactly as `CREATE_UNSANDBOXED` pins it.
    expect(seed).toContain(`\`${HARNESS}/dashboard/connector-push.sh ${WORKTREE} ${BRANCH}\``);
    expect(seed).not.toContain("git push origin");
    expect(seed).not.toContain("--fill-first");
    expect(seed).toContain("FIRST commit");
    expect(seed).toMatch(/Never merge, queue, review or comment/);
    // The dashboard installed; the turn has no network to.
    expect(seed).not.toContain("bun install");
    expect(seed).toContain(BRANCH);
    expect(seed).toContain(WORKTREE);
    expect(seed).toContain(`Never touch ${HARNESS}`);
    expect(seed).toContain("FRESH session");
    expect(seed).toContain("connectors/catalog.ts");
    expect(seed).toContain("connectors/status.ts");
    expect(seed).toContain("connectors/store.ts");
    expect(seed).toContain("Nothing you write is active until that PR is merged");
    expect(seed).toContain(`connectors: Acme CRM ${id} connector (custom)`);
    expect(seed).toMatch(/MCP server/);
    expect(seed.trimEnd().split("\n").at(-1)).toMatch(/^Start by reading those files.*plan/);
    expect(seed.split("\n").length).toBeLessThanOrEqual(60);
  });
});

describe("SLOT_GUIDES", () => {
  it("covers every Slot and nothing else", () => {
    expect(Object.keys(SLOT_GUIDES).sort()).toEqual(CONNECTOR_SLOTS.map((slot) => slot.id).sort());
  });

  it.each(CONNECTOR_SLOTS.map((slot) => slot.id))("names only files that exist for %s", (id) => {
    const guide = SLOT_GUIDES[id];
    const backticked = [...guide.contract.matchAll(/`([^`]+)`/g)]
      .map((match) => match[1]!)
      .filter((text) => text.endsWith(".ts") && text.includes("/"));
    expect(backticked.length).toBeGreaterThan(0);
    for (const path of [guide.interface, guide.example, ...backticked]) {
      expect(existsSync(join(ROOT, path)), path).toBe(true);
    }
    expect(guide.note.length).toBeGreaterThan(0);
  });

  it("names an ADR that exists", () => {
    expect(existsSync(join(ROOT, CONNECTOR_ADR))).toBe(true);
  });
});

describe("CONNECTOR_SLOTS", () => {
  it("matches connectors/catalog.ts SLOTS, read as text (the dashboard imports no ralph TS)", () => {
    const catalog = readFileSync(join(ROOT, "connectors/catalog.ts"), "utf8");
    const slots = [...catalog.matchAll(/\{\s*id:\s*"([^"]+)",\s*title:\s*"([^"]+)"/g)].map((match) => ({
      id: match[1],
      title: match[2],
    }));
    expect(slots).toEqual(CONNECTOR_SLOTS.map((slot) => ({ id: slot.id, title: slot.title })));
  });
});

describe("isConnectorSlot", () => {
  it("accepts the six ids and nothing else", () => {
    for (const slot of CONNECTOR_SLOTS) expect(isConnectorSlot(slot.id)).toBe(true);
    for (const value of ["", "Chat", "tracker", "issue_tracker", "code-review", null, undefined, 3, {}, ["ci"]]) {
      expect(isConnectorSlot(value)).toBe(false);
    }
  });
});

describe("connectorAppName", () => {
  it("trims and accepts plain names", () => {
    expect(connectorAppName("  Acme CRM ")).toBe("Acme CRM");
    expect(connectorAppName("acme.io_v2-beta")).toBe("acme.io_v2-beta");
    expect(connectorAppName("7shifts")).toBe("7shifts");
    expect(connectorAppName("a".repeat(40))).toBe("a".repeat(40));
  });

  it("refuses empty, too long, a bad first character, other characters and non-strings", () => {
    for (const raw of ["", "   ", "a".repeat(41), "-acme", ".acme", "_acme", "Acmé", "アクメ", "acme/crm", "acme`rm`", "acme\nx", "acme;x"]) {
      expect(connectorAppName(raw), JSON.stringify(raw)).toBeNull();
    }
    for (const raw of [null, undefined, 42, {}, ["acme"]]) expect(connectorAppName(raw)).toBeNull();
  });
});

describe("connectorSlug and connectorBranch", () => {
  it("lowercases, collapses runs and trims dashes", () => {
    expect(connectorSlug("Acme CRM")).toBe("acme-crm");
    expect(connectorSlug("acme.io__v2--beta")).toBe("acme-io-v2-beta");
    expect(connectorSlug("  Acme  ")).toBe("acme");
  });

  it("is never empty", () => {
    expect(connectorSlug("")).toBe("custom");
    expect(connectorSlug("___")).toBe("custom");
    expect(connectorSlug("アクメ")).toBe("custom");
  });

  it("builds the branch from the slug and the id's first eight characters", () => {
    expect(connectorBranch("Acme CRM", "0123abcd-4567-89ef")).toBe("connector/acme-crm-0123abcd");
    expect(connectorBranch("...", "abc")).toBe("connector/custom-abc");
  });
});

describe("connectorSeedTitle", () => {
  it("names the app and the Slot's title", () => {
    expect(connectorSeedTitle("Acme CRM", "chat")).toBe("Create Acme CRM (Chat and notifications)");
  });
});
