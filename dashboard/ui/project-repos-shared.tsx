/**
 * What the wide page (`project-repos.tsx`) and the phone's rows and sheets
 * (`project-repos-phone.tsx`) of a project's repositories both use: a change
 * planned and then made, the two settings of the project's own file, and the
 * worktrees its agents lack.
 */
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { cn } from "@/lib/utils";
import type { CreateCheckoutResult, ProjectReposRequest, ProjectReposResult } from "../contracts";
import { checkoutNotice, type Notice } from "./agents-model";
import { typedCap } from "./cap-model";
import { CommandNotice, useCommand } from "./command";
import { noticeText, type CommandError } from "./command-model";
import { namesOf } from "./crew-model";
import { readAnswer, settleCommand, settleWrite, type CommandSettled } from "./form-draft-session";
import { sentence, type MissingCheckout } from "./project-repos-model";
import { TONE_TEXT } from "./shell-parts";
import { toast } from "./toast";

/** How long after the last edit the plan is made again. */
const PLAN_AFTER_MS = 600;

type Planned = { state: "planning" } | { state: "ready"; plan: ProjectReposResult } | { state: "refused"; error: CommandError };

/** A change planned, and made as it was planned. */
export interface ChangePlan {
  planned: Planned;
  /** The last plan made, also under a newer one being made, so the fields keep what they offer. */
  last: ProjectReposResult | null;
  making: boolean;
  /** Null when the operator cancelled it. `told`: a refusal is in `planned`; without it the plan is of a later asking, and the caller says it. */
  make: () => Promise<(Exclude<CommandSettled<ProjectReposResult>, { kind: "cancelled" }> & { told: boolean }) | null>;
}

/**
 * `request` is planned as it is and sent as it was planned; while a newer one
 * is being planned nothing can be confirmed. Null plans nothing.
 */
export function useChangePlan(request: ProjectReposRequest | null): ChangePlan {
  const { send } = useCommand("/api/repos");
  const [planned, setPlanned] = useState<Planned>({ state: "planning" });
  const [last, setLast] = useState<ProjectReposResult | null>(null);
  const [making, setMaking] = useState(false);
  const asked = useRef(0);
  /** Whether the next plan is the first of a change: that one waits for no typing to end. */
  const first = useRef(true);
  const body = request === null ? null : JSON.stringify(request);
  useEffect(() => {
    const ask = ++asked.current;
    setPlanned({ state: "planning" });
    if (body === null) {
      first.current = true;
      setLast(null);
      return;
    }
    const timer = setTimeout(
      () => {
        void send<ProjectReposResult>({ ...(JSON.parse(body) as ProjectReposRequest), dryRun: true }).then((result) => {
          const answer = settleCommand(result);
          if (ask !== asked.current || answer.kind === "cancelled") return;
          if (answer.kind === "refused") return setPlanned({ state: "refused", error: answer.error });
          setLast(answer.value);
          setPlanned({ state: "ready", plan: answer.value });
        });
      },
      first.current ? 0 : PLAN_AFTER_MS,
    );
    first.current = false;
    return () => clearTimeout(timer);
  }, [body, send]);

  const make: ChangePlan["make"] = async () => {
    if (body === null) return null;
    const ask = asked.current;
    setMaking(true);
    const answer = settleCommand(await send<ProjectReposResult>(JSON.parse(body)));
    setMaking(false);
    if (answer.kind === "cancelled") return null;
    // Not under another change that is being planned by now.
    const told = ask === asked.current;
    if (answer.kind === "refused" && told) setPlanned({ state: "refused", error: answer.error });
    return { ...answer, told };
  };
  return { planned, last, making, make };
}

/** What a change will do, or why it cannot be made. */
export function PlanLines({ planned }: { planned: Planned }) {
  if (planned.state === "refused") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Not possible now</AlertTitle>
        <AlertDescription className="break-words">
          <div>
            <CommandNotice error={planned.error} />
          </div>
        </AlertDescription>
      </Alert>
    );
  }
  if (planned.state === "planning") {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 aria-hidden className="size-4 animate-spin" />
        Checking what this changes…
      </p>
    );
  }
  const { steps, notes } = planned.plan;
  return (
    <div className="grid gap-3 text-sm" data-plan>
      {steps.length === 0 ? (
        <p className="text-muted-foreground">Nothing is left to do.</p>
      ) : (
        <ol className="list-decimal space-y-1 pl-5">
          {steps.map((step) => (
            <li key={step} className="break-words">
              {sentence(step)}
            </li>
          ))}
        </ol>
      )}
      {notes.length > 0 && (
        <ul className="space-y-1 border-l-2 border-status-warn/50 pl-3 text-xs text-muted-foreground">
          {notes.map((note) => (
            <li key={note} className="break-words">
              {sentence(note)}.
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A setting of the project's own file, typed and saved on its own. The page
 * holds it: a phone's sheet can close over a save on its way.
 */
export interface FileSetting {
  shown: string;
  type: (text: string) => void;
  /** Typed, not saved, and not what is saved. */
  edited: boolean;
  /** What is wrong with what is typed. */
  problem: string | null;
  canSave: boolean;
  /** Not offered here. */
  disabled: boolean;
  pending: boolean;
  error: CommandError | null;
  /** Whether it was saved. */
  save: () => Promise<boolean>;
}

/** `request`: what is typed as a change, or null while it is none. `saved` says what was done, for the toast. */
function useFileSetting({ value, problemOf, request, saved, key, onSaved }: {
  value: string;
  problemOf: (text: string) => string | null;
  request: (text: string) => ProjectReposRequest | null;
  saved: (text: string) => string;
  key: string;
  onSaved: () => void;
}): FileSetting {
  const command = useCommand("/api/repos");
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<CommandError | null>(null);
  const shown = typed ?? value;
  const body = request(shown);
  const save = async (): Promise<boolean> => {
    if (body === null || command.pending) return false;
    setError(null);
    const answer = settleCommand(await command.send<ProjectReposResult>(body));
    if (answer.kind === "cancelled") return false;
    if (answer.kind === "refused") {
      setError(answer.error);
      return false;
    }
    setTyped(null);
    onSaved();
    toast({ tone: "success", title: saved(shown), key });
    return true;
  };
  return {
    shown,
    type: setTyped,
    edited: shown.trim() !== value,
    problem: problemOf(shown),
    canSave: body !== null && !command.pending && !command.disabled,
    disabled: command.disabled,
    pending: command.pending,
    error,
    save,
  };
}

/** The project's name, in its own file: saving the first one makes that file. */
export function useProjectName(project: string, name: string | null, onSaved: () => void): FileSetting {
  const value = name ?? project;
  return useFileSetting({
    value,
    problemOf: (text) => (text.trim() === "" ? "Enter a name." : null),
    request: (text) => (text.trim() === "" || text.trim() === value ? null : { action: "rename", name: text.trim() }),
    saved: (text) => `Renamed to ${text.trim()}`,
    key: "project-name",
    onSaved,
  });
}

/** The most open pull requests the project's loops may have (#928). */
export function useProjectCap(cap: number | null, onSaved: () => void): FileSetting {
  return useFileSetting({
    value: cap === null ? "" : String(cap),
    problemOf: (text) => (typedCap(text) === undefined ? "A whole number of at least 1, or empty for no limit." : null),
    request: (text) => {
      const max = typedCap(text);
      return max === undefined || max === cap ? null : { action: "cap", max };
    },
    saved: (text) => {
      const max = typedCap(text);
      return max == null ? "No limit on open pull requests" : `At most ${max} open pull requests`;
    },
    key: "project-cap",
    onSaved,
  });
}

export const nameHelp = (project: string): string => `What the dashboard calls it. Its id stays ${project}.`;
export const CAP_HELP = "At this many, no agent takes a new ticket until one closes. Drafts and people's own do not count.";

/** The worktrees being made for the agents that lack one, and how the last run went. */
export interface MissingWork {
  /** Whether the agents and the repositories are read: until then none lacking says nothing. */
  known: boolean;
  agents: readonly MissingCheckout[];
  /** The agent whose worktrees are being made. */
  making: string | null;
  answers: readonly { loop: string; notice: Notice }[];
  disabled: boolean;
  make: () => Promise<void>;
}

/**
 * The agents a repository joined after, and the worktrees they need in it
 * (#927). One at a time: each runs its repository's setup steps.
 */
export function useMissingWork(known: boolean, agents: readonly MissingCheckout[], onMade: () => void): MissingWork {
  const command = useCommand("/api/agents/checkout");
  const [making, setMaking] = useState<string | null>(null);
  const [answers, setAnswers] = useState<MissingWork["answers"]>([]);
  const make = async () => {
    const found: { loop: string; notice: Notice }[] = [];
    for (const { loop } of agents) {
      setMaking(loop);
      const settled = settleWrite(await command.send<CreateCheckoutResult>({ name: loop }), readAnswer<CreateCheckoutResult>, onMade);
      if (settled === null) break;
      found.push({ loop, notice: settled.ok ? checkoutNotice(settled.answer) : { tone: "bad", title: `${loop}'s worktrees were not made`, detail: noticeText(settled.error) } });
    }
    setMaking(null);
    setAnswers(found);
  };
  return { known, agents, making, answers, disabled: command.disabled, make };
}

/** The answers that say something is left to do. */
export const troublesOf = ({ answers }: MissingWork): MissingWork["answers"] => answers.filter(({ notice }) => notice.tone !== "good");

/** Who has no worktree, and where. */
export function MissingAgents({ agents }: { agents: readonly MissingCheckout[] }) {
  return (
    <>
      <p className="text-muted-foreground">An agent takes a repository's tickets once it has a worktree there.</p>
      <ul className="space-y-1">
        {agents.map(({ loop, repos }) => (
          <li key={loop}>
            <span className="font-medium">{loop}</span> has none in {namesOf(repos)}
          </li>
        ))}
      </ul>
    </>
  );
}

export function MissingAnswers({ answers }: { answers: MissingWork["answers"] }) {
  return answers.map(({ loop, notice: { tone, title, detail } }) => (
    <div key={loop} className="text-xs">
      <p className={cn("font-medium", TONE_TEXT[tone])}>{title}</p>
      <p className="break-words text-muted-foreground">{detail}</p>
    </div>
  ));
}
