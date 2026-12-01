// @vitest-environment node
import { describe, expect, it } from "vitest";

import { EMPTY_CONNECT, connectChanged, connectionFromForm, connectProblems } from "./connect-model";

const filled = { ...EMPTY_CONNECT, productionUrl: "https://app.example.com", sentryOrg: "acme", sentryProject: "web" };

describe("connectProblems", () => {
  it("asks a verifier for its production, deploy source and Sentry, in plain words", () => {
    expect(Object.keys(connectProblems(EMPTY_CONNECT, "verifier")).sort()).toEqual(["productionUrl", "sentryOrg", "sentryProject"]);
    expect(connectProblems({ ...filled, productionUrl: "https://u:p@app.example.com" }, "verifier").productionUrl).toContain("full address");
    expect(connectProblems({ ...filled, deploySource: "vercel" }, "verifier")).toEqual({ vercelProject: "Enter the Vercel project id or name." });
    expect(connectProblems({ ...filled, sentryOrg: "Acme" }, "verifier")).toEqual({ sentryOrg: "Use the Sentry slug: lowercase letters, digits, - or _." });
  });

  it("asks a sentinel only for Sentry", () => {
    expect(connectProblems({ ...EMPTY_CONNECT, sentryOrg: "acme", sentryProject: "web" }, "sentinel")).toEqual({});
  });
});

describe("connectionFromForm", () => {
  it("builds the block's connection keys and nothing else", () => {
    expect(connectionFromForm(filled, "verifier")).toEqual({
      productionUrl: "https://app.example.com",
      deploy: { source: "github-deployments" },
      sentry: { org: "acme", project: "web" },
    });
    expect(connectionFromForm({ ...filled, deploySource: "vercel", vercelProject: " prj " }, "verifier")).toMatchObject({ deploy: { source: "vercel", project: "prj" } });
    expect(connectionFromForm(filled, "sentinel")).toEqual({ reporter: { kind: "sentry", org: "acme", project: "web" } });
    expect(connectionFromForm(EMPTY_CONNECT, "verifier")).toBeNull();
  });
});

describe("connectChanged", () => {
  it("counts the fields a close would drop", () => {
    expect(connectChanged(EMPTY_CONNECT)).toBe(0);
    expect(connectChanged(filled)).toBe(3);
    expect(connectChanged({ ...EMPTY_CONNECT, deploySource: "vercel" })).toBe(1);
  });
});
