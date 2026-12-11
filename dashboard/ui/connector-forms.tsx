/**
 * The connector cards and forms the setup form (#161) and the Connectors
 * page's Add connector modal share, so a tracker or secrets manager is
 * connected the same way from either. None draws a section or a kind toggle:
 * the card list around it chooses the kind.
 *
 * `TrackerConnect` is the Linear or Jira connection (felipearos/ralph#338):
 * the operator pastes a token and presses Connect, which asks
 * `tracker/tracker.ts` what the token can see and, when it is accepted,
 * stores it on this host for the loops in the same step. The connection then
 * folds into one summary line, and the team or project and the two workflow
 * states are picked from what the token sees; those are config. The token
 * stays in this component and the requests that carry it.
 *
 * `DopplerConnect` connects through the host's own `doppler` sign-in, its
 * project and config picked from what that sign-in sees; `OnePasswordConnect`
 * through the host's own `op` sign-in, its vault picked from the vaults that
 * sign-in lists and its item typed, never a token; `DotenvPicker`
 * offers the dotenv files found at the project's root with whether git
 * ignores each. The view logic is in `onboarding-model.ts`.
 */
import { CheckCircle2, ChevronRight, Loader2, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { SecretsConnectReport, SetupDefaultsView, TrackerConnectReport, TrackerSaveResult } from "../contracts";
import { CommandNotice, send } from "./command";
import type { CommandError } from "./command-model";
import { ConnectorMark } from "./connector-marks";
import { settleCommand } from "./form-draft-session";
import { connectRequest, defaultStates, EMPTY_TRACKER, vaultOptions, type TrackerDraft } from "./onboarding-model";

type EnvFile = NonNullable<SetupDefaultsView["envFiles"]>[number];

/** The Doppler project and config the loops run under. */
export interface DopplerScope {
  project: string;
  config: string;
}

/** The 1Password vault and item whose fields the loops run under. */
export interface OnePasswordScope {
  vault: string;
  item: string;
}

/**
 * One connector's row: its mark, name and Slot, with `action` (badges,
 * buttons) on the right, and `children` under the row when it is open.
 */
export function ConnectorTile({
  id,
  name,
  slotTitle,
  mark,
  action,
  children,
}: {
  /** The catalog's Connector id, which picks the mark. */
  id: string;
  name: string;
  slotTitle: string;
  /** Drawn instead of the Connector's mark, for a card that is no Connector. */
  mark?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="grid gap-3 rounded-lg border px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {mark ?? <ConnectorMark id={id} className="size-5 shrink-0" />}
        <span className="flex flex-col">
          <span className="text-sm">{name}</span>
          <span className="text-xs text-muted-foreground">{slotTitle}</span>
        </span>
        {action !== undefined && <span className="ml-auto flex items-center gap-2">{action}</span>}
      </div>
      {children}
    </li>
  );
}

/** The Linear or Jira connection for `kind`; mount one per kind, so a new kind starts from nothing. */
export function TrackerConnect({
  kind,
  draft,
  onDraft,
  saved,
  onSaved,
}: {
  kind: "linear" | "jira";
  draft: TrackerDraft;
  /** Takes an update too, so an answer that lands later merges into the draft as it is then. */
  onDraft: React.Dispatch<React.SetStateAction<TrackerDraft>>;
  saved: boolean;
  onSaved: (saved: boolean) => void;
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
  // Gone means every answer is stale: setup swaps this form out when the
  // operator picks another card, and a Connect or pick still on its way must
  // not call onSaved or onDraft into the choice that replaced it.
  useEffect(
    () => () => {
      connects.current += 1;
      picks.current += 1;
    },
    [],
  );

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
    const answer = settleCommand(await send<TrackerConnectReport>("/api/setup/tracker/test", request));
    // A cancel is the operator's own doing: no failure to show.
    if (answer.kind === "refused") setFailure(answer.error);
    return answer.kind === "answered" ? answer.value : null;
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
    const stored = settleCommand(await send<TrackerSaveResult>("/api/setup/tracker/save", connectRequest(base)));
    // Changed meanwhile: the answer is about a tracker the form no longer holds.
    if (turn !== connects.current) return;
    setBusy(null);
    if (stored.kind !== "answered") {
      if (stored.kind === "refused") setFailure(stored.error);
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
    onDraft({ ...EMPTY_TRACKER, kind });
  };

  const ok = report !== null && report.ok ? report : null;
  const connected = saved && ok !== null;
  const name = kind === "linear" ? "Linear" : "Jira";
  const noun = kind === "linear" ? "team" : "project";

  return (
    <div className="grid content-start gap-3">
      {connected ? (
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
            <Label htmlFor="tracker-key">{kind === "linear" ? "Team" : "Project"}</Label>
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
          {kind === "linear" ? (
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
    </div>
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

export function DotenvPicker({ file, onFile, envFiles }: { file: string; onFile: (file: string) => void; envFiles: readonly EnvFile[] }) {
  const typed = envFiles.find((found) => found.path === file.trim());
  return (
    <div className="grid gap-1.5">
      <Label htmlFor="setup-secretsFile">Dotenv file</Label>
      <Input
        id="setup-secretsFile"
        className="font-mono"
        placeholder="/etc/ralph/project.env"
        value={file}
        onChange={(event) => onFile(event.target.value)}
      />
      {envFiles.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">Found:</span>
          {envFiles.map((found) => (
            <button
              key={found.path}
              type="button"
              aria-pressed={file.trim() === found.path}
              onClick={() => onFile(found.path)}
              className={
                found.ignored
                  ? "inline-flex items-center gap-1 border bg-secondary px-1.5 py-0.5 font-mono hover:border-ring aria-pressed:border-ring"
                  : "inline-flex items-center gap-1 border border-status-warn/60 px-1.5 py-0.5 font-mono text-status-warn hover:border-status-warn"
              }
            >
              {found.ignored ? <CheckCircle2 aria-hidden className="size-3" /> : <TriangleAlert aria-hidden className="size-3" />}
              {found.path}
              <span className="font-sans text-muted-foreground">· {found.ignored ? "git-ignored" : "not git-ignored"}</span>
            </button>
          ))}
        </div>
      )}
      {typed !== undefined && !typed.ignored ? (
        <p className="text-xs text-status-warn">
          {typed.path} isn't git-ignored, so the loops could commit it. Add it to .gitignore, or use a path outside the project.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">A file in the project must be git-ignored. Anywhere else, use an absolute path.</p>
      )}
    </div>
  );
}

/** What a Doppler test answers: it asks with `runner: "doppler"`, so never 1Password's report. */
type DopplerReport = Exclude<SecretsConnectReport, { ok: true; runner: "1password" }>;

export function DopplerConnect({ value, onChange }: { value: DopplerScope; onChange: (patch: Partial<DopplerScope>) => void }) {
  const [report, setReport] = useState<DopplerReport | null>(null);
  const [busy, setBusy] = useState<"connect" | "configs" | null>(null);
  const [failure, setFailure] = useState<CommandError | null>(null);
  // Why the picked project's configs could not be read; the sign-in itself stands.
  const [configsFailure, setConfigsFailure] = useState<string | null>(null);
  // Each project pick's turn: an answer for an earlier pick is dropped once a later one was made.
  const picks = useRef(0);

  const ask = async (project?: string): Promise<DopplerReport | null> => {
    setFailure(null);
    const answer = settleCommand(await send<DopplerReport>("/api/setup/secrets/test", { runner: "doppler", ...(project ? { project } : {}) }));
    // A cancel is the operator's own doing: no failure to show.
    if (answer.kind === "refused") setFailure(answer.error);
    return answer.kind === "answered" ? answer.value : null;
  };

  /** A project's configs, the only one picked for the operator. */
  const pickProject = async (project: string) => {
    const turn = ++picks.current;
    onChange({ project, config: "" });
    setConfigsFailure(null);
    // The previous project's configs are never offered under this one.
    setReport((previous) => (previous !== null && previous.ok ? { ...previous, configs: undefined } : previous));
    setBusy("configs");
    const listed = await ask(project);
    if (turn !== picks.current) return;
    setBusy(null);
    if (listed === null) return;
    if (!listed.ok) {
      setConfigsFailure(listed.message);
      return;
    }
    setReport(listed);
    if (listed.configsError !== undefined) setConfigsFailure(listed.configsError);
    if (listed.configs?.length === 1) onChange({ project, config: listed.configs[0]! });
  };

  const connect = async () => {
    setBusy("connect");
    const listed = await ask(value.project.trim() || undefined);
    setBusy(null);
    if (listed === null) return;
    setReport(listed);
    setConfigsFailure(listed.ok ? (listed.configsError ?? null) : null);
    if (listed.ok && value.project.trim() === "" && listed.projects.length === 1) await pickProject(listed.projects[0]!);
  };

  const ok = report !== null && report.ok ? report : null;
  return (
    <div className="grid gap-3">
      {ok === null ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={busy !== null} onClick={() => void connect()}>
            {busy === "connect" && <Loader2 className="animate-spin" />}
            Connect Doppler
          </Button>
          <span className="text-xs text-muted-foreground">Uses this machine's doppler login; no token is entered here.</span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 border px-3 py-2 text-sm">
          <CheckCircle2 aria-hidden className="size-4 shrink-0 text-status-good" />
          <span>
            Doppler{ok.workplace === "" ? "" : <> · <span className="font-medium">{ok.workplace}</span></>}
          </span>
          <span className="text-xs text-muted-foreground">· signed in on this machine</span>
        </div>
      )}

      {report !== null && !report.ok && (
        <Alert variant="destructive">
          <AlertTitle>{report.reason === "missing" ? "Doppler isn't installed here" : report.reason === "signed-out" ? "Doppler isn't signed in" : "Doppler did not answer"}</AlertTitle>
          <AlertDescription>{report.message}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="setup-secretsProject">Project</Label>
          {ok !== null && ok.projects.length > 0 ? (
            <Select value={value.project} onValueChange={(project) => void pickProject(project)}>
              <SelectTrigger id="setup-secretsProject" className="w-full">
                <SelectValue placeholder="Pick a project…" />
              </SelectTrigger>
              <SelectContent>
                {ok.projects.map((project) => (
                  <SelectItem key={project} value={project}>
                    {project}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input id="setup-secretsProject" className="font-mono" value={value.project} onChange={(event) => onChange({ project: event.target.value })} />
          )}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="setup-secretsConfig">Config</Label>
          {busy === "configs" ? (
            <p className="flex h-9 items-center gap-2 text-xs text-muted-foreground">
              <Loader2 aria-hidden className="size-3.5 animate-spin" />
              Reading its configs…
            </p>
          ) : ok?.configs !== undefined && ok.configs.length > 0 ? (
            <Select value={value.config} onValueChange={(config) => onChange({ config })}>
              <SelectTrigger id="setup-secretsConfig" className="w-full">
                <SelectValue placeholder="Pick a config…" />
              </SelectTrigger>
              <SelectContent>
                {ok.configs.map((config) => (
                  <SelectItem key={config} value={config}>
                    {config}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input id="setup-secretsConfig" className="font-mono" placeholder="prd" value={value.config} onChange={(event) => onChange({ config: event.target.value })} />
          )}
        </div>
      </div>

      {configsFailure !== null && <p className="text-xs text-destructive">Couldn't read this project's configs: {configsFailure}</p>}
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
    </div>
  );
}

/** What a 1Password test answers: it asks with `runner: "1password"`, so never Doppler's report. */
type OnePasswordReport = Exclude<SecretsConnectReport, { ok: true; runner: "doppler" }>;

export function OnePasswordConnect({ value, onChange }: { value: OnePasswordScope; onChange: (patch: Partial<OnePasswordScope>) => void }) {
  const [report, setReport] = useState<OnePasswordReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<CommandError | null>(null);

  const connect = async () => {
    setFailure(null);
    setBusy(true);
    const answer = settleCommand(await send<OnePasswordReport>("/api/setup/secrets/test", { runner: "1password" }));
    setBusy(false);
    if (answer.kind !== "answered") {
      // A cancel is the operator's own doing: no failure to show.
      if (answer.kind === "refused") setFailure(answer.error);
      return;
    }
    const listed = answer.value;
    setReport(listed);
    // The one listed vault, written the way the picker would write it.
    if (listed.ok && value.vault.trim() === "" && listed.vaults.length === 1) onChange({ vault: vaultOptions(listed.vaults, "")[0]!.value });
  };

  const ok = report !== null && report.ok ? report : null;
  // A vault already in the config stays pickable though this sign-in does not
  // list it; one whose name the config refuses is offered by its id.
  const vaults = ok === null ? [] : vaultOptions(ok.vaults, value.vault);
  return (
    <div className="grid gap-3">
      {ok === null ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={busy} onClick={() => void connect()}>
            {busy && <Loader2 className="animate-spin" />}
            Connect 1Password
          </Button>
          <span className="text-xs text-muted-foreground">Uses this machine's op sign-in; no token is entered here.</span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 border px-3 py-2 text-sm">
          <CheckCircle2 aria-hidden className="size-4 shrink-0 text-status-good" />
          <span>
            1Password{ok.account === "" ? "" : <> · <span className="font-medium">{ok.account}</span></>}
          </span>
          <span className="text-xs text-muted-foreground">· signed in on this machine</span>
        </div>
      )}

      {report !== null && !report.ok && (
        <Alert variant="destructive">
          <AlertTitle>
            {report.reason === "missing" ? "1Password CLI isn't installed here" : report.reason === "signed-out" ? "1Password isn't signed in" : "1Password did not answer"}
          </AlertTitle>
          <AlertDescription>{report.message}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="setup-secretsVault">Vault</Label>
          {vaults.length > 0 ? (
            <Select value={value.vault} onValueChange={(vault) => onChange({ vault })}>
              <SelectTrigger id="setup-secretsVault" className="w-full">
                <SelectValue placeholder="Pick a vault…" />
              </SelectTrigger>
              <SelectContent>
                {vaults.map((vault) => (
                  <SelectItem key={vault.value} value={vault.value}>
                    {vault.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input id="setup-secretsVault" className="font-mono" value={value.vault} onChange={(event) => onChange({ vault: event.target.value })} />
          )}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="setup-secretsItem">Item</Label>
          <Input id="setup-secretsItem" className="font-mono" value={value.item} onChange={(event) => onChange({ item: event.target.value })} />
          <p className="text-xs text-muted-foreground">The item whose fields are the loops' variables, one field per name.</p>
        </div>
      </div>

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
    </div>
  );
}
