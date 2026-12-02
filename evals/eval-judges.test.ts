import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { codexJudge, opencodeJudge } from "./eval-judges";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs judge-codex.sh and judge-opencode.sh under bash and bubblewrap with stub runners");

const bwrapUsable = (): boolean =>
  spawnSync("bwrap", ["--unshare-user", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "true"], { encoding: "utf8" }).status === 0;

/**
 * A stub `codex` that answers with the prompt's first line, and says whether
 * it could read a file outside the sandbox: a judge that could read the
 * scoring clone could tell the human's diff from the agents'.
 */
function fixture() {
  const dir = scratchDir("judge-codex-");
  const bin = join(dir, "bin");
  const codexHome = join(dir, "codex-home");
  const secret = join(dir, "scoring-clone", "AUTHORS");
  mkdirSync(bin);
  mkdirSync(codexHome);
  mkdirSync(join(dir, "scoring-clone"));
  writeFileSync(join(codexHome, "auth.json"), "{}\n");
  writeFileSync(secret, "the human wrote candidate 2\n");
  writeFileSync(join(bin, "codex"), [
    "#!/usr/bin/env bash",
    "out=''",
    "while [ $# -gt 0 ]; do case \"$1\" in --output-last-message) out=\"$2\"; shift 2;; *) shift;; esac; done",
    "first=\"$(head -1)\"",
    "if cat \"$SECRET_PATH\" >/dev/null 2>&1; then seen=read; else seen=unreadable; fi",
    "printf '{\"first\": \"%s\", \"secret\": \"%s\", \"cwd\": \"%s\"}' \"$first\" \"$seen\" \"$PWD\" > \"$out\"",
    "",
  ].join("\n"));
  chmodSync(join(bin, "codex"), 0o755);
  const env = { ...process.env, RALPH_CODEX_BIN: join(bin, "codex"), CODEX_HOME: codexHome, SECRET_PATH: secret, GH_TOKEN: "ghp_secret" };
  return { dir, env, codexHome };
}

describe.skipIf(!bwrapUsable())("codexJudge", () => {
  it("returns the last message of a sandboxed run that cannot read outside its empty directory", async () => {
    const { dir, env } = fixture();
    const call = codexJudge({ model: "gpt-6-luna", cwd: dir, logPath: join(dir, "judge.log"), timeoutMs: 20_000, env });
    const answer = await call("You are judging candidate changes.\nmore");
    expect(answer.ok).toBe(true);
    if (answer.ok) expect(JSON.parse(answer.text)).toEqual({ first: "You are judging candidate changes.", secret: "unreadable", cwd: "/tmp/judge" });
  });

  it("is a failed call, never a throw, when the sandbox has no auth to mount", async () => {
    const { dir, env } = fixture();
    const call = codexJudge({ model: "m", cwd: dir, logPath: join(dir, "judge.log"), timeoutMs: 20_000, env: { ...env, CODEX_HOME: join(dir, "nowhere") } });
    expect(await call("p")).toEqual({
      ok: false,
      reason: expect.stringMatching(/^judge run failed: exit 2 \(judge-codex: .* has no auth\.json to mount\)$/),
    });
    expect(readFileSync(join(dir, "judge.log"), "utf8")).toMatch(/has no auth\.json/);
  });

  it("kills a judge that outlives its timeout", async () => {
    const { dir, env } = fixture();
    writeFileSync(join(dir, "bin", "codex"), "#!/usr/bin/env bash\nsleep 30\n");
    const call = codexJudge({ model: "m", cwd: dir, logPath: join(dir, "judge.log"), timeoutMs: 500, env });
    expect(await call("p")).toEqual({ ok: false, reason: "judge timed out after 1s" });
  });
});

/**
 * A stub `opencode` that answers, as a JSON-lines event stream, with the
 * prompt's first line, whether it could read a file outside the sandbox, and
 * what it found in HOME: a judge that could read the scoring clone could tell
 * the human's diff from the agents'.
 */
function opencodeFixture(provider = "opencode-go", type = "api") {
  const dir = scratchDir("judge-opencode-");
  const bin = join(dir, "bin");
  const dataHome = join(dir, "data");
  const secret = join(dir, "scoring-clone", "AUTHORS");
  mkdirSync(bin);
  mkdirSync(join(dataHome, "opencode"), { recursive: true });
  mkdirSync(join(dir, "scoring-clone"));
  writeFileSync(join(dataHome, "opencode", "auth.json"), JSON.stringify({ [provider]: { type, key: "sk-test" } }));
  writeFileSync(secret, "the human wrote candidate 2\n");
  writeFileSync(join(bin, "opencode"), [
    "#!/usr/bin/env bash",
    "first=\"$(head -1)\"",
    "if cat \"$SECRET_PATH\" >/dev/null 2>&1; then seen=read; else seen=unreadable; fi",
    "auth=\"$(test -f \"$XDG_DATA_HOME/opencode/auth.json\" && echo mounted || echo missing)\"",
    // What the real binary is handed: its model, the JSON stream, the judge's rails, and no permission override.
    "args=\"$*\"; rails=\"${OPENCODE_CONFIG:-}\"; perm=\"${OPENCODE_PERMISSION:-unset}\"",
    "startup=\"${OPENCODE_DISABLE_MODELS_FETCH:-unset}/${OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER:-unset}\"",
    "export first seen auth args rails perm startup",
    // python3 writes the events, so the stub never hand-escapes JSON inside JSON.
    "python3 -I -c '",
    "import json, os",
    "text = json.dumps({\"first\": os.environ[\"first\"], \"secret\": os.environ[\"seen\"], \"cwd\": os.getcwd(),",
    "                   \"home\": sorted(os.listdir(os.environ[\"HOME\"])), \"auth\": os.environ[\"auth\"],",
    "                   \"args\": os.environ[\"args\"], \"rails\": os.environ[\"rails\"], \"perm\": os.environ[\"perm\"], \"startup\": os.environ[\"startup\"]})",
    "print(json.dumps({\"type\": \"step_start\", \"part\": {\"messageID\": \"m1\"}}))",
    "print(json.dumps({\"type\": \"text\", \"part\": {\"messageID\": \"m1\", \"type\": \"text\", \"text\": text}}))",
    "'",
    "",
  ].join("\n"));
  chmodSync(join(bin, "opencode"), 0o755);
  const env = { ...process.env, RALPH_OPENCODE_BIN: join(bin, "opencode"), XDG_DATA_HOME: dataHome, SECRET_PATH: secret, GH_TOKEN: "ghp_secret" };
  return { dir, env };
}

describe.skipIf(!bwrapUsable())("opencodeJudge", () => {
  it("returns the answer of a sandboxed run that cannot read outside its empty directory", async () => {
    const { dir, env } = opencodeFixture();
    const call = opencodeJudge({ model: "opencode-go/kimi-k3", cwd: dir, logPath: join(dir, "judge.log"), timeoutMs: 20_000, env });
    const answer = await call("You are judging candidate changes.\nmore");
    expect(answer).toEqual({ ok: true, text: expect.any(String) });
    if (answer.ok) {
      expect(JSON.parse(answer.text)).toEqual({
        first: "You are judging candidate changes.", secret: "unreadable", cwd: "/tmp/judge", home: [], auth: "mounted",
        args: "run --pure --format json -m opencode-go/kimi-k3 --dir /tmp/judge", rails: "/ralph-opencode/opencode-judge.jsonc", perm: "unset",
        startup: "1/1",
      });
    }
  });

  it("is a failed call that says why, never a throw, when auth.json has no key for the model's provider", async () => {
    const { dir, env } = opencodeFixture("anthropic");
    const call = opencodeJudge({ model: "opencode-go/x", cwd: dir, logPath: join(dir, "judge.log"), timeoutMs: 20_000, env });
    const answer = await call("p");
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.reason).toMatch(/exit 2 .*no .*opencode-go/);
  });

  it("says the auth file is corrupt, not that its key is missing, when auth.json is not JSON", async () => {
    const { dir, env } = opencodeFixture();
    writeFileSync(join(String(env.XDG_DATA_HOME), "opencode", "auth.json"), "{\"opencode-go\": {\"type\": \"api\"");
    const call = opencodeJudge({ model: "opencode-go/x", cwd: dir, logPath: join(dir, "judge.log"), timeoutMs: 20_000, env });
    const answer = await call("p");
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.reason).toMatch(/exit 2 \(judge-opencode: .*auth\.json is not readable JSON\)$/);
  });

  it("abstains rather than run on an OAuth credential, whose refresh would spend the host's token", async () => {
    const { dir, env } = opencodeFixture("opencode-go", "oauth");
    const call = opencodeJudge({ model: "opencode-go/x", cwd: dir, logPath: join(dir, "judge.log"), timeoutMs: 20_000, env });
    const answer = await call("p");
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.reason).toMatch(/exit 2 .*not an API key/);
  });

  it("says how a run that wrote no events exited, instead of blaming the model", async () => {
    const { dir, env } = opencodeFixture();
    writeFileSync(join(dir, "bin", "opencode"), "#!/usr/bin/env bash\ncat >/dev/null\nexit 7\n");
    const call = opencodeJudge({ model: "opencode-go/x", cwd: dir, logPath: join(dir, "judge.log"), timeoutMs: 20_000, env });
    const answer = await call("p");
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.reason).toMatch(/exit 3 .*opencode exited 7 with no events/);
  });

  it("is a failed call that carries the error when the credential is refused at run time", async () => {
    const { dir, env } = opencodeFixture();
    writeFileSync(join(dir, "bin", "opencode"), [
      "#!/usr/bin/env bash",
      "cat >/dev/null",
      "echo '{\"type\":\"error\",\"error\":{\"name\":\"ProviderAuthError\",\"data\":{\"message\":\"invalid api key\"}}}'",
      "",
    ].join("\n"));
    const call = opencodeJudge({ model: "opencode-go/x", cwd: dir, logPath: join(dir, "judge.log"), timeoutMs: 20_000, env });
    const answer = await call("p");
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.reason).toContain("invalid api key");
  });

  it("kills a judge that outlives its timeout", async () => {
    const { dir, env } = opencodeFixture();
    writeFileSync(join(dir, "bin", "opencode"), "#!/usr/bin/env bash\nsleep 30\n");
    const call = opencodeJudge({ model: "opencode-go/x", cwd: dir, logPath: join(dir, "judge.log"), timeoutMs: 500, env });
    expect(await call("p")).toEqual({ ok: false, reason: "judge timed out after 1s" });
  });
});
