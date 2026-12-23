import { createMemoryHistory } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { addressTab, showsTab, withAddressTab } from "./panel-address";
import { committedSearch, createRouterFor, type RoutePages } from "./route-tree";
import { closeTab, INITIAL_PANEL, openTab } from "./side-panel-model";

/** The query as the router hands it over, which is what decides whether `007` is a number. */
async function searchOf(query: string): Promise<Readonly<Record<string, unknown>>> {
  const pages = new Proxy({}, { get: () => () => null }) as RoutePages;
  const router = createRouterFor(pages, createMemoryHistory({ initialEntries: [`/p/acme/backlog${query}`] }));
  await router.load();
  return committedSearch(router.state);
}

describe("the ticket or pull request an address names", () => {
  it.each([
    ["?ticket=862", { kind: "ticket", number: 862 }],
    ["?pull=7", { kind: "pull", number: 7 }],
    ["?tab=x&pull=7", { kind: "pull", number: 7 }],
    ["?pull=7&ticket=5", { kind: "ticket", number: 5 }],
    ["?ticket=abc&pull=7", { kind: "pull", number: 7 }],
  ])("reads %s", async (query, tab) => {
    expect(addressTab(await searchOf(query))).toEqual(tab);
  });

  it.each(["", "?ticket=abc", "?pull=0", "?pull=-3", "?ticket=1.5", "?ticket=007", "?ticket=", "?ticket", "?ticket=5&ticket=6", "?ticket=99999999999999999999", "?ticket=true", "?ticket=null", "?ticket=%7B%7D"])(
    "ignores %j",
    async (query) => {
      expect(addressTab(await searchOf(query))).toBeNull();
    },
  );
});

describe("writing it into an address", () => {
  it("names one tab at a time and keeps the rest of the query", () => {
    expect(withAddressTab("/p/acme/", { kind: "ticket", number: 5 })).toBe("/p/acme/?ticket=5");
    expect(withAddressTab("/p/acme/?ticket=5&tab=x#top", { kind: "pull", number: 7 })).toBe("/p/acme/?tab=x&pull=7#top");
  });

  it("takes it off", () => {
    expect(withAddressTab("/p/acme/?pull=7", null)).toBe("/p/acme/");
    expect(withAddressTab("/p/a%20b/ci?pull=7&tab=x", null)).toBe("/p/a%20b/ci?tab=x");
  });
});

describe("whether the panel shows it", () => {
  const ticket = { kind: "ticket", number: 5 } as const;
  const shown = openTab(INITIAL_PANEL, ticket);

  it("only while its tab is in front and the panel is open", () => {
    expect(showsTab(shown, ticket)).toBe(true);
    expect(showsTab({ ...shown, open: false }, ticket)).toBe(false);
    expect(showsTab({ ...shown, active: 0 }, ticket)).toBe(false);
    expect(showsTab(closeTab(shown, 2), ticket)).toBe(false);
    expect(showsTab(shown, { kind: "pull", number: 5 })).toBe(false);
    expect(showsTab({ open: true, tabs: [], active: null }, ticket)).toBe(false);
  });
});
