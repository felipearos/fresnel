import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { EXIT, main } from "./tracker";
import { stallingServer } from "../test-support/stalling-server";
import { scratchDir } from "../test-support/test-scratch";
import { parseConnectRequest, testConnection } from "./connect";

/** Linear's answers to the connect query, in the shapes the live API gave (2026-10-20). */
const linearFetch = (options: { refuse?: boolean } = {}) =>
  (async (_url: string, init: RequestInit) => {
    const { variables } = JSON.parse(String(init.body)) as { variables: { team: string; named: boolean } };
    if (options.refuse) {
      return new Response(JSON.stringify({ errors: [{ message: "Authentication required", extensions: { code: "AUTHENTICATION_ERROR" } }] }), { status: 401 });
    }
    const data: Record<string, unknown> = {
      viewer: { displayName: "faros", organization: { urlKey: "exampleorg" } },
      teams: { nodes: [{ key: "AND", name: "Example" }] },
    };
    if (variables.named) {
      data.named = { nodes: variables.team === "AND" ? [{ states: { nodes: [{ name: "Todo" }, { name: "In Progress" }, { name: "Done" }] } }] : [] };
      data.issueLabels = { nodes: [{ name: "ready-for-agent" }, { name: "acme-backoffice" }] };
    }
    return new Response(JSON.stringify({ data }), { status: 200 });
  }) as unknown as typeof fetch;

/** Jira Cloud's answers to the connect reads. */
const jiraFetch = (options: { refuse?: boolean } = {}) =>
  (async (url: string) => {
    const { pathname } = new URL(url);
    if (options.refuse) return new Response("", { status: 401 });
    if (pathname === "/rest/api/3/myself") return Response.json({ displayName: "Felipe Aros" });
    if (pathname === "/rest/api/3/project/search") return Response.json({ values: [{ key: "OA", name: "Acme" }] });
    if (pathname === "/rest/api/3/project/OA/statuses") {
      return Response.json([{ statuses: [{ name: "To Do" }, { name: "In Progress" }] }, { statuses: [{ name: "Done" }, { name: "To Do" }] }]);
    }
    return new Response(JSON.stringify({ errorMessages: ["No project could be found"] }), { status: 404 });
  }) as unknown as typeof fetch;

describe("testing a tracker connection", () => {
  it("lists a Linear key's teams, then the named team's states and labels", async () => {
    expect(await testConnection({ kind: "linear", apiKey: "k" }, linearFetch())).toEqual({
      ok: true,
      kind: "linear",
      user: "faros",
      workspace: "exampleorg",
      options: [{ key: "AND", name: "Example" }],
    });
    expect(await testConnection({ kind: "linear", apiKey: "k", team: "AND" }, linearFetch())).toMatchObject({
      states: ["Todo", "In Progress", "Done"],
      labels: ["ready-for-agent", "acme-backoffice"],
    });
  });

  it("names an unknown team and a refused key", async () => {
    expect(await testConnection({ kind: "linear", apiKey: "k", team: "ZZZ" }, linearFetch())).toEqual({
      ok: false,
      reason: "unknown",
      message: "the key cannot see a Linear team 'ZZZ'",
    });
    expect(await testConnection({ kind: "linear", apiKey: "bad" }, linearFetch({ refuse: true }))).toMatchObject({ ok: false, reason: "refused" });
  });

  it("lists a Jira credential's projects, then the named project's statuses once each", async () => {
    const request = { kind: "jira" as const, site: "example.atlassian.net", email: "a@b.c", apiToken: "t" };
    expect(await testConnection(request, jiraFetch())).toEqual({
      ok: true,
      kind: "jira",
      user: "Felipe Aros",
      options: [{ key: "OA", name: "Acme" }],
    });
    expect(await testConnection({ ...request, project: "OA" }, jiraFetch())).toMatchObject({ states: ["To Do", "In Progress", "Done"] });
    expect(await testConnection({ ...request, project: "NOPE" }, jiraFetch())).toMatchObject({ ok: false, reason: "unknown" });
    expect(await testConnection(request, jiraFetch({ refuse: true }))).toMatchObject({ ok: false, reason: "refused" });
  });

  it("reports a network failure as unreachable, not as a refusal", async () => {
    const down = (async () => {
      throw new Error("getaddrinfo ENOTFOUND");
    }) as unknown as typeof fetch;
    expect(await testConnection({ kind: "linear", apiKey: "k" }, down)).toMatchObject({ ok: false, reason: "unreachable" });
  });

  it.each([
    { kind: "linear" as const, stall: "no answer" as const, says: "Linear request was not answered within 1 seconds" },
    { kind: "linear" as const, stall: "half a body" as const, says: "Linear request was not answered within 1 seconds" },
    { kind: "jira" as const, stall: "no answer" as const, says: "Jira GET /rest/api/3/myself was not answered within 1 seconds" },
    { kind: "jira" as const, stall: "half a body" as const, says: "Jira GET /rest/api/3/myself was not answered within 1 seconds" },
  ])("reports a $kind tracker that sends $stall as unreachable (#652)", async ({ kind, stall, says }) => {
    const server = await stallingServer(stall);
    try {
      // The connect calls only speak https to the tracker; the origin is all this changes.
      const local = ((url: string, init: RequestInit) => fetch(url.replace(/^https:\/\/[^/]+/, server.origin), init)) as unknown as typeof fetch;
      const request = kind === "linear" ? { kind, apiKey: "tok_secret" } : { kind, site: "example.atlassian.net", email: "a@b.c", apiToken: "tok_secret" };
      // The whole report, so nothing of the credential can be in it.
      expect(await testConnection(request, local, 1_000)).toEqual({ ok: false, reason: "unreachable", message: `the tracker could not be reached: ${says}` });
      await server.dropped;
      expect(server.requests).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it("refuses a request it cannot act on, saying why", () => {
    expect(parseConnectRequest({ kind: "linear" })).toBe("a Linear connection needs 'apiKey'");
    expect(parseConnectRequest({ kind: "jira", site: "https://x", email: "a", apiToken: "b" })).toMatch(/host name/);
    expect(parseConnectRequest({ kind: "trello" })).toBe("'kind' must be 'linear' or 'jira'");
  });
});

describe("tracker.ts connect-test and connect-save", () => {
  const cli = (argv: string[], stdin: string, extra: { fetch?: typeof fetch; env?: Record<string, string> } = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    return main(argv, { readStdin: () => stdin, out: (line) => out.push(line), err: (line) => err.push(line), ...extra }).then((status) => ({ status, out, err }));
  };

  it("prints the report as one JSON line, exiting 0 only when the connection works", async () => {
    const good = await cli(["connect-test"], JSON.stringify({ kind: "linear", apiKey: "k", team: "AND" }), { fetch: linearFetch() });
    expect(good.status).toBe(EXIT.ok);
    expect(JSON.parse(good.out[0]!)).toMatchObject({ ok: true, workspace: "exampleorg", states: ["Todo", "In Progress", "Done"] });
    const bad = await cli(["connect-test"], "not json", { fetch: linearFetch() });
    expect(bad.status).toBe(EXIT.failed);
    expect(JSON.parse(bad.out[0]!)).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("writes the credential 0600 for the named project, and refuses an incomplete one", async () => {
    const env = { XDG_CONFIG_HOME: scratchDir("connect-save-") };
    const saved = await cli(["connect-save", "--project", "acme-backoffice"], JSON.stringify({ kind: "linear", apiKey: "lin_api_x" }), { env });
    expect(saved.status).toBe(EXIT.ok);
    const { path } = JSON.parse(saved.out[0]!) as { path: string };
    expect(path).toBe(`${env.XDG_CONFIG_HOME}/ralph/trackers/acme-backoffice.json`);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ kind: "linear", apiKey: "lin_api_x" });
    // The token never comes back out.
    expect(saved.out.join("\n")).not.toContain("lin_api_x");

    const incomplete = await cli(["connect-save", "--project", "p"], JSON.stringify({ kind: "jira", email: "a@b.c" }), { env });
    expect(incomplete.status).toBe(EXIT.failed);
    expect(JSON.parse(incomplete.out[0]!)).toMatchObject({ ok: false, message: "a jira credential needs 'email' and 'apiToken'" });
    expect((await cli(["connect-save"], "{}", { env })).status).toBe(EXIT.usage);
  });

  it("refuses to save over a valid credential of the other tracker, writing nothing, but rotates the same kind's", async () => {
    const env = { XDG_CONFIG_HOME: scratchDir("connect-save-switch-") };
    const path = `${env.XDG_CONFIG_HOME}/ralph/trackers/acme-backoffice.json`;
    const jira = { kind: "jira", email: "ops@example.org", apiToken: "jira_tok" };
    expect((await cli(["connect-save", "--project", "acme-backoffice"], JSON.stringify(jira), { env })).status).toBe(EXIT.ok);
    const switched = await cli(["connect-save", "--project", "acme-backoffice"], JSON.stringify({ kind: "linear", apiKey: "lin_api_x" }), { env });
    expect(switched.status).toBe(EXIT.failed);
    expect(JSON.parse(switched.out[0]!)).toMatchObject({ ok: false, message: expect.stringContaining("a Jira credential is already stored for acme-backoffice") });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(jira);
    const rotated = { ...jira, apiToken: "jira_tok_2" };
    expect((await cli(["connect-save", "--project", "acme-backoffice"], JSON.stringify(rotated), { env })).status).toBe(EXIT.ok);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(rotated);
  });

  it("--replace saves over a valid credential of the other tracker (project setup, before any config reads it)", async () => {
    const env = { XDG_CONFIG_HOME: scratchDir("connect-save-replace-") };
    const path = `${env.XDG_CONFIG_HOME}/ralph/trackers/acme-backoffice.json`;
    const jira = { kind: "jira", email: "ops@example.org", apiToken: "jira_tok" };
    const linear = { kind: "linear", apiKey: "lin_api_x" };
    expect((await cli(["connect-save", "--project", "acme-backoffice"], JSON.stringify(jira), { env })).status).toBe(EXIT.ok);
    expect((await cli(["connect-save", "--project", "acme-backoffice"], JSON.stringify(linear), { env })).status).toBe(EXIT.failed);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(jira);
    const replaced = await cli(["connect-save", "--project", "acme-backoffice", "--replace"], JSON.stringify(linear), { env });
    expect(replaced.status).toBe(EXIT.ok);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(linear);
  });
});
