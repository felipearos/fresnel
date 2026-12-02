// @vitest-environment node
/**
 * The Add connector modal's decisions (#160). `.tsx` has no tests, so the
 * search and Slot filter, the "N added" count, each card's action, the Sentry
 * form's checks and what follows a save or a disconnect are pinned here.
 */
import { describe, expect, it } from "vitest";

import type { ConnectorView, ConnectorsView, ProposeProjectResult, RosterPrView, RulesSaveResult } from "../contracts";
import { EMPTY_TRACKER } from "./onboarding-model";
import {
  ALL_SLOTS,
  CONFIG_CONNECTOR_IDS,
  dopplerDisconnectBody,
  trackerDisconnectBody,
  configNotice,
  dopplerConnectBody,
  dopplerDisconnectNotice,
  trackerConnectBody,
  trackerCredentialFree,
  trackerDisconnectNotice,
  chosen,
  configSettled,
  trackerSwitchHold,
  NOT_ADDABLE,
  ALREADY_CONFIGURED,
  EMPTY_SENTRY,
  addedCount,
  afterSave,
  appCards,
  cardAction,
  disconnectNotice,
  filterCards,
  sentinelConnectBody,
  sentryProblems,
  setupNotice,
  slotChips,
  heldByPendingPr,
  keptNotice,
  switchedOff,
  testNotice,
  tokenRequest,
} from "./add-connector-model";

const connector = (id: string, slot: string, fields: Partial<ConnectorView> = {}): ConnectorView => ({
  id,
  slot,
  name: id,
  builtin: false,
  state: "not-connected",
  as: null,
  detail: "",
  ...fields,
});

const VIEW: ConnectorsView = {
  project: "acme-app",
  problems: [],
  slots: [
    {
      id: "issue-tracker",
      title: "Issue tracker",
      connectors: [
        connector("github-issues", "issue-tracker", { name: "GitHub issues", builtin: true, state: "connected", as: "acme-bot" }),
        connector("linear", "issue-tracker", { name: "Linear", detail: "not chosen: the project tracks issues on github" }),
      ],
    },
    { id: "errors", title: "Error monitoring", connectors: [connector("sentry", "errors", { name: "Sentry" })] },
    { id: "deploys", title: "Deploys", connectors: [] },
    { id: "ci", title: "CI", connectors: [connector("buildkite", "ci", { name: "Buildkite", state: "connected", as: "acme" })] },
  ],
};

const PR: RosterPrView = { url: "https://github.com/example-org/acme-app/pull/7", branch: "ralph/sentinel-setup", state: "open" };

describe("app cards", () => {
  it("lists every Connector in the view's order with its Slot title", () => {
    const cards = appCards(VIEW);
    expect(cards.map((card) => card.id)).toEqual(["github-issues", "linear", "sentry", "buildkite"]);
    expect(cards.find((card) => card.id === "sentry")!.slotTitle).toBe("Error monitoring");
  });

  it("offers one chip per Slot with a Connector, after All", () => {
    expect(slotChips(VIEW).map((chip) => chip.id)).toEqual([ALL_SLOTS, "issue-tracker", "errors", "ci"]);
  });

  it("filters by name case-insensitively and by Slot, the two together", () => {
    const cards = appCards(VIEW);
    expect(filterCards(cards, "", ALL_SLOTS)).toHaveLength(4);
    expect(filterCards(cards, "  GIT ", ALL_SLOTS).map((card) => card.id)).toEqual(["github-issues"]);
    expect(filterCards(cards, "", "issue-tracker").map((card) => card.id)).toEqual(["github-issues", "linear"]);
    expect(filterCards(cards, "i", "issue-tracker").map((card) => card.id)).toEqual(["github-issues", "linear"]);
    expect(filterCards(cards, "lin", "errors")).toEqual([]);
    expect(filterCards(cards, "sen", "errors").map((card) => card.id)).toEqual(["sentry"]);
  });

  it("counts every connected Connector as added", () => {
    expect(addedCount(VIEW)).toBe(2);
    expect(addedCount({ ...VIEW, slots: [] })).toBe(0);
  });

  it("gives each card the action its state allows", () => {
    expect(cardAction({ id: "buildkite", builtin: false, state: "connected" })).toBe("added");
    expect(cardAction({ id: "github-issues", builtin: true, state: "connected" })).toBe("added");
    expect(cardAction({ id: "sentry", builtin: false, state: "not-connected" })).toBe("add");
    expect(cardAction({ id: "sentry", builtin: false, state: "unknown" })).toBe("add");
    expect(cardAction({ id: "local", builtin: true, state: "not-connected" })).toBe("builtin");
    expect(cardAction({ id: "buildkite", builtin: false, state: "not-connected" })).toBe("unavailable");
    for (const id of CONFIG_CONNECTOR_IDS) {
      expect(cardAction({ id, builtin: false, state: "not-connected" })).toBe("add");
      expect(cardAction({ id, builtin: false, state: "connected" })).toBe("added");
    }
  });

  it("offers Disconnect only on a connected storable Connector the sentinel reads", () => {
    const sentry = (fields: Partial<ConnectorView>) => ({ ...VIEW, slots: [{ id: "errors", title: "Error monitoring", connectors: [connector("sentry", "errors", fields)] }] });
    expect(appCards(sentry({ state: "connected", as: "me", via: "sentinel" }))[0]!.disconnectable).toBe(true);
    // The verifier's token alone: Disconnect would switch off a sentinel not using Sentry.
    expect(appCards(sentry({ state: "connected", as: "me", via: "verifier" }))[0]!.disconnectable).toBe(false);
    expect(appCards(sentry({ state: "connected", as: "me" }))[0]!.disconnectable).toBe(false);
    expect(appCards(VIEW).some((card) => card.disconnectable)).toBe(false);
  });
});

describe("the Sentry form", () => {
  const good = { token: "sntrys_abc", org: "acme", project: "web", loop: "senti" };

  it("asks for a token and the two slugs, the loop only when a PR may open", () => {
    expect(Object.keys(sentryProblems(EMPTY_SENTRY, { needsLoop: false })).sort()).toEqual(["org", "project", "token"]);
    expect(Object.keys(sentryProblems(EMPTY_SENTRY, { needsLoop: true })).sort()).toEqual(["loop", "org", "project", "token"]);
    expect(sentryProblems(good, { needsLoop: true })).toEqual({});
  });

  it("refuses a slug or a loop name of the wrong shape", () => {
    expect(sentryProblems({ ...good, org: "Acme" }, { needsLoop: false }).org).toBeDefined();
    expect(sentryProblems({ ...good, project: "my web" }, { needsLoop: false }).project).toBeDefined();
    expect(sentryProblems({ ...good, project: "web_app-2" }, { needsLoop: false }).project).toBeUndefined();
    expect(sentryProblems({ ...good, loop: "2senti" }, { needsLoop: true }).loop).toBeDefined();
    expect(sentryProblems({ ...good, loop: "Senti" }, { needsLoop: true }).loop).toBeDefined();
    expect(sentryProblems({ ...good, token: "   " }, { needsLoop: false }).token).toBeDefined();
  });

  it("builds the test and save body, trimmed, and none while a field is wrong", () => {
    expect(tokenRequest({ ...good, token: " sntrys_abc ", org: " acme " })).toEqual({ connector: "sentry", token: "sntrys_abc", org: "acme", project: "web" });
    expect(tokenRequest({ ...good, org: "" })).toBeNull();
    // The loop is not needed to test or store the token.
    expect(tokenRequest({ ...good, loop: "" })).not.toBeNull();
  });

  it("says who a tested token reads as, or the refusal", () => {
    expect(testNotice({ ok: true, as: "ana@example.com", message: "" }).text).toBe("Connected as ana@example.com");
    expect(testNotice({ ok: false, message: "Sentry refused the token" })).toEqual({ tone: "bad", text: "Sentry refused the token" });
  });
});

describe("after a save", () => {
  const form = { token: "t", org: "acme", project: "web", loop: " senti " };

  it("shows a refusal and opens nothing", () => {
    expect(afterSave({ ok: false, message: "bad token" })).toEqual({ kind: "refused", notice: { tone: "bad", text: "bad token" } });
  });

  it("opens no PR when the project already reads Sentry", () => {
    expect(afterSave({ saved: true, as: "me", configured: true, message: "" })).toEqual({ kind: "done", notice: { tone: "good", text: ALREADY_CONFIGURED } });
  });

  it("opens the setup PR from the form when the project does not read Sentry yet", () => {
    expect(afterSave({ saved: true, as: "me", configured: false, message: "" })).toEqual({ kind: "open-pr" });
    expect(sentinelConnectBody(form)).toEqual({ connect: { reporter: { kind: "sentry", org: "acme", project: "web" } }, loop: "senti" });
  });

  it("shows the setup PR's link, or its refusal", () => {
    expect(setupNotice({ outcome: "proposed", pr: PR }).url).toBe(PR.url);
    expect(setupNotice({ outcome: "refused", why: "no roster" })).toMatchObject({ tone: "bad" });
    expect(setupNotice({ outcome: "refused", why: "no roster" }).text).toContain("no roster");
  });
});

describe("a disconnect", () => {
  it("removes the token only once the sentinel's switch-off went through", () => {
    expect(switchedOff({ outcome: "proposed", pr: PR })).toBe(true);
    expect(switchedOff({ outcome: "committed" } as RulesSaveResult)).toBe(true);
    // Refused (a sentinel PR already open), unopened, or no answer: an
    // enabled sentinel keeps its token.
    expect(switchedOff({ outcome: "refused", why: "a sentinel PR is already open" })).toBe(false);
    expect(switchedOff({ outcome: "pr-failed", why: "push refused" })).toBe(false);
    expect(switchedOff(null)).toBe(false);
  });

  it("says the token is kept when the sentinel was not switched off", () => {
    const refused = keptNotice({ outcome: "refused", why: "a sentinel PR is already open" });
    expect(refused).toMatchObject({ tone: "bad" });
    expect(refused.text).toContain("a sentinel PR is already open");
    expect(refused.text).toContain("the stored token is kept");
    expect(keptNotice({ outcome: "pr-failed", why: "push refused" }).tone).toBe("warn");
    expect(keptNotice(null, "Network: down").text).toContain("Network: down");
  });

  it("links the switch-off PR, and says what became of the stored token", () => {
    const proposed = { outcome: "proposed", pr: PR } as const;
    expect(disconnectNotice(proposed, { removed: true })).toMatchObject({ tone: "warn", url: PR.url });
    expect(disconnectNotice(proposed, { removed: true }).text).toContain("Removed the stored token.");
    expect(disconnectNotice(proposed, { removed: false }).text).toContain("No stored token to remove.");
    const failed = disconnectNotice(proposed, { ok: false, message: "store unreadable" });
    expect(failed).toMatchObject({ tone: "bad", url: PR.url });
    expect(failed.text).toContain("The stored token was not removed: store unreadable");
    expect(disconnectNotice(proposed, null, "Network: down").text).toContain("Network: down");
  });
});

describe("a connect while a sentinel PR is open", () => {
  it("waits for an open sentinel PR, storing nothing", () => {
    expect(heldByPendingPr(PR)).toMatchObject({ tone: "bad", url: PR.url });
    expect(heldByPendingPr(PR)!.text).toContain("Nothing was stored");
  });

  it("goes ahead when none is open, or the read could not tell", () => {
    expect(heldByPendingPr(null)).toBeNull();
    expect(heldByPendingPr({ ...PR, state: "merged" })).toBeNull();
  });
});

describe("Linear, Jira and Doppler", () => {
  const card = (id: string, fields: Partial<ConnectorView>) =>
    appCards({ ...VIEW, slots: [{ id: "issue-tracker", title: "Issue tracker", connectors: [connector(id, "issue-tracker", fields)] }] })[0]!;
  const proposed: ProposeProjectResult = { outcome: "proposed", pr: PR, warnings: [] };
  const reused: ProposeProjectResult = { outcome: "reused", pr: PR, warnings: [] };
  const nothing: ProposeProjectResult = { outcome: "refused", why: "nothing to change: the config already says so" };
  const refused: ProposeProjectResult = { outcome: "refused", why: "a settings PR is already open" };
  const failed: ProposeProjectResult = { outcome: "pr-failed", why: "gh pr create failed" };

  it("offers Disconnect on a connected Linear, Jira or Doppler card, whoever reads it", () => {
    for (const id of CONFIG_CONNECTOR_IDS) {
      expect(card(id, { state: "connected", as: "me" }).disconnectable).toBe(true);
      expect(card(id, { state: "not-connected", detail: "not chosen: the project tracks issues on github" }).disconnectable).toBe(false);
    }
    expect(card("buildkite", { state: "connected", as: "me" }).disconnectable).toBe(false);
  });

  it("offers Disconnect and Add on a chosen card that is not connected", () => {
    for (const id of CONFIG_CONNECTOR_IDS) {
      const missing = card(id, { state: "not-connected", detail: "no credential stored on this host" });
      expect(missing).toMatchObject({ disconnectable: true, action: "add" });
    }
    // Doppler signed out, or a credential the tracker refused, is still chosen.
    expect(card("doppler", { state: "not-connected", detail: "doppler is not signed in" }).disconnectable).toBe(true);
    expect(card("linear", { state: "unknown", detail: "the key was refused" }).disconnectable).toBe(true);
    // Sentry is not a config Connector: never disconnectable unless connected.
    expect(card("sentry", { state: "not-connected", detail: "no token" }).disconnectable).toBe(false);
  });

  it("offers Disconnect on a not-chosen Linear or Jira whose credential is still stored", () => {
    const detail = "not chosen: the project's tracker is GitHub issues; a Linear token is stored on this host";
    expect(card("linear", { state: "not-connected", detail, stored: true }).disconnectable).toBe(true);
    expect(card("linear", { state: "not-connected", detail }).disconnectable).toBe(false);
  });

  it("calls a card chosen when connected or when its detail is not the not-chosen one", () => {
    expect(chosen({ state: "connected", detail: "not chosen: stored but unused" })).toBe(true);
    expect(chosen({ state: "not-connected", detail: "no credential stored" })).toBe(true);
    expect(chosen({ state: "not-connected", detail: "not chosen: the project tracks issues on github" })).toBe(false);
  });

  it("settles a connect on an opened, open or unneeded PR, never on a refusal or an unopened PR", () => {
    expect(configSettled(proposed)).toBe(true);
    expect(configSettled(reused)).toBe(true);
    expect(configSettled(nothing)).toBe(true);
    expect(configSettled(refused)).toBe(false);
    expect(configSettled(failed)).toBe(false);
  });

  it("builds the tracker block body from the draft", () => {
    const draft = { ...EMPTY_TRACKER, kind: "linear" as const, apiKey: "lin_secret", key: " ACME ", workspace: "acme", claimed: "s1", done: "s2" };
    const body = trackerConnectBody(draft);
    expect(body).toEqual({ tracker: { kind: "linear", team: "ACME", workspace: "acme", states: { claimed: "s1", done: "s2" } } });
    // The token goes only where TrackerConnect sends it, never into the config.
    expect(JSON.stringify(body)).not.toContain("lin_secret");
  });

  it("builds the Doppler body, trimmed, and none while a field is blank", () => {
    expect(dopplerConnectBody({ project: " acme ", config: "prd" })).toEqual({ secrets: { runner: "doppler", project: "acme", config: "prd" } });
    expect(dopplerConnectBody({ project: "acme", config: " " })).toBeNull();
    expect(dopplerConnectBody({ project: "", config: "prd" })).toBeNull();
  });

  it("takes the tracker or the secrets runner out with the disconnect bodies", () => {
    expect(trackerDisconnectBody("linear")).toEqual({ tracker: null, from: "linear" });
    expect(trackerDisconnectBody("jira")).toEqual({ tracker: null, from: "jira" });
    expect(dopplerDisconnectBody()).toEqual({ secrets: { runner: "none" }, from: "doppler" });
  });

  it("says what the setup PR came to, with the stored token when there was one", () => {
    expect(configNotice("Linear", proposed, { stored: true })).toEqual({
      tone: "warn",
      text: "Token stored on this host. Opened the setup PR: Linear is read once it merges and the loops restart.",
      url: PR.url,
    });
    expect(configNotice("Doppler", proposed, { stored: false }).text).toBe("Opened the setup PR: Doppler is read once it merges and the loops restart.");
    expect(configNotice("Jira", reused, { stored: false })).toEqual({
      tone: "warn",
      text: "The setup PR is already open: Jira is read once it merges and the loops restart.",
      url: PR.url,
    });
    expect(configNotice("Jira", nothing, { stored: true })).toEqual({ tone: "good", text: "Token stored on this host. Jira is already set up in the project config." });
    expect(configNotice("Doppler", nothing, { stored: false })).toEqual({ tone: "good", text: "Doppler is already set up in the project config." });
    expect(configNotice("Linear", refused, { stored: false })).toMatchObject({ tone: "bad", text: expect.stringContaining(refused.why) });
    expect(configNotice("Linear", failed, { stored: true })).toMatchObject({ tone: "warn", text: expect.stringContaining(failed.why) });
  });

  it("frees a tracker credential only once the base branch reads no Linear or Jira tracker", () => {
    expect(trackerCredentialFree(nothing)).toBe(true);
    // An open PR means a running loop still reads the tracker: the credential stays.
    expect(trackerCredentialFree(proposed)).toBe(false);
    expect(trackerCredentialFree(reused)).toBe(false);
    expect(trackerCredentialFree(refused)).toBe(false);
    expect(trackerCredentialFree(failed)).toBe(false);
    expect(trackerCredentialFree(null)).toBe(false);
  });

  it("says the credential is kept when the PR did not open", () => {
    expect(trackerDisconnectNotice("Linear", refused, null)).toMatchObject({ tone: "bad", text: expect.stringContaining("credential is kept") });
    expect(trackerDisconnectNotice("Linear", failed, null)).toMatchObject({ tone: "warn", text: expect.stringContaining(failed.why) });
    expect(trackerDisconnectNotice("Jira", null, null, "Network down").text).toContain("Network down");
  });

  it("links the PR and keeps the credential until it merges and the loops restart", () => {
    expect(trackerDisconnectNotice("Linear", proposed, null)).toEqual({
      tone: "warn",
      text: "Opened the PR taking Linear out. The stored credential stays until it merges: then restart the loops and Disconnect again to remove it.",
      url: PR.url,
    });
    expect(trackerDisconnectNotice("Jira", reused, null)).toEqual({
      tone: "warn",
      text: "The PR taking Jira out is already open. The stored credential stays until it merges: then restart the loops and Disconnect again to remove it.",
      url: PR.url,
    });
  });

  it("says what became of the credential once the base branch is already off the tracker", () => {
    expect(trackerDisconnectNotice("Linear", nothing, { removed: true })).toEqual({ tone: "good", text: "Linear is already out of the project config. Removed the stored credential." });
    expect(trackerDisconnectNotice("Jira", nothing, { removed: false })).toEqual({ tone: "good", text: "Jira is already out of the project config. No stored credential to remove." });
    expect(trackerDisconnectNotice("Jira", nothing, null, "timed out")).toMatchObject({ tone: "bad", text: expect.stringContaining("timed out") });
  });

  it("says what a Doppler disconnect's PR came to", () => {
    expect(dopplerDisconnectNotice(proposed)).toMatchObject({ tone: "warn", url: PR.url });
    expect(dopplerDisconnectNotice(reused)).toMatchObject({ tone: "warn", url: PR.url });
    expect(dopplerDisconnectNotice(nothing).tone).toBe("good");
    expect(dopplerDisconnectNotice(refused)).toMatchObject({ tone: "bad", text: expect.stringContaining(refused.why) });
    expect(dopplerDisconnectNotice(failed).tone).toBe("warn");
    expect(dopplerDisconnectNotice(null, "Network down").text).toContain("Network down");
  });
});

describe("switching between Linear and Jira", () => {
  // One tracker credential per project on the host: adding the other would overwrite the live one.
  const view = (linear: ConnectorView["state"], jira: ConnectorView["state"]): ConnectorsView => ({
    project: "acme",
    problems: [],
    slots: [
      {
        id: "issue-tracker",
        title: "Issue tracker",
        connectors: [connector("linear", "issue-tracker", { name: "Linear", state: linear }), connector("jira", "issue-tracker", { name: "Jira", state: jira })],
      },
    ],
  });

  it("holds the other tracker's Add while one is connected, and says why", () => {
    const cards = appCards(view("connected", "not-connected"));
    const jira = cards.find((card) => card.id === "jira")!;
    expect(jira.action).toBe("unavailable");
    expect(jira.reason).toMatch(/^Disconnect Linear first/);
    expect(cards.find((card) => card.id === "linear")!.action).toBe("added");
    expect(trackerSwitchHold("sentry", view("connected", "not-connected"))).toBeNull();
  });

  it("holds the other tracker's Add while one's credential is stored though not chosen", () => {
    const stored = view("not-connected", "not-connected");
    stored.slots[0]!.connectors[1]!.stored = true;
    const cards = appCards(stored);
    const linear = cards.find((card) => card.id === "linear")!;
    expect(linear.action).toBe("unavailable");
    expect(linear.reason).toBe("Remove the stored Jira credential first: this project keeps one tracker credential on this host");
    expect(cards.find((card) => card.id === "jira")!.action).toBe("add");
  });

  it("offers both while neither is connected", () => {
    const cards = appCards(view("not-connected", "not-connected"));
    expect(cards.map((card) => [card.action, card.reason])).toEqual([
      ["add", NOT_ADDABLE],
      ["add", NOT_ADDABLE],
    ]);
  });
});
