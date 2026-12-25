// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { ProjectView } from "../contracts";
import { settingsMenu, settingsPlaceTitle, type SettingsPlace } from "./settings-menu-model";

const view = (id: string, name?: string): ProjectView => ({ id, ...(name !== undefined && { name }), path: `/srv/${id}`, addedAt: "2026-12-01T00:00:00Z", source: "local" }) as ProjectView;
const projects = [view("acme-web", "Acme Web"), view("acme api"), view("acme-docs")];
const onGates: SettingsPlace = { scope: "project", project: "acme-web", section: "gates" };
const onAccounts: SettingsPlace = { scope: "factory", section: "accounts" };

describe("the Settings menu of a phone", () => {
  it("lists the open project first, by its name, and the Factory after it", () => {
    const { scopes } = settingsMenu({ place: onGates, project: "acme-web", projects, changes: {} });
    expect(scopes.map((scope) => [scope.kind, scope.title, scope.rows.length])).toEqual([
      ["project", "Acme Web", 7],
      ["factory", "Factory, all projects", 4],
    ]);
  });

  it("lists the Factory first on its own pages, and the project used last after it", () => {
    const { scopes } = settingsMenu({ place: onAccounts, project: "acme-web", projects, changes: {} });
    expect(scopes.map((scope) => scope.title)).toEqual(["Factory, all projects", "Acme Web"]);
  });

  it("marks one row as current, in the scope of the page", () => {
    const current = (place: SettingsPlace) =>
      settingsMenu({ place, project: "acme-web", projects, changes: {} }).scopes.flatMap((scope) => scope.rows.filter((row) => row.current).map((row) => row.href));
    expect(current(onGates)).toEqual(["/p/acme-web/settings/gates"]);
    expect(current(onAccounts)).toEqual(["/settings/accounts"]);
    // Both scopes have a General.
    expect(current({ scope: "factory", section: "general" })).toEqual(["/settings/general"]);
    expect(current({ scope: "project", project: "acme-web", section: "nope" })).toEqual(["/p/acme-web/settings/general"]);
  });

  it("counts unsent edits on the open project's pages only", () => {
    const unsent = (place: SettingsPlace) =>
      settingsMenu({ place, project: "acme-web", projects, changes: { general: 1, gates: 2 } }).scopes.flatMap((scope) =>
        scope.rows.filter((row) => row.unsent > 0).map((row) => [scope.kind, row.id, row.unsent]),
      );
    expect(unsent(onGates)).toEqual([
      ["project", "general", 1],
      ["project", "gates", 2],
    ]);
    expect(unsent(onAccounts)).toEqual([]);
  });

  it("puts the danger zone last, and marks nothing else as dangerous", () => {
    const rows = settingsMenu({ place: onGates, project: "acme-web", projects, changes: {} }).scopes.flatMap((scope) => scope.rows);
    expect(rows.filter((row) => row.danger).map((row) => row.id)).toEqual(["danger"]);
    expect(rows[6]!.id).toBe("danger");
  });

  it("opens the same section of another project, with its id encoded", () => {
    expect(settingsMenu({ place: onGates, project: "acme-web", projects, changes: {} }).others).toEqual([
      { id: "acme api", name: "acme api", href: "/p/acme%20api/settings/gates" },
      { id: "acme-docs", name: "acme-docs", href: "/p/acme-docs/settings/gates" },
    ]);
  });

  it("opens General of another project from a Factory page the project has no twin of", () => {
    const { others } = settingsMenu({ place: onAccounts, project: "acme-web", projects, changes: {} });
    expect(others.map((other) => other.href)).toEqual(["/p/acme%20api/settings/general", "/p/acme-docs/settings/general"]);
  });

  it("has no other project when there is one, or while the list is not read", () => {
    expect(settingsMenu({ place: onGates, project: "acme-web", projects: [projects[0]!], changes: {} }).others).toEqual([]);
    const unread = settingsMenu({ place: onGates, project: "acme-web", projects: null, changes: {} });
    expect(unread.others).toEqual([]);
    expect(unread.scopes[0]!.title).toBe("acme-web");
  });

  it("shows the Factory alone with no project", () => {
    const menu = settingsMenu({ place: onAccounts, project: null, projects: null, changes: {} });
    expect(menu.scopes.map((scope) => scope.kind)).toEqual(["factory"]);
    expect(menu.others).toEqual([]);
  });

  it("says in the title which scope and section the page is", () => {
    expect(settingsPlaceTitle(onGates, projects)).toEqual({ scope: "Acme Web", section: "Gates" });
    expect(settingsPlaceTitle(onAccounts, projects)).toEqual({ scope: "Factory", section: "Claude accounts" });
  });
});
