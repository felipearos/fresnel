/**
 * The setup form's Tracker section (felipearos/ralph#338): where a project's
 * tickets live. GitHub issues need nothing here. For Linear or Jira the
 * operator pastes a token and presses Connect, which asks `tracker/tracker.ts` what
 * the token can see and, when it is accepted, stores it on this host for the
 * loops in the same step. The connection then folds into one summary line,
 * and the team or project and the two workflow states are picked from what
 * the token sees; those are config, and ride on the setup PR.
 *
 * The token stays in this component and the requests that carry it. The view
 * logic is in `onboarding-model.ts`.
 */
import { CheckCircle2, ChevronRight, Loader2, Ticket } from "lucide-react";
import { useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { TrackerConnectReport } from "../contracts";
import { CommandNotice, send } from "./command";
import { EMPTY_ANSWER, type CommandError } from "./command-model";
import { FormSection } from "./form-section";
import { connectRequest, defaultStates, EMPTY_TRACKER, TRACKER_KINDS, type TrackerDraft } from "./onboarding-model";
import { sectionAnchor } from "./setup-form-model";
import { TrackerMark } from "./tracker-marks";

export function TrackerSection({
  draft,
  onDraft,
  saved,
  onSaved,
  repo,
  children,
}: {
  draft: TrackerDraft;
  /** Takes an update too, so an answer that lands later merges into the draft as it is then. */
  onDraft: React.Dispatch<React.SetStateAction<TrackerDraft>>;
  saved: boolean;
  onSaved: (saved: boolean) => void;
  /** The repository whose issues GitHub mode reads, as the form holds it. */
  repo: string;
  /** This section's validation problems, under its fields. */
  children?: React.ReactNode;
}) {
  const [report, setReport] = useState<TrackerConnectReport | null>(null);
  const [busy, setBusy] = useState<"connect" | "states" | null>(null);
  const [failure, setFailure] = useState<CommandError | null>(null);
  // Why the picked team's or project's states could not be read; the connection itself stands.
  const [pickFailure, setPickFailure] = useState<string | null>(null);
  // Each pick's turn: an answer for an earlier pick is dropped once a later one was made.
  const picks = useRef(0);
  // Each Connect's turn: a new tracker, token or Change makes an answer still on its way stale.
  const connects = useRef(0);

  // A new tracker or token invalidates what was connected; a pick from the
  // connected lists (team, states, scope) is config, not credential, and keeps it.
  const CREDENTIAL: (keyof TrackerDraft)[] = ["kind", "apiKey", "site", "email", "apiToken"];
  const change = (patch: Partial<TrackerDraft>) => {
    onDraft({ ...draft, ...patch });
    setFailure(null);
    if (Object.keys(patch).some((field) => CREDENTIAL.includes(field as keyof TrackerDraft))) {
      connects.current += 1;
      picks.current += 1;
      setBusy(null);
      onSaved(false);
      setReport(null);
    }
  };

  /** Ask what the token sees; with a team or project in `withKey`, its states and labels too. */
  const test = async (withKey: TrackerDraft): Promise<TrackerConnectReport | null> => {
    const request = connectRequest(withKey);
    if (request === null) return null;
    const answer = await send<TrackerConnectReport>("/api/setup/tracker/test", request);
    if (!answer.ok) {
      setFailure(answer.error);
      return null;
    }
    if (answer.value === null) {
      setFailure(EMPTY_ANSWER);
      return null;
    }
    return answer.value;
  };

  /**
   * Load a picked team's or project's states and labels, preselecting the
   * usual two. A failed read keeps the connection and says why under the pick.
   */
  const pick = async (next: TrackerDraft) => {
    const turn = ++picks.current;
    onDraft(next);
    setPickFailure(null);
    if (next.key === "") return;
    setBusy("states");
    const tested = await test(next);
    if (turn !== picks.current) return;
    setBusy(null);
    if (tested === null) return;
    if (!tested.ok) {
      setPickFailure(tested.message);
      return;
    }
    setReport(tested);
    const states = tested.states === undefined ? {} : defaultStates(tested.states);
    // Merged into the draft as it is now, so a scope label typed meanwhile stays.
    onDraft((current) => (current.key === next.key ? { ...current, ...states } : current));
  };

  // Connect is test and save in one: the server tests the token again before
  // it stores it, so a token is only ever kept once the tracker accepted it.
  const connect = async () => {
    const turn = ++connects.current;
    setBusy("connect");
    setFailure(null);
    const base: TrackerDraft = { ...draft, key: "", claimed: "", done: "" };
    const tested = await test(base);
    if (turn !== connects.current) return;
    if (tested === null || !tested.ok) {
      setBusy(null);
      setReport(tested);
      return;
    }
    const stored = await send("/api/setup/tracker/save", connectRequest(base));
    // Changed meanwhile: the answer is about a tracker the form no longer holds.
    if (turn !== connects.current) return;
    setBusy(null);
    if (!stored.ok) {
      setFailure(stored.error);
      return;
    }
    setReport(tested);
    onSaved(true);
    const connected = { ...base, workspace: tested.workspace ?? "" };
    // The only team or project the token can see is the one: picked for the operator.
    const only = tested.options.length === 1 ? tested.options[0]!.key : "";
    if (only === "") onDraft(connected);
    else await pick({ ...connected, key: only });
  };

  const disconnect = () => {
    connects.current += 1;
    picks.current += 1;
    setBusy(null);
    setPickFailure(null);
    setReport(null);
    setFailure(null);
    onSaved(false);
    onDraft({ ...EMPTY_TRACKER, kind: draft.kind });
  };

  const ok = report !== null && report.ok ? report : null;
  const connected = saved && ok !== null;
  const name = draft.kind === "linear" ? "Linear" : "Jira";
  const noun = draft.kind === "linear" ? "team" : "project";

  return (
    <FormSection id={sectionAnchor("tracker")} title="Tracker" blurb="Where the loops find and claim tickets." icon={Ticket}>
      <div className="grid content-start gap-3">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          aria-label="Where this project's tickets live"
          value={draft.kind}
          // Held while Connect runs, so its answer is about the tracker on screen.
          disabled={busy === "connect"}
          // Radix reports "" when the active item is clicked again; a tracker is always picked, so ignore it.
          onValueChange={(kind) => kind && change({ ...EMPTY_TRACKER, kind: kind as TrackerDraft["kind"] })}
        >
          {TRACKER_KINDS.map(({ kind, label }) => (
            <ToggleGroupItem key={kind} value={kind} className="data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
              <TrackerMark kind={kind} className="size-3.5" />
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        {draft.kind === "github" ? (
          <p className="flex items-center gap-2 text-sm">
            <CheckCircle2 aria-hidden className="size-4 shrink-0 text-status-good" />
            <span>
              Using {repo.trim() === "" ? "this repository" : <code className="font-mono">{repo.trim()}</code>}'s GitHub issues through gh.
            </span>
          </p>
        ) : connected ? (
          <>
            <div className="flex flex-wrap items-center gap-2 border px-3 py-2 text-sm">
              <CheckCircle2 aria-hidden className="size-4 shrink-0 text-status-good" />
              <span>
                {name} · {ok.user}
                {ok.workspace ? (
                  <>
                    {" "}
                    in <span className="font-medium">{ok.workspace}</span>
                  </>
                ) : null}
              </span>
              <span className="text-xs text-muted-foreground">· key saved on this machine</span>
              <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={disconnect}>
                Change
              </Button>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="tracker-key">{draft.kind === "linear" ? "Team" : "Project"}</Label>
              {/* Radix forbids an empty item, so "" (nothing picked yet) shows the placeholder instead of an option. */}
              <Select value={draft.key} onValueChange={(key) => void pick({ ...draft, key, claimed: "", done: "" })}>
                <SelectTrigger id="tracker-key" className="w-full">
                  <SelectValue placeholder={`Pick a ${noun}…`} />
                </SelectTrigger>
                <SelectContent>
                  {ok.options.map((option) => (
                    <SelectItem key={option.key} value={option.key}>
                      {option.key} — {option.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {ok.options.length === 1 && draft.key === ok.options[0]!.key && (
                <p className="text-xs text-muted-foreground">The only {noun} this key can see, so it was picked for you.</p>
              )}
              {pickFailure !== null && <p className="text-xs text-destructive">Couldn't read this {noun}'s states: {pickFailure}</p>}
            </div>

            {busy === "states" ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 aria-hidden className="size-3.5 animate-spin" />
                Reading the {noun}'s states…
              </p>
            ) : (
              draft.key !== "" &&
              ok.states !== undefined && (
                <div className="grid gap-4 sm:grid-cols-2">
                  {(["claimed", "done"] as const).map((which) => (
                    <div key={which} className="grid gap-1.5">
                      <Label htmlFor={`tracker-${which}`}>{which === "claimed" ? "Claimed moves to" : "Finished moves to"}</Label>
                      <Select value={draft[which]} onValueChange={(state) => change({ [which]: state })}>
                        <SelectTrigger id={`tracker-${which}`} className="w-full">
                          <SelectValue placeholder="Pick a state…" />
                        </SelectTrigger>
                        <SelectContent>
                          {ok.states!.map((state) => (
                            <SelectItem key={state} value={state}>
                              {state}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ))}
                </div>
              )
            )}

            <Collapsible defaultOpen={draft.scopeLabel !== ""}>
              <CollapsibleTrigger className="group flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                <ChevronRight aria-hidden className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />
                Scope label (optional)
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-2 grid gap-1.5">
                <Label htmlFor="tracker-scope" className="sr-only">
                  Scope label
                </Label>
                <Input
                  id="tracker-scope"
                  className="font-mono"
                  value={draft.scopeLabel}
                  list="tracker-labels"
                  onChange={(event) => change({ scopeLabel: event.target.value })}
                />
                <datalist id="tracker-labels">
                  {(ok.labels ?? []).map((label) => (
                    <option key={label} value={label} />
                  ))}
                </datalist>
                <p className="text-xs text-muted-foreground">
                  When the {noun} holds other repositories' tickets too, only those carrying this label are this project's.
                </p>
              </CollapsibleContent>
            </Collapsible>
          </>
        ) : (
          <>
            {draft.kind === "linear" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="tracker-api-key">Linear API key</Label>
                <div className="flex gap-2">
                  <Input
                    id="tracker-api-key"
                    type="password"
                    autoComplete="off"
                    className="font-mono"
                    value={draft.apiKey}
                    onChange={(event) => change({ apiKey: event.target.value, key: "" })}
                  />
                  <ConnectButton busy={busy === "connect"} disabled={busy !== null || connectRequest(draft) === null} onClick={() => void connect()} />
                </div>
                <p className="text-xs text-muted-foreground">A personal key from Linear's Settings → API. Stored on this machine only, never in the repo.</p>
              </div>
            ) : (
              <>
                <div className="grid gap-4 sm:grid-cols-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="tracker-site">Jira site</Label>
                    <Input id="tracker-site" className="font-mono" placeholder="acme.atlassian.net" value={draft.site} onChange={(event) => change({ site: event.target.value, key: "" })} />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="tracker-email">Account email</Label>
                    <Input id="tracker-email" value={draft.email} onChange={(event) => change({ email: event.target.value, key: "" })} />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="tracker-token">API token</Label>
                    <Input
                      id="tracker-token"
                      type="password"
                      autoComplete="off"
                      className="font-mono"
                      value={draft.apiToken}
                      onChange={(event) => change({ apiToken: event.target.value, key: "" })}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <ConnectButton busy={busy === "connect"} disabled={busy !== null || connectRequest(draft) === null} onClick={() => void connect()} />
                  <span className="text-xs text-muted-foreground">The token is stored on this machine only, never in the repo.</span>
                </div>
              </>
            )}

            {report !== null && !report.ok && (
              <Alert variant="destructive">
                <AlertTitle>{name} did not accept this</AlertTitle>
                <AlertDescription>{report.message}</AlertDescription>
              </Alert>
            )}
          </>
        )}

        {failure !== null && (
          <Alert variant="destructive">
            <AlertTitle>The connector could not finish</AlertTitle>
            <AlertDescription className="whitespace-pre-wrap break-words">
              <div>
                <CommandNotice error={failure} />
              </div>
            </AlertDescription>
          </Alert>
        )}
        {children}
      </div>
    </FormSection>
  );
}

function ConnectButton({ busy, disabled, onClick }: { busy: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <Button type="button" disabled={disabled} onClick={onClick}>
      {busy && <Loader2 className="animate-spin" />}
      Connect
    </Button>
  );
}
