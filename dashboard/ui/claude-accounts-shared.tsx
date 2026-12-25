/**
 * What the drawings of the Claude accounts share (#1043): the command that
 * sends a change, the line its answer leaves, and the state of one
 * assignment. The tables (`claude-accounts.tsx`) and the phone's rows and
 * sheets (`agent-accounts-phone.tsx`, `claude-accounts-phone.tsx`) each draw it
 * their own way.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link as RouterLink } from "@tanstack/react-router";

import type { ClaudeAccountsAnswer, ClaudeAccountsRequest, ClaudeAccountsTargetView, ClaudeAccountsView } from "../contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formChanged, formFromTarget, requestFromForm, restoreRequest, savedLine, type RowForm } from "./claude-accounts-model";
import { AnswerLine, useCommand } from "./command";
import { noticeText } from "./command-model";
import { settleWrite } from "./form-draft-session";
import { TONE_TEXT } from "./shell-parts";

export const PATH = "/api/claude-accounts";
/** How long a "Saved" line and its Undo stay on a row. */
export const SAVED_MS = 8_000;

/** The route's answer when it carries what a line needs; else null, an unreadable answer. */
function readAccountsAnswer(value: unknown): ClaudeAccountsAnswer | null {
  if (typeof value !== "object" || value === null) return null;
  const { ok, message } = value as { ok?: unknown; message?: unknown };
  return typeof ok === "boolean" && typeof message === "string" ? (value as ClaudeAccountsAnswer) : null;
}

export type Said = { ok: boolean; text: string } | null;

/** Send one change and settle it to a line to show; the read is refreshed whatever the answer. */
export function useAccountsCommand(project: string, refresh: () => void) {
  const command = useCommand(PATH);
  const run = async (request: ClaudeAccountsRequest): Promise<Said> => {
    const result = await command.send<ClaudeAccountsAnswer>(request, { project });
    // The shared settle step (#336): a cancel shows nothing, an empty answer says so in the command module's words.
    const settled = settleWrite(result, readAccountsAnswer, refresh);
    if (settled === null) return null;
    if (!settled.ok) return { ok: false, text: noticeText(settled.error) };
    return { ok: settled.answer.ok, text: settled.answer.message };
  };
  /** Several changes in order, stopping at the first refusal: "Register all", "Switch them". */
  const runAll = async (requests: readonly ClaudeAccountsRequest[]): Promise<Said> => {
    let last: Said = null;
    for (const [index, request] of requests.entries()) {
      last = await run(request);
      if (last === null || !last.ok) {
        // Say what already took effect: the ones before the refusal are not rolled back.
        if (last === null || index === 0) return last;
        return { ok: false, text: `${index} of ${requests.length} done, then stopped: ${last.text}` };
      }
    }
    return last;
  };
  return { ...command, run, runAll };
}

export function SaidLine({ said }: { said: Said }) {
  if (said === null) return null;
  // `inline`, so a line that sits in a plain div or a table cell keeps that box's line height.
  return <AnswerLine answer={said} className={cn("inline text-xs whitespace-pre-line", said.ok ? "text-muted-foreground" : TONE_TEXT.bad)}>{said.text}</AnswerLine>;
}

/** The Factory's Accounts page, where an account is registered: what "add one" leads to from a project. */
export function AccountsLink({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <Button size="sm" variant="outline" className={className} asChild>
      <RouterLink to="/settings/$section" params={{ section: "accounts" }}>
        {children}
      </RouterLink>
    </Button>
  );
}

const NO_ACCOUNTS: ClaudeAccountsView["accounts"] = [];

/** What puts the rule back as it was before the last saved change, and the form that says so. */
interface UndoStep {
  request: ClaudeAccountsRequest;
  form: RowForm;
}

interface AssignmentOf {
  project: string;
  /** The agent's name, or `*` for the project. */
  target: string;
  loop: boolean;
  own: boolean;
  state: ClaudeAccountsTargetView | null;
  /** Null while it is not read yet. */
  view: ClaudeAccountsView | null;
  refresh: () => void;
  /**
   * For a sheet, which the operator closes: the answer and its Undo stay
   * instead of fading, and the form goes back when a pick was refused or
   * undone, since the marked choice there says what is saved.
   */
  stays?: boolean;
}

/** One target's account and limit policy: what is picked, saving it, and undoing the last save. */
export function useAssignment({ project, target, loop, own, state, view, refresh, stays = false }: AssignmentOf) {
  const accounts = view?.accounts ?? NO_ACCOUNTS;
  const initial = formFromTarget(state, loop, own, accounts);
  const [form, setForm] = useState<RowForm>(initial);
  const [said, setSaid] = useState<Said>(null);
  /** For Undo while the "Saved" line shows. */
  const [undo, setUndo] = useState<UndoStep | null>(null);
  /**
   * The last change this row saved, until a read reflects it: the next pick
   * compares with it and Undo restores it, so two quick picks before the
   * poll catches up never fall back to the stale read.
   */
  const [confirmed, setConfirmed] = useState<{ form: RowForm; request: ClaudeAccountsRequest } | null>(null);
  const command = useAccountsCommand(project, refresh);
  const key = `${initial.account}|${initial.onLimit}`;
  /**
   * The read the pick was made over. A new one replaces the pick and what was
   * confirmed, adjusted during render rather than in an effect (#337), so the
   * row never draws one frame of the stale pick over a changed read.
   */
  const [over, setOver] = useState(key);
  if (over !== key) {
    setOver(key);
    setForm(initial);
    setConfirmed(null);
  }
  // A success line fades; a refusal stays until the next change.
  useEffect(() => {
    if (stays || said === null || !said.ok) return;
    const timer = setTimeout(() => {
      setSaid(null);
      setUndo(null);
    }, SAVED_MS);
    return () => clearTimeout(timer);
  }, [said, stays]);

  /** Answers with the line to show; null when nothing was sent, or it was cancelled. */
  const save = async (next: RowForm): Promise<Said> => {
    setForm(next);
    const before = confirmed?.form ?? initial;
    if (!formChanged(before, next)) return null;
    const restore = confirmed?.request ?? restoreRequest(target, state, loop, own);
    const request = requestFromForm(target, next, accounts);
    setSaid(null);
    setUndo(null);
    const answer = await command.run(request);
    const line = answer !== null && answer.ok ? { ok: true, text: savedLine(target, next, view?.project ?? null) } : answer;
    setSaid(line);
    if (answer !== null && answer.ok) {
      setUndo({ request: restore, form: before });
      setConfirmed({ form: next, request });
    } else if (stays) {
      // Unless a read replaced the pick meanwhile: that one is newer.
      setForm((now) => (now === next ? before : now));
    }
    return line;
  };
  const undoLast = async (last: UndoStep): Promise<Said> => {
    const undone = form;
    setUndo(null);
    // Until the next read, nothing local is known to be saved: compare the next pick with the read again.
    setConfirmed(null);
    const answer = await command.run(last.request);
    const line = answer !== null && answer.ok ? { ok: true, text: "Undone" } : answer;
    setSaid(line);
    if (stays && answer !== null && answer.ok) {
      setForm((now) => (now === undone ? last.form : now));
      // The mark is on it before the read says so, so a pick made until then compares with it.
      setConfirmed(last);
    }
    return line;
  };
  /** Drops the last answer and its Undo. */
  const forget = useCallback(() => {
    setSaid(null);
    setUndo(null);
  }, []);
  return { command, form, said, undo, save, undoLast, forget };
}
