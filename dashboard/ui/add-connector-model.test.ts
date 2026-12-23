// @vitest-environment node
/**
 * The Add connector modal's decisions (#160). `.tsx` has no tests, so the
 * search and Slot filter, the "N added" count, each card's action, the Sentry
 * and PostHog forms' checks and what follows a save or a disconnect are pinned here.
 */
import { describe, expect, it } from "vitest";

import { NO_VERIFIER, type ConnectorView, type ConnectorsView, type ProposeProjectResult, type RosterPrView, type RulesSaveResult } from "../contracts";
import { CONNECTOR_SLOTS } from "../chat-connector-seed";
import { EMPTY_ANSWER, noticeText } from "./command-model";
import { EMPTY_TRACKER } from "./onboarding-model";
import {
  ALL_SLOTS,
  CREATE_APP_BAD,
  CREATE_APP_EMPTY,
  CREATE_SLOT_MISSING,
  CREATE_SLOTS,
  createAgentDraft,
  CONFIG_CONNECTOR_IDS,
  dopplerDisconnectBody,
  trackerDisconnectBody,
  configNotice,
  dopplerConnectBody,
  dopplerDisconnectNotice,
  onePasswordConnectBody,
  onePasswordDisconnectBody,
  onePasswordDisconnectNotice,
  trackerConnectBody,
  trackerCredentialFree,
  trackerDisconnectNotice,
  chosen,
  configSettled,
  trackerSwitchHold,
  NOT_ADDABLE,
  addHold,
  afterTokenSave,
  buildkiteRequest,
  disconnectable,
  switchesSentinelOff,
  GITHUB_ACTIONS_DISCONNECT_NOTICE,
  GITHUB_ACTIONS_NO_WORKFLOW,
  SLACK_OFF_BODY,
  SLACK_ON_BODY,
  discordProblems,
  discordRequest,
  DISCORD_OFF_BODY,
  DISCORD_ON_BODY,
  EMPTY_DISCORD,
  slotHold,
  slackProblems,
  slackRequest,
  TOKEN_NOT_STORED,
  TOKEN_REMOVED,
  tokenProblems,
  tokenRemoveNotice,
  VERCEL_NOT_CHOSEN,
  BUILDKITE_NOT_CHOSEN,
  vercelRequest,
  EMPTY_NETLIFY,
  NETLIFY_NEEDS_VERIFIER,
  netlifyProblems,
  netlifyRequest,
  netlifySetupBody,
  alreadyConfigured,
  EMPTY_POSTHOG,
  EMPTY_SENTRY,
  postHogConnectBody,
  postHogProblems,
  postHogTokenRequest,
  addedCount,
  afterSave,
  appCards,
  cardAction,
  disconnectNotice,
  filterCards,
  sentinelConnectBody,
  sentryProblems,
  setupNotice,
  setupNotOpened,
  slotChips,
  heldByPendingPr,
  chatDisconnectNotice,
  chatSettingsFree,
  keptNotice,
  removalAnswer,
  trackerRemovalAnswer,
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
      several: false,
      connectors: [
        connector("github-issues", "issue-tracker", { name: "GitHub issues", builtin: true, state: "connected", as: "acme-bot" }),
        connector("linear", "issue-tracker", { name: "Linear", detail: "not chosen: the project tracks issues on github" }),
      ],
    },
    { id: "errors", title: "Error monitoring", several: false, connectors: [connector("sentry", "errors", { name: "Sentry" })] },
    { id: "deploys", title: "Deploys", several: false, connectors: [] },
    { id: "ci", title: "CI", several: false, connectors: [connector("buildkite", "ci", { name: "Buildkite", state: "connected", as: "acme" })] },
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
    expect(cardAction({ id: "buildkite", builtin: false, state: "not-connected" })).toBe("add");
    expect(cardAction({ id: "pagerduty", builtin: false, state: "not-connected" })).toBe("unavailable");
    for (const id of CONFIG_CONNECTOR_IDS) {
      expect(cardAction({ id, builtin: false, state: "not-connected" })).toBe("add");
      expect(cardAction({ id, builtin: false, state: "connected" })).toBe("added");
    }
  });

  it("offers Disconnect only on a connected storable Connector the sentinel reads", () => {
    const sentry = (fields: Partial<ConnectorView>) => ({ ...VIEW, slots: [{ id: "errors", title: "Error monitoring", several: false, connectors: [connector("sentry", "errors", fields)] }] });
    expect(appCards(sentry({ state: "connected", as: "me", via: "sentinel" }))[0]!.disconnectable).toBe(true);
    // The verifier's token alone: Disconnect would switch off a sentinel not using Sentry.
    expect(appCards(sentry({ state: "connected", as: "me", via: "verifier" }))[0]!.disconnectable).toBe(false);
    expect(appCards(sentry({ state: "connected", as: "me" }))[0]!.disconnectable).toBe(false);
    // Buildkite, connected, is the one card in VIEW that may go.
    expect(appCards(VIEW).filter((card) => card.disconnectable).map((card) => card.id)).toEqual(["buildkite"]);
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

describe("the PostHog form (#163)", () => {
  const good = { token: "phx_abc", project: "4242", host: "", loop: "senti" };

  it("asks for a key and a project id, the loop only when a PR may open; the host is optional", () => {
    expect(Object.keys(postHogProblems(EMPTY_POSTHOG, { needsLoop: false })).sort()).toEqual(["project", "token"]);
    expect(Object.keys(postHogProblems(EMPTY_POSTHOG, { needsLoop: true })).sort()).toEqual(["loop", "project", "token"]);
    expect(postHogProblems(good, { needsLoop: true })).toEqual({});
    expect(postHogProblems(EMPTY_POSTHOG, { needsLoop: false }).token).toBe("Paste a PostHog personal API key.");
  });

  it("refuses a project id that is not digits, and a host with a path or another scheme", () => {
    expect(postHogProblems({ ...good, project: "acme" }, { needsLoop: false }).project).toBe("Use the PostHog project id: digits only.");
    expect(postHogProblems({ ...good, project: "42a" }, { needsLoop: false }).project).toBeDefined();
    expect(postHogProblems({ ...good, host: "https://eu.posthog.com" }, { needsLoop: false })).toEqual({});
    expect(postHogProblems({ ...good, host: "https://posthog.example.org:8000" }, { needsLoop: false })).toEqual({});
    expect(postHogProblems({ ...good, host: "https://eu.posthog.com/project/4242" }, { needsLoop: false }).host).toBeDefined();
    expect(postHogProblems({ ...good, host: "ftp://eu.posthog.com" }, { needsLoop: false }).host).toBeDefined();
    expect(postHogProblems({ ...good, host: "eu.posthog.com" }, { needsLoop: false }).host).toBeDefined();
    expect(postHogProblems({ ...good, loop: "Senti" }, { needsLoop: true }).loop).toBeDefined();
  });

  it("builds the test and save body, trimmed, the host only when filled, and none while a field is wrong", () => {
    expect(postHogTokenRequest({ ...good, token: " phx_abc ", project: " 4242 " })).toEqual({ connector: "posthog", token: "phx_abc", project: "4242" });
    expect(postHogTokenRequest({ ...good, host: " https://eu.posthog.com " })).toEqual({ connector: "posthog", token: "phx_abc", project: "4242", host: "https://eu.posthog.com" });
    expect(postHogTokenRequest({ ...good, project: "" })).toBeNull();
    expect(postHogTokenRequest({ ...good, loop: "" })).not.toBeNull();
  });

  it("opens the setup PR reading the PostHog project, the host only when filled", () => {
    expect(postHogConnectBody({ ...good, loop: " senti " })).toEqual({ connect: { reporter: { kind: "posthog", project: "4242" } }, loop: "senti" });
    expect(postHogConnectBody({ ...good, host: "https://eu.posthog.com" })).toEqual({
      connect: { reporter: { kind: "posthog", project: "4242", host: "https://eu.posthog.com" } },
      loop: "senti",
    });
  });

  it("names PostHog in what follows a save, a setup PR and a held connect", () => {
    expect(afterSave({ saved: true, as: "project 4242", configured: true, message: "" }, "PostHog")).toEqual({
      kind: "done",
      notice: { tone: "good", text: alreadyConfigured("PostHog") },
    });
    expect(alreadyConfigured("PostHog")).toContain("PostHog is already set up");
    expect(setupNotice({ outcome: "proposed", pr: PR }, "PostHog").text).toContain("PostHog is read once it merges");
    expect(heldByPendingPr(PR, "PostHog")!.text).toContain("then connect PostHog");
    // Sentry's words stay as they were.
    expect(setupNotice({ outcome: "proposed", pr: PR }).text).toContain("Sentry is read once it merges");
  });

  it("disconnects a PostHog the sentinel reads, as Sentry", () => {
    const view = (fields: Partial<ConnectorView>): ConnectorsView => ({
      ...VIEW,
      slots: [{ id: "error-monitoring", title: "Error monitoring", several: false, connectors: [connector("posthog", "error-monitoring", fields)] }],
    });
    expect(appCards(view({ state: "connected", as: "project 4242", via: "sentinel" }))[0]!).toMatchObject({ action: "added", disconnectable: true });
    expect(appCards(view({ state: "not-connected", detail: "PostHog is configured but no token is stored" }))[0]!).toMatchObject({ action: "add", disconnectable: false });
  });

  it("keeps the Disconnect of a PostHog key stored after the sentinel stopped reading it", () => {
    const orphan = { id: "posthog", builtin: false, state: "not-connected" as const, detail: "not chosen: the sentinel does not read PostHog" };
    expect(disconnectable({ ...orphan, stored: true })).toBe(true);
    expect(disconnectable(orphan)).toBe(false);
    // Its Disconnect removes the key alone: switching the sentinel off would hit the reporter it reads now.
    expect(switchesSentinelOff(orphan)).toBe(false);
    expect(switchesSentinelOff({ state: "connected", detail: "the sentinel reads PostHog and its token is stored" })).toBe(true);
    expect(switchesSentinelOff({ state: "unknown", detail: "the key was refused" })).toBe(true);
  });
});

describe("after a save", () => {
  const form = { token: "t", org: "acme", project: "web", loop: " senti " };

  it("shows a refusal and opens nothing", () => {
    expect(afterSave({ ok: false, message: "bad token" })).toEqual({ kind: "refused", notice: { tone: "bad", text: "bad token" } });
  });

  it("opens no PR when the project already reads Sentry", () => {
    expect(afterSave({ saved: true, as: "me", configured: true, message: "" })).toEqual({
      kind: "done",
      notice: { tone: "good", text: "Token stored on this host; Sentry is already set up in the project config." },
    });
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
    appCards({ ...VIEW, slots: [{ id: "issue-tracker", title: "Issue tracker", several: false, connectors: [connector(id, "issue-tracker", fields)] }] })[0]!;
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

  it("builds the 1Password body, trimmed, and none while a field is blank", () => {
    expect(onePasswordConnectBody(" Ops ", " acme env ")).toEqual({ secrets: { runner: "1password", vault: "Ops", item: "acme env" } });
    expect(onePasswordConnectBody("Ops", " ")).toBeNull();
    expect(onePasswordConnectBody("", "acme env")).toBeNull();
  });

  it("takes the tracker or the secrets runner out with the disconnect bodies", () => {
    expect(trackerDisconnectBody("linear")).toEqual({ tracker: null, from: "linear" });
    expect(trackerDisconnectBody("jira")).toEqual({ tracker: null, from: "jira" });
    expect(dopplerDisconnectBody()).toEqual({ secrets: { runner: "none" }, from: "doppler" });
    expect(onePasswordDisconnectBody()).toEqual({ secrets: { runner: "none" }, from: "1password" });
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

  it("says a project's own tracker is saved, with nothing to merge and what the change leaves behind (#928)", () => {
    const saved: ProposeProjectResult = { outcome: "saved", notes: ["the tickets in Linear team ACM are not moved"] };
    const notice = configNotice("Jira", saved, { stored: true });
    expect(notice.text).toMatch(/^Token stored on this host\. Jira is the project's tracker now, in every one of its repositories\./);
    expect(notice.text).toContain("Linear team ACM are not moved");
    expect(notice).not.toHaveProperty("url");
    expect(configSettled(saved)).toBe(true);
    expect(trackerCredentialFree(saved)).toBe(true);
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

  it("says what a 1Password disconnect's PR came to", () => {
    expect(onePasswordDisconnectNotice(proposed)).toEqual({
      tone: "warn",
      text: "Opened the PR taking 1Password out: the loops stop running under it once it merges and they restart.",
      url: PR.url,
    });
    expect(onePasswordDisconnectNotice(reused)).toMatchObject({ tone: "warn", url: PR.url });
    expect(onePasswordDisconnectNotice(nothing)).toEqual({ tone: "good", text: "1Password is already out of the project config." });
    expect(onePasswordDisconnectNotice(refused)).toMatchObject({ tone: "bad", text: expect.stringContaining(refused.why) });
    expect(onePasswordDisconnectNotice(failed).tone).toBe("warn");
    expect(onePasswordDisconnectNotice(null, "Network down").text).toContain("Network down");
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
        several: false,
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

describe("Vercel, Buildkite, Slack and GitHub Actions (#162)", () => {
  const card = (id: string, fields: Partial<ConnectorView>) => appCards({ ...VIEW, slots: [{ id: "x", title: "X", several: false, connectors: [connector(id, "x", fields)] }] })[0]!;
  const notChosen = (why: string) => ({ state: "not-connected" as const, detail: `not chosen: ${why}` });
  const proposed: ProposeProjectResult = { outcome: "proposed", pr: PR, warnings: [] };
  const reused: ProposeProjectResult = { outcome: "reused", pr: PR, warnings: [] };
  const nothing: ProposeProjectResult = { outcome: "refused", why: "nothing to change: the config already says so" };
  const refused: ProposeProjectResult = { outcome: "refused", why: "a settings PR is already open" };
  const failed: ProposeProjectResult = { outcome: "pr-failed", why: "gh pr create failed" };

  it("Netlify: Add while a verifier reads another source, unavailable with no verifier, Disconnect once connected or stored (#164)", () => {
    expect(card("netlify", notChosen("the verifier does not read Netlify deploys"))).toMatchObject({ action: "add", disconnectable: false });
    expect(card("netlify", notChosen(NO_VERIFIER))).toMatchObject({ action: "unavailable", reason: NETLIFY_NEEDS_VERIFIER, disconnectable: false });
    expect(card("netlify", { ...notChosen(NO_VERIFIER), stored: true })).toMatchObject({ action: "unavailable", disconnectable: true });
    expect(card("netlify", { detail: "the verifier reads Netlify deploys but its token is missing" })).toMatchObject({ action: "add", disconnectable: false });
    expect(card("netlify", { state: "connected", as: "acme-web" })).toMatchObject({ action: "added", disconnectable: true });
    expect(addHold({ id: "netlify", state: "connected", detail: `not chosen: ${NO_VERIFIER}` })).toBeNull();
  });

  it("builds Netlify's body from the token and the site, and its setup PR body (#164)", () => {
    expect(netlifyProblems(EMPTY_NETLIFY)).toEqual({ token: "Paste a Netlify token.", site: "Name the Netlify site: its id, or its name as in example.netlify.app." });
    expect(netlifyProblems({ token: "ntok", site: "acme-web" })).toEqual({});
    expect(netlifyRequest({ token: " ntok ", site: " acme-web " })).toEqual({ connector: "netlify", token: "ntok", site: "acme-web" });
    expect(netlifyRequest({ token: " ", site: "acme-web" })).toBeNull();
    expect(netlifyRequest({ token: "ntok", site: "  " })).toBeNull();
    expect(netlifySetupBody(" acme-web ")).toEqual({ verifierDeploy: { source: "netlify", site: "acme-web" } });
    // A save that says the verifier does not read the site yet opens that PR.
    expect(afterTokenSave("Netlify", { saved: true, as: "acme-web", configured: false, message: "" })).toEqual({ kind: "open-pr" });
  });

  it("Vercel: Add with a verifier reading it, unavailable without one, Disconnect once connected or stored", () => {
    expect(card("vercel", { detail: "the verifier reads Vercel deploys but its token is missing" })).toMatchObject({ action: "add", disconnectable: false });
    expect(card("vercel", notChosen("the verifier does not read Vercel deploys"))).toMatchObject({ action: "unavailable", reason: VERCEL_NOT_CHOSEN, disconnectable: false });
    expect(card("vercel", { state: "connected", as: "acme-team" })).toMatchObject({ action: "added", disconnectable: true });
    // A token stored but read by nothing can still be removed.
    expect(card("vercel", { ...notChosen("the verifier does not read Vercel deploys"), stored: true })).toMatchObject({ action: "unavailable", disconnectable: true });
    expect(card("vercel", { state: "unknown", detail: "the token was refused", stored: true })).toMatchObject({ action: "add", disconnectable: true });
  });

  it("Buildkite: Add with a required check on a Buildkite pipeline, unavailable without one, Disconnect once connected or stored", () => {
    expect(card("buildkite", { detail: "the read token is missing" })).toMatchObject({ action: "add", disconnectable: false });
    expect(card("buildkite", notChosen("no required check is a Buildkite pipeline"))).toMatchObject({ action: "unavailable", reason: BUILDKITE_NOT_CHOSEN, disconnectable: false });
    expect(BUILDKITE_NOT_CHOSEN).toBe("No required check runs on Buildkite: add the buildkite/<pipeline> check to the project's requiredChecks first");
    expect(card("buildkite", { state: "connected", as: "acme" })).toMatchObject({ action: "added", disconnectable: true });
    expect(card("buildkite", { ...notChosen("no required check is a Buildkite pipeline"), stored: true })).toMatchObject({ action: "unavailable", disconnectable: true });
  });

  it("Slack: Add until connected, Disconnect when connected, chosen or stored", () => {
    expect(card("slack", notChosen("the project's config does not list slack under plugins"))).toMatchObject({ action: "add", disconnectable: false });
    expect(card("slack", { detail: "no Slack settings are stored on this host" })).toMatchObject({ action: "add", disconnectable: true });
    expect(card("slack", { state: "connected", as: "#ops" })).toMatchObject({ action: "added", disconnectable: true });
    // Not chosen but stored: its {slack:false} is refused as nothing to change, so Disconnect removes the settings.
    expect(card("slack", { ...notChosen("the project's config does not list slack under plugins"), stored: true })).toMatchObject({ action: "add", disconnectable: true });
  });

  it("GitHub Actions: unavailable with no workflow, a panel while gh is signed out, Disconnect once connected", () => {
    expect(card("github-actions", notChosen("the project has no workflow file under .github/workflows"))).toMatchObject({
      action: "unavailable",
      reason: GITHUB_ACTIONS_NO_WORKFLOW,
      disconnectable: false,
    });
    expect(card("github-actions", { state: "unknown", detail: "the gh login could not be read (not logged in)" })).toMatchObject({
      action: "add",
      disconnectable: false,
      detail: "the gh login could not be read (not logged in)",
    });
    expect(card("github-actions", { state: "connected", as: "acme-bot" })).toMatchObject({ action: "added", disconnectable: true });
    expect(GITHUB_ACTIONS_DISCONNECT_NOTICE.text).toBe("GitHub Actions stores nothing here: disconnect it with gh auth logout on this host");
  });

  it("decides the hold and Disconnect from the card alone", () => {
    expect(addHold({ id: "vercel", state: "connected", detail: "not chosen: stale" })).toBeNull();
    expect(addHold({ id: "sentry", state: "not-connected", detail: "not chosen: x" })).toBeNull();
    // A Connector this modal has no form for cannot be added here.
    expect(cardAction({ id: "acme-review", builtin: false, state: "not-connected", detail: "x" })).toBe("unavailable");
    expect(disconnectable({ id: "vercel", builtin: false, state: "unknown", detail: "refused" })).toBe(false);
  });

  it("builds the Vercel and Buildkite bodies, the retry token dropped when blank", () => {
    expect(tokenProblems({ token: " " }, "Vercel")).toEqual({ token: "Paste a Vercel token." });
    expect(tokenProblems({ token: "vtok" }, "Vercel")).toEqual({});
    expect(vercelRequest(" vtok ")).toEqual({ connector: "vercel", token: "vtok" });
    expect(vercelRequest("  ")).toBeNull();
    expect(buildkiteRequest({ token: " bk ", retryToken: "  " })).toEqual({ connector: "buildkite", token: "bk" });
    expect(buildkiteRequest({ token: "bk", retryToken: " retry " })).toEqual({ connector: "buildkite", token: "bk", retryToken: "retry" });
    expect(buildkiteRequest({ token: "", retryToken: "retry" })).toBeNull();
  });

  it("checks the Slack channel id and builds its body", () => {
    expect(slackProblems({ token: "", channel: "" })).toEqual({ token: expect.any(String), channel: "Use the channel id (C…), not its name." });
    expect(slackProblems({ token: "xoxb-1", channel: "#ops" }).channel).toBeDefined();
    expect(slackProblems({ token: "xoxb-1", channel: "c0123abcd" }).channel).toBeDefined();
    expect(slackProblems({ token: "xoxb-1", channel: "C012" }).channel).toBeDefined();
    for (const channel of ["C0123ABCD", "G0123ABC", "D0123ABC"]) expect(slackProblems({ token: "xoxb-1", channel })).toEqual({});
    expect(slackRequest({ token: " xoxb-1 ", channel: " C0123ABCD " })).toEqual({ connector: "slack", token: "xoxb-1", channel: "C0123ABCD" });
    expect(slackRequest({ token: "xoxb-1", channel: "ops" })).toBeNull();
  });

  it("says what a save came to, and when Slack's config PR is still to open", () => {
    expect(afterTokenSave("Vercel", { ok: false, message: "bad token" })).toEqual({ kind: "refused", notice: { tone: "bad", text: "bad token" } });
    expect(afterTokenSave("Vercel", { saved: true, as: "acme-team", configured: true, message: "" })).toEqual({
      kind: "done",
      notice: { tone: "good", text: "Token stored on this host: Vercel reads as acme-team." },
    });
    expect(afterTokenSave("Slack", { saved: true, as: "bot", configured: false, message: "" })).toEqual({ kind: "open-pr" });
    expect(configNotice("Slack", proposed, { stored: true }).text).toBe("Token stored on this host. Opened the setup PR: Slack is read once it merges and the loops restart.");
  });

  it("switches Slack with the connector route's bodies", () => {
    expect(SLACK_ON_BODY).toEqual({ slack: true });
    expect(SLACK_OFF_BODY).toEqual({ slack: false });
  });

  it("says what became of a Vercel or Buildkite token", () => {
    expect(tokenRemoveNotice({ removed: true })).toEqual({ tone: "good", text: TOKEN_REMOVED });
    expect(tokenRemoveNotice({ removed: false })).toEqual({ tone: "warn", text: TOKEN_NOT_STORED });
    expect(TOKEN_NOT_STORED).toBe("No token is stored on this host: it comes from the secrets manager; remove it there.");
    expect(tokenRemoveNotice({ ok: false, message: "store unreadable" })).toEqual({ tone: "bad", text: "The stored token was not removed: store unreadable" });
    expect(tokenRemoveNotice(null, "Network down").text).toContain("Network down");
  });

  it("frees a chat plugin's settings only when the base branch already has it off", () => {
    expect(chatSettingsFree(nothing)).toBe(true);
    for (const result of [proposed, reused, refused, failed, null]) expect(chatSettingsFree(result)).toBe(false);
  });

  it("keeps Slack's settings when the PR switching it off was not opened or refused", () => {
    expect(chatDisconnectNotice("Slack", null, null, "Network down")).toMatchObject({ tone: "bad", text: expect.stringContaining("Network down") });
    expect(chatDisconnectNotice("Slack", null, null, "Network down").text).toContain("stored settings are kept");
    expect(chatDisconnectNotice("Slack", refused, null)).toMatchObject({ tone: "bad", text: expect.stringContaining(refused.why) });
    expect(chatDisconnectNotice("Slack", refused, null).text).toContain("stored settings are kept");
    expect(chatDisconnectNotice("Slack", failed, null)).toMatchObject({ tone: "warn", text: expect.stringContaining("stored settings are kept") });
  });

  it("keeps Slack's settings while the PR switching it off is open, linking it", () => {
    expect(chatDisconnectNotice("Slack", proposed, null)).toEqual({
      tone: "warn",
      text: "Opened the PR switching Slack off. The stored settings stay until it merges: then restart the loops and Disconnect again to remove them.",
      url: PR.url,
    });
    expect(chatDisconnectNotice("Slack", reused, null)).toEqual({
      tone: "warn",
      text: "The PR switching Slack off is already open. The stored settings stay until it merges: then restart the loops and Disconnect again to remove them.",
      url: PR.url,
    });
  });

  it("shows the store's refusal to remove Slack while the checkout still lists it as a bad notice", () => {
    const message = "the project's checkout still lists slack in plugins: pull its base branch and restart the loops, then Disconnect again";
    expect(chatDisconnectNotice("Slack", nothing, { ok: false, message })).toEqual({
      tone: "bad",
      text: `Slack is already off in the project config. The stored settings were not removed: ${message}`,
    });
  });

  it("says what became of Slack's settings once the base branch has it off", () => {
    expect(chatDisconnectNotice("Slack", nothing, { removed: true })).toEqual({ tone: "good", text: "Slack is already off in the project config. Removed the stored settings." });
    expect(chatDisconnectNotice("Slack", nothing, { removed: false })).toEqual({ tone: "good", text: "Slack is already off in the project config. No settings were stored on this host." });
    expect(chatDisconnectNotice("Slack", nothing, { ok: false, message: "store unreadable" })).toEqual({
      tone: "bad",
      text: "Slack is already off in the project config. The stored settings were not removed: store unreadable",
    });
    expect(chatDisconnectNotice("Slack", nothing, null, "timed out")).toMatchObject({ tone: "bad", text: expect.stringContaining("timed out") });
  });

  it("says what a Discord disconnect came to in its own name, as Slack's does", () => {
    expect(chatDisconnectNotice("Discord", proposed, null)).toEqual({
      tone: "warn",
      text: "Opened the PR switching Discord off. The stored settings stay until it merges: then restart the loops and Disconnect again to remove them.",
      url: PR.url,
    });
    expect(chatDisconnectNotice("Discord", refused, null)).toMatchObject({ tone: "bad", text: expect.stringContaining("The PR switching Discord off was refused") });
    expect(chatDisconnectNotice("Discord", null, null, "Network down")).toMatchObject({ tone: "bad", text: expect.stringContaining("Network down") });
    expect(chatDisconnectNotice("Discord", nothing, { removed: true })).toEqual({ tone: "good", text: "Discord is already off in the project config. Removed the stored settings." });
    expect(chatDisconnectNotice("Discord", nothing, { removed: false })).toEqual({ tone: "good", text: "Discord is already off in the project config. No settings were stored on this host." });
  });
});

describe("Discord (#165)", () => {
  const card = (id: string, fields: Partial<ConnectorView>) => appCards({ ...VIEW, slots: [{ id: "chat", title: "Chat", several: true, connectors: [connector(id, "chat", fields)] }] })[0]!;

  it("asks for a Discord channel webhook URL", () => {
    expect(EMPTY_DISCORD).toEqual({ token: "" });
    expect(discordProblems({ token: " " })).toEqual({ token: "Paste the Discord channel webhook URL." });
    for (const token of ["https://discord.com/channels/1/2", "https://example.org/api/webhooks/1/x", "http://discord.com/api/webhooks/1/x", "discord.com/api/webhooks/1/x"]) {
      expect(discordProblems({ token }).token).toBeDefined();
    }
    for (const host of ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"]) {
      expect(discordProblems({ token: `https://${host}/api/webhooks/123/abc` })).toEqual({});
    }
    // The versioned path the store accepts too, so the form and the CLI agree.
    expect(discordProblems({ token: "https://discord.com/api/v10/webhooks/123/abc" })).toEqual({});
  });

  it("sends the trimmed webhook as the token, or nothing while it has a problem", () => {
    expect(discordRequest({ token: " https://discord.com/api/webhooks/1/abc " })).toEqual({ connector: "discord", token: "https://discord.com/api/webhooks/1/abc" });
    expect(discordRequest({ token: "https://example.org/hook" })).toBeNull();
    expect(discordRequest(EMPTY_DISCORD)).toBeNull();
  });

  it("switches Discord on and off in the project config by its own key", () => {
    expect(DISCORD_ON_BODY).toEqual({ discord: true });
    expect(DISCORD_OFF_BODY).toEqual({ discord: false });
  });

  it("offers Add, and Disconnect like Slack's: chosen or stored", () => {
    expect(card("discord", {}).action).toBe("add");
    expect(card("discord", { state: "connected", as: "webhook" }).disconnectable).toBe(true);
    expect(card("discord", { detail: "the webhook is missing" }).disconnectable).toBe(true);
    expect(card("discord", { detail: "not chosen: discord is not in plugins", stored: true }).disconnectable).toBe(true);
    expect(card("discord", { detail: "not chosen: discord is not in plugins" }).disconnectable).toBe(false);
    expect(disconnectable({ id: "discord", builtin: false, state: "not-connected", detail: "not chosen: x" })).toBe(false);
  });
});

describe("one Connector per Slot, except chat (#165)", () => {
  const slot = (id: string, several: boolean, connectors: ConnectorView[]): ConnectorsView => ({ project: "acme-app", problems: [], slots: [{ id, title: id === "chat" ? "Chat and notifications" : "Error monitoring", several, connectors }] });
  const on = (id: string, slotId: string, name: string, builtin = false) => connector(id, slotId, { name, builtin, state: "connected", as: "acme" });
  const off = (id: string, slotId: string, name: string, builtin = false) => connector(id, slotId, { name, builtin });

  it("lets chat take a second while the first is connected: Discord's card stays Add beside Slack", () => {
    const view = slot("chat", true, [on("slack", "chat", "Slack"), off("discord", "chat", "Discord")]);
    expect(slotHold("discord", view)).toBeNull();
    expect(appCards(view).find((card) => card.id === "discord")).toMatchObject({ action: "add" });
  });

  it("holds a second non-builtin Connector only while another in the Slot is connected", () => {
    const view = slot("error-monitoring", false, [on("sentry", "error-monitoring", "Sentry"), off("posthog", "error-monitoring", "PostHog")]);
    expect(slotHold("posthog", view)).toBe("Disconnect Sentry first: the Error monitoring Slot holds one Connector");
    expect(appCards(view).find((card) => card.id === "posthog")).toMatchObject({ action: "unavailable", reason: "Disconnect Sentry first: the Error monitoring Slot holds one Connector" });
    // The connected one is never held by the other.
    expect(slotHold("sentry", view)).toBeNull();
    const reverse = slot("error-monitoring", false, [off("sentry", "error-monitoring", "Sentry"), on("posthog", "error-monitoring", "PostHog")]);
    expect(slotHold("sentry", reverse)).toBe("Disconnect PostHog first: the Error monitoring Slot holds one Connector");
    // A Sentry only the verifier reads does not fill the sentinel's Slot: PostHog stays addable.
    const verifierOnly = slot("error-monitoring", false, [connector("sentry", "error-monitoring", { name: "Sentry", state: "connected", as: "acme/web", via: "verifier" }), off("posthog", "error-monitoring", "PostHog")]);
    expect(slotHold("posthog", verifierOnly)).toBeNull();
    // Neither connected: nothing holds.
    expect(slotHold("posthog", slot("error-monitoring", false, [off("sentry", "error-monitoring", "Sentry"), off("posthog", "error-monitoring", "PostHog")]))).toBeNull();
    // An unknown one is not connected: it holds nothing.
    expect(slotHold("posthog", slot("error-monitoring", false, [connector("sentry", "error-monitoring", { name: "Sentry", state: "unknown" }), off("posthog", "error-monitoring", "PostHog")]))).toBeNull();
  });

  it("holds the same way in CI, Deploys and Secrets", () => {
    const one = (id: string, title: string, first: [string, string], second: [string, string]): ConnectorsView => ({
      project: "acme-app",
      problems: [],
      slots: [{ id, title, several: false, connectors: [on(first[0], id, first[1]), off(second[0], id, second[1])] }],
    });
    expect(slotHold("github-actions", one("ci", "CI", ["buildkite", "Buildkite"], ["github-actions", "GitHub Actions"]))).toBe("Disconnect Buildkite first: the CI Slot holds one Connector");
    // GitHub Actions reads as connected from any workflow file and the gh login, and its Disconnect changes nothing: it never holds Buildkite.
    expect(slotHold("buildkite", one("ci", "CI", ["github-actions", "GitHub Actions"], ["buildkite", "Buildkite"]))).toBeNull();
    expect(slotHold("vercel", one("deploys", "Deploys", ["netlify", "Netlify"], ["vercel", "Vercel"]))).toBe("Disconnect Netlify first: the Deploys Slot holds one Connector");
    expect(slotHold("doppler", one("secrets", "Secrets", ["vault", "Vault"], ["doppler", "Doppler"]))).toBe("Disconnect Vault first: the Secrets Slot holds one Connector");
  });

  it("never holds for or against a builtin", () => {
    // A connected builtin (GitHub Deployments, dotenv) holds nothing back.
    expect(slotHold("vercel", slot("deploys", false, [on("github-deployments", "deploys", "GitHub Deployments", true), off("vercel", "deploys", "Vercel")]))).toBeNull();
    expect(slotHold("doppler", slot("secrets", false, [on("dotenv", "secrets", "dotenv", true), off("doppler", "secrets", "Doppler")]))).toBeNull();
    // A builtin is never held by a connected non-builtin.
    expect(slotHold("dotenv", slot("secrets", false, [off("dotenv", "secrets", "dotenv", true), on("doppler", "secrets", "Doppler")]))).toBeNull();
  });

  it("puts the tracker hold first, then the Slot's", () => {
    const view: ConnectorsView = {
      project: "acme-app",
      problems: [],
      slots: [{ id: "issue-tracker", title: "Issue tracker", several: false, connectors: [on("linear", "issue-tracker", "Linear"), off("jira", "issue-tracker", "Jira")] }],
    };
    expect(appCards(view).find((card) => card.id === "jira")!.reason).toBe(trackerSwitchHold("jira", view));
  });

  it("holds nothing for an id the view does not have", () => {
    expect(slotHold("nowhere", VIEW)).toBeNull();
  });
});

describe("the Create with agent card (#167)", () => {
  it("offers the six Slots in catalog order, the server's own list", () => {
    expect(CREATE_SLOTS.map((slot) => slot.id)).toEqual(["issue-tracker", "error-monitoring", "deploys", "ci", "chat", "secrets"]);
    expect(CREATE_SLOTS).toEqual(CONNECTOR_SLOTS);
    expect(CREATE_SLOTS.every((slot) => slot.title !== "")).toBe(true);
  });

  it("starts with the trimmed app, the Slot and the sheet's title", () => {
    expect(createAgentDraft("  Acme Pager ", "error-monitoring")).toEqual({ ok: true, app: "Acme Pager", slot: "error-monitoring", title: "Create Acme Pager (Error monitoring)" });
    expect(createAgentDraft("acme.io_v2-x", "ci")).toMatchObject({ ok: true, app: "acme.io_v2-x" });
    expect(createAgentDraft("A".repeat(40), "chat")).toMatchObject({ ok: true });
  });

  it("holds the button with a reason until the app and the Slot are valid", () => {
    expect(createAgentDraft("", "ci")).toEqual({ ok: false, why: CREATE_APP_EMPTY });
    expect(createAgentDraft("   ", "ci")).toEqual({ ok: false, why: CREATE_APP_EMPTY });
    for (const bad of ["-acme", ".acme", "acme/pager", "acme`rm`", "A".repeat(41), "ácme"]) {
      expect(createAgentDraft(bad, "ci"), bad).toEqual({ ok: false, why: CREATE_APP_BAD });
    }
    expect(createAgentDraft("Acme", "")).toEqual({ ok: false, why: CREATE_SLOT_MISSING });
    expect(createAgentDraft("Acme", "pager")).toEqual({ ok: false, why: CREATE_SLOT_MISSING });
  });
});

describe("setupNotOpened", () => {
  const why = noticeText(EMPTY_ANSWER);

  it("says the token is stored when it was", () => {
    expect(setupNotOpened(why, true)).toEqual({
      tone: "bad",
      text: "Token stored on this host, but the setup PR was not opened: Malformed: the server answered with an empty body",
    });
  });

  it("says only the PR when nothing was stored", () => {
    expect(setupNotOpened(why, false)).toEqual({ tone: "bad", text: "The setup PR was not opened: Malformed: the server answered with an empty body" });
  });
});

describe("a disconnect's removal answer (#337)", () => {
  it("reads either shape the removal routes answer", () => {
    expect(removalAnswer({ removed: true })).toEqual({ removed: true });
    expect(removalAnswer({ ok: false, message: "store unreadable" })).toEqual({ ok: false, message: "store unreadable" });
    expect(trackerRemovalAnswer({ removed: false })).toEqual({ removed: false });
  });

  it("reads any other answer as none, so the settle step words it instead of a notice reading a missing field", () => {
    for (const value of [{}, { removed: "yes" }, { message: 3 }, "ok", 1, null]) expect(removalAnswer(value)).toBeNull();
    for (const value of [{}, { ok: false, message: "no" }, null]) expect(trackerRemovalAnswer(value)).toBeNull();
  });

  const nothing: ProposeProjectResult = { outcome: "refused", why: "nothing to change: the config already says so" };

  it("ends a removal not sent with a full stop rather than a reason it does not have", () => {
    expect(chatDisconnectNotice("Slack", nothing, null).text).toBe("Slack is already off in the project config. The stored settings were not removed.");
  });
});
