// @vitest-environment node
/**
 * The dashboard's Tracker connector (felipearos/ralph#338), at the HTTP seam:
 * what `tracker/tracker.ts` is asked, with what on its stdin, and what the page is
 * told back. The token must reach `tracker/tracker.ts` on stdin and nowhere else: not
 * argv, not a response, not an error message.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";

import type { ExecResult, Invocation } from "./control-adapter";
import type { ProjectView } from "./contracts";
import { createOnboarding } from "./onboarding";
import { createOnboardingAdapter } from "./onboarding-adapter";
import type { ProjectRegistry } from "./projects";
import { createHandler, type ProjectScope } from "./server";

const TOKEN = "lin_api_SECRET_do_not_echo";
const PROJECT: ProjectView = { id: "acme-backoffice", path: "/work/acme-backoffice", addedAt: "2026-10-20T00:00:00Z", source: "local" };
const REGISTRY = { file: "/dev/null", readOnly: false, list: () => [], add: () => ({}), remove: () => false } as unknown as ProjectRegistry;

/** A `tracker/tracker.ts` that answers each connect command from `answers`, recording every call. */
function connector(answers: { test?: object | string; save?: object | string; remove?: object | string } = {}, project: ProjectView = PROJECT) {
  const calls: Invocation[] = [];
  const exec = async (invocation: Invocation): Promise<ExecResult> => {
    calls.push(invocation);
    const command = invocation.args[1];
    const answer = command === "connect-test" ? answers.test : command === "connect-remove" ? answers.remove : answers.save;
    const fallback =
      command === "connect-test"
        ? { ok: true, kind: "linear", user: "faros", workspace: "exampleorg", options: [{ key: "AND", name: "Example" }] }
        : command === "connect-remove"
          ? { ok: true, removed: true }
          : { ok: true, path: "/cfg/x.json" };
    const body = answer ?? fallback;
    return typeof body === "string" ? { status: 1, stdout: "", stderr: body } : { status: (body as { ok?: boolean }).ok ? 0 : 1, stdout: `${JSON.stringify(body)}\n`, stderr: "" };
  };
  const adapter = createOnboardingAdapter({ cliDir: "/harness", bunPath: "/usr/bin/bun", env: {}, exec });
  const onboarding = createOnboarding({ adapter, registry: REGISTRY });
  // The project's runtime reads are never asked here: only its setup rows are sent.
  const scope: ProjectScope = { project, adapter: { read: async () => Promise.reject(new Error("not read in this test")) } };
  const handler = createHandler({ projects: () => [scope], shell: "<html></html>", onboarding });
  // `path` is the row's own (`/api/setup/…`); scoped, it sits under `/api/p/:project` in place of `/api`.
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await handler(
      new Request(`http://127.0.0.1/api/p/${project.id}${path.replace(/^\/api/, "")}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    );
    return { status: response.status, allow: response.headers.get("allow"), text: await response.text() };
  };
  const post = (path: string, body: unknown) => send("POST", path, body);
  return { calls, post, send };
}

describe("the Tracker connector", () => {
  it("tests a token through tracker.ts connect-test, the request on stdin", async () => {
    const { calls, post } = connector({
      test: { ok: true, kind: "linear", user: "faros", workspace: "exampleorg", options: [{ key: "AND", name: "Example" }], states: ["Todo", "In Progress", "Done"] },
    });
    const response = await post("/api/setup/tracker/test", { kind: "linear", apiKey: TOKEN, team: "AND" });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.text)).toMatchObject({ ok: true, workspace: "exampleorg", states: ["Todo", "In Progress", "Done"] });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ command: "/usr/bin/bun", args: ["/harness/tracker/tracker.ts", "connect-test"], cwd: "/harness" });
    expect(JSON.parse(calls[0]!.input!)).toEqual({ kind: "linear", apiKey: TOKEN, team: "AND" });
    expect(calls[0]!.args.join(" ")).not.toContain(TOKEN);
    expect(response.text).not.toContain(TOKEN);
  });

  it("passes the tracker's refusal through as the report, with no token in it", async () => {
    const { post } = connector({ test: { ok: false, reason: "refused", message: "Linear refused the API key" } });
    const response = await post("/api/setup/tracker/test", { kind: "linear", apiKey: TOKEN });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.text)).toEqual({ ok: false, reason: "refused", message: "Linear refused the API key" });
  });

  it("refuses a request missing what the tracker needs, before running anything", async () => {
    const { calls, post } = connector();
    const response = await post("/api/setup/tracker/test", { kind: "jira", site: "acme.atlassian.net", email: "a@b.c" });
    expect(response.status).toBe(422);
    expect(JSON.parse(response.text)).toMatchObject({ error: "InvalidTracker" });
    expect(calls).toEqual([]);
  });

  it("refuses the local tracker on both routes, before running anything (#527)", async () => {
    const { calls, post } = connector();
    for (const path of ["/api/setup/tracker/test", "/api/setup/tracker/save"]) {
      const response = await post(path, { kind: "local", key: "SBX", file: "/tmp/tickets.json" });
      expect(response.status).toBe(422);
      expect(JSON.parse(response.text)).toMatchObject({ error: "InvalidTracker" });
    }
    expect(calls).toEqual([]);
  });

  /** A project whose checkout config holds `config` (a string verbatim), or none at all when it is undefined. */
  const checkout = (config?: object | string): ProjectView => {
    const path = scratchDir("tracker-remove-");
    if (config !== undefined) {
      mkdirSync(join(path, ".ralph"), { recursive: true });
      writeFileSync(join(path, ".ralph", "config.json"), typeof config === "string" ? config : JSON.stringify(config));
    }
    return { ...PROJECT, path };
  };
  const OFF = { baseBranch: "main" };

  it("saves only after the tracker accepts the token again, under the project's id", async () => {
    // A config naming no tracker (the Connectors page): the one-credential guard holds, so no --replace.
    const { calls, post } = connector({}, checkout(OFF));
    const response = await post("/api/setup/tracker/save", { kind: "linear", apiKey: TOKEN, team: "AND" });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.text)).toEqual({ saved: true });
    expect(calls.map((call) => call.args.slice(1))).toEqual([["connect-test"], ["connect-save", "--project", "acme-backoffice"]]);
    // Only the credential is stored: not the team, which belongs in the config.
    expect(JSON.parse(calls[1]!.input!)).toEqual({ kind: "linear", apiKey: TOKEN });
    expect(response.text).not.toContain(TOKEN);
  });

  it("lets setup (no checkout config yet) replace a stored tracker of the other kind", async () => {
    const { calls, post } = connector({}, checkout());
    const response = await post("/api/setup/tracker/save", { kind: "linear", apiKey: TOKEN, team: "AND" });
    expect(response.status).toBe(200);
    expect(calls.map((call) => call.args.slice(1))).toEqual([["connect-test"], ["connect-save", "--project", "acme-backoffice", "--replace"]]);
  });

  it("keeps the guard when the checkout config exists but cannot be read", async () => {
    const { calls, post } = connector({}, checkout("{ not json"));
    const response = await post("/api/setup/tracker/save", { kind: "linear", apiKey: TOKEN, team: "AND" });
    expect(response.status).toBe(200);
    expect(calls.map((call) => call.args.slice(1))).toEqual([["connect-test"], ["connect-save", "--project", "acme-backoffice"]]);
  });

  it("saves nothing when the token fails its test", async () => {
    const { calls, post } = connector({ test: { ok: false, reason: "refused", message: "Jira refused the credential for acme.atlassian.net" } });
    const response = await post("/api/setup/tracker/save", { kind: "jira", site: "acme.atlassian.net", email: "a@b.c", apiToken: TOKEN, project: "OA" });
    expect(response.status).toBe(422);
    expect(JSON.parse(response.text)).toMatchObject({ error: "TrackerRefused", message: "Jira refused the credential for acme.atlassian.net" });
    expect(calls.map((call) => call.args[1])).toEqual(["connect-test"]);
  });

  it("reports a tracker.ts that answered nothing parseable as unavailable", async () => {
    const { post } = connector({ test: "tracker: cannot find module" });
    const response = await post("/api/setup/tracker/test", { kind: "linear", apiKey: TOKEN });
    expect(response.status).toBe(502);
    expect(JSON.parse(response.text)).toMatchObject({ error: "TrackerUnavailable" });
    expect(response.text).not.toContain(TOKEN);
  });

  it("refuses to remove the credential while the project's checkout still reads Linear or Jira", async () => {
    for (const [kind, name] of [["linear", "Linear"], ["jira", "Jira"]] as const) {
      const { calls, post } = connector({}, checkout({ ...OFF, tracker: { kind } }));
      const response = await post("/api/setup/tracker/remove", {});
      expect(response.status).toBe(422);
      expect(JSON.parse(response.text)).toEqual({
        error: "TrackerRefused",
        message: `the project's checkout still reads ${name}: pull its base branch and restart the loops, then Disconnect again`,
      });
      expect(calls).toEqual([]);
    }
  });

  it("keeps the credential when the checkout config cannot be read", async () => {
    const { calls, post } = connector({}, checkout("{ not json"));
    const response = await post("/api/setup/tracker/remove", {});
    expect(response.status).toBe(422);
    expect(JSON.parse(response.text)).toMatchObject({ error: "TrackerRefused", message: expect.stringContaining("stored credential is kept") });
    expect(calls).toEqual([]);
  });

  it("removes the stored credential through tracker.ts connect-remove, under the project's id (#161)", async () => {
    const { calls, post } = connector({}, checkout({ ...OFF, tracker: { kind: "github" } }));
    const response = await post("/api/setup/tracker/remove", {});
    expect(response.status).toBe(200);
    expect(JSON.parse(response.text)).toEqual({ removed: true });
    expect(calls.map((call) => call.args.slice(1))).toEqual([["connect-remove", "--project", "acme-backoffice"]]);
  });

  it("removes the stored credential in setup, when the checkout has no config for a loop to read", async () => {
    const { calls, post } = connector({}, checkout());
    const response = await post("/api/setup/tracker/remove", {});
    expect(response.status).toBe(200);
    expect(calls.map((call) => call.args.slice(1))).toEqual([["connect-remove", "--project", "acme-backoffice"]]);
  });

  it("says when there was no credential to remove", async () => {
    const { post } = connector({ remove: { ok: true, removed: false } }, checkout(OFF));
    expect(JSON.parse((await post("/api/setup/tracker/remove", {})).text)).toEqual({ removed: false });
  });

  it("reports a remove tracker.ts did not answer as unavailable", async () => {
    const { post } = connector({ remove: "tracker: cannot find module" }, checkout(OFF));
    const response = await post("/api/setup/tracker/remove", {});
    expect(response.status).toBe(502);
    expect(JSON.parse(response.text)).toMatchObject({ error: "TrackerUnavailable" });
  });

  it("answers the remove only on POST", async () => {
    const { calls, send } = connector();
    const response = await send("GET", "/api/setup/tracker/remove");
    expect(response.status).toBe(405);
    expect(response.allow).toBe("POST");
    expect(calls).toEqual([]);
  });

  it("answers only POST", async () => {
    const { calls, send } = connector();
    const response = await send("GET", "/api/setup/tracker/test");
    expect(response.status).toBe(405);
    expect(response.allow).toBe("POST");
    expect(calls).toEqual([]);
  });
});
