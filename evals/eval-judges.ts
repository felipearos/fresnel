/**
 * The judge calls a panel (#801) is built from: `claudeJudge` (#535) for the
 * Claude family, `codexJudge` for Codex and `opencodeJudge` for OpenCode, each
 * a no-tool or sandboxed call that reads the prompt on stdin and returns the
 * model's last message.
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { claudeJudge, type JudgeCall } from "../backtest/backtest-judge";
import type { JudgeRunner, JudgeSpec } from "./eval-panel";

const HERE = dirname(dirname(new URL(import.meta.url).pathname));

export interface JudgeCallOptions { cwd: string; logPath: string; timeoutMs: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal }

/**
 * One Codex judge through `evals/judge-codex.sh`, which runs it in bubblewrap over
 * an empty directory. No GitHub token reaches it, and it runs in its own
 * process group so a timeout or abort reaches everything it started.
 */
export function codexJudge(opts: JudgeCallOptions & { model: string; script?: string }): JudgeCall {
  return sandboxedJudge(opts.script ?? join(HERE, "evals/judge-codex.sh"), opts);
}

/**
 * One OpenCode judge through `evals/judge-opencode.sh`: the same bubblewrap wall over
 * an empty directory, with only OpenCode's auth.json mounted, and the same
 * contract as `codexJudge`. The model is `provider/model`, as OpenCode names it.
 */
export function opencodeJudge(opts: JudgeCallOptions & { model: string; script?: string }): JudgeCall {
  return sandboxedJudge(opts.script ?? join(HERE, "evals/judge-opencode.sh"), opts);
}

/** The scripts' own refusal, `judge-<runner>: <why>`, so an abstaining judge says why. */
function lastJudgeLine(stderr: string): string | null {
  const lines = stderr.split("\n").map((line) => line.trim()).filter((line) => /^judge-[\w-]+: /.test(line));
  return lines.at(-1) ?? null;
}

// Only the tail is kept: the refusal line is the script's last word, and a
// chatty event stream must not grow without bound in memory.
const STDERR_TAIL = 64 * 1024;

/**
 * Runs one `judge-<runner>.sh <model> <answer-file>` with the prompt on stdin.
 * Never throws: a spawn error, timeout, abort, non-zero exit or missing answer
 * is a failed call with its reason.
 */
function sandboxedJudge(script: string, opts: JudgeCallOptions & { model: string }): JudgeCall {
  return (prompt) => new Promise((done) => {
    const env: NodeJS.ProcessEnv = { ...(opts.env ?? process.env) };
    delete env.GH_TOKEN;
    delete env.GITHUB_TOKEN;
    mkdirSync(dirname(opts.logPath), { recursive: true });
    writeFileSync(opts.logPath, "");
    const scratch = mkdtempSync(join(tmpdir(), "judge-"));
    const answer = join(scratch, "answer.txt");
    let settled = false;
    let why: string | null = null;
    let stderr = "";
    const child = spawn("bash", [script, opts.model, answer], {
      cwd: opts.cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"],
    });
    const kill = (reason: string) => {
      why ??= reason;
      try { if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    };
    const timer = setTimeout(() => kill(`judge timed out after ${Math.round(opts.timeoutMs / 1000)}s`), opts.timeoutMs);
    const onAbort = () => kill("judge aborted");
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.signal?.aborted) onAbort();
    const finish = (result: Awaited<ReturnType<JudgeCall>>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      rmSync(scratch, { recursive: true, force: true });
      done(result);
    };
    // The event stream is diagnosis only; drained so a chatty child never blocks on a full pipe.
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => appendFileSync(opts.logPath, chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      appendFileSync(opts.logPath, chunk);
      stderr = (stderr + chunk).slice(-STDERR_TAIL);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
    child.on("error", (error) => finish({ ok: false, reason: `judge run failed: ${error.message}` }));
    child.on("close", (code) => {
      if (why !== null) return finish({ ok: false, reason: why });
      if (code !== 0) {
        const line = lastJudgeLine(stderr);
        // The judge's own line names its cause (a missing sandbox, a missing key, a corrupt auth file);
        // only an exit 2 with none falls back to the sandbox, the one cause every judge script shares.
        const detail = line !== null ? ` (${line})` : code === 2 ? " (no sandbox: see the judge log)" : "";
        return finish({ ok: false, reason: `judge run failed: exit ${code}${detail}` });
      }
      if (!existsSync(answer)) return finish({ ok: false, reason: "judge wrote no answer" });
      finish({ ok: true, text: readFileSync(answer, "utf8") });
    });
  });
}

/** The call for one judge on the panel, by its family. */
export type JudgeFactory = (spec: JudgeSpec, opts: JudgeCallOptions) => JudgeCall;

/** One call per runner a judge may be on: a runner eval-panel.ts lets judge with no entry here is a type error. */
const JUDGES: Record<JudgeRunner, (opts: JudgeCallOptions & { model: string }) => JudgeCall> = {
  claude: claudeJudge,
  opencode: opencodeJudge,
  codex: codexJudge,
};

export const productionJudge: JudgeFactory = (spec, opts) => JUDGES[spec.runner]({ ...opts, model: spec.model });
