/**
 * A project's gate run (#690) as both widths of the Gates page hold it: the
 * latest run and its poll, and the two commands that start and stop one. What
 * a run says is decided in `gate-run-model.ts`.
 */
import { useCallback, useEffect, useState } from "react";

import type { GateRunAnswer, GateRunStopAnswer, GateRunView } from "../contracts";
import { isRemote } from "./api";
import { useCommand } from "./command";
import type { CommandError } from "./command-model";
import { readAnswer, settleWrite } from "./form-draft-session";
import { GATE_RUN_POLL_MS, gateRunAvailability, keepPolling } from "./gate-run-model";
import { gateRunUrl, ofRepo } from "./reads";

/**
 * The project's latest run, read once on open (a run started earlier or from
 * another tab shows) and again every couple of seconds while it is in flight.
 * Never on the remote page: the route is local-only there and answers 403.
 */
export function useGateRun(project: string, repo?: string) {
  const [run, setRun] = useState<GateRunView | null>(null);
  /** A read has answered: without a run, none has been started yet. */
  const [known, setKnown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const remote = isRemote();

  const read = useCallback(
    async (signal: AbortSignal) => {
      try {
        const response = await fetch(gateRunUrl(project) + ofRepo(repo), { signal, cache: "no-store" });
        if (!response.ok) {
          setProblem(`The last run could not be read (HTTP ${response.status})`);
          return;
        }
        const body = (await response.json()) as Partial<GateRunAnswer> | null;
        setRun(body?.run ?? null);
        setKnown(true);
        setProblem(null);
      } catch (error) {
        // An unmount aborts the read; that is not a problem worth showing.
        if (signal.aborted) return;
        setProblem(`The last run could not be read: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    [project, repo],
  );

  useEffect(() => {
    if (remote) return;
    const controller = new AbortController();
    void read(controller.signal);
    return () => controller.abort();
  }, [remote, read]);

  const polling = !remote && keepPolling(run);
  useEffect(() => {
    if (!polling) return;
    const controller = new AbortController();
    const timer = setInterval(() => void read(controller.signal), GATE_RUN_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [polling, read]);

  // A read outside the poll, for a refusal: the run that caused it is one this
  // page has not seen yet (another tab started it), and reading it starts the poll.
  const refresh = useCallback(() => {
    if (remote) return;
    void read(new AbortController().signal);
  }, [remote, read]);

  return { run, setRun, known, problem, refresh };
}

export type GateRun = ReturnType<typeof useGateRun>;

/** The wall clock, ticking once a second while `on`: a running gate's timer. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/**
 * A gate run or stop answer: an object carrying `run`, the run as it stands or
 * null (no run in flight, a stop's ordinary answer). An answer with no `run` is no answer.
 */
const readGateRun = <T extends { run: GateRunView | null }>(value: unknown): T | null => {
  const answer = readAnswer<Partial<T>>(value);
  if (answer === null || !("run" in answer)) return null;
  // `typeof null` is "object" too: a null run is a readable answer.
  return typeof answer.run === "object" ? (answer as T) : null;
};

/** Starts and stops a run of the project's saved gates. */
export function useGateCommands(gateRun: GateRun, repo?: string) {
  const { run, setRun, refresh } = gateRun;
  const running = useCommand("/api/settings/gates/run");
  const stopping = useCommand("/api/settings/gates/stop");
  /** `gate`: whose start or stop it was, or null for a Run all. */
  const [refusal, setRefusal] = useState<{ of: "start" | "stop"; gate: string | null; error: CommandError } | null>(null);
  const options = repo === undefined ? {} : { params: { repo } };

  const start = async (body: { gate: string } | { all: true }) => {
    setRefusal(null);
    const result = await running.send<unknown>(body, options);
    // Refreshed whatever the answer: a refused start may be another tab's run, which must still be seen.
    const settled = settleWrite(result, readGateRun<GateRunAnswer>, refresh);
    if (settled === null) return;
    if (!settled.ok) {
      setRefusal({ of: "start", gate: "gate" in body ? body.gate : null, error: settled.error });
      return;
    }
    // The answer is the run as it started; the poll takes it from there.
    if (settled.answer.run !== null) setRun(settled.answer.run);
  };

  const stop = async () => {
    setRefusal(null);
    const result = await stopping.send<unknown>({}, options);
    // Refreshed whatever the answer: a refused or cancelled stop may still have landed.
    const settled = settleWrite(result, readGateRun<GateRunStopAnswer>, refresh);
    if (settled === null) return;
    if (!settled.ok) {
      setRefusal({ of: "stop", gate: run?.gate ?? null, error: settled.error });
      return;
    }
    // The run settles once its group is gone; the poll reads that.
    if (settled.answer.run !== null) setRun(settled.answer.run);
  };

  return {
    start,
    stop,
    stopping: stopping.pending,
    refusal,
    offered: gateRunAvailability(run, running),
    now: useNow(keepPolling(run)),
    /** Runs are local only: never on the remote page. */
    canRun: !running.disabled,
    inFlight: run !== null && run.state === "running",
  };
}
