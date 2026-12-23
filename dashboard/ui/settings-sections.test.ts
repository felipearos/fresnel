// @vitest-environment node
import { describe, expect, it } from "vitest";

import { sourceTag } from "./claude-accounts-model";
import { FACTORY_SECTIONS, factorySection, PROJECT_SECTIONS, projectSection } from "./settings-sections";

describe("the Settings sections", () => {
  it("open on General in either scope", () => {
    expect(FACTORY_SECTIONS[0]!.id).toBe("general");
    expect(PROJECT_SECTIONS[0]!.id).toBe("general");
  });

  it("find a section by its id", () => {
    expect(factorySection("accounts").title).toBe("Claude accounts");
    expect(factorySection("notifications").title).toBe("Notifications");
    expect(projectSection("danger").title).toBe("Danger zone");
  });

  it("fall back to General for an id they do not know, never to a blank page", () => {
    expect(factorySection("gates").id).toBe("general");
    expect(projectSection("nope").id).toBe("general");
    expect(projectSection(undefined).id).toBe("general");
  });

  it("keep Factory and project pages apart: the machine's accounts are not a project page", () => {
    const project = new Set<string>(PROJECT_SECTIONS.map((section) => section.id));
    expect(project.has("accounts")).toBe(false);
    expect(project.has("automations")).toBe(false);
    expect(project.has("notifications")).toBe(false);
  });
});

describe("where an account row's value comes from", () => {
  it("is the Factory's machine login for a project with nothing set", () => {
    expect(sourceTag("none", false)).toEqual({ label: "Factory default", kind: "factory" });
  });

  it("is the project for an agent with nothing set, or that follows the project's pick", () => {
    expect(sourceTag("none", true).kind).toBe("project");
    expect(sourceTag("override-project", true).kind).toBe("project");
  });

  it("is the row itself when an agent or the project sets one", () => {
    expect(sourceTag("override", true)).toEqual({ label: "Override", kind: "own" });
    expect(sourceTag("override-project", false).kind).toBe("own");
  });

  it("is the committed config when the config names it", () => {
    expect(sourceTag("config", false).kind).toBe("config");
    expect(sourceTag("config-loop", true).kind).toBe("config");
  });
});
