// @vitest-environment node
/**
 * The Add connector modal's decisions (#160). `.tsx` has no tests, so the
 * search and Slot filter, the "N added" count, each card's action, the Sentry
 * form's checks and what follows a save or a disconnect are pinned here.
 */
import { describe, expect, it } from "vitest";

import type { ConnectorView, ConnectorsView, RosterPrView, RulesSaveResult } from "../contracts";
import {
  ALL_SLOTS,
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
        connector("linear", "issue-tracker", { name: "Linear" }),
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
    expect(cardAction({ id: "linear", builtin: false, state: "not-connected" })).toBe("unavailable");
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
