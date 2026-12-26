/** The sends of the actions in Evals' sheets: on a run and its cases (#1053), a waiting run, a proposal, a suggested PR (#1055). */
import { useRef, useState } from "react";

import { useCommand } from "./command";
import type { CommandError, CommandPath, Result } from "./command-model";

export interface HeldSend<T> {
  state: "idle" | "pending" | "queued";
  answer: Result<T | null, CommandError> | null;
}

const IDLE = { state: "idle", answer: null } as const;

/**
 * One command's sends, each under a key of its own (a run's folder, a case's
 * name under it, or the record's id), kept by the page: the sheet can be
 * closed, or on another run, when the answer comes.
 */
export function useRunSends<T>(route: CommandPath, onAnswer?: () => void) {
  const { disabled, why, send: post } = useCommand(route);
  const [held, setHeld] = useState<ReadonlyMap<string, HeldSend<T>>>(new Map());
  /** Off the state: a second tap comes before the page has drawn the first. */
  const inFlight = useRef(new Set<string>());
  const put = (key: string, next: HeldSend<T>) => setHeld((last) => new Map(last).set(key, next));
  const send = async (key: string, body: unknown): Promise<HeldSend<T>["answer"]> => {
    if (inFlight.current.has(key)) return null;
    inFlight.current.add(key);
    put(key, { state: "pending", answer: null });
    const answer = await post<T>(body, { onQueued: () => put(key, { state: "queued", answer: null }) });
    inFlight.current.delete(key);
    put(key, { state: "idle", answer });
    onAnswer?.();
    return answer;
  };
  /** Once an answer was read: kept, it would stand under what came after it, a "Stopped" under a run that goes again. */
  const forget = (key: string): void => {
    if (!inFlight.current.has(key)) put(key, IDLE);
  };
  /** The same for every key that starts so. */
  const forgetUnder = (start: string): void =>
    setHeld((last) => new Map([...last].filter(([key]) => !key.startsWith(start) || inFlight.current.has(key))));
  return { disabled, why, of: (key: string): HeldSend<T> => held.get(key) ?? IDLE, send, forget, forgetUnder };
}
