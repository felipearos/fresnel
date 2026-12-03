// @vitest-environment node
/**
 * Create with agent chats (#167), driven against real child processes.
 *
 * `claude` is a shell script on disk that records its argv, its stdin and the
 * directory it ran in, so "the turn runs in the connector's worktree, under
 * the orchestrator's rails, on a fresh session" is checked by reading what the
 * process actually saw. The redactor is `cat`.
 */
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  CHAT_COMMAND,
  ChatError,
  ChatSessions,
  createArgs,
  createDenies,
  createEnv,
  createSandboxSettings,
  createSettings,
  CREATE_UNSANDBOXED,
  chatTmpDir,
  ORCHESTRATOR_SETTINGS,
  SANDBOX,
  sandboxEnv,
  type SandboxRoots,
  type ChatEvent,
  type ChatLineup,
} from "./chat";
import { CONNECTOR_ADR } from "./chat-connector-seed";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs Create with agent chat turns through real child processes");

const ID = "0123abcd-ffff-4fff-8fff-0123456789ab";

const scratch: string[] = [];
const sessions: ChatSessions[] = [];

afterEach(() => {
  sessions.splice(0).forEach((chats) => chats.stopAll());
  scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ralph-chat-create-"));
  scratch.push(dir);
  return dir;
}

function script(dir: string, name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** A `claude` that records its argv, stdin and `pwd`, and answers under the id it was given. */
function fakeClaude(dir: string): {
  bin: string;
  argvDir: string;
  turns: () => number;
  argvOf: (turn: number) => string[];
  stdinOf: (turn: number) => string;
  pwdOf: (turn: number) => string;
} {
  const argvDir = join(dir, "argv");
  mkdirSync(argvDir, { recursive: true });
  const bin = script(
    dir,
    "claude",
    [
      `args_file="$(printf '%s/argv-%03d' "$ARGV_DIR" "$(ls "$ARGV_DIR" | grep -c '^argv-[0-9]*$')")"`,
      'pwd -P > "${args_file}.pwd"',
      'cat > "${args_file}.stdin"',
      'resume=""; prev=""',
      'for a in "$@"; do',
      '  [ "$prev" = --resume ] && resume="$a"',
      '  prev="$a"',
      'done',
      'id="${resume:-fresh-session}"',
      'printf \'{"type":"system","subtype":"init","session_id":"%s"}\\n\' "$id"',
      'printf \'{"type":"assistant","text":"answered"}\\n\'',
      // Written last: the argv file's presence means the turn's records are whole.
      'printf "%s\\n" "$@" > "$args_file"',
    ].join("\n"),
  );
  const names = (): string[] =>
    readdirSync(argvDir)
      .filter((name) => /^argv-\d+$/.test(name))
      .sort();
  const nameOf = (turn: number): string => {
    const name = names()[turn];
    if (name === undefined) throw new Error(`no turn ${turn}`);
    return join(argvDir, name);
  };
  return {
    bin,
    argvDir,
    turns: () => names().length,
    argvOf: (turn) => readFileSync(nameOf(turn), "utf8").trimEnd().split("\n"),
    stdinOf: (turn) => readFileSync(`${nameOf(turn)}.stdin`, "utf8"),
    pwdOf: (turn) => readFileSync(`${nameOf(turn)}.pwd`, "utf8").trim(),
  };
}

/** The fixture rails: its own denies, which a Create turn's settings keep. */
const RAILS_DENY = ["Bash(git push --force *)", "Bash(git push --force:*)"];
const RAILS = JSON.stringify({ model: "fixture", permissions: { deny: RAILS_DENY, allow: ["Read"] } });

/** The `--settings` JSON a turn's argv carries, parsed. */
function settingsOf(argv: string[]): { permissions: { deny: string[] } } & Record<string, unknown> {
  const at = argv.indexOf("--settings");
  expect(at).toBeGreaterThan(-1);
  return JSON.parse(argv[at + 1]!) as { permissions: { deny: string[] } } & Record<string, unknown>;
}

interface Rig {
  chats: ChatSessions;
  claude: ReturnType<typeof fakeClaude>;
  harness: string;
  root: string;
  made: { harness: string; dir: string; branch: string }[];
  /** What each turn's `claude` was handed: its sandbox env and its kind. */
  spawned: { sandbox: Record<string, string>; kind: string | undefined }[];
}

function rig(
  options: {
    lineup?: ChatLineup;
    /** The rails file's text; `false` writes none. */
    rails?: string | false;
    worktree?: "ok" | "reject" | "absent";
    /** The CLI refuses to start without its sandbox, as `failIfUnavailable` makes it. */
    noSandbox?: boolean;
  } = {},
): Rig {
  const dir = scratchDir();
  const claude = fakeClaude(dir);
  const harness = join(dir, "harness");
  mkdirSync(join(harness, "runners"), { recursive: true });
  if (options.rails !== false) writeFileSync(join(harness, ORCHESTRATOR_SETTINGS), options.rails ?? RAILS);
  const root = join(dir, "connectors");
  mkdirSync(root, { recursive: true });
  const made: Rig["made"] = [];
  const lineup = options.lineup ?? { model: "claude-test-model", effort: "high", why: null };
  const worktree = options.worktree ?? "ok";
  const spawned: Rig["spawned"] = [];
  const chats = new ChatSessions({
    claude: (args, cwd, _mode, sandbox, kind) => {
      spawned.push({ sandbox, kind });
      return options.noSandbox === true
        ? spawn("bash", ["-c", "cat >/dev/null; echo 'Error: sandbox required but unavailable' >&2; exit 1"], { cwd, stdio: ["pipe", "pipe", "pipe"] })
        : spawn(claude.bin, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ARGV_DIR: claude.argvDir } });
    },
    redactor: () => spawn("cat", [], { stdio: ["pipe", "pipe", "pipe"] }),
    harness,
    newId: () => ID,
    connectorRoot: root,
    toolRoots: ["/home/acme/.bun"],
    lineup: async () => lineup,
    ...(worktree === "absent"
      ? {}
      : {
          connectorWorktree: async (input: { harness: string; dir: string; branch: string }): Promise<void> => {
            made.push(input);
            if (worktree === "reject") throw new Error("fatal: a branch named 'connector/acme-crm-0123abcd' already exists");
            // `git clone` makes the directory, and with it the parent the
            // chat's transcript is appended in.
            mkdirSync(input.dir, { recursive: true });
          },
        }),
  });
  sessions.push(chats);
  return { chats, claude, harness, root, made, spawned };
}

/** Wait for the chat to settle, or for it to be withheld. */
async function settled(chats: ChatSessions, id: string): Promise<ChatEvent[]> {
  for (let after = 0; ; ) {
    const page = await chats.waitSince(id, after, 5_000);
    after = page.next;
    if (page.status !== "running") return chats.view(id).events;
    if (page.events.length === 0) throw new Error("the turn never finished");
  }
}

async function refusal(run: () => unknown): Promise<ChatError> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(ChatError);
    return error as ChatError;
  }
  throw new Error("expected a ChatError");
}

describe("starting a Create with agent chat", () => {
  it("makes the connector's worktree on its own branch and answers with the create record", async () => {
    const { chats, harness, root, made } = rig();
    const started = await chats.startCreate("Acme CRM", "error-monitoring");

    const worktree = join(root, "acme-crm-0123abcd");
    expect(started.id).toBe(ID);
    expect(started.session).toBeNull();
    expect(started.create).toEqual({
      app: "Acme CRM",
      slot: "error-monitoring",
      title: expect.stringContaining("Acme CRM"),
      branch: "connector/acme-crm-0123abcd",
      worktree,
      model: "claude-test-model",
      effort: "high",
    });
    expect(started.outline).toHaveLength(1);
    expect(started.outline[0]!.section).toBe("connector");
    expect(made).toEqual([{ harness, dir: worktree, branch: "connector/acme-crm-0123abcd" }]);
  });

  it.each([
    ["names no model", { model: null, effort: null, why: "the lineup names no orchestrator model" }, "names no orchestrator model"],
    ["runs on another runner", { model: null, effort: null, why: "the lineup's default orchestrator runs on codex, and the chat runs claude" }, "codex"],
    ["cannot be read", { model: null, effort: null, why: "the lineup could not be read: exit 1" }, "could not be read"],
  ])("is refused, making no clone and no chat, when the lineup %s", async (_what, lineup, why) => {
    const { chats, made, claude } = rig({ lineup });
    const error = await refusal(() => chats.startCreate("Acme CRM", "ci"));
    expect([error.status, error.name]).toEqual([409, "LineupUnavailable"]);
    expect(error.message).toContain(why);
    expect(made).toEqual([]);
    expect(() => chats.view(ID)).toThrow();
    expect(claude.turns()).toBe(0);
  });

  it("leaves no chat behind when the worktree cannot be made", async () => {
    const { chats } = rig({ worktree: "reject" });
    const error = await refusal(() => chats.startCreate("Acme CRM", "error-monitoring"));
    expect([error.status, error.name]).toEqual([502, "WorktreeFailed"]);
    expect(error.message).toContain("already exists");
    expect(() => chats.view(ID)).toThrow();
  });

  it("is refused when the dashboard cannot make a worktree", async () => {
    const { chats } = rig({ worktree: "absent" });
    const error = await refusal(() => chats.startCreate("Acme CRM", "error-monitoring"));
    expect([error.status, error.name]).toEqual([409, "CreateUnavailable"]);
  });
});

describe("a Create with agent chat's turns", () => {
  it("runs a fresh session under the orchestrator's rails in the connector's worktree, then resumes it", async () => {
    const { chats, claude, harness, spawned } = rig();
    const started = await chats.startCreate("Acme CRM", "error-monitoring");
    const create = started.create!;

    chats.send(started.id, "build it for our API v2");
    await settled(chats, started.id);

    const first = claude.argvOf(0);
    expect(first[0]).toBe("-p");
    // Sandboxed around the clone, whose `.git` is inside it.
    const roots: SandboxRoots = {
      worktree: create.worktree,
      harness,
      gitDirs: { own: null, common: null },
      tmp: chatTmpDir(started.id),
      tools: ["/home/acme/.bun"],
    };
    const settings = createSettings(RAILS, roots, create.branch);
    expect(first.slice(1)).toEqual(createArgs(create, settings));
    expect(first.slice(1)).toEqual([...CHAT_COMMAND.create, "--settings", settings, "--model", "claude-test-model", "--effort", "high"]);
    // The rails' own denies and every Create deny, as one JSON string.
    const deny = settingsOf(first).permissions.deny;
    for (const rule of [...RAILS_DENY, ...createDenies(harness)]) expect(deny).toContain(rule);
    expect(first).toContain("--strict-mcp-config");
    for (const flag of ["--resume", "--fork-session", "--tools", "--allowedTools"]) expect(first).not.toContain(flag);
    expect(settingsOf(first).sandbox).toEqual(createSandboxSettings(roots, create.branch));
    // The runner lays `createEnv` under this; the sandbox's own needs go over it.
    expect(spawned[0]).toEqual({ sandbox: sandboxEnv(roots), kind: "create" });

    // The worktree, not the harness: nothing the agent writes is live before its PR merges.
    expect(claude.pwdOf(0)).toBe(realpathSync(create.worktree));
    expect(claude.pwdOf(0)).not.toBe(realpathSync(harness));

    const stdin = claude.stdinOf(0);
    expect(stdin).toContain(CONNECTOR_ADR);
    // The seed names the one command the sandbox lets out, exactly as excluded.
    const push = CREATE_UNSANDBOXED(harness, create.worktree, create.branch)[0]!;
    expect(push).toBe(`${harness}/dashboard/connector-push.sh ${create.worktree} ${create.branch}`);
    expect(stdin).toContain(`\`${push}\``);
    expect(stdin.indexOf("build it for our API v2")).toBeGreaterThan(stdin.indexOf(push));
    expect(stdin.trimEnd().endsWith("build it for our API v2")).toBe(true);

    // Beside the worktree, never in it: the agent's own suite guards `.ralph/`.
    const transcript = chats.view(started.id).transcript;
    expect(transcript).toBe(`${create.worktree}.chat-${started.id}.jsonl`);
    expect(transcript.startsWith(`${create.worktree}/`)).toBe(false);
    expect(readFileSync(transcript, "utf8")).toContain("answered");

    chats.send(started.id, "now open the PR");
    await settled(chats, started.id);
    const second = claude.argvOf(1);
    expect(second.slice(second.indexOf("--resume"), second.indexOf("--resume") + 2)).toEqual(["--resume", "fresh-session"]);
    expect(second).not.toContain("--fork-session");
    expect(claude.stdinOf(1)).not.toContain(CONNECTOR_ADR);
    expect(settingsOf(second).permissions.deny).toEqual(settingsOf(first).permissions.deny);
    expect(settingsOf(second).sandbox).toEqual(settingsOf(first).sandbox);
  });

  it("withholds the chat when the CLI refuses to start without its sandbox", async () => {
    const { chats } = rig({ noSandbox: true });
    const started = await chats.startCreate("Acme CRM", "error-monitoring");

    chats.send(started.id, "go");
    const events = await settled(chats, started.id);

    expect(chats.view(started.id).status).toBe("withheld");
    const withheld = events.filter((event) => event.kind === "withheld");
    expect(withheld).toHaveLength(1);
    expect(withheld[0]!.text).toContain("OS sandbox is unavailable");
  });

  it("withholds the turn, and never runs claude, when the orchestrator's rails cannot be read", async () => {
    const { chats, claude } = rig({ rails: false });
    const started = await chats.startCreate("Acme CRM", "error-monitoring");

    chats.send(started.id, "go");
    const events = await settled(chats, started.id);

    expect(chats.view(started.id).status).toBe("withheld");
    const withheld = events.filter((event) => event.kind === "withheld");
    expect(withheld).toHaveLength(1);
    expect(withheld[0]!.text).toContain("runners/claude-orchestrator-settings.json");
    expect(claude.turns()).toBe(0);
  });

  it.each([
    ["is not JSON", "{"],
    ["holds no permissions.deny list", JSON.stringify({ permissions: {} })],
  ])("withholds the turn, and never runs claude, when the rails file %s", async (_what, rails) => {
    const { chats, claude } = rig({ rails });
    const started = await chats.startCreate("Acme CRM", "error-monitoring");

    chats.send(started.id, "go");
    const events = await settled(chats, started.id);

    expect(chats.view(started.id).status).toBe("withheld");
    const withheld = events.filter((event) => event.kind === "withheld");
    expect(withheld).toHaveLength(1);
    expect(withheld[0]!.text).toContain("runners/claude-orchestrator-settings.json");
    expect(claude.turns()).toBe(0);
  });
});

describe("a Create with agent turn's rails and environment", () => {
  it("denies edits under the harness and merging, queueing or reviewing its own PR", () => {
    expect(createDenies("/h")).toEqual([
      "Edit(//h/**)",
      "Write(//h/**)",
      "NotebookEdit(//h/**)",
      "Bash(gh pr merge *)",
      "Bash(gh pr merge:*)",
      "Bash(gh pr comment *)",
      "Bash(gh pr comment:*)",
      "Bash(gh pr review *)",
      "Bash(gh pr review:*)",
      "Bash(gh issue comment *)",
      "Bash(gh issue comment:*)",
      "Bash(gh api *)",
      "Bash(gh api:*)",
      "Bash(git push origin main *)",
      "Bash(git push origin main:*)",
      "Bash(git push origin HEAD:main *)",
      "Bash(git push origin HEAD:main:*)",
      "Bash(git push --force *)",
      "Bash(git push --force:*)",
      "Bash(git push -f *)",
      "Bash(git push -f:*)",
      "Bash(git push origin + *)",
      "Bash(git push origin +:*)",
      "Bash(git push *:main)",
    ]);
    expect(createDenies("/h/")).toEqual(createDenies("/h"));
  });

  /** A Create chat's clone: its `.git` is inside it. */
  const ROOTS: SandboxRoots = {
    worktree: "/c/acme-crm-0123abcd",
    harness: "/h",
    gitDirs: { own: null, common: null },
    tmp: "/tmp/ralph-chat-c1",
    tools: ["/home/acme/.bun"],
  };
  const BRANCH = "connector/acme-crm-0123abcd";

  it("adds the Create denies and the sandbox to the rails and keeps every other key", () => {
    const settings = JSON.parse(createSettings(RAILS, ROOTS, BRANCH)) as Record<string, unknown> & {
      permissions: { deny: string[]; allow: string[]; blockReadsOutsideWorkingDirectories: boolean };
    };
    expect(settings.model).toBe("fixture");
    expect(settings.permissions.allow).toEqual(["Read"]);
    expect(settings.permissions.deny).toEqual([...RAILS_DENY, ...createDenies("/h")]);
    expect(settings.permissions.blockReadsOutsideWorkingDirectories).toBe(true);
    expect(settings.sandbox).toEqual(createSandboxSettings(ROOTS, BRANCH));
  });

  it("sandboxes the turn: fail closed, no network, no write to the harness", () => {
    expect(createSandboxSettings(ROOTS, BRANCH)).toEqual({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: false,
      excludedCommands: [`/h/dashboard/connector-push.sh /c/acme-crm-0123abcd ${BRANCH}`],
      filesystem: {
        denyRead: [...SANDBOX.denyRead],
        allowRead: ["/c/acme-crm-0123abcd", "/h", "/tmp/ralph-chat-c1", "/home/acme/.bun"],
        allowWrite: ["/tmp/ralph-chat-c1"],
        // The harness keeps the push script trusted; the clone's `.git` is
        // the agent's, as nothing outside the sandbox reads it as a repository.
        denyWrite: ["/h"],
      },
      network: { allowedDomains: [] },
    });
  });

  it("lets exactly one command out of the sandbox: the harness's push script, pinned to the chat's clone and branch, with no wildcard", () => {
    const out = CREATE_UNSANDBOXED("/h", "/c/acme-crm-0123abcd", BRANCH);
    expect(out).toEqual([`/h/dashboard/connector-push.sh /c/acme-crm-0123abcd ${BRANCH}`]);
    for (const command of out) {
      expect(command).not.toContain("*");
      expect(command).not.toMatch(/merge|api|--body-file|main:/);
    }
  });

  it("throws on rails that are not JSON or hold no deny list of strings", () => {
    expect(() => createSettings("{", ROOTS, BRANCH)).toThrow();
    expect(() => createSettings(JSON.stringify({ permissions: {} }), ROOTS, BRANCH)).toThrow(ORCHESTRATOR_SETTINGS);
    expect(() => createSettings(JSON.stringify({ permissions: { deny: [1] } }), ROOTS, BRANCH)).toThrow(ORCHESTRATOR_SETTINGS);
  });

  it("keeps only the allowlisted names of the environment", () => {
    const env = createEnv({
      GH_TOKEN: "t",
      SENTRY_AUTH_TOKEN: "t",
      DOPPLER_TOKEN: "t",
      OPENAI_API_KEY: "t",
      MY_SECRET: "t",
      DATABASE_URL: "postgres://u:pw@db/acme",
      SUPABASE_SERVICE_ROLE_KEY: "t",
      PATH: "/usr/bin",
      HOME: "/home/acme",
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
      XDG_CONFIG_HOME: "/home/acme/.config",
      CLAUDE_CONFIG_DIR: "/home/acme/.claude-work",
      UNSET: undefined,
    });
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/acme",
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
      XDG_CONFIG_HOME: "/home/acme/.config",
      CLAUDE_CONFIG_DIR: "/home/acme/.claude-work",
    });
  });
});

describe("a Create with agent chat has no loop", () => {
  it("refuses a mode switch, Stop & fix and the handback draft", async () => {
    const { chats } = rig();
    const started = await chats.startCreate("Acme CRM", "error-monitoring");
    for (const step of [
      () => chats.setMode(started.id, "fix", "the operator asked"),
      () => chats.beginStop(started.id),
      () => chats.draft(started.id),
    ]) {
      const error = await refusal(step);
      expect([error.status, error.name]).toEqual([409, "CreateChat"]);
    }
  });
});
