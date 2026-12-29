/**
 * The line a sentinel's, verifier's or reviewer's card shows while the config has
 * it off (#789). The switch itself is the sheets' kill switch strip
 * (`rules-ui.tsx`).
 *
 * Every word is `rules-save-model.ts`'s, which is tested; this file only draws.
 */
import { Power } from "lucide-react";

import type { LoopRole } from "../contracts";
import { agentSwitch } from "./rules-save-model";
import { isRemote } from "./api";
import { useReviewerRules, useSentinelRules, useVerifierRules } from "./use-reads";

function OffLine({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p className="inline-flex items-center gap-1.5 text-sm text-status-warn">
      <Power className="size-3.5" />
      {text}
    </p>
  );
}

/**
 * Each reads the base branch's rules, which is what the gate re-reads; one hook apiece, so neither is conditional.
 * The rules-only read (`?pending=skip`) skips the open-PR lookup: the line never shows it, and it is a `gh` call on every cold load (#65).
 */
function SentinelOff() {
  const read = useSentinelRules().read;
  const view = read.state === "loading" ? null : read.data;
  return <OffLine text={view === null ? null : agentSwitch(view.rules, "sentinel", view.configChanges, view.baseBranch).card} />;
}

function VerifierOff() {
  const read = useVerifierRules().read;
  const view = read.state === "loading" ? null : read.data;
  return <OffLine text={view === null ? null : agentSwitch(view.rules, "verifier", view.configChanges, view.baseBranch).card} />;
}

function ReviewerOff() {
  const read = useReviewerRules().read;
  const view = read.state === "loading" ? null : read.data;
  return <OffLine text={view === null ? null : agentSwitch(view.rules, "reviewer", view.configChanges, view.baseBranch).card} />;
}

/**
 * The card's `Off: disabled in config` line, for a sentinel, verifier or reviewer loop.
 * Local only: the rules read is a local route, as the sheets are.
 */
export function ConfigOffNote({ role }: { role: string }) {
  if (isRemote()) return null;
  if (role === "sentinel") return <SentinelOff />;
  if (role === "verifier") return <VerifierOff />;
  if (role === "reviewer") return <ReviewerOff />;
  return null;
}

/**
 * The same line for every role of a list at once, by role: a phone's rows say
 * it in their second line (#996), and its Following fold says it of the
 * verifier (#998). Only the roles of `roles` are read.
 */
export function useSwitchedOff(roles: ReadonlySet<LoopRole>): (role: LoopRole) => string | null {
  const wants = (role: LoopRole): boolean => !isRemote() && roles.has(role);
  const sentinel = useSentinelRules(wants("sentinel")).read;
  const verifier = useVerifierRules(wants("verifier")).read;
  const reviewer = useReviewerRules(wants("reviewer")).read;
  return (role) => {
    const read = role === "sentinel" ? sentinel : role === "verifier" ? verifier : role === "reviewer" ? reviewer : null;
    if (read === null || read.state === "loading" || read.data === null) return null;
    return agentSwitch(read.data.rules, role as "sentinel" | "verifier" | "reviewer", read.data.configChanges, read.data.baseBranch).card;
  };
}
