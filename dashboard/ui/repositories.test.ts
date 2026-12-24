/** Which repository a pull request is linked, opened and drawn under (#925). */
import { afterEach, describe, expect, it } from "vitest";

import { pullHref, pullRepo, pullTab, setRepositories, ticketRepo, type Repositories } from "./repositories";

const HOME = "https://github.com/example-org/api";
const REPOS: Repositories = [
  { key: "api", slug: "example-org/api", home: true, url: HOME },
  { key: "web", slug: "example-org/web", home: false, url: "https://github.com/example-org/web" },
  { key: "docs", slug: "example-org/docs", home: false, url: null },
];

afterEach(() => setRepositories(null));

describe("a project of one repository", () => {
  it("links and opens a pull request by its number, and draws no repository", () => {
    setRepositories(undefined);
    expect(pullHref(HOME, 12)).toBe(`${HOME}/pull/12`);
    expect(pullHref(null, 12)).toBeNull();
    expect(pullTab(12)).toEqual({ kind: "pull", number: 12 });
    expect(pullRepo(undefined)).toBeNull();
    expect(ticketRepo(undefined)).toBeNull();
  });
});

describe("a project of several", () => {
  it("links pull request 12 of each repository to its own page", () => {
    setRepositories(REPOS);
    expect(pullHref(HOME, 12)).toBe(`${HOME}/pull/12`);
    expect(pullHref(HOME, 12, "api")).toBe(`${HOME}/pull/12`);
    expect(pullHref(HOME, 12, "web")).toBe("https://github.com/example-org/web/pull/12");
  });

  it("links nowhere rather than to home's pull request of the same number", () => {
    setRepositories(REPOS);
    expect(pullHref(HOME, 12, "docs")).toBeNull();
    expect(pullHref(HOME, 12, "gone")).toBeNull();
  });

  it("opens each in its own tab, home's as it always was", () => {
    setRepositories(REPOS);
    expect(pullTab(12, "api")).toEqual({ kind: "pull", number: 12 });
    expect(pullTab(12, "web")).toEqual({ kind: "pull", number: 12, repo: "web" });
  });

  it("draws home for a pull request that names none, and nothing for a ticket nobody can place", () => {
    setRepositories(REPOS);
    expect([pullRepo(undefined), pullRepo("web")]).toEqual(["api", "web"]);
    expect([ticketRepo(undefined), ticketRepo("web")]).toEqual([null, "web"]);
  });
});
