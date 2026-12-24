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

describe("a pull request of another repository of the project (#925)", () => {
  const web = { kind: "pull", number: 12, repo: "web" } as const;

  it("is named by repository and number, and by the number alone in the home one", async () => {
    expect(withAddressTab("/p/acme/backlog?tab=x", web)).toBe("/p/acme/backlog?tab=x&pull=12&repo=web");
    expect(addressTab(await searchOf("?pull=12&repo=web"))).toEqual(web);
    expect(addressTab(await searchOf("?pull=12"))).toEqual({ kind: "pull", number: 12 });
    // The router hands a key of digits over as a number.
    expect(addressTab(await searchOf("?pull=12&repo=360"))).toEqual({ ...web, repo: "360" });
    expect(addressTab(await searchOf("?ticket=12&repo=web"))).toEqual({ kind: "ticket", number: 12 });
  });

  it("leaves no repository behind for the next one", () => {
    expect(withAddressTab("/p/acme/?pull=12&repo=web", { kind: "pull", number: 7 })).toBe("/p/acme/?pull=7");
    expect(withAddressTab("/p/acme/?pull=12&repo=web", null)).toBe("/p/acme/");
  });

  it("is not in front while the home repository's of the same number is", () => {
    const home = openTab(INITIAL_PANEL, { kind: "pull", number: 12 });
    expect(showsTab(home, web)).toBe(false);
    expect(showsTab(openTab(home, web), web)).toBe(true);
  });
});
