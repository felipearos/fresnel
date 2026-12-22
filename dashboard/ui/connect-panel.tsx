/**
 * The Connect form a Verifier or Sentinel sheet shows in place of its rules
 * while the base branch has no block for the agent: the settings that say
 * where it looks, sent as one setup PR (the block, plus the loop's roster
 * entry when the roster lacks it). Its words and checks are
 * `connect-model.ts`'s and `rules-save-model.ts`'s, which are tested.
 */
import { useEffect, useState } from "react";
import { ExternalLink, Info } from "lucide-react";

import type { RosterPrView, RulesSaveResult } from "../contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { CommandNotice, LocalOnlyNote, type Command } from "./command";
import type { CommandError } from "./command-model";
import { EMPTY_CONNECT, connectChanged, connectionFromForm, connectProblems, type ConnectField, type ConnectForm, type DeploySource } from "./connect-model";
import { settleCommand } from "./form-draft-session";
import { connectNotice, type RulesOwner, type SaveNotice } from "./rules-save-model";
import { FixNote, SaveBanner } from "./rules-ui";
import { DisabledTip } from "./tip";

type ConnectState = { kind: "idle" } | { kind: "sending" } | { kind: "done"; notice: SaveNotice; opened: boolean } | { kind: "refused"; error: CommandError };

function TextField({
  id,
  label,
  hint,
  value,
  placeholder,
  error,
  touched,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  placeholder: string;
  error?: string;
  /** A problem shows once the field has been left or the form was sent, not while it is first typed. */
  touched: boolean;
  onChange: (value: string) => void;
}) {
  const shown = touched ? error : undefined;
  const hintId = `${id}-hint`;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} className="font-mono" value={value} placeholder={placeholder} aria-invalid={shown !== undefined} aria-describedby={hintId} onChange={(event) => onChange(event.target.value)} />
      <p id={hintId} className={cn("text-xs", shown ? "text-status-bad" : "text-muted-foreground")}>{shown ?? hint}</p>
    </div>
  );
}

export function ConnectPanel({
  owner,
  loop,
  baseBranch,
  pending,
  command,
  route,
  onDirtyChange,
  onSent,
}: {
  owner: Exclude<RulesOwner, "reviewer">;
  /** The loop holding the role, whose roster entry the setup adds when missing. */
  loop: string | null;
  baseBranch: string;
  pending: RosterPrView | null;
  command: Command;
  route: "/api/agents/verifier" | "/api/agents/sentinel";
  /** How many fields hold typed values, for the sheet's close guard; 0 once the setup PR is opened. */
  onDirtyChange?: (dirty: number) => void;
  onSent: (result: RulesSaveResult) => void;
}) {
  const [form, setForm] = useState<ConnectForm>(EMPTY_CONNECT);
  const [touched, setTouched] = useState<Set<ConnectField>>(new Set());
  const [state, setState] = useState<ConnectState>({ kind: "idle" });
  // Only an opened PR ends the form's job: a refusal or a PR that failed to open leaves the typed values worth guarding.
  const typed = state.kind === "done" && state.opened ? 0 : connectChanged(form);
  useEffect(() => onDirtyChange?.(typed), [typed, onDirtyChange]);
  const problems = connectProblems(form, owner);
  const problemCount = Object.keys(problems).length;
  const edit = (key: ConnectField, value: string) => {
    setForm({ ...form, [key]: value });
    setTouched(new Set([...touched, key]));
  };
  const title = owner === "verifier" ? "Verifier" : "Sentinel";

  // A setup PR already open: the block lands when it merges, so a second form would only be refused.
  if (pending !== null) {
    return (
      <div className="space-y-4">
        {state.kind === "done" && <SaveBanner notice={state.notice} />}
        <Alert className="bg-transparent">
          <Info />
          <AlertTitle>The {owner} setup is waiting on its PR</AlertTitle>
          <AlertDescription>
            <a className="inline-flex items-center gap-1 underline" href={pending.url} target="_blank" rel="noreferrer">
              {pending.url}
              <ExternalLink className="size-3" />
            </a>
            <p>Once it merges into {baseBranch}, this sheet shows the {owner}'s rules.</p>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const submit = async () => {
    // Sending shows every remaining problem, not only the fields already left.
    setTouched(new Set(Object.keys(form) as ConnectField[]));
    const connect = connectionFromForm(form, owner);
    if (connect === null || loop === null) return;
    setState({ kind: "sending" });
    const result = settleCommand(await command.send<RulesSaveResult>({ connect, loop }));
    if (result.kind === "cancelled") {
      setState({ kind: "idle" });
      return;
    }
    // An empty answer is refused like any other, under the "Not set up" alert.
    if (result.kind === "refused") {
      setState({ kind: "refused", error: result.error });
      return;
    }
    const opened = result.value.outcome === "proposed" || result.value.outcome === "committed";
    setState({ kind: "done", notice: connectNotice(result.value, owner), opened });
    // Re-read only once a PR exists: the sheet then shows it as pending.
    if (opened) onSent(result.value);
  };

  return (
    <div className="space-y-5">
      {state.kind === "done" && <SaveBanner notice={state.notice} />}
      {state.kind === "refused" && (
        <Alert variant="destructive" className="bg-transparent">
          <AlertTitle>Not set up</AlertTitle>
          <AlertDescription>
            <CommandNotice error={state.error} />
          </AlertDescription>
        </Alert>
      )}
      <div className="space-y-1">
        <h3 className="text-sm font-medium">Connect the {owner}</h3>
        <p className="text-sm text-muted-foreground">
          {owner === "verifier"
            ? "Where it watches production. Every rule starts at its default, in observe mode: it records verdicts and acts on none."
            : "Which Sentry project it reads. Every rule starts at its default, in observe mode: it drafts tickets and files none."}
        </p>
      </div>

      {owner === "verifier" && (
        <>
          <TextField
            id="connect-url"
            label="Production URL"
            hint="The address users open."
            placeholder="https://app.example.com"
            value={form.productionUrl}
            error={problems.productionUrl}
            touched={touched.has("productionUrl")}
            onChange={(value) => edit("productionUrl", value)}
          />
          <div className="space-y-1.5">
            <Label htmlFor="connect-deploy">Deploy source</Label>
            <ToggleGroup
              id="connect-deploy"
              type="single"
              size="sm"
              className="inline-flex border p-0.5"
              value={form.deploySource}
              onValueChange={(value) => {
                if (value === "github-deployments" || value === "vercel") setForm({ ...form, deploySource: value as DeploySource });
              }}
            >
              <ToggleGroupItem value="github-deployments" className="h-auto px-2.5 py-1 data-[state=on]:bg-primary/10">
                GitHub deployments
              </ToggleGroupItem>
              <ToggleGroupItem value="vercel" className="h-auto px-2.5 py-1 data-[state=on]:bg-primary/10">
                Vercel
              </ToggleGroupItem>
            </ToggleGroup>
            <p className="text-xs text-muted-foreground">Where it learns that a merge reached production.</p>
          </div>
          {form.deploySource === "vercel" && (
            <TextField
              id="connect-vercel"
              label="Vercel project"
              hint="Its id or name."
              placeholder="my-app"
              value={form.vercelProject}
              error={problems.vercelProject}
              touched={touched.has("vercelProject")}
              onChange={(value) => edit("vercelProject", value)}
            />
          )}
        </>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id="connect-sentry-org"
          label="Sentry organization"
          hint="The slug in your Sentry URLs."
          placeholder="acme"
          value={form.sentryOrg}
          error={problems.sentryOrg}
          touched={touched.has("sentryOrg")}
          onChange={(value) => edit("sentryOrg", value)}
        />
        <TextField
          id="connect-sentry-project"
          label="Sentry project"
          hint="The project's slug."
          placeholder="web"
          value={form.sentryProject}
          error={problems.sentryProject}
          touched={touched.has("sentryProject")}
          onChange={(value) => edit("sentryProject", value)}
        />
      </div>

      <div className="flex gap-2 text-xs text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        <p>
          Opens one PR against {baseBranch} adding the <span className="font-mono">{owner}</span> block
          {loop === null ? "" : (
            <>
              {" "}and <span className="font-mono">{loop}</span>'s roster entry if it is missing
            </>
          )}
          . Its token still lives on the host ({owner === "verifier" ? "RALPH_VERIFIER_SENTRY_TOKEN" : "RALPH_SENTINEL_SENTRY_TOKEN"}).
        </p>
      </div>

      <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center gap-2 border-t bg-background px-4 py-3">
        <DisabledTip why={command.why} disabled={state.kind === "sending" || command.disabled || loop === null}>
          <Button size="sm" disabled={state.kind === "sending" || command.disabled || loop === null} onClick={submit}>
            {state.kind === "sending" ? "Opening the PR…" : `Set up ${title}`}
          </Button>
        </DisabledTip>
        <LocalOnlyNote route={route} />
        <FixNote count={touched.size > 0 ? problemCount : 0} />
        {loop === null && <span className="text-xs text-status-warn">No loop holds the {owner} role yet: add one on the Agents page first.</span>}
      </div>
    </div>
  );
}
