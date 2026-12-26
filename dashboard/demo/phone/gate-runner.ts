/**
 * A gate runner for the Gates page (#1041), put in front of the demo's reads.
 * Handed to `addInitScript`, so self-contained. The demo puts its own `fetch`
 * on the window as it boots, so that one is wrapped.
 */
export function fakeGateRunner(how: "ended at test" | "none yet" | "refused"): void {
  type Step = { gate: string; command: string; state: string; startedAt: string | null; durationMs: number | null; exitCode: number | null };
  type Run = Omit<Step, "startedAt"> & { startedAt: string; output: string; truncated: boolean; limitMs: number; error: null; sequence?: Step[] };
  const names = ["typecheck", "lint", "test", "test-e2e", "build"];
  const now = (): string => new Date().toISOString();
  const step = (gate: string, state: string): Step => {
    const over = state !== "running" && state !== "queued" && state !== "skipped";
    return { gate, command: "", state, startedAt: over || state === "running" ? now() : null, durationMs: over ? 21_000 : null, exitCode: state === "passed" ? 0 : state === "failed" ? 1 : null };
  };
  const runOf = (gate: string, state: string, output: string, sequence?: Step[]): Run => ({ ...step(gate, state), startedAt: now(), output, truncated: false, limitMs: 600_000, error: null, ...(sequence && { sequence }) });
  const long = Array.from({ length: 60 }, (_, line) => `src/checkout/totals-${line}.test.ts > applies the discount once: ${"x".repeat(line % 3 === 0 ? 90 : 5)}`).join("\n");
  let run: Run | null =
    how === "ended at test" ? runOf("test", "failed", `${long}\nerror: exited with code 1`, names.map((name, at) => step(name, at < 2 ? "passed" : at === 2 ? "failed" : "skipped"))) : null;
  let current = window.fetch;
  Object.defineProperty(window, "fetch", {
    configurable: true,
    get: () => current,
    set: (answered: typeof window.fetch) => {
      current = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
        const asked = /settings\/gates\/(run|stop)$/.exec(pathname)?.[1];
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        if (asked === undefined || (how === "refused" && method !== "GET")) return answered(input, init);
        if (method !== "GET") {
          if (asked === "stop") {
            if (run !== null) run = runOf(run.gate, "stopped", "", run.sequence?.map((each) => step(each.gate, each.state === "running" ? "stopped" : "skipped")));
          } else {
            const body = JSON.parse(String(init?.body)) as { gate?: string };
            run = body.gate === undefined ? runOf(names[0]!, "running", "", names.map((name, at) => step(name, at === 0 ? "running" : "queued"))) : runOf(body.gate, "running", "");
          }
        }
        return Response.json(asked === "stop" ? { stopped: true, run } : { run });
      }) as typeof window.fetch;
    },
  });
}
