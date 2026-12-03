import { describe, expect, it } from "vitest";

import { connectorStatuses, NO_VERIFIER, NOT_CHOSEN_PREFIX, onePasswordAccount, parseDiscordStatus, parseSlackStatus, QODO_NO_STEP, type ConnectorsDeps, type DiscordStatus, type SlackStatus, type ConnectorsReport, type ConnectorStatus } from "./status";
import type { ProjectConfig } from "../loop/project-config";
import type { RunResult, SecretRead } from "../secrets/source";

const ROOT = "/srv/acme-app";
const TOKEN = "planted-secret-value-acme-0123456789";

/** Only the keys `connectorStatuses` reads; the rest of a real config is noise here. */
function config(overrides: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    tracker: { kind: "github" },
    secrets: { runner: "none", withhold: [] },
    requiredChecks: [],
    promptFragment: ".ralph/prompt.md",
    ...overrides,
  } as ProjectConfig;
}

interface Fakes {
  config?: ProjectConfig | Error;
  secrets?: Record<string, SecretRead>;
  gh?: RunResult | Error;
  doppler?: RunResult;
  /** One answer for every op command, or one per argv. */
  op?: RunResult | ((argv: string[]) => RunResult);
  workflows?: string[] | Error;
  fragment?: string;
  credential?: ReturnType<ConnectorsDeps["readCredential"]>;
  slack?: SlackStatus | Error;
  discord?: DiscordStatus | Error;
  dotenv?: ReturnType<ConnectorsDeps["readDotenvFile"]>;
  /** The store's answer for any name not in `storedBy`. */
  stored?: ReturnType<ConnectorsDeps["readStoredSecret"]>;
  /** The store's answer per env name (#162). */
  storedBy?: Record<string, ReturnType<ConnectorsDeps["readStoredSecret"]>>;
  /** The connectors whose store file exists, or an error the check throws. */
  storedFiles?: string[] | Error;
}

const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: "", timedOut: false });

function deps(fakes: Fakes = {}): ConnectorsDeps & { calls: string[][]; sourceEnvs: Record<string, string | undefined>[] } {
  const calls: string[][] = [];
  const sourceEnvs: Record<string, string | undefined>[] = [];
  const enoent = Object.assign(new Error("ENOENT: no such directory"), { code: "ENOENT" });
  return {
    calls,
    sourceEnvs,
    loadConfig: () => {
      const value = fakes.config ?? config();
      if (value instanceof Error) throw value;
      return value;
    },
    projectId: () => "acme-app",
    readCredential: () => fakes.credential ?? { status: "not-connected", path: "/home/acme/.config/ralph/trackers/acme-app.json" },
    readStoredSecret: (_projectId, name) => fakes.storedBy?.[name] ?? fakes.stored ?? { kind: "not-connected" },
    storedFileExists: (_projectId, connector) => {
      if (fakes.storedFiles instanceof Error) throw fakes.storedFiles;
      return (fakes.storedFiles ?? []).includes(connector);
    },
    slackStatus: async () => {
      const slack = fakes.slack ?? { kind: "missing", why: "no Slack settings at /home/acme/.config/ralph/slack/acme-app.json: ENOENT" };
      if (slack instanceof Error) throw slack;
      return slack;
    },
    discordStatus: async () => {
      const discord = fakes.discord ?? { kind: "missing", why: "no Discord settings stored for acme-app (connect Discord from the dashboard's Connectors page)" };
      if (discord instanceof Error) throw discord;
      return discord;
    },
    readDotenvFile: () => fakes.dotenv ?? { kind: "missing" },
    secretSource: (_runner, env) => {
      sourceEnvs.push(env);
      return {
        kind: "fake",
        read: async (name) => fakes.secrets?.[name] ?? { kind: "absent" },
      };
    },
    run: async (argv) => {
      calls.push(argv);
      if (argv[0] === "gh") {
        const gh = fakes.gh ?? ok("acme-bot\n");
        if (gh instanceof Error) throw gh;
        return gh;
      }
      if (argv[0] === "op") {
        if (typeof fakes.op === "function") return fakes.op(argv);
        return fakes.op ?? { code: 1, stdout: "", stderr: "op: not found", timedOut: false };
      }
      return fakes.doppler ?? { code: 1, stdout: "", stderr: "doppler: not found", timedOut: false };
    },
    listWorkflows: () => {
      const workflows = fakes.workflows ?? enoent;
      if (workflows instanceof Error) throw workflows;
      return workflows;
    },
    readText: () => fakes.fragment ?? "Answer every review thread.",
    env: {},
  };
}

function find(report: ConnectorsReport, id: string): ConnectorStatus {
  const status = report.slots.flatMap((slot) => slot.connectors).find((connector) => connector.id === id);
  if (status === undefined) throw new Error(`no ${id} in the report`);
  return status;
}

describe("connectorStatuses", () => {
  it("reports every Slot in order, a project on GitHub issues as connected as the gh login", async () => {
    const report = await connectorStatuses({ root: ROOT }, deps());
    expect(report.project).toBe("acme-app");
    expect(report.slots.map((slot) => slot.id)).toEqual(["issue-tracker", "error-monitoring", "deploys", "ci", "chat", "secrets", "code-review"]);
    expect(report.slots[0]!.connectors.map((connector) => connector.id)).toEqual(["github-issues", "local", "linear", "jira"]);
    expect(find(report, "github-issues")).toMatchObject({ state: "connected", as: "acme-bot", builtin: true });
    expect(find(report, "linear")).toMatchObject({ state: "not-connected", as: null });
    expect(find(report, "linear").detail).toContain("not chosen: the project's tracker is GitHub issues");
    expect(report.problems).toEqual([]);
  });

  it("reads the gh login once, however many Connectors need it", async () => {
    const fake = deps({
      config: config({ verifier: { deploy: { source: "github-deployments", environment: "Production" } } } as Partial<ProjectConfig>),
      workflows: ["ci.yml"],
    });
    const report = await connectorStatuses({ root: ROOT }, fake);
    expect(find(report, "github-deployments")).toMatchObject({ state: "connected", as: "acme-bot" });
    expect(find(report, "github-actions")).toMatchObject({ state: "connected", as: "acme-bot" });
    expect(fake.calls.filter((argv) => argv[0] === "gh")).toHaveLength(1);
  });

  it("reads GitHub issues as unknown, never connected, when the gh login cannot be read", async () => {
    const report = await connectorStatuses({ root: ROOT }, deps({ gh: { code: null, stdout: "", stderr: "", timedOut: true }, workflows: ["ci.yaml"] }));
    expect(find(report, "github-issues")).toMatchObject({ state: "unknown", as: null });
    expect(find(report, "github-issues").detail).toContain("login could not be read");
    expect(find(report, "github-actions").state).toBe("unknown");
  });

  it("treats a gh that cannot be spawned as an unread login, not a throw", async () => {
    const report = await connectorStatuses({ root: ROOT }, deps({ gh: new Error("spawn gh ENOENT") }));
    expect(find(report, "github-issues")).toMatchObject({ state: "unknown", as: null });
  });

  it("marks every Connector unknown when the config cannot load", async () => {
    const report = await connectorStatuses({ root: ROOT }, deps({ config: new Error("cannot read /srv/acme-app/.ralph/config.json (ENOENT)") }));
    const all = report.slots.flatMap((slot) => slot.connectors);
    expect(all).toHaveLength(17);
    for (const connector of all) expect(connector.state, connector.id).toBe("unknown");
    expect(report.problems).toHaveLength(1);
    expect(report.problems[0]).toContain("cannot read /srv/acme-app/.ralph/config.json");
  });

  describe("tracker credentials", () => {
    const linear = config({ tracker: { kind: "linear", team: "ACME", workspace: "acme", scopeLabel: null, states: { claimed: "In Progress", done: "Done" } } });
    const jira = config({ tracker: { kind: "jira", site: "acme.example.org", project: "ACME", scopeLabel: null, states: { claimed: "In Progress", done: "Done" } } });

    it("connects Linear when its credential is stored", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps({ config: linear, credential: { status: "ok", credential: { kind: "linear", apiKey: TOKEN } } }));
      expect(find(report, "linear")).toMatchObject({ state: "connected", as: null });
      expect(find(report, "linear").detail).toBe("the project's tracker is Linear and its token is stored on this host");
      expect(find(report, "github-issues").state).toBe("not-connected");
      expect(JSON.stringify(report)).not.toContain(TOKEN);
    });

    it("reads a chosen tracker as unknown when the project id cannot be read, never another project's credential", async () => {
      const fakes = deps({ config: linear, credential: { status: "ok", credential: { kind: "linear", apiKey: TOKEN } } });
      fakes.projectId = () => {
        throw new Error("no project id");
      };
      const report = await connectorStatuses({ root: ROOT }, fakes);
      expect(find(report, "linear").state).toBe("unknown");
      expect(report.problems[0]).toContain("no project id");
    });

    it("never quotes a credential file's text: a JSON parser's message can hold the token", async () => {
      const report = await connectorStatuses(
        { root: ROOT },
        deps({ config: linear, credential: { status: "invalid", path: "/home/acme/.config/ralph/trackers/acme-app.json", problem: `not valid JSON (JSON Parse error: Unexpected identifier "${TOKEN}")` } }),
      );
      expect(find(report, "linear")).toMatchObject({ state: "unknown" });
      expect(find(report, "linear").detail).toContain("not valid JSON");
      expect(JSON.stringify(report)).not.toContain(TOKEN);
    });

    it("does not call a credential filed for the other tracker connected: the tracker refuses it", async () => {
      const report = await connectorStatuses(
        { root: ROOT },
        deps({ config: linear, credential: { status: "ok", credential: { kind: "jira", email: "ops@example.org", apiToken: TOKEN } } }),
      );
      expect(find(report, "linear")).toMatchObject({ state: "not-connected", as: null });
      expect(find(report, "linear").detail).toContain("for Jira");
      expect(JSON.stringify(report)).not.toContain(TOKEN);
    });

    it("marks a not-chosen tracker stored when its valid credential is on this host, and only then", async () => {
      const jiraToken = { status: "ok" as const, credential: { kind: "jira" as const, email: "ops@example.org", apiToken: TOKEN } };
      const report = await connectorStatuses({ root: ROOT }, deps({ config: config(), credential: jiraToken }));
      expect(find(report, "jira")).toMatchObject({ state: "not-connected", as: null, stored: true });
      expect(find(report, "jira").detail).toMatch(/^not chosen: .*a Jira token is stored on this host$/);
      expect(find(report, "linear").stored).toBeUndefined();
      expect(JSON.stringify(report)).not.toContain(TOKEN);
      const invalid = await connectorStatuses({ root: ROOT }, deps({ credential: { status: "invalid", path: "/home/acme/x.json", problem: "not valid JSON" } }));
      expect(find(invalid, "jira").stored).toBeUndefined();
      const unread = deps();
      unread.readCredential = () => {
        throw new Error("EACCES");
      };
      expect(find(await connectorStatuses({ root: ROOT }, unread), "jira")).toMatchObject({ state: "not-connected" });
    });

    it("connects Jira as its credential's email", async () => {
      const report = await connectorStatuses(
        { root: ROOT },
        deps({ config: jira, credential: { status: "ok", credential: { kind: "jira", email: "bot@example.org", apiToken: TOKEN } } }),
      );
      expect(find(report, "jira")).toMatchObject({ state: "connected", as: "bot@example.org" });
      expect(JSON.stringify(report)).not.toContain(TOKEN);
    });

    it("says no token is stored when the tracker is chosen but not connected", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps({ config: linear }));
      expect(find(report, "linear")).toMatchObject({ state: "not-connected", detail: "no token stored on this host" });
    });

    it("reads an invalid credential as unknown with its problem", async () => {
      const report = await connectorStatuses(
        { root: ROOT },
        deps({ config: jira, credential: { status: "invalid", path: "/home/acme/x.json", problem: "a jira credential needs 'email' and 'apiToken'" } }),
      );
      expect(find(report, "jira").state).toBe("unknown");
      expect(find(report, "jira").detail).toContain("needs 'email' and 'apiToken'");
    });

    it("connects the local tracker", async () => {
      const local = config({ tracker: { kind: "local", key: "ACME", file: "issues.json", scopeLabel: null, states: { claimed: "In Progress", done: "Done" } } });
      const report = await connectorStatuses({ root: ROOT }, deps({ config: local }));
      expect(find(report, "local").state).toBe("connected");
    });
  });

  describe("token-backed Connectors", () => {
    const watched = config({
      sentinel: { reporter: { kind: "sentry", org: "acme", project: "acme-web" } },
      verifier: { deploy: { source: "vercel", project: "acme-web" }, sentry: { org: "acme", project: "acme-web" } },
      requiredChecks: ["buildkite/acme-app"],
    } as Partial<ProjectConfig>);
    // A runner the read can ask: with none, a token is out of sight (see below).
    const dopplered = { ...watched, secrets: { runner: "doppler", project: "acme-app", config: "prd", withhold: [] } } as ProjectConfig;

    it("connects Sentry, Vercel and Buildkite when their tokens are stored, and never shows a value", async () => {
      const secrets: Record<string, SecretRead> = {
        RALPH_SENTINEL_SENTRY_TOKEN: { kind: "value", value: TOKEN },
        RALPH_VERIFIER_VERCEL_TOKEN: { kind: "value", value: TOKEN },
        RALPH_BUILDKITE_READ_TOKEN: { kind: "value", value: TOKEN },
      };
      const report = await connectorStatuses({ root: ROOT }, deps({ config: dopplered, secrets }));
      expect(find(report, "sentry")).toMatchObject({ state: "connected", as: "acme/acme-web", via: "sentinel" });
      expect(find(report, "vercel")).toMatchObject({ state: "connected", as: "acme-web" });
      expect(find(report, "buildkite")).toMatchObject({ state: "connected", as: "acme-app" });
      expect(JSON.stringify(report)).not.toContain(TOKEN);
    });

    it("reads Netlify for a netlify verifier: connected with its token, missing without", async () => {
      const onNetlify = { ...dopplered, verifier: { deploy: { source: "netlify", site: "acme-web" }, sentry: { org: "acme", project: "acme-web" } } } as ProjectConfig;
      const connected = await connectorStatuses({ root: ROOT }, deps({ config: onNetlify, secrets: { RALPH_VERIFIER_NETLIFY_TOKEN: { kind: "value", value: TOKEN } } }));
      expect(find(connected, "netlify")).toMatchObject({ state: "connected", as: "acme-web" });
      expect(find(connected, "vercel").detail).toBe(`${NOT_CHOSEN_PREFIX}the verifier does not read Vercel deploys`);
      expect(JSON.stringify(connected)).not.toContain(TOKEN);
      const missing = await connectorStatuses({ root: ROOT }, deps({ config: onNetlify }));
      expect(find(missing, "netlify").state).toBe("not-connected");
      expect(find(missing, "netlify").detail).toContain("the verifier reads Netlify deploys but its token (RALPH_VERIFIER_NETLIFY_TOKEN) is missing");
    });

    it("says why Netlify is not chosen: a verifier on another source, or no verifier at all", async () => {
      const other = await connectorStatuses({ root: ROOT }, deps({ config: dopplered }));
      expect(find(other, "netlify")).toMatchObject({ state: "not-connected", detail: `${NOT_CHOSEN_PREFIX}the verifier does not read Netlify deploys` });
      const none = await connectorStatuses({ root: ROOT }, deps({ config: config(), storedFiles: ["netlify"] }));
      expect(find(none, "netlify")).toMatchObject({ state: "not-connected", detail: `${NOT_CHOSEN_PREFIX}${NO_VERIFIER}`, stored: true });
      expect(NO_VERIFIER).toBe("the project has no verifier");
    });

    it("says the Buildkite read token is missing when the check is required but no token is stored", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps({ config: dopplered }));
      expect(find(report, "buildkite").state).toBe("not-connected");
      expect(find(report, "buildkite").detail).toContain("read token");
      expect(find(report, "sentry").state).toBe("not-connected");
      expect(find(report, "vercel").state).toBe("not-connected");
    });

    it("marks Vercel, Buildkite, Slack and PostHog stored, in any state, when their store file exists; a failed check is not stored", async () => {
      const unwatched = config();
      const report = await connectorStatuses({ root: ROOT }, deps({ config: unwatched, storedFiles: ["vercel", "buildkite", "slack", "posthog"] }));
      for (const id of ["vercel", "buildkite", "slack", "posthog"]) {
        expect(find(report, id)).toMatchObject({ state: "not-connected", stored: true });
        expect(find(report, id).detail.startsWith(NOT_CHOSEN_PREFIX)).toBe(true);
      }
      const connected = await connectorStatuses(
        { root: ROOT },
        deps({ config: dopplered, storedFiles: ["buildkite"], storedBy: { RALPH_BUILDKITE_READ_TOKEN: { kind: "ok", token: TOKEN } } }),
      );
      expect(find(connected, "buildkite")).toMatchObject({ state: "connected", stored: true });
      expect(find(connected, "vercel").stored).toBeUndefined();
      expect(find(connected, "sentry").stored).toBeUndefined();
      const none = await connectorStatuses({ root: ROOT }, deps({ config: unwatched }));
      for (const id of ["vercel", "buildkite", "slack", "posthog"]) expect(find(none, id).stored).toBeUndefined();
      const thrown = await connectorStatuses({ root: ROOT }, deps({ config: unwatched, storedFiles: new Error("EACCES") }));
      for (const id of ["vercel", "buildkite", "slack"]) expect(find(thrown, id)).toMatchObject({ state: "not-connected" });
      for (const id of ["vercel", "buildkite", "slack"]) expect(find(thrown, id).stored).toBeUndefined();
    });

    it("reads an absent token as unknown when the project has no secrets runner: the loops' own environment is out of sight", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps({ config: watched }));
      expect(find(report, "buildkite").state).toBe("unknown");
      expect(find(report, "buildkite").detail).toContain("loops' own environment");
    });

    it("looks a token up under the name its <NAME>_SECRET variable gives, as ralph.sh does", async () => {
      const fakes = deps({ config: dopplered, secrets: { ACME_BUILDKITE: { kind: "value", value: TOKEN } } });
      fakes.env = { RALPH_BUILDKITE_READ_TOKEN_SECRET: "ACME_BUILDKITE" };
      const report = await connectorStatuses({ root: ROOT }, fakes);
      expect(find(report, "buildkite").state).toBe("connected");
    });

    it("never echoes a <NAME>_SECRET rename when the project has no secrets runner", async () => {
      const fakes = deps({ config: watched });
      fakes.env = { RALPH_BUILDKITE_READ_TOKEN_SECRET: "sk-planted-value" };
      const report = await connectorStatuses({ root: ROOT }, fakes);
      expect(find(report, "buildkite").state).toBe("unknown");
      expect(find(report, "buildkite").detail).toContain("RALPH_BUILDKITE_READ_TOKEN would be in");
      expect(JSON.stringify(report)).not.toContain("sk-planted-value");
    });

    it("says an absent token was looked up under its default name, a launch-environment rename being out of sight", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps({ config: dopplered }));
      expect(find(report, "buildkite").state).toBe("not-connected");
      expect(find(report, "buildkite").detail).toContain(
        "(looked under RALPH_BUILDKITE_READ_TOKEN; a RALPH_BUILDKITE_READ_TOKEN_SECRET rename in the loops' launch environment is out of this read's sight)",
      );
    });

    it("says an absent token was looked up under the visible rename, without naming its entry", async () => {
      const fakes = deps({ config: dopplered });
      fakes.env = { RALPH_BUILDKITE_READ_TOKEN_SECRET: "ACME_BUILDKITE_PLANTED" };
      const report = await connectorStatuses({ root: ROOT }, fakes);
      expect(find(report, "buildkite").state).toBe("not-connected");
      expect(find(report, "buildkite").detail).toContain("(looked under the RALPH_BUILDKITE_READ_TOKEN_SECRET rename)");
      expect(JSON.stringify(report)).not.toContain("ACME_BUILDKITE_PLANTED");
    });

    it("leaves a switched-off verifier's and sentinel's Connectors unchosen", async () => {
      const off = config({
        sentinel: { enabled: false, reporter: { kind: "sentry", org: "acme", project: "acme-web" } },
        verifier: { enabled: false, deploy: { source: "vercel", project: "acme-web" }, sentry: { org: "acme", project: "acme-web" } },
      } as Partial<ProjectConfig>);
      const report = await connectorStatuses({ root: ROOT }, deps({ config: off }));
      for (const id of ["sentry", "vercel", "github-deployments"]) expect(find(report, id).detail, id).toMatch(/^not chosen: /);
    });

    it("reads two required Buildkite checks as unknown: bk-log.ts cannot tell which pipeline to read", async () => {
      const two = { ...dopplered, requiredChecks: ["buildkite/acme-app", "buildkite/acme-web"] } as ProjectConfig;
      const report = await connectorStatuses({ root: ROOT }, deps({ config: two, secrets: { RALPH_BUILDKITE_READ_TOKEN: { kind: "value", value: TOKEN } } }));
      expect(find(report, "buildkite")).toMatchObject({ state: "unknown", as: null });
    });

    it("never folds an unread secret into not-connected", async () => {
      const unread: SecretRead = { kind: "unread", why: "doppler timed out" };
      const secrets = { RALPH_SENTINEL_SENTRY_TOKEN: unread, RALPH_VERIFIER_SENTRY_TOKEN: unread, RALPH_VERIFIER_VERCEL_TOKEN: unread, RALPH_BUILDKITE_READ_TOKEN: unread };
      const report = await connectorStatuses({ root: ROOT }, deps({ config: dopplered, secrets }));
      for (const id of ["sentry", "vercel", "buildkite"]) {
        expect(find(report, id).state, id).toBe("unknown");
        expect(find(report, id).detail, id).toContain("doppler timed out");
      }
    });

    describe("a token in the host connector store (#160)", () => {
      const sentinelOnly = config({ sentinel: { reporter: { kind: "sentry", org: "acme", project: "acme-web" } } } as Partial<ProjectConfig>);
      const sentinelDopplered = { ...sentinelOnly, secrets: { runner: "doppler", project: "acme-app", config: "prd", withhold: [] } } as ProjectConfig;

      it("connects Sentry with no manager entry, saying the token is stored on this host", async () => {
        const report = await connectorStatuses({ root: ROOT }, deps({ config: sentinelDopplered, stored: { kind: "ok", token: TOKEN } }));
        expect(find(report, "sentry")).toMatchObject({ state: "connected", as: "acme/acme-web" });
        expect(find(report, "sentry").detail).toContain("stored on this host");
        expect(JSON.stringify(report)).not.toContain(TOKEN);
      });

      it("says when only the verifier's token connects Sentry, which no Disconnect switches off", async () => {
        const secrets: Record<string, SecretRead> = { RALPH_VERIFIER_SENTRY_TOKEN: { kind: "value", value: TOKEN } };
        const report = await connectorStatuses({ root: ROOT }, deps({ config: dopplered, secrets }));
        expect(find(report, "sentry")).toMatchObject({ state: "connected", via: "verifier" });
      });

      it("connects Sentry from the store when the project has no secrets runner", async () => {
        const report = await connectorStatuses({ root: ROOT }, deps({ config: sentinelOnly, stored: { kind: "ok", token: TOKEN } }));
        expect(find(report, "sentry")).toMatchObject({ state: "connected", as: "acme/acme-web" });
      });

      it("reads a refused stored token as unknown, saying why", async () => {
        const stored = { kind: "invalid", why: "mode 644 lets other users read it" } as const;
        const report = await connectorStatuses({ root: ROOT }, deps({ config: sentinelDopplered, stored }));
        expect(find(report, "sentry").state).toBe("unknown");
        expect(find(report, "sentry").detail).toContain("mode 644");
      });

      it("does not count the store when the project renames the entry, since the loop then never reads it", async () => {
        const report = await connectorStatuses(
          { root: ROOT },
          { ...deps({ config: sentinelDopplered, stored: { kind: "ok", token: TOKEN } }), env: { RALPH_SENTINEL_SENTRY_TOKEN_SECRET: "ACME_SENTRY" } },
        );
        expect(find(report, "sentry").state).toBe("not-connected");
      });

      it("connects Vercel and Buildkite from the tokens stored for their env names (#162)", async () => {
        const storedBy = {
          RALPH_VERIFIER_VERCEL_TOKEN: { kind: "ok", token: TOKEN },
          RALPH_BUILDKITE_READ_TOKEN: { kind: "ok", token: TOKEN },
        } as const;
        const report = await connectorStatuses({ root: ROOT }, deps({ config: dopplered, storedBy }));
        expect(find(report, "vercel")).toMatchObject({ state: "connected", as: "acme-web" });
        expect(find(report, "buildkite")).toMatchObject({ state: "connected", as: "acme-app" });
        // Only those two were stored: the sentinel's token is still missing.
        expect(find(report, "sentry").state).toBe("not-connected");
        expect(JSON.stringify(report)).not.toContain(TOKEN);
      });

      it("never consults the store over an unread manager", async () => {
        const secrets = { RALPH_SENTINEL_SENTRY_TOKEN: { kind: "unread", why: "doppler timed out" } as SecretRead };
        const report = await connectorStatuses({ root: ROOT }, deps({ config: sentinelDopplered, secrets, stored: { kind: "ok", token: TOKEN } }));
        expect(find(report, "sentry").state).toBe("unknown");
      });
    });

    describe("PostHog (#163)", () => {
      const posthog = (reporter: Record<string, unknown>, enabled?: boolean) =>
        ({
          ...config({ sentinel: { ...(enabled === undefined ? {} : { enabled }), reporter: { kind: "posthog", ...reporter } } } as Partial<ProjectConfig>),
          secrets: { runner: "doppler", project: "acme-app", config: "prd", withhold: [] },
        }) as ProjectConfig;

      it("sits in the error-monitoring Slot right after Sentry", async () => {
        const report = await connectorStatuses({ root: ROOT }, deps());
        const slot = report.slots.find((entry) => entry.id === "error-monitoring")!;
        expect(slot.connectors.map((connector) => connector.id)).toEqual(["sentry", "posthog"]);
        expect(find(report, "posthog")).toMatchObject({ name: "PostHog", builtin: false });
      });

      it("connects as the project, and its host when set, when the sentinel reads PostHog and its token is stored", async () => {
        const secrets: Record<string, SecretRead> = { RALPH_SENTINEL_POSTHOG_TOKEN: { kind: "value", value: TOKEN } };
        const cloud = await connectorStatuses({ root: ROOT }, deps({ config: posthog({ project: "4242" }), secrets }));
        expect(find(cloud, "posthog")).toMatchObject({ state: "connected", as: "project 4242", via: "sentinel" });
        const eu = await connectorStatuses({ root: ROOT }, deps({ config: posthog({ project: "4242", host: "https://eu.posthog.com" }), secrets }));
        expect(find(eu, "posthog")).toMatchObject({ state: "connected", as: "project 4242 on https://eu.posthog.com" });
        expect(find(eu, "sentry").detail).toMatch(/^not chosen: /);
        expect(JSON.stringify(eu)).not.toContain(TOKEN);
      });

      it("connects from the host connector store, saying the token is stored on this host", async () => {
        const storedBy = { RALPH_SENTINEL_POSTHOG_TOKEN: { kind: "ok", token: TOKEN } } as const;
        const report = await connectorStatuses({ root: ROOT }, deps({ config: posthog({ project: "4242" }), storedBy }));
        expect(find(report, "posthog")).toMatchObject({ state: "connected", as: "project 4242" });
        expect(find(report, "posthog").detail).toContain("stored on this host");
      });

      it("says no token is stored when configured without one", async () => {
        const report = await connectorStatuses({ root: ROOT }, deps({ config: posthog({ project: "4242" }) }));
        expect(find(report, "posthog")).toMatchObject({ state: "not-connected", as: null });
        expect(find(report, "posthog").detail).toContain("RALPH_SENTINEL_POSTHOG_TOKEN");
        expect(find(report, "posthog").detail).not.toMatch(/^not chosen: /);
      });

      it("never folds an unread token into not-connected", async () => {
        const secrets: Record<string, SecretRead> = { RALPH_SENTINEL_POSTHOG_TOKEN: { kind: "unread", why: "doppler timed out" } };
        const report = await connectorStatuses({ root: ROOT }, deps({ config: posthog({ project: "4242" }), secrets }));
        expect(find(report, "posthog").state).toBe("unknown");
        expect(find(report, "posthog").detail).toContain("doppler timed out");
      });

      it("is not chosen when the sentinel reads Sentry, is switched off, or is absent", async () => {
        const secrets: Record<string, SecretRead> = { RALPH_SENTINEL_POSTHOG_TOKEN: { kind: "value", value: TOKEN } };
        for (const cfg of [watched, posthog({ project: "4242" }, false), config()]) {
          const report = await connectorStatuses({ root: ROOT }, deps({ config: cfg, secrets }));
          expect(find(report, "posthog")).toMatchObject({ state: "not-connected", detail: "not chosen: the sentinel does not read PostHog" });
        }
      });
    });

    it("leaves them unchosen when nothing in the config names them", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps());
      for (const id of ["sentry", "vercel", "netlify", "buildkite", "github-deployments", "github-actions", "slack", "discord", "qodo"]) {
        expect(find(report, id).state, id).toBe("not-connected");
        expect(find(report, id).detail, id).toMatch(/^not chosen: /);
      }
    });
  });

  describe("Slack", () => {
    const slack = config({ plugins: ["slack"] });

    it("connects as the channel the plugin's status line names", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps({ config: slack, slack: { kind: "posting", channel: "acme-alerts" } }));
      expect(find(report, "slack")).toMatchObject({ state: "connected", as: "#acme-alerts" });
    });

    it("reads a plugin status that could not run as unknown, never as not connected", async () => {
      const unread = await connectorStatuses({ root: ROOT }, deps({ config: slack, slack: { kind: "unread", why: "bun did not answer within 10s" } }));
      expect(find(unread, "slack")).toMatchObject({ state: "unknown", as: null });
      const thrown = await connectorStatuses({ root: ROOT }, deps({ config: slack, slack: new Error("spawn failed") }));
      expect(find(thrown, "slack").state).toBe("unknown");
    });

    it("parses the plugin's status line: posting, missing settings, or no slack line", () => {
      expect(parseSlackStatus("slack: posting pr-opened, ticket-blocked to C0ACME123\n")).toEqual({ kind: "posting", channel: "C0ACME123" });
      expect(parseSlackStatus("slack: /home/acme/.config/ralph/slack/acme-app.json has no 'token'\n")).toEqual({
        kind: "missing",
        why: "/home/acme/.config/ralph/slack/acme-app.json has no 'token'",
      });
      expect(parseSlackStatus("").kind).toBe("unread");
      expect(parseSlackStatus("slack: no Slack settings at /home/acme/s.json: ENOENT: no such file or directory, open '/home/acme/s.json'\n")).toEqual({
        kind: "missing",
        why: "no Slack settings at /home/acme/s.json",
      });
      // Unreadable or malformed is "could not tell", and the parser's text (which can quote the token) is dropped.
      const malformed = parseSlackStatus(`slack: no Slack settings at /home/acme/s.json: JSON Parse error: Unexpected identifier "${TOKEN}"\n`);
      expect(malformed).toEqual({ kind: "unread", why: "the Slack settings at /home/acme/s.json could not be read" });
      // A path with a space still drops the parser's text.
      const spaced = parseSlackStatus(`slack: no Slack settings at /home/acme ops/s.json: JSON Parse error: Unexpected identifier "${TOKEN}"\n`);
      expect(spaced).toEqual({ kind: "unread", why: "the Slack settings at /home/acme ops/s.json could not be read" });
    });

    it("reads a stored Slack file the plugin refused or could not read as unread, so the card shows unknown", async () => {
      const refusedLine = "slack: the stored Slack settings are refused: mode 644 lets other users read it; run chmod 600 /home/acme/x.json\n";
      expect(parseSlackStatus(refusedLine)).toMatchObject({ kind: "unread" });
      expect(parseSlackStatus("slack: the stored Slack settings could not be read: EACCES\n")).toMatchObject({ kind: "unread" });
      const report = await connectorStatuses({ root: ROOT }, deps({ config: slack, slack: parseSlackStatus(refusedLine) }));
      expect(find(report, "slack")).toMatchObject({ state: "unknown", as: null });
    });

    it("follows a run's RALPH_PLUGINS over the config, as plugins.ts does", async () => {
      const off = deps({ config: slack, slack: { kind: "posting", channel: "acme-alerts" } });
      off.env = { RALPH_PLUGINS: "none" };
      const offReport = await connectorStatuses({ root: ROOT }, off);
      expect(find(offReport, "slack")).toMatchObject({ state: "not-connected", as: null, detail: "not chosen: this run's RALPH_PLUGINS does not list slack" });

      const on = deps({ config: config(), slack: { kind: "posting", channel: "acme-alerts" } });
      on.env = { RALPH_PLUGINS: "slack" };
      const onReport = await connectorStatuses({ root: ROOT }, on);
      expect(find(onReport, "slack")).toMatchObject({ state: "connected", as: "#acme-alerts" });
    });

    it("is not connected when the settings are missing, saying only what the plugin says", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps({ config: slack }));
      expect(find(report, "slack")).toMatchObject({ state: "not-connected", as: null });
      expect(find(report, "slack").detail).toContain("no Slack settings at");
    });
  });

  describe("Discord", () => {
    const discord = config({ plugins: ["discord"] });

    it("is not chosen unless the config lists discord under plugins", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps({ config: config(), discord: { kind: "posting" } }));
      expect(find(report, "discord")).toMatchObject({ state: "not-connected", as: null, detail: "not chosen: the project's config does not list discord under plugins" });
    });

    it("connects as the webhook when the plugin is posting, never naming the URL", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps({ config: discord, discord: { kind: "posting" } }));
      expect(find(report, "discord")).toMatchObject({ slot: "chat", state: "connected", as: "webhook" });
    });

    it("is not connected when no settings are stored, saying what the plugin says", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps({ config: discord }));
      expect(find(report, "discord")).toMatchObject({ state: "not-connected", as: null });
      expect(find(report, "discord").detail).toContain("no Discord settings stored for acme-app");
    });

    it("is unknown when the status hook could not be read or threw", async () => {
      const unread = await connectorStatuses({ root: ROOT }, deps({ config: discord, discord: { kind: "unread", why: "bun did not answer within 10s" } }));
      expect(find(unread, "discord")).toMatchObject({ state: "unknown", as: null });
      const thrown = await connectorStatuses({ root: ROOT }, deps({ config: discord, discord: new Error("spawn failed") }));
      expect(find(thrown, "discord").state).toBe("unknown");
    });

    it("follows a run's RALPH_PLUGINS over the config", async () => {
      const off = deps({ config: discord, discord: { kind: "posting" } });
      off.env = { RALPH_PLUGINS: "slack" };
      expect(find(await connectorStatuses({ root: ROOT }, off), "discord")).toMatchObject({
        state: "not-connected",
        detail: "not chosen: this run's RALPH_PLUGINS does not list discord",
      });
      const on = deps({ config: config(), discord: { kind: "posting" } });
      on.env = { RALPH_PLUGINS: "slack discord" };
      expect(find(await connectorStatuses({ root: ROOT }, on), "discord")).toMatchObject({ state: "connected", as: "webhook" });
    });

    it("marks Discord stored, in any state, when its store file exists", async () => {
      const off = await connectorStatuses({ root: ROOT }, deps({ config: config(), storedFiles: ["discord"] }));
      expect(find(off, "discord")).toMatchObject({ state: "not-connected", stored: true });
      const on = await connectorStatuses({ root: ROOT }, deps({ config: discord, discord: { kind: "posting" }, storedFiles: ["discord"] }));
      expect(find(on, "discord")).toMatchObject({ state: "connected", stored: true });
      expect(find(await connectorStatuses({ root: ROOT }, deps({ config: discord })), "discord").stored).toBeUndefined();
    });

    it("parses the plugin's status line: posting, missing, refused or unreadable, or no discord line", () => {
      expect(parseDiscordStatus("discord: posting pr-opened, ticket-blocked\n")).toEqual({ kind: "posting" });
      expect(parseDiscordStatus("discord: no Discord settings stored for acme-app (connect Discord from the dashboard's Connectors page)\n")).toMatchObject({ kind: "missing" });
      expect(parseDiscordStatus("discord: the stored Discord settings are refused: mode 644 lets other users read it\n")).toEqual({
        kind: "unread",
        why: "the stored Discord settings are refused",
      });
      const unreadable = parseDiscordStatus("discord: the stored Discord settings could not be read: EACCES https://discord.com/api/webhooks/1/secret\n");
      expect(unreadable).toEqual({ kind: "unread", why: "the stored Discord settings could not be read" });
      expect(parseDiscordStatus("").kind).toBe("unread");
    });

    it("lets the report's chat Slot hold several Connectors, and only it", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps({ config: config({ plugins: ["slack", "discord"] }) }));
      expect(report.slots.filter((slot) => slot.several).map((slot) => slot.id)).toEqual(["chat"]);
      expect(report.slots.find((slot) => slot.id === "chat")?.connectors.map((status) => status.id)).toEqual(["slack", "discord"]);
    });
  });

  describe("secrets runners", () => {
    it("connects dotenv as the file relative to the root", async () => {
      const report = await connectorStatuses(
        { root: ROOT },
        deps({ config: config({ secrets: { runner: "dotenv", file: ".env.ralph", withhold: [] } }), dotenv: { kind: "ok", vars: new Map([["API_KEY", TOKEN]]) } }),
      );
      expect(find(report, "dotenv")).toMatchObject({ state: "connected", as: ".env.ralph" });
      expect(find(report, "doppler").state).toBe("not-connected");
      expect(JSON.stringify(report)).not.toContain(TOKEN);
    });

    it("reads a malformed dotenv file as unknown", async () => {
      const report = await connectorStatuses(
        { root: ROOT },
        deps({ config: config({ secrets: { runner: "dotenv", file: ".env.ralph", withhold: [] } }), dotenv: { kind: "malformed", why: "line 3 has no '='" } }),
      );
      expect(find(report, "dotenv").state).toBe("unknown");
    });

    const doppler = config({ secrets: { runner: "doppler", project: "acme-app", config: "prd", withhold: [] } });

    it("connects Doppler as its workplace", async () => {
      const report = await connectorStatuses({ root: ROOT }, deps({ config: doppler, doppler: ok(JSON.stringify({ workplace: { name: "Acme Inc" }, token_preview: "dp.st…" })) }));
      expect(find(report, "doppler")).toMatchObject({ state: "connected", as: "Acme Inc" });
    });

    it("reads a signed-out Doppler as not connected and any other failure as unknown", async () => {
      const signedOut = await connectorStatuses(
        { root: ROOT },
        deps({ config: doppler, doppler: { code: 1, stdout: "", stderr: "Doppler Error: you must provide a token", timedOut: false } }),
      );
      expect(find(signedOut, "doppler").state).toBe("not-connected");
      const down = await connectorStatuses({ root: ROOT }, deps({ config: doppler, doppler: { code: null, stdout: "", stderr: "", timedOut: true } }));
      expect(find(down, "doppler").state).toBe("unknown");
    });

    const onePassword = config({ secrets: { runner: "1password", vault: "acme-vault", item: "acme-app", withhold: [] } });

    it("leaves 1Password not chosen, without running op, unless the runner is 1password", async () => {
      const fake = deps({ config: doppler });
      const report = await connectorStatuses({ root: ROOT }, fake);
      expect(find(report, "1password")).toMatchObject({ state: "not-connected", as: null, builtin: false });
      expect(find(report, "1password").detail).toContain("not chosen: the project's secrets runner is doppler");
      expect(fake.calls.filter((argv) => argv[0] === "op")).toEqual([]);
    });

    it("connects 1Password as the signed-in account, asking op only who is signed in", async () => {
      const fake = deps({ config: onePassword, op: ok(JSON.stringify({ email: "ops@example.org", url: "acme.1password.com", user_uuid: "U1" })) });
      const report = await connectorStatuses({ root: ROOT }, fake);
      expect(find(report, "1password")).toMatchObject({ state: "connected", as: "ops@example.org · acme.1password.com" });
      expect(find(report, "1password").detail).toBe("the project's secrets come from 1Password (acme-vault/acme-app) and op is signed in");
      expect(fake.calls.filter((argv) => argv[0] === "op")).toEqual([["op", "whoami", "--format", "json"]]);
      expect(find(report, "doppler").state).toBe("not-connected");
    });

    it("connects 1Password through the desktop app when whoami says signed out but the vault list answers", async () => {
      const signedOut = { code: 1, stdout: "", stderr: "[ERROR] account is not signed in", timedOut: false };
      const fake = deps({
        config: onePassword,
        op: (argv) => (argv[1] === "vault" ? ok(JSON.stringify([{ id: "v1", name: "acme-vault" }])) : signedOut),
      });
      const report = await connectorStatuses({ root: ROOT }, fake);
      expect(find(report, "1password")).toMatchObject({ state: "connected", as: null });
      expect(find(report, "1password").detail).toBe("the project's secrets come from 1Password (acme-vault/acme-app) and op answers through the desktop app");
      expect(fake.calls.filter((argv) => argv[0] === "op")).toEqual([
        ["op", "whoami", "--format", "json"],
        ["op", "vault", "list", "--format", "json"],
      ]);
      // Both refused: still signed out, and nothing else is asked.
      const neither = deps({ config: onePassword, op: signedOut });
      expect(find(await connectorStatuses({ root: ROOT }, neither), "1password").state).toBe("not-connected");
      expect(neither.calls.filter((argv) => argv[0] === "op")).toEqual([
        ["op", "whoami", "--format", "json"],
        ["op", "vault", "list", "--format", "json"],
      ]);
    });

    it("reads a signed-out op as not connected, any other failure and bad JSON as unknown", async () => {
      const signedOut = await connectorStatuses(
        { root: ROOT },
        deps({ config: onePassword, op: { code: 1, stdout: "", stderr: "[ERROR] You are not currently signed in. Please run `op signin --help` for instructions", timedOut: false } }),
      );
      expect(find(signedOut, "1password").state).toBe("not-connected");
      expect(find(signedOut, "1password").detail).toContain("1Password is not signed in on this host (");
      const expired = await connectorStatuses({ root: ROOT }, deps({ config: onePassword, op: { code: 1, stdout: "", stderr: "[ERROR] session expired", timedOut: false } }));
      expect(find(expired, "1password").state).toBe("not-connected");
      const locked = await connectorStatuses({ root: ROOT }, deps({ config: onePassword, op: { code: 1, stdout: "", stderr: "[ERROR] account is not signed in", timedOut: false } }));
      expect(find(locked, "1password").state).toBe("not-connected");
      const down = await connectorStatuses({ root: ROOT }, deps({ config: onePassword, op: { code: null, stdout: "", stderr: "", timedOut: true } }));
      expect(find(down, "1password").state).toBe("unknown");
      expect(find(down, "1password").detail).toContain("op whoami failed: op did not answer within");
      const missing = await connectorStatuses({ root: ROOT }, deps({ config: onePassword }));
      expect(find(missing, "1password").state).toBe("unknown");
      const garbled = await connectorStatuses({ root: ROOT }, deps({ config: onePassword, op: ok("not json") }));
      expect(find(garbled, "1password")).toMatchObject({ state: "unknown", as: null });
    });

    it("hands the secret source the 1Password vault and item, and empty ones for any other runner", async () => {
      const fake = deps({ config: onePassword, op: ok(JSON.stringify({ email: "ops@example.org" })) });
      await connectorStatuses({ root: ROOT }, fake);
      expect(fake.sourceEnvs[0]).toMatchObject({ RALPH_SECRETS_VAULT: "acme-vault", RALPH_SECRETS_ITEM: "acme-app", RALPH_SECRETS_PROJECT: "" });
      const other = deps({ config: doppler });
      await connectorStatuses({ root: ROOT }, other);
      expect(other.sourceEnvs[0]).toMatchObject({ RALPH_SECRETS_VAULT: "", RALPH_SECRETS_ITEM: "" });
    });
  });

  describe("onePasswordAccount", () => {
    it("names the email, with the sign-in address when op gives one", () => {
      expect(onePasswordAccount(JSON.stringify({ email: "ops@example.org" }))).toBe("ops@example.org");
      expect(onePasswordAccount(JSON.stringify({ email: "ops@example.org", url: "https://acme.1password.com" }))).toBe("ops@example.org · https://acme.1password.com");
    });

    it("is null when the JSON is not an account", () => {
      expect(onePasswordAccount("not json")).toBeNull();
      expect(onePasswordAccount("null")).toBeNull();
      expect(onePasswordAccount(JSON.stringify({ email: "" }))).toBeNull();
      expect(onePasswordAccount(JSON.stringify({ url: "acme.1password.com" }))).toBeNull();
    });
  });

  it("connects Qodo when the prompt fragment runs qodo-review.ts", async () => {
    const report = await connectorStatuses({ root: ROOT }, deps({ fragment: "Run `bun $RALPH_HOME/qodo-review.ts` on every PR." }));
    expect(find(report, "qodo")).toMatchObject({ state: "connected", as: null });
  });

  it("reads Qodo switched off in the config as not chosen, when the fragment has the step", async () => {
    const report = await connectorStatuses(
      { root: ROOT },
      deps({ config: config({ qodo: { enabled: false } }), fragment: "Run `bun $RALPH_HOME/qodo-review.ts` on every PR." }),
    );
    expect(find(report, "qodo")).toEqual(
      expect.objectContaining({
        state: "not-connected",
        as: null,
        detail: `${NOT_CHOSEN_PREFIX}the project's config turns Qodo's review wait off (qodo.enabled is false)`,
      }),
    );
  });

  it("says a fragment without the Qodo step does not mention qodo-review.ts", async () => {
    const report = await connectorStatuses({ root: ROOT }, deps({ fragment: "No review step here." }));
    expect(find(report, "qodo").detail).toContain(QODO_NO_STEP);
  });

  it("names the missing Qodo step over the switch: a fragment without it is a prompt edit even with qodo.enabled false", async () => {
    const report = await connectorStatuses({ root: ROOT }, deps({ config: config({ qodo: { enabled: false } }), fragment: "No review step here." }));
    expect(find(report, "qodo")).toMatchObject({ state: "not-connected", as: null });
    expect(find(report, "qodo").detail).toContain(QODO_NO_STEP);
    expect(find(report, "qodo").detail).not.toContain("qodo.enabled");
  });
});
