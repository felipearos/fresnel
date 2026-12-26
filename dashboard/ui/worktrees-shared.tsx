/**
 * What both widths of a project's Worktrees settings hold (#1042): the agent
 * worktrees folder with the host's word on it while it is typed (#693), the
 * clean-up of registrations whose folder is gone (#696), and the help of each.
 * The page calls the hooks, so a sheet that closes loses no answer.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Check, Lock } from "lucide-react";

import type { CleanUpWorktreesResult, ProjectSettingsView, SetWorktreesResult, WorktreesFolderCheck } from "../contracts";
import { cn } from "@/lib/utils";
import { saidOf, type Said } from "./agent-setup";
import { useCommand, useCommandAvailability, type SendOptions } from "./command";
import type { CommandError, CommandPath } from "./command-model";
import { readAnswer, settleWrite } from "./form-draft-session";
import { worktreesCheckUrl } from "./reads";
import { LOCAL_ONLY } from "./remote-model";
import { worktreesFolderProblems, worktreesSaveNotice, type ProjectSaveNotice } from "./settings-form-model";
import { TONE_TEXT } from "./shell-parts";
import { cleanUpCandidates, cleanUpOutcome, cleanUpWhy, type CleanUpCandidate, type CleanUpOutcome } from "./worktree-cleanup-model";

/**
 * The id of the Clean up panel, or of its row on a phone. Not the address's
 * hash: the router scrolls to an element whose id is the hash, and would put
 * it under the sticky header.
 */
export const CLEAN_UP_PLACE = "clean-up-worktrees";

export const FOLDER_HELP =
  "New agent worktrees are created here as <agent>-loop. Existing worktrees stay where they are; a change only affects worktrees created after it. It is this machine's setting, saved at once, not a config PR.";
export const STEPS_HELP =
  "Run in order in a new agent worktree, right after git worktree add. A failing step stops the rest and keeps the worktree. $RALPH_MAIN_CHECKOUT names the main checkout, to copy an env file from it, say. A change applies to worktrees made after its PR is merged and the main checkout has pulled it.";
export const INSTALL_HELP =
  "The agent's readiness check counts this step's last run as proof the worktree's dependencies are installed, instead of looking for a node_modules folder.";
export const CLEAN_UP_HELP =
  "A stale registration makes git worktree add refuse that path. Clean up removes only git's registration; an orphaned (locked) worktree and one a loop runs in are never touched. A checkout on a volume that is not mounted reads as gone too: lock it with git worktree lock to keep it.";

/** A command about one of the project's other repositories; absent, the first (#928). */
export const ofCommand = (repo: string | undefined): SendOptions => (repo === undefined ? {} : { params: { repo } });

/**
 * Where a section's action is missing on the remote page because its route
 * never relays: a small lock in its place, so a hidden button does not read as
 * a missing feature. Nothing locally, nothing beside a relayed route.
 */
export function LocalMarker({ route, children }: { route: CommandPath; children: ReactNode }) {
  const { why } = useCommandAvailability(route);
  if (why !== LOCAL_ONLY) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Lock className="size-3" aria-hidden />
      {children}
    </span>
  );
}

export interface CleanUp {
  candidates: CleanUpCandidate[];
  busy: boolean;
  /** Why the request failed, or null. */
  failure: Said | null;
  outcome: CleanUpOutcome | null;
  /** The command cannot be sent from this page. */
  disabled: boolean;
  why: string | null;
  run: () => Promise<void>;
}

/** Prunes the registrations of `view` whose folder is gone. `view` is null while it is read. */
export function useCleanUp(view: ProjectSettingsView | null, repo: string | undefined, reload: () => void): CleanUp {
  const candidates = cleanUpCandidates(view);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Said | null>(null);
  const [outcome, setOutcome] = useState<CleanUpOutcome | null>(null);
  const command = useCommand("/api/settings/worktrees/cleanup");
  const run = async () => {
    setBusy(true);
    setFailure(null);
    setOutcome(null);
    const paths = candidates.map((candidate) => candidate.path);
    const result = await command.send<CleanUpWorktreesResult>({ paths, confirm: true }, ofCommand(repo));
    setBusy(false);
    // The shared settle step (#336): the list is re-read whatever the answer.
    const settled = settleWrite(result, readAnswer<CleanUpWorktreesResult>, reload);
    setFailure(saidOf(settled, () => null));
    if (settled?.ok) setOutcome(cleanUpOutcome(settled.answer, paths));
  };
  return { candidates, busy, failure, outcome, disabled: command.disabled, why: cleanUpWhy(command.why, candidates.length), run };
}

export function WorktreeList({ title, entries }: { title?: string; entries: readonly { path: string; branch: string | null; reason?: string }[] }) {
  return (
    <div className="space-y-1 text-xs">
      {title !== undefined && <p className="text-muted-foreground">{title}</p>}
      <ul className="list-disc space-y-0.5 pl-4">
        {entries.map((entry) => (
          <li key={entry.path}>
            <span className="font-mono">{entry.path}</span>
            {entry.branch !== null && <span className="text-muted-foreground"> ({entry.branch})</span>}
            {entry.reason !== undefined && <span className="text-muted-foreground">: {entry.reason}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** For a repository of the project that is not its first: its folder follows the first one's. */
export function FolderOfRepository({ repo, dir }: { repo: string; dir: string }) {
  return (
    <p className="text-sm text-muted-foreground">
      New worktrees of {repo} go in <span className="font-mono text-xs break-all text-foreground">{dir}</span>, inside the project's folder.
    </p>
  );
}

type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "done"; notice: ProjectSaveNotice } | { kind: "refused"; error: CommandError; asked: string | null };

/** How long the folder check waits after the last keystroke before it asks the host. */
const FOLDER_CHECK_DEBOUNCE_MS = 400;

/**
 * The registry's verdict on `folder`, asked once typing pauses: null while
 * there is nothing to ask (the shape check already failed, or the field holds
 * the folder in effect) or no answer yet. A failed read is no verdict: the
 * save judges the folder again either way.
 */
function useFolderCheck(project: string, folder: string, ask: boolean): WorktreesFolderCheck | null {
  const [check, setCheck] = useState<WorktreesFolderCheck | null>(null);
  useEffect(() => {
    setCheck(null);
    if (!ask) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch(worktreesCheckUrl(project, folder), { signal: controller.signal, cache: "no-store" });
          if (!response.ok) return;
          const body = (await response.json()) as Partial<WorktreesFolderCheck> | null;
          if (body?.folder === folder) setCheck(body as WorktreesFolderCheck);
        } catch {
          // Aborted by the next keystroke, or the host is away: no verdict.
        }
      })();
    }, FOLDER_CHECK_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [project, folder, ask]);
  return check;
}

/** The folder save's answer: an object naming the folder now in effect; anything else is no answer. */
const readWorktreesAnswer = (value: unknown): SetWorktreesResult | null => {
  const answer = readAnswer<Partial<SetWorktreesResult>>(value);
  return answer !== null && typeof answer.worktreesDir === "string" ? (answer as SetWorktreesResult) : null;
};

export interface WorktreesFolderSetting {
  /** The folder in the field: what is typed, or the one in effect. */
  text: string;
  /** The field holds something of the operator's, also when it is the folder in effect again. */
  editing: boolean;
  /** What is typed is another folder than the one in effect. */
  typed: boolean;
  problems: string[];
  /** The host's word on what is typed; null while it has none. */
  check: WorktreesFolderCheck | null;
  save: SaveState;
  canSave: boolean;
  disabled: boolean;
  type: (text: string) => void;
  /** Puts what is typed away. */
  cancel: () => void;
  /** Saves what is typed, or with null goes back to the default. The notice of the save, or null when it was not saved. */
  commit: (folder: string | null) => Promise<ProjectSaveNotice | null>;
}

/**
 * The folder lives in the registry, not in the config, so it saves on its own
 * rather than through the config PR; while the operator types, the host says
 * whether the save would take it.
 */
export function useWorktreesFolder(project: string, view: ProjectSettingsView | null, reload: () => void): WorktreesFolderSetting {
  const [held, setHeld] = useState<string | null>(null);
  const [last, setSave] = useState<SaveState>({ kind: "idle" });
  const setting = useCommand("/api/settings/worktrees");

  const inEffect = view?.worktreesDir ?? "";
  // A save can land and its answer be lost: the re-read then says that it did, and there is nothing to refuse.
  const landed = last.kind === "refused" && view !== null && (last.asked === null ? view.worktreesDefault : view.worktreesDir === last.asked);
  const save: SaveState = landed ? { kind: "idle" } : last;
  const text = held ?? inEffect;
  const typed = view !== null && text !== inEffect;
  const shape = typed ? worktreesFolderProblems(text) : [];
  const check = useFolderCheck(project, text, typed && shape.length === 0);
  const problems = shape.length > 0 ? shape : check?.problem != null ? [check.problem] : [];

  const commit = async (folder: string | null): Promise<ProjectSaveNotice | null> => {
    setSave({ kind: "saving" });
    const result = await setting.send<unknown>({ folder });
    // Re-read whatever the answer, since a refused save may still have landed.
    // What is typed is local state no read feeds, so a failure leaves it.
    const settled = settleWrite(result, readWorktreesAnswer, reload);
    if (settled === null) {
      setSave({ kind: "idle" });
      return null;
    }
    if (!settled.ok) {
      setSave({ kind: "refused", error: settled.error, asked: folder });
      return null;
    }
    const notice = worktreesSaveNotice(settled.answer);
    setSave({ kind: "done", notice });
    // Not what was typed while it was being saved.
    setHeld((now) => (folder === null || now === folder ? null : now));
    return notice;
  };

  return {
    text,
    editing: held !== null,
    typed,
    problems,
    check,
    save,
    canSave: typed && problems.length === 0 && save.kind !== "saving" && !setting.disabled,
    disabled: setting.disabled,
    type: (next) => {
      setHeld(next);
      if (save.kind !== "saving") setSave({ kind: "idle" });
    },
    cancel: () => setHeld(null),
    commit,
  };
}

/** What the host says of a folder that would do, and of the worktrees that stay behind. */
export function FolderVerdict({ folder, inEffect }: { folder: WorktreesFolderSetting; inEffect: string }) {
  const { typed, problems, check } = folder;
  // The host counts them with paths resolved, which a prefix match on the page cannot.
  const staying = check?.staying ?? 0;
  return (
    <>
      {typed && problems.length === 0 && check !== null && (
        <p className={cn("inline-flex items-center gap-1 text-xs", TONE_TEXT.good)}>
          <Check className="size-3.5" aria-hidden />
          {check.willCreate ? "Writable; created on the next Add agent" : "Exists, writable"}
        </p>
      )}
      {typed && staying > 0 && (
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {staying === 1 ? "1 existing worktree stays" : `${staying} existing worktrees stay`} in {inEffect}. New ones go in the new folder as
          &lt;agent&gt;-loop.
        </p>
      )}
    </>
  );
}
