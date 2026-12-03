import { describe, expect, it } from "vitest";

import { chooseSecrets, chooseTracker, SECRETS_CARDS, secretsChoice, TRACKER_CARDS, trackerChoice } from "./connector-cards-model";
import { EMPTY_TRACKER, type TrackerDraft } from "./onboarding-model";

const linear: TrackerDraft = { ...EMPTY_TRACKER, kind: "linear", apiKey: "lin_api_x", key: "AND", claimed: "In Progress", done: "Done", scopeLabel: "web" };

describe("the tracker cards", () => {
  it("offer GitHub issues, Linear and Jira, and show the sandbox's local tracker without choosing it (#527)", () => {
    expect(TRACKER_CARDS.map(({ id }) => id)).toEqual(["github-issues", "linear", "jira", "local"]);
    expect(TRACKER_CARDS.filter((card) => card.choice !== null).map(({ choice }) => choice)).toEqual(["github", "linear", "jira"]);
    expect(TRACKER_CARDS.find(({ id }) => id === "local")?.note).toContain("tracker.file");
  });

  it("chooses the card the draft holds", () => {
    expect(trackerChoice(EMPTY_TRACKER)).toBe("github");
    expect(trackerChoice(linear)).toBe("linear");
  });

  it("starts a newly chosen tracker from nothing, so no token of another rides along", () => {
    expect(chooseTracker(linear, "jira")).toEqual({ ...EMPTY_TRACKER, kind: "jira" });
    expect(chooseTracker(linear, "github")).toEqual(EMPTY_TRACKER);
    expect(chooseTracker(EMPTY_TRACKER, "linear")).toEqual({ ...EMPTY_TRACKER, kind: "linear" });
  });

  it("keeps the draft when the tracker already held is chosen again", () => {
    expect(chooseTracker(linear, "linear")).toBe(linear);
  });
});

describe("the secrets cards", () => {
  it("offer none, dotenv, Doppler and 1Password, every one choosable", () => {
    expect(SECRETS_CARDS.map(({ id }) => id)).toEqual(["none", "dotenv", "doppler", "1password"]);
    expect(SECRETS_CARDS.map(({ choice }) => choice)).toEqual(["none", "dotenv", "doppler", "1password"]);
  });

  it("chooses the card the form's runner names", () => {
    expect(secretsChoice("none")).toBe("none");
    expect(secretsChoice("dotenv")).toBe("dotenv");
    expect(secretsChoice("doppler")).toBe("doppler");
  });

  it("chooses none of them for a runner the defaults name and setup does not offer", () => {
    expect(secretsChoice("vault")).toBeNull();
  });

  it("patches only the runner, leaving the other runners' fields as typed", () => {
    expect(chooseSecrets("dotenv")).toEqual({ secretsRunner: "dotenv" });
    expect(chooseSecrets("doppler")).toEqual({ secretsRunner: "doppler" });
  });
});
