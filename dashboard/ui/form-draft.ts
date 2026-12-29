/**
 * The form draft session (#328) bound to React: one session per mount, fed by
 * the form's read and sending through its command. No rule lives here; the
 * session (`form-draft-session.ts`) holds them all and is tested without a DOM.
 * What a new form supplies is said there, on `FormFields`.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { CommandError, Result } from "./command-model";
import { createFormDraftSession, type DraftSnapshot, type FormDraftSession, type FormFields } from "./form-draft-session";
import type { Read } from "./query-reads";
import { holdDraft } from "./unsaved-text";

/**
 * The part of `useCommand`'s `Command` the session needs. Named by shape: the
 * root typecheck reads every `.ts` without JSX, so this file cannot import `command.tsx`.
 */
export interface DraftCommand {
  send(body: unknown): Promise<Result<unknown, CommandError>>;
}

export function useFormDraft<View, Form, Body, Answer>(
  fields: FormFields<View, Form, Body, Answer>,
  read: Read<View>,
  command: DraftCommand,
  refresh: () => void,
): { state: DraftSnapshot<Form>; session: FormDraftSession<View, Form, Body, Answer> } {
  // The session outlives renders; its deps call through refs so the newest send and refresh are used without rebuilding it.
  const commandRef = useRef(command);
  const refreshRef = useRef(refresh);
  commandRef.current = command;
  refreshRef.current = refresh;
  const [session] = useState(() =>
    createFormDraftSession(fields, {
      send: (body) => commandRef.current.send(body),
      refresh: () => refreshRef.current(),
      now: () => Date.now(),
    }),
  );
  const state = useSyncExternalStore(session.subscribe, session.snapshot);

  // Each settle of the read store is a new object, so this runs once per read.
  useEffect(() => {
    if (read.state === "ready") session.read(read.data);
    else if (read.state === "error") {
      // A failed poll over earlier data still seeds a form that has none, as the view did before the session.
      if (read.data !== null && session.snapshot().base === null) session.read(read.data);
      else session.readFailed();
    }
  }, [read, session]);

  // So a tapped alert does not move this window and lose them (#872).
  const unsent = state.dirty > 0;
  useEffect(() => (unsent ? holdDraft() : undefined), [unsent]);

  return { state, session };
}
