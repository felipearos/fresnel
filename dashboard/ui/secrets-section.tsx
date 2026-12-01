/**
 * The setup form's Secrets section: where the loops' commands read their
 * credentials from. None; a dotenv file, offered from the ones found at the
 * project's root with whether git ignores each; or Doppler, connected through
 * the host's own `doppler` sign-in like the Tracker connector, its project and
 * config picked from what that sign-in sees.
 */
import { CheckCircle2, KeyRound, Loader2, TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { SecretsConnectReport, SetupDefaultsView } from "../contracts";
import { CommandNotice, send } from "./command";
import { EMPTY_ANSWER, type CommandError } from "./command-model";
import { FormSection } from "./form-section";
import { SECRETS_CHOICES, type SetupForm } from "./onboarding-model";
import { sectionAnchor } from "./setup-form-model";

type EnvFile = NonNullable<SetupDefaultsView["envFiles"]>[number];

export function SecretsSection({
  form,
  edit,
  envFiles,
  children,
}: {
  form: SetupForm;
  edit: (patch: Partial<SetupForm>) => void;
  envFiles: readonly EnvFile[];
  /** This section's validation problems, under its fields. */
  children?: React.ReactNode;
}) {
  return (
    <FormSection id={sectionAnchor("secrets")} title="Secrets" blurb="Where the loops' commands read their credentials from." icon={KeyRound}>
      <div className="grid content-start gap-3">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          aria-label="Where the loops' secrets come from"
          value={form.secretsRunner}
          // Radix reports "" when the active item is clicked again; a runner is always picked, so ignore it.
          onValueChange={(runner) => runner && edit({ secretsRunner: runner })}
        >
          {SECRETS_CHOICES.map(({ runner, label }) => (
            <ToggleGroupItem key={runner} value={runner} className="data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {form.secretsRunner === "dotenv" ? (
          <DotenvPicker form={form} edit={edit} envFiles={envFiles} />
        ) : form.secretsRunner === "doppler" ? (
          <DopplerConnector form={form} edit={edit} />
        ) : form.secretsRunner === "none" ? (
          <p className="text-xs text-muted-foreground">The loops' commands run with no secrets added.</p>
        ) : (
          // A runner the defaults name but the form does not offer goes on the PR as it is.
          <p className="text-xs text-muted-foreground">
            Keeps the defaults' <code className="font-mono">{form.secretsRunner}</code> runner unless you pick one above.
          </p>
        )}
        {children}
      </div>
    </FormSection>
  );
}

function DotenvPicker({ form, edit, envFiles }: { form: SetupForm; edit: (patch: Partial<SetupForm>) => void; envFiles: readonly EnvFile[] }) {
  const typed = envFiles.find((file) => file.path === form.secretsFile.trim());
  return (
    <div className="grid gap-1.5">
      <Label htmlFor="setup-secretsFile">Dotenv file</Label>
      <Input
        id="setup-secretsFile"
        className="font-mono"
        placeholder="/etc/ralph/project.env"
        value={form.secretsFile}
        onChange={(event) => edit({ secretsFile: event.target.value })}
      />
      {envFiles.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">Found:</span>
          {envFiles.map((file) => (
            <button
              key={file.path}
              type="button"
              aria-pressed={form.secretsFile.trim() === file.path}
              onClick={() => edit({ secretsFile: file.path })}
              className={
                file.ignored
                  ? "inline-flex items-center gap-1 border bg-secondary px-1.5 py-0.5 font-mono hover:border-ring aria-pressed:border-ring"
                  : "inline-flex items-center gap-1 border border-status-warn/60 px-1.5 py-0.5 font-mono text-status-warn hover:border-status-warn"
              }
            >
              {file.ignored ? <CheckCircle2 aria-hidden className="size-3" /> : <TriangleAlert aria-hidden className="size-3" />}
              {file.path}
              <span className="font-sans text-muted-foreground">· {file.ignored ? "git-ignored" : "not git-ignored"}</span>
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

function DopplerConnector({ form, edit }: { form: SetupForm; edit: (patch: Partial<SetupForm>) => void }) {
  const [report, setReport] = useState<SecretsConnectReport | null>(null);
  const [busy, setBusy] = useState<"connect" | "configs" | null>(null);
  const [failure, setFailure] = useState<CommandError | null>(null);
  // Why the picked project's configs could not be read; the sign-in itself stands.
  const [configsFailure, setConfigsFailure] = useState<string | null>(null);
  // Each project pick's turn: an answer for an earlier pick is dropped once a later one was made.
  const picks = useRef(0);

  const ask = async (project?: string): Promise<SecretsConnectReport | null> => {
    setFailure(null);
    const answer = await send<SecretsConnectReport>("/api/setup/secrets/test", { runner: "doppler", ...(project ? { project } : {}) });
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

  /** A project's configs, the only one picked for the operator. */
  const pickProject = async (project: string) => {
    const turn = ++picks.current;
    edit({ secretsProject: project, secretsConfig: "" });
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
    if (listed.configs?.length === 1) edit({ secretsProject: project, secretsConfig: listed.configs[0]! });
  };

  const connect = async () => {
    setBusy("connect");
    const listed = await ask(form.secretsProject.trim() || undefined);
    setBusy(null);
    if (listed === null) return;
    setReport(listed);
    setConfigsFailure(listed.ok ? (listed.configsError ?? null) : null);
    if (listed.ok && form.secretsProject.trim() === "" && listed.projects.length === 1) await pickProject(listed.projects[0]!);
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
            <Select value={form.secretsProject} onValueChange={(project) => void pickProject(project)}>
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
            <Input id="setup-secretsProject" className="font-mono" value={form.secretsProject} onChange={(event) => edit({ secretsProject: event.target.value })} />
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
            <Select value={form.secretsConfig} onValueChange={(config) => edit({ secretsConfig: config })}>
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
            <Input id="setup-secretsConfig" className="font-mono" placeholder="prd" value={form.secretsConfig} onChange={(event) => edit({ secretsConfig: event.target.value })} />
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
