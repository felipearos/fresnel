/**
 * The Add connector modal on the Connectors page (#160): app cards from the
 * catalog, searched by name and filtered by Slot, and for Sentry a form that
 * tests the token, stores it in the host connector store and, when the
 * project's config does not yet read Sentry, opens the sentinel setup PR. A
 * connected Sentry card disconnects the same two ways back. PostHog (#163),
 * the sentinel's other error reporter, connects and disconnects the same way.
 *
 * Linear, Jira, Doppler (#161) and 1Password (#166) connect through the same
 * cards and forms project setup draws (`connector-forms.tsx`): Linear and Jira
 * store their credential on Connect, then open the setup PR writing the
 * tracker block; Doppler and 1Password open the PR writing the secrets runner.
 * Their Disconnect opens the PR taking the block back out; for Linear and Jira the stored credential
 * stays while the loops may still read it, and is removed by a Disconnect
 * once the base branch reads no Linear or Jira tracker.
 *
 * Vercel, Netlify (#164), Buildkite and Slack (#162) test and store their
 * token like Sentry. A Slack the config does not list under plugins then
 * opens the PR listing it, and its Disconnect opens the PR switching it off,
 * keeping the stored settings while the loops may still read them; they are
 * removed by a Disconnect once the base branch has Slack off. A Netlify site
 * the verifier does not read yet opens the PR pointing its deploy source
 * there; its Disconnect, like Vercel's, removes the stored token. GitHub
 * Actions rides on this host's gh login and stores
 * nothing. Every decision is in
 * `add-connector-model.ts`; this file only draws.
 *
 * A token lives in its form's state only, never drawn back into the page
 * except as the password input's value. Sentry's, PostHog's, Vercel's, Netlify's,
 * Buildkite's and Slack's are cleared after a successful save; a Linear or Jira token stays in the form's draft until the
 * dialog closes, since a team pick re-tests with it, and is sent nowhere but
 * the tracker test and save routes.
 */
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Bot, Plus, Search } from "lucide-react";

import type {
  ConnectorRemoveResult,
  ConnectorSaveResult,
  ConnectorTestResult,
  ConnectorsView,
  ProposeProjectResult,
  RulesSaveResult,
  TrackerRemoveResult,
} from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  ALL_SLOTS,
  CREATE_SLOTS,
  createAgentDraft,
  afterTokenSave,
  buildkiteRequest,
  EMPTY_BUILDKITE,
  EMPTY_SLACK,
  EMPTY_DISCORD,
  DISCORD_OFF_BODY,
  DISCORD_ON_BODY,
  discordProblems,
  discordRequest,
  chatDisconnectNotice,
  chatSettingsFree,
  GITHUB_ACTIONS_DISCONNECT_NOTICE,
  GITHUB_ACTIONS_LOGOUT,
  SLACK_OFF_BODY,
  switchesSentinelOff,
  SLACK_ON_BODY,
  slackProblems,
  slackRequest,
  tokenProblems,
  tokenRemoveNotice,
  vercelRequest,
  EMPTY_NETLIFY,
  netlifyProblems,
  netlifyRequest,
  netlifySetupBody,
  dopplerDisconnectBody,
  EMPTY_SENTRY,
  EMPTY_POSTHOG,
  postHogConnectBody,
  postHogProblems,
  postHogTokenRequest,
  trackerDisconnectBody,
  configNotice,
  dopplerConnectBody,
  dopplerDisconnectNotice,
  onePasswordConnectBody,
  onePasswordDisconnectBody,
  onePasswordDisconnectNotice,
  trackerConnectBody,
  trackerCredentialFree,
  trackerDisconnectNotice,
  configSettled,
  SENTINEL_DISCONNECT_BODY,
  addedCount,
  afterSave,
  appCards,
  disconnectNotice,
  filterCards,
  sentinelConnectBody,
  sentryProblems,
  setupNotice,
  setupNotOpened,
  slotChips,
  heldByPendingPr,
  keptNotice,
  removalAnswer,
  type SettledStep,
  trackerRemovalAnswer,
  switchedOff,
  testNotice,
  tokenRequest,
  type AppCard,
  type CreateAgentDraft,
  type PostHogField,
  type PostHogForm,
  type SentryField,
  type SentryForm,
} from "./add-connector-model";
import { LocalOnlyNote, useCommand } from "./command";
import { noticeText } from "./command-model";
import { settleCommand, settleResult, type CommandSettled } from "./form-draft-session";
import { ConnectorTile, DopplerConnect, OnePasswordConnect, TrackerConnect, type DopplerScope, type OnePasswordScope } from "./connector-forms";
import { ConnectorMark } from "./connector-marks";
import { EMPTY_TRACKER, trackerHold, type TrackerDraft } from "./onboarding-model";
import type { SaveNotice } from "./rules-save-model";
import { SaveBanner } from "./rules-ui";
import { DisabledTip } from "./tip";
import { useProjectRepos, useSentinel } from "./use-reads";

const SENTINEL_ROUTE = "/api/agents/sentinel";
const CONNECTOR_ROUTE = "/api/settings/connector";
const TRACKER_REMOVE_ROUTE = "/api/setup/tracker/remove";

/**
 * A settled disconnect step as the model's notice builders read it: the value,
 * or the failure text. A cancelled second step is a failure too, so the notice
 * still says what the first step did.
 */
function stepParts<T>(settled: CommandSettled<T>, read?: (value: unknown) => T | null): SettledStep<T> {
  if (settled.kind !== "answered") return [null, noticeText(settled.error)];
  // An answer of the wrong shape is unreadable, worded by the settle step as an empty one is.
  const checked = read === undefined ? null : settleResult<T>({ ok: true, value: settled.value }, read);
  if (checked?.ok === false) return [null, noticeText(checked.error)];
  return [settled.value, null];
}

function Field({
  id,
  label,
  hint,
  value,
  placeholder,
  type = "text",
  error,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  placeholder: string;
  type?: "text" | "password";
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const hintId = `${id}-hint`;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={type}
        autoComplete="off"
        className="font-mono"
        value={value}
        placeholder={placeholder}
        aria-invalid={error !== undefined}
        aria-describedby={hintId}
        onChange={(event) => onChange(event.target.value)}
      />
      <p id={hintId} className={cn("text-xs", error ? "text-status-bad" : "text-muted-foreground")}>{error ?? hint}</p>
    </div>
  );
}

/** The Sentry form: Test, then Connect once a test passed. */
function SentryConnect({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  const test = useCommand("/api/connectors/test");
  // The sentinel's open rules PR, if any: a pending disconnect would undo a connection made now.
  const sentinel = useSentinel().read;
  const [form, setForm] = useState<SentryForm>(EMPTY_SENTRY);
  const [touched, setTouched] = useState<Set<SentryField>>(new Set());
  const [tested, setTested] = useState(false);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const [busy, setBusy] = useState<"test" | "connect" | null>(null);
  const [done, setDone] = useState(false);

  const problems = sentryProblems(form, { needsLoop: true });
  const shown = (key: SentryField) => (touched.has(key) ? problems[key] : undefined);
  const edit = (key: SentryField, value: string) => {
    setForm({ ...form, [key]: value });
    setTouched(new Set([...touched, key]));
    // A changed token or project is a different connection: test it again before storing it.
    if (key !== "loop") setTested(false);
  };

  const runTest = async () => {
    setTouched(new Set([...touched, "token", "org", "project"]));
    const body = tokenRequest(form);
    if (body === null) return;
    setBusy("test");
    const result = settleCommand(await test.send<ConnectorTestResult>(body));
    setBusy(null);
    if (result.kind !== "answered") {
      if (result.kind === "refused") setNotice({ tone: "bad", text: noticeText(result.error) });
      setTested(false);
      return;
    }
    setNotice(testNotice(result.value));
    setTested(result.value.ok);
  };

  const connect = async () => {
    setTouched(new Set(Object.keys(form) as SentryField[]));
    const body = tokenRequest(form);
    if (body === null || Object.keys(problems).length > 0) return;
    const held = heldByPendingPr(sentinel.state === "loading" ? null : (sentinel.data?.pending ?? null));
    if (held !== null) {
      setNotice(held);
      return;
    }
    setBusy("connect");
    try {
      const saved = settleCommand(await test.send<ConnectorSaveResult>(body, {}, "/api/connectors/save"));
      if (saved.kind !== "answered") {
        if (saved.kind === "refused") setNotice({ tone: "bad", text: noticeText(saved.error) });
        return;
      }
      const next = afterSave(saved.value);
      if (next.kind === "refused") {
        setNotice(next.notice);
        return;
      }
      // Stored: the token has done its job in this page.
      setForm({ ...form, token: "" });
      setDone(true);
      if (next.kind === "done") {
        setNotice(next.notice);
      } else {
        const setup = settleCommand(await test.send<RulesSaveResult>(sentinelConnectBody(form), {}, SENTINEL_ROUTE));
        // The token is stored already: a cancelled setup PR is not opened either, and the notice says so.
        if (setup.kind !== "answered") {
          setNotice(setupNotOpened(noticeText(setup.error), true));
        } else {
          setNotice(setupNotice(setup.value));
        }
      }
      onChanged();
    } finally {
      setBusy(null);
    }
  };

  return (
    <ConnectForm
      id="sentry"
      title="Connect Sentry"
      onBack={onBack}
      notice={notice}
      why={test.why}
      actions={
        !done && (
          <>
            <DisabledTip why={test.why} disabled={busy !== null || test.disabled}>
              <Button size="sm" variant="outline" disabled={busy !== null || test.disabled} onClick={runTest}>
                {busy === "test" ? "Testing…" : "Test"}
              </Button>
            </DisabledTip>
            <DisabledTip why={test.why} disabled={!tested || busy !== null || test.disabled}>
              <Button size="sm" disabled={!tested || busy !== null || test.disabled} onClick={connect}>
                {busy === "connect" ? "Connecting…" : "Connect"}
              </Button>
            </DisabledTip>
            <LocalOnlyNote route="/api/connectors/test" />
          </>
        )
      }
    >
      {!done && (
        <>
          <Field
            id="add-sentry-token"
            label="Auth token"
            hint="Stored on this host only, never in the project config."
            type="password"
            placeholder="sntrys_…"
            value={form.token}
            error={shown("token")}
            onChange={(value) => edit("token", value)}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id="add-sentry-org"
              label="Sentry organization"
              hint="The slug in your Sentry URLs."
              placeholder="acme"
              value={form.org}
              error={shown("org")}
              onChange={(value) => edit("org", value)}
            />
            <Field
              id="add-sentry-project"
              label="Sentry project"
              hint="The project's slug."
              placeholder="web"
              value={form.project}
              error={shown("project")}
              onChange={(value) => edit("project", value)}
            />
          </div>
          <Field
            id="add-sentry-loop"
            label="Sentinel loop"
            hint="The loop that reads Sentry; needed only when the setup PR is opened."
            placeholder="senti"
            value={form.loop}
            error={shown("loop")}
            onChange={(value) => edit("loop", value)}
          />
        </>
      )}
    </ConnectForm>
  );
}

/** The heading and Back button over a connect form. */
function FormHead({ id, title, onBack }: { id: string; title: string; onBack: () => void }) {
  return (
    <div className="flex items-center gap-2">
      <ConnectorMark id={id} className="size-5 shrink-0" />
      <h3 className="text-sm font-medium">{title}</h3>
      <Button size="sm" variant="ghost" className="ml-auto" onClick={onBack}>
        Back
      </Button>
    </div>
  );
}

/** Where a form stands: in the wide page's dialog, or in the phone's sheet, which has the title and the way back itself (#1044). */
const FormPlace = createContext<"dialog" | "sheet">("dialog");

/** One connect form: its fields, then its buttons, which the sheet keeps under the thumb while the fields scroll. */
function ConnectForm({
  id,
  title,
  onBack,
  notice = null,
  why = null,
  wrapped = true,
  actions,
  children,
}: {
  id: string;
  title: string;
  onBack: () => void;
  notice?: SaveNotice | null;
  /** Why the main button waits: a line in the sheet, where nothing hovers. */
  why?: string | null;
  /** Whether the dialog puts the buttons in a row of their own. */
  wrapped?: boolean;
  /** False once the form is done. */
  actions: ReactNode;
  children: ReactNode;
}) {
  const place = useContext(FormPlace);
  const fields = useRef<HTMLDivElement>(null);
  // The answer to the button in the foot comes in at the top of the fields.
  useLayoutEffect(() => {
    if (notice !== null && fields.current !== null) fields.current.scrollTop = 0;
  }, [notice]);
  if (place === "dialog") {
    return (
      <div className="space-y-4">
        <FormHead id={id} title={title} onBack={onBack} />
        {notice !== null && <SaveBanner notice={notice} />}
        {children}
        {actions !== false && (wrapped ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : actions)}
      </div>
    );
  }
  return (
    <>
      <div ref={fields} className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-3">
        {notice !== null && <SaveBanner notice={notice} />}
        {children}
      </div>
      {actions !== false && (
        <div data-sheet-foot className="shrink-0 space-y-2 border-t px-4 py-3">
          {why !== null && <p className="text-xs text-muted-foreground">{why}</p>}
          {/* A button that waits sits in a span with its reason. */}
          <div className="flex flex-wrap items-center gap-2 [&>button]:flex-1 [&>span:has(button)]:flex-1 [&>span>button]:w-full">{actions}</div>
        </div>
      )}
    </>
  );
}

/**
 * The PostHog form (#163): Sentry's flow with PostHog's fields. Test, then
 * Connect once a test passed; a save the store says is not yet configured
 * opens the sentinel setup PR reading this PostHog project.
 */
function PostHogConnect({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  const test = useCommand("/api/connectors/test");
  // The sentinel's open rules PR, if any: a pending disconnect would undo a connection made now.
  const sentinel = useSentinel().read;
  const [form, setForm] = useState<PostHogForm>(EMPTY_POSTHOG);
  const [touched, setTouched] = useState<Set<PostHogField>>(new Set());
  const [tested, setTested] = useState(false);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const [busy, setBusy] = useState<"test" | "connect" | null>(null);
  const [done, setDone] = useState(false);

  const problems = postHogProblems(form, { needsLoop: true });
  const shown = (key: PostHogField) => (touched.has(key) ? problems[key] : undefined);
  const edit = (key: PostHogField, value: string) => {
    setForm({ ...form, [key]: value });
    setTouched(new Set([...touched, key]));
    // A changed key, project or host is a different connection: test it again before storing it.
    if (key !== "loop") setTested(false);
  };

  const runTest = async () => {
    setTouched(new Set([...touched, "token", "project", "host"]));
    const body = postHogTokenRequest(form);
    if (body === null) return;
    setBusy("test");
    const result = settleCommand(await test.send<ConnectorTestResult>(body));
    setBusy(null);
    if (result.kind !== "answered") {
      if (result.kind === "refused") setNotice({ tone: "bad", text: noticeText(result.error) });
      setTested(false);
      return;
    }
    setNotice(testNotice(result.value));
    setTested(result.value.ok);
  };

  const connect = async () => {
    setTouched(new Set(Object.keys(form) as PostHogField[]));
    const body = postHogTokenRequest(form);
    if (body === null || Object.keys(problems).length > 0) return;
    const held = heldByPendingPr(sentinel.state === "loading" ? null : (sentinel.data?.pending ?? null), "PostHog");
    if (held !== null) {
      setNotice(held);
      return;
    }
    setBusy("connect");
    try {
      const saved = settleCommand(await test.send<ConnectorSaveResult>(body, {}, "/api/connectors/save"));
      if (saved.kind !== "answered") {
        if (saved.kind === "refused") setNotice({ tone: "bad", text: noticeText(saved.error) });
        return;
      }
      const next = afterSave(saved.value, "PostHog");
      if (next.kind === "refused") {
        setNotice(next.notice);
        return;
      }
      // Stored: the key has done its job in this page.
      setForm({ ...form, token: "" });
      setDone(true);
      if (next.kind === "done") {
        setNotice(next.notice);
      } else {
        const setup = settleCommand(await test.send<RulesSaveResult>(postHogConnectBody(form), {}, SENTINEL_ROUTE));
        // The token is stored already: a cancelled setup PR is not opened either, and the notice says so.
        if (setup.kind !== "answered") {
          setNotice(setupNotOpened(noticeText(setup.error), true));
        } else {
          setNotice(setupNotice(setup.value, "PostHog"));
        }
      }
      onChanged();
    } finally {
      setBusy(null);
    }
  };

  return (
    <ConnectForm
      id="posthog"
      title="Connect PostHog"
      onBack={onBack}
      notice={notice}
      why={test.why}
      actions={
        !done && (
          <>
            <DisabledTip why={test.why} disabled={busy !== null || test.disabled}>
              <Button size="sm" variant="outline" disabled={busy !== null || test.disabled} onClick={runTest}>
                {busy === "test" ? "Testing…" : "Test"}
              </Button>
            </DisabledTip>
            <DisabledTip why={test.why} disabled={!tested || busy !== null || test.disabled}>
              <Button size="sm" disabled={!tested || busy !== null || test.disabled} onClick={connect}>
                {busy === "connect" ? "Connecting…" : "Connect"}
              </Button>
            </DisabledTip>
            <LocalOnlyNote route="/api/connectors/test" />
          </>
        )
      }
    >
      {!done && (
        <>
          <Field
            id="add-posthog-token"
            label="Personal API key"
            hint="Create one with read scopes only (error_tracking:read, query:read, project:read). Stored on this host only, never in the project config."
            type="password"
            placeholder="phx_…"
            value={form.token}
            error={shown("token")}
            onChange={(value) => edit("token", value)}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id="add-posthog-project"
              label="Project id"
              hint="The number in your PostHog project's URL."
              placeholder="4242"
              value={form.project}
              error={shown("project")}
              onChange={(value) => edit("project", value)}
            />
            <Field
              id="add-posthog-host"
              label="Host (optional)"
              hint="Leave empty for PostHog Cloud US; https://eu.posthog.com for EU."
              placeholder="https://us.posthog.com"
              value={form.host}
              error={shown("host")}
              onChange={(value) => edit("host", value)}
            />
          </div>
          <Field
            id="add-posthog-loop"
            label="Sentinel loop"
            hint="The loop that reads PostHog; needed only when the setup PR is opened."
            placeholder="senti"
            value={form.loop}
            error={shown("loop")}
            onChange={(value) => edit("loop", value)}
          />
        </>
      )}
    </ConnectForm>
  );
}

/**
 * The Linear or Jira form: setup's own TrackerConnect, which stores the
 * credential on Connect, then the setup PR writing the tracker block once a
 * team or project and its states are picked. In a project with several
 * repositories the block is the project's own, so it is saved with no PR (#928).
 */
function TrackerAdd({ project, kind, name, onBack, onChanged }: { project: string; kind: "linear" | "jira"; name: string; onBack: () => void; onChanged: () => void }) {
  const propose = useCommand(CONNECTOR_ROUTE);
  const [draft, setDraft] = useState<TrackerDraft>({ ...EMPTY_TRACKER, kind });
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const [done, setDone] = useState(false);
  const hold = trackerHold(draft, saved);
  const { read } = useProjectRepos(project);
  const shared = read.state !== "loading" && (read.data?.repos.length ?? 0) > 1;

  const open = async () => {
    if (trackerHold(draft, saved) !== null) return;
    const result = settleCommand(await propose.send<ProposeProjectResult>(trackerConnectBody(draft)));
    if (result.kind !== "answered") {
      if (result.kind === "refused") setNotice(setupNotOpened(noticeText(result.error), true));
      return;
    }
    setNotice(configNotice(name, result.value, { stored: true }));
    if (configSettled(result.value)) setDone(true);
    onChanged();
  };

  return (
    <ConnectForm
      id={kind}
      title={`Connect ${name}`}
      onBack={onBack}
      notice={notice}
      why={hold !== null ? `First ${hold}.` : propose.why}
      actions={
        !done && (
          <>
            <DisabledTip why={hold !== null ? `First ${hold}.` : propose.why} disabled={hold !== null || propose.disabled || propose.pending}>
              <Button size="sm" disabled={hold !== null || propose.disabled || propose.pending} onClick={open}>
                {shared ? (propose.pending ? "Saving…" : "Save for every repository") : propose.pending ? "Opening…" : "Open setup PR"}
              </Button>
            </DisabledTip>
            {shared && <span className="text-xs text-muted-foreground">One tracker for the whole project; no pull request.</span>}
            <LocalOnlyNote route={CONNECTOR_ROUTE} />
          </>
        )
      }
    >
      {!done && <TrackerConnect kind={kind} draft={draft} onDraft={setDraft} saved={saved} onSaved={setSaved} />}
    </ConnectForm>
  );
}

/** The Doppler form: setup's own DopplerConnect, then the setup PR running the loops under it. */
function DopplerAdd({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  const propose = useCommand(CONNECTOR_ROUTE);
  const [scope, setScope] = useState<DopplerScope>({ project: "", config: "" });
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const [done, setDone] = useState(false);
  const body = dopplerConnectBody(scope);

  const open = async () => {
    if (body === null) return;
    const result = settleCommand(await propose.send<ProposeProjectResult>(body));
    if (result.kind !== "answered") {
      if (result.kind === "refused") setNotice(setupNotOpened(noticeText(result.error), false));
      return;
    }
    setNotice(configNotice("Doppler", result.value, { stored: false }));
    if (configSettled(result.value)) setDone(true);
    onChanged();
  };

  return (
    <ConnectForm
      id="doppler"
      title="Connect Doppler"
      onBack={onBack}
      notice={notice}
      why={body === null ? "First pick the Doppler project and config." : propose.why}
      actions={
        !done && (
          <>
            <DisabledTip why={body === null ? "First pick the Doppler project and config." : propose.why} disabled={body === null || propose.disabled || propose.pending}>
              <Button size="sm" disabled={body === null || propose.disabled || propose.pending} onClick={open}>
                {propose.pending ? "Opening…" : "Open setup PR"}
              </Button>
            </DisabledTip>
            <LocalOnlyNote route={CONNECTOR_ROUTE} />
          </>
        )
      }
    >
      {!done && <DopplerConnect value={scope} onChange={(patch) => setScope((current) => ({ ...current, ...patch }))} />}
    </ConnectForm>
  );
}

/** The 1Password form: setup's own OnePasswordConnect, then the setup PR running the loops under it. */
function OnePasswordAdd({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  const propose = useCommand(CONNECTOR_ROUTE);
  const [scope, setScope] = useState<OnePasswordScope>({ vault: "", item: "" });
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const [done, setDone] = useState(false);
  const body = onePasswordConnectBody(scope.vault, scope.item);

  const open = async () => {
    if (body === null) return;
    const result = settleCommand(await propose.send<ProposeProjectResult>(body));
    if (result.kind !== "answered") {
      if (result.kind === "refused") setNotice(setupNotOpened(noticeText(result.error), false));
      return;
    }
    setNotice(configNotice("1Password", result.value, { stored: false }));
    if (configSettled(result.value)) setDone(true);
    onChanged();
  };

  return (
    <ConnectForm
      id="1password"
      title="Connect 1Password"
      onBack={onBack}
      notice={notice}
      why={body === null ? "First pick the 1Password vault and name the item." : propose.why}
      actions={
        !done && (
          <>
            <DisabledTip why={body === null ? "First pick the 1Password vault and name the item." : propose.why} disabled={body === null || propose.disabled || propose.pending}>
              <Button size="sm" disabled={body === null || propose.disabled || propose.pending} onClick={open}>
                {propose.pending ? "Opening…" : "Open setup PR"}
              </Button>
            </DisabledTip>
            <LocalOnlyNote route={CONNECTOR_ROUTE} />
          </>
        )
      }
    >
      {!done && <OnePasswordConnect value={scope} onChange={(patch) => setScope((current) => ({ ...current, ...patch }))} />}
    </ConnectForm>
  );
}

/** One field of a token form: a password field is cleared once the token is stored. */
interface TokenFieldSpec<K extends string> {
  key: K;
  label: string;
  hint: string;
  placeholder: string;
  type?: "text" | "password";
}

/**
 * The Vercel, Netlify, Buildkite or Slack form: Test, then Connect once a
 * test passed. Connect stores the token; when the save says the config does
 * not read it yet (Slack not under plugins, Netlify's site not the
 * verifier's), `configBody` opens the PR that does: a fixed body, or one made
 * from the form when it carries what the form typed.
 */
function TokenAdd<K extends string>({
  id,
  name,
  fields,
  empty,
  problems,
  request,
  configBody,
  onBack,
  onChanged,
}: {
  id: string;
  name: string;
  fields: TokenFieldSpec<K>[];
  empty: Record<K, string>;
  problems: (form: Record<K, string>) => Partial<Record<K, string>>;
  request: (form: Record<K, string>) => object | null;
  configBody?: object | ((form: Record<K, string>) => object);
  onBack: () => void;
  onChanged: () => void;
}) {
  const test = useCommand("/api/connectors/test");
  const [form, setForm] = useState<Record<K, string>>(empty);
  const [touched, setTouched] = useState<Set<K>>(new Set());
  const [tested, setTested] = useState(false);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const [busy, setBusy] = useState<"test" | "connect" | null>(null);
  const [done, setDone] = useState(false);

  const found = problems(form);
  const shown = (key: K) => (touched.has(key) ? found[key] : undefined);
  const touchAll = () => setTouched(new Set(fields.map((field) => field.key)));
  const edit = (key: K, value: string) => {
    setForm({ ...form, [key]: value });
    setTouched(new Set([...touched, key]));
    // A changed field is a different connection: test it again before storing it.
    setTested(false);
  };

  const runTest = async () => {
    touchAll();
    const body = request(form);
    if (body === null) return;
    setBusy("test");
    const result = settleCommand(await test.send<ConnectorTestResult>(body));
    setBusy(null);
    if (result.kind !== "answered") {
      if (result.kind === "refused") setNotice({ tone: "bad", text: noticeText(result.error) });
      setTested(false);
      return;
    }
    setNotice(testNotice(result.value));
    setTested(result.value.ok);
  };

  const connect = async () => {
    touchAll();
    const body = request(form);
    if (body === null) return;
    setBusy("connect");
    try {
      const saved = settleCommand(await test.send<ConnectorSaveResult>(body, {}, "/api/connectors/save"));
      if (saved.kind !== "answered") {
        if (saved.kind === "refused") setNotice({ tone: "bad", text: noticeText(saved.error) });
        return;
      }
      const next = afterTokenSave(name, saved.value);
      if (next.kind === "refused") {
        setNotice(next.notice);
        return;
      }
      // Stored: the tokens have done their job in this page.
      setForm(Object.fromEntries(fields.map((field) => [field.key, field.type === "password" ? "" : form[field.key]])) as Record<K, string>);
      setDone(true);
      if (next.kind === "done") {
        setNotice(next.notice);
      } else if (configBody === undefined) {
        setNotice({ tone: "good", text: "Token stored on this host." });
      } else {
        // `form` is the one this Connect sent: the clear above lands on the next render.
        const setupBody = typeof configBody === "function" ? configBody(form) : configBody;
        const setup = settleCommand(await test.send<ProposeProjectResult>(setupBody, {}, CONNECTOR_ROUTE));
        // The token is stored already: a cancelled setup PR is not opened either, and the notice says so.
        if (setup.kind !== "answered") {
          setNotice(setupNotOpened(noticeText(setup.error), true));
        } else {
          setNotice(configNotice(name, setup.value, { stored: true }));
        }
      }
      onChanged();
    } finally {
      setBusy(null);
    }
  };

  return (
    <ConnectForm
      id={id}
      title={`Connect ${name}`}
      onBack={onBack}
      notice={notice}
      why={test.why}
      actions={
        !done && (
          <>
            <DisabledTip why={test.why} disabled={busy !== null || test.disabled}>
              <Button size="sm" variant="outline" disabled={busy !== null || test.disabled} onClick={runTest}>
                {busy === "test" ? "Testing…" : "Test"}
              </Button>
            </DisabledTip>
            <DisabledTip why={test.why} disabled={!tested || busy !== null || test.disabled}>
              <Button size="sm" disabled={!tested || busy !== null || test.disabled} onClick={connect}>
                {busy === "connect" ? "Connecting…" : "Connect"}
              </Button>
            </DisabledTip>
            <LocalOnlyNote route="/api/connectors/test" />
          </>
        )
      }
    >
      {!done && (
        <>
          {fields.map((field) => (
            <Field
              key={field.key}
              id={`add-${id}-${field.key}`}
              label={field.label}
              hint={field.hint}
              type={field.type}
              placeholder={field.placeholder}
              value={form[field.key]}
              error={shown(field.key)}
              onChange={(value) => edit(field.key, value)}
            />
          ))}
        </>
      )}
    </ConnectForm>
  );
}

const STORED_HERE = "Stored on this host only, never in the project config.";

function VercelAdd({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  return (
    <TokenAdd
      id="vercel"
      name="Vercel"
      fields={[{ key: "token", label: "Token", hint: STORED_HERE, placeholder: "Vercel access token", type: "password" }]}
      empty={{ token: "" }}
      problems={(form) => tokenProblems(form, "Vercel")}
      request={(form) => vercelRequest(form.token)}
      onBack={onBack}
      onChanged={onChanged}
    />
  );
}

function NetlifyAdd({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  return (
    <TokenAdd
      id="netlify"
      name="Netlify"
      fields={[
        { key: "token", label: "Token", hint: STORED_HERE, placeholder: "Netlify personal access token", type: "password" },
        { key: "site", label: "Site", hint: "The Netlify site id, or its *.netlify.app name: the verifier reads its production deploys.", placeholder: "example.netlify.app" },
      ]}
      empty={EMPTY_NETLIFY}
      problems={netlifyProblems}
      request={netlifyRequest}
      configBody={(form) => netlifySetupBody(form.site)}
      onBack={onBack}
      onChanged={onChanged}
    />
  );
}

function BuildkiteAdd({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  return (
    <TokenAdd
      id="buildkite"
      name="Buildkite"
      fields={[
        { key: "token", label: "Read token", hint: STORED_HERE, placeholder: "bkua_…", type: "password" },
        { key: "retryToken", label: "Retry token (optional)", hint: "Only a ci-doctor loop uses it, to retry a flaky job", placeholder: "bkua_…", type: "password" },
      ]}
      empty={EMPTY_BUILDKITE}
      problems={(form) => tokenProblems(form, "Buildkite")}
      request={buildkiteRequest}
      onBack={onBack}
      onChanged={onChanged}
    />
  );
}

function SlackAdd({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  return (
    <TokenAdd
      id="slack"
      name="Slack"
      fields={[
        { key: "token", label: "Bot token", hint: STORED_HERE, placeholder: "xoxb-…", type: "password" },
        { key: "channel", label: "Channel id", hint: "The channel the loops post to, by id: Slack shows it under the channel's details.", placeholder: "C0123ABCD" },
      ]}
      empty={EMPTY_SLACK}
      problems={slackProblems}
      request={slackRequest}
      configBody={SLACK_ON_BODY}
      onBack={onBack}
      onChanged={onChanged}
    />
  );
}

/** Discord: one channel webhook URL, which is both where the loops post and the secret that lets them. */
function DiscordAdd({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  return (
    <TokenAdd
      id="discord"
      name="Discord"
      fields={[
        {
          key: "token",
          label: "Webhook URL",
          hint: `${STORED_HERE} Create it under the channel's Settings → Integrations → Webhooks.`,
          placeholder: "https://discord.com/api/webhooks/…",
          type: "password",
        },
      ]}
      empty={EMPTY_DISCORD}
      problems={discordProblems}
      request={discordRequest}
      configBody={DISCORD_ON_BODY}
      onBack={onBack}
      onChanged={onChanged}
    />
  );
}

/** GitHub Actions: nothing to paste, it reads through this host's gh login; the panel re-reads the card. */
function GithubActionsAdd({ detail, onBack, refresh }: { detail: string; onBack: () => void; refresh: () => void }) {
  return (
    <ConnectForm
      id="github-actions"
      title="Connect GitHub Actions"
      onBack={onBack}
      wrapped={false}
      actions={
        <Button size="sm" variant="outline" onClick={refresh}>
          Check again
        </Button>
      }
    >
      <p className="text-sm">
        GitHub Actions uses this host's <code>gh</code> login; nothing is stored. Run <code>gh auth login</code> on this host, then check again.
      </p>
      <p className="text-xs text-muted-foreground">{detail}</p>
    </ConnectForm>
  );
}

interface ConnectorFormProps {
  id: string;
  /** From the catalog, so a form titles itself from it and not from a guess. */
  name: string;
  project: string;
  /** Of the latest read, so Check again shows what changed. */
  detail: string;
  onBack: () => void;
  refresh: () => void;
}

/** The form that connects each app, by its id in the catalog. */
const FORMS: Record<string, (props: ConnectorFormProps) => ReactNode> = {
  sentry: ({ onBack, refresh }) => <SentryConnect onBack={onBack} onChanged={refresh} />,
  posthog: ({ onBack, refresh }) => <PostHogConnect onBack={onBack} onChanged={refresh} />,
  linear: ({ project, name, onBack, refresh }) => <TrackerAdd key="linear" project={project} kind="linear" name={name} onBack={onBack} onChanged={refresh} />,
  jira: ({ project, name, onBack, refresh }) => <TrackerAdd key="jira" project={project} kind="jira" name={name} onBack={onBack} onChanged={refresh} />,
  doppler: ({ onBack, refresh }) => <DopplerAdd onBack={onBack} onChanged={refresh} />,
  vercel: ({ onBack, refresh }) => <VercelAdd onBack={onBack} onChanged={refresh} />,
  netlify: ({ onBack, refresh }) => <NetlifyAdd onBack={onBack} onChanged={refresh} />,
  buildkite: ({ onBack, refresh }) => <BuildkiteAdd onBack={onBack} onChanged={refresh} />,
  slack: ({ onBack, refresh }) => <SlackAdd onBack={onBack} onChanged={refresh} />,
  discord: ({ onBack, refresh }) => <DiscordAdd onBack={onBack} onChanged={refresh} />,
  "github-actions": ({ detail, onBack, refresh }) => <GithubActionsAdd detail={detail} onBack={onBack} refresh={refresh} />,
  "1password": ({ onBack, refresh }) => <OnePasswordAdd onBack={onBack} onChanged={refresh} />,
};

/** Whether an app is connected with a form here. */
export const hasForm = (id: string): boolean => Object.hasOwn(FORMS, id);

export function ConnectorForm({ inSheet = false, ...form }: ConnectorFormProps & { inSheet?: boolean }) {
  return <FormPlace value={inSheet ? "sheet" : "dialog"}>{FORMS[form.id]?.(form)}</FormPlace>;
}

/** What the inline confirm asks before each Disconnect. */
const CONFIRM: Record<string, string> = {
  sentry: "Remove the token and switch the sentinel off?",
  posthog: "Remove the key and switch the sentinel off?",
  linear: "Open the PR taking Linear out?",
  jira: "Open the PR taking Jira out?",
  doppler: "Open the PR taking Doppler out of the project config?",
  vercel: "Remove the stored Vercel token from this host?",
  netlify: "Remove the stored Netlify token from this host?",
  buildkite: "Remove the stored Buildkite tokens from this host?",
  slack: "Open the PR switching Slack off? Its stored settings go once the base branch has it off.",
  discord: "Open the PR switching Discord off? Its stored webhook goes once the base branch has it off.",
  "github-actions": GITHUB_ACTIONS_LOGOUT,
  "1password": "Open the PR taking 1Password out of the project config?",
};

/** A reporter key the sentinel no longer reads is only removed: its confirm says so, not that the sentinel goes off. */
export const confirmText = (card: AppCard): string =>
  (card.id === "sentry" || card.id === "posthog") && !switchesSentinelOff(card)
    ? `Remove the stored ${card.name} key from this host? The sentinel does not read it.`
    : (CONFIRM[card.id] ?? `Disconnect ${card.name}?`);

interface DisconnectProps {
  card: AppCard;
  onChanged: () => void;
  onNotice: (notice: SaveNotice) => void;
}

/**
 * A connected card's Disconnect, confirmed inline. Sentry and PostHog: the sentinel
 * switched off and, only once that PR is opened, the stored token removed; a
 * refused switch-off keeps the token, so an enabled sentinel never loses it;
 * a PostHog key the sentinel no longer reads is removed alone, no PR.
 * Linear and Jira: the config PR taking the tracker out, keeping the stored
 * credential while it is open; only when the base branch already reads no
 * Linear or Jira tracker, or the project's own file took the change with no
 * PR, is the credential removed. Doppler and 1Password: the PR alone, there is
 * no token. Vercel, Netlify and Buildkite: the stored token
 * removed. Slack and Discord: the PR switching it off, keeping the stored
 * settings while it is open; only when the base branch already has it off
 * are they removed. GitHub Actions: a notice, no request.
 */
export function useDisconnect({ card, onChanged, onNotice }: DisconnectProps) {
  const remove = useCommand("/api/connectors/remove");
  const [confirming, setConfirming] = useState(false);
  const reporter = async (connector: "sentry" | "posthog") => {
    const off = settleCommand(await remove.send<RulesSaveResult>(SENTINEL_DISCONNECT_BODY, {}, SENTINEL_ROUTE));
    if (off.kind === "cancelled") return;
    const step = stepParts(off);
    const [result] = step;
    if (!switchedOff(result)) {
      onNotice(keptNotice(...step));
    } else {
      const removed = settleCommand(await remove.send<ConnectorRemoveResult>({ connector }));
      onNotice(disconnectNotice(result, ...stepParts(removed, removalAnswer)));
    }
  };
  const tracker = async (from: "linear" | "jira") => {
    const out = settleCommand(await remove.send<ProposeProjectResult>(trackerDisconnectBody(from), {}, CONNECTOR_ROUTE));
    if (out.kind === "cancelled") return;
    const [result, outFailure] = stepParts(out);
    if (result === null) {
      onNotice(trackerDisconnectNotice(card.name, null, null, outFailure));
      return;
    }
    if (!trackerCredentialFree(result)) {
      onNotice(trackerDisconnectNotice(card.name, result, null));
      return;
    }
    const removed = settleCommand(await remove.send<TrackerRemoveResult>({}, {}, TRACKER_REMOVE_ROUTE));
    onNotice(trackerDisconnectNotice(card.name, result, ...stepParts(removed, trackerRemovalAnswer)));
  };
  const doppler = async () => {
    const out = settleCommand(await remove.send<ProposeProjectResult>(dopplerDisconnectBody(), {}, CONNECTOR_ROUTE));
    if (out.kind === "cancelled") return;
    onNotice(dopplerDisconnectNotice(...stepParts(out)));
  };
  const token = async (connector: "vercel" | "netlify" | "buildkite" | "sentry" | "posthog") => {
    const removed = settleCommand(await remove.send<ConnectorRemoveResult>({ connector }));
    if (removed.kind === "cancelled") return;
    onNotice(tokenRemoveNotice(...stepParts(removed, removalAnswer)));
  };
  // Slack and Discord share one plugins switch-off: the PR first, the stored settings only once the base has it off.
  const chat = async (connector: "slack" | "discord") => {
    const out = settleCommand(await remove.send<ProposeProjectResult>(connector === "slack" ? SLACK_OFF_BODY : DISCORD_OFF_BODY, {}, CONNECTOR_ROUTE));
    if (out.kind === "cancelled") return;
    const [result, outFailure] = stepParts(out);
    if (result === null) {
      onNotice(chatDisconnectNotice(card.name, null, null, outFailure));
      return;
    }
    if (!chatSettingsFree(result)) {
      onNotice(chatDisconnectNotice(card.name, result, null));
      return;
    }
    const removed = settleCommand(await remove.send<ConnectorRemoveResult>({ connector }));
    onNotice(chatDisconnectNotice(card.name, result, ...stepParts(removed, removalAnswer)));
  };
  const onePassword = async () => {
    const out = settleCommand(await remove.send<ProposeProjectResult>(onePasswordDisconnectBody(), {}, CONNECTOR_ROUTE));
    if (out.kind === "cancelled") return;
    onNotice(onePasswordDisconnectNotice(...stepParts(out)));
  };
  const run = async () => {
    if ((card.id === "sentry" || card.id === "posthog") && !switchesSentinelOff(card)) await token(card.id);
    else if (card.id === "sentry" || card.id === "posthog") await reporter(card.id);
    else if (card.id === "linear" || card.id === "jira") await tracker(card.id);
    else if (card.id === "doppler") await doppler();
    else if (card.id === "vercel" || card.id === "netlify" || card.id === "buildkite") await token(card.id);
    else if (card.id === "slack" || card.id === "discord") await chat(card.id);
    else if (card.id === "github-actions") onNotice(GITHUB_ACTIONS_DISCONNECT_NOTICE);
    else if (card.id === "1password") await onePassword();
    setConfirming(false);
    onChanged();
  };
  return { remove, confirming, setConfirming, run };
}

function Disconnect(props: DisconnectProps) {
  const { card } = props;
  const { remove, confirming, setConfirming, run } = useDisconnect(props);
  if (!confirming) {
    return (
      <DisabledTip why={remove.why} disabled={remove.disabled}>
        <Button size="sm" variant="outline" disabled={remove.disabled} onClick={() => setConfirming(true)}>
          Disconnect
        </Button>
      </DisabledTip>
    );
  }
  return (
    <span className="flex items-center gap-1.5">
      <span className="text-xs text-muted-foreground">{confirmText(card)}</span>
      <Button size="sm" variant="destructive" disabled={remove.pending} onClick={run}>
        {remove.pending ? "Disconnecting…" : "Disconnect"}
      </Button>
      <Button size="sm" variant="ghost" disabled={remove.pending} onClick={() => setConfirming(false)}>
        Cancel
      </Button>
    </span>
  );
}

function CardRow({ card, onAdd, onChanged, onNotice }: { card: AppCard; onAdd: () => void; onChanged: () => void; onNotice: (notice: SaveNotice) => void }) {
  return (
    <ConnectorTile
      id={card.id}
      name={card.name}
      slotTitle={card.slotTitle}
      action={
        <>
          {card.action === "added" && (
            <Badge variant="secondary" className="text-[11px]">
              Added
            </Badge>
          )}
          {card.disconnectable && <Disconnect card={card} onChanged={onChanged} onNotice={onNotice} />}
          {card.action === "builtin" && (
            <Badge variant="outline" className="text-[11px]">
              Built in
            </Badge>
          )}
          {card.action === "add" && (
            <Button size="sm" variant="outline" onClick={onAdd}>
              <Plus className="size-3.5" />
              Add
            </Button>
          )}
          {card.action === "unavailable" && (
            <DisabledTip why={card.reason} disabled>
              <Button size="sm" variant="outline" disabled>
                <Plus className="size-3.5" />
                Add
              </Button>
            </DisabledTip>
          )}
        </>
      }
    />
  );
}

/** What a Create with agent press hands the page: the checked app, its Slot and the sheet's title. */
export type CreateWithAgentStart = Omit<Extract<CreateAgentDraft, { ok: true }>, "ok">;

/**
 * The Custom section's card (#167): the operator names an app and a Slot, and
 * the page opens a fresh agent chat that writes the Connector. Nothing it
 * writes shows here until its PR is merged, and the card says so.
 */
export function CreateWithAgent({ onStart, onBack }: { onStart: (start: CreateWithAgentStart) => void; /** In the phone's sheet, where it is a form like the others. */ onBack?: () => void }) {
  const [app, setApp] = useState("");
  const [slot, setSlot] = useState("");
  const draft = createAgentDraft(app, slot);
  const start = () => {
    if (draft.ok) onStart({ app: draft.app, slot: draft.slot, title: draft.title });
  };
  const said = !draft.ok && (app !== "" || slot !== "") ? draft.why : null;
  const fields = (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="create-agent-app">App name</Label>
          <Input id="create-agent-app" autoComplete="off" placeholder="Acme Pager" value={app} onChange={(event) => setApp(event.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="create-agent-slot">Slot</Label>
          {/* Radix forbids an empty item, so "" (nothing picked yet) shows the placeholder instead of an option. */}
          <Select value={slot} onValueChange={setSlot}>
            <SelectTrigger id="create-agent-slot" className="w-full">
              <SelectValue placeholder="Pick the Slot it fills…" />
            </SelectTrigger>
            <SelectContent>
              {CREATE_SLOTS.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">An agent writes the Connector as harness code and opens a PR; it appears here only once that PR is merged.</p>
    </>
  );
  const press = (
    <DisabledTip why={draft.ok ? undefined : draft.why} disabled={!draft.ok}>
      <Button size="sm" disabled={!draft.ok} onClick={start}>
        <Bot className="size-3.5" />
        Create with agent
      </Button>
    </DisabledTip>
  );
  if (onBack !== undefined) {
    return (
      <FormPlace value="sheet">
        <ConnectForm id="custom" title="Create with agent" onBack={onBack} why={said} actions={press}>
          {fields}
        </ConnectForm>
      </FormPlace>
    );
  }
  return (
    <div className="space-y-3 rounded-md border p-3">
      {fields}
      <div className="flex items-center gap-2">
        {press}
        {said !== null && <span className="text-xs text-muted-foreground">{said}</span>}
      </div>
    </div>
  );
}

export function AddConnectorDialog({
  open,
  onOpenChange,
  view,
  refresh,
  onCreateWithAgent,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  view: ConnectorsView;
  refresh: () => void;
  /** A Create with agent press: the page opens the chat; the dialog closes. */
  onCreateWithAgent: (start: CreateWithAgentStart) => void;
}) {
  const [search, setSearch] = useState("");
  const [slot, setSlot] = useState(ALL_SLOTS);
  // Which form shows in place of the cards; remounted on each open so a closed dialog keeps no token.
  // The card's name rides along, so a form titles itself from the catalog, not a guess.
  const [adding, setAdding] = useState<{ id: string; name: string } | null>(null);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const all = appCards(view);
  const cards = filterCards(all, search, slot);
  // The GitHub Actions panel shows the card as the latest read has it, so Check again shows what changed.
  const addingCard = adding === null ? undefined : all.find((card) => card.id === adding.id);
  const chips = slotChips(view);

  const change = (next: boolean) => {
    if (!next) {
      setAdding(null);
      setNotice(null);
    }
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            Add connector
            <Badge variant="secondary" className="tabular-nums">
              {addedCount(view)} added
            </Badge>
          </DialogTitle>
          <DialogDescription>A Connector's token is stored on this host; its project settings land through a setup PR.</DialogDescription>
        </DialogHeader>
        {adding !== null && hasForm(adding.id) ? (
          <ConnectorForm id={adding.id} name={adding.name} project={view.project} detail={addingCard?.detail ?? ""} onBack={() => setAdding(null)} refresh={refresh} />
        ) : (
          <div className="space-y-4">
            {notice !== null && <SaveBanner notice={notice} />}
            <div className="relative">
              <Search className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input type="search" aria-label="Search connectors" className="pl-8 [&::-webkit-search-cancel-button]:hidden" placeholder="Search apps" value={search} onChange={(event) => setSearch(event.target.value)} />
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by Slot">
              {chips.map((chip) => (
                <Button key={chip.id} size="sm" variant={chip.id === slot ? "secondary" : "ghost"} aria-pressed={chip.id === slot} onClick={() => setSlot(chip.id)}>
                  {chip.title}
                </Button>
              ))}
            </div>
            {cards.length === 0 ? (
              <p className="text-sm text-muted-foreground">No app matches.</p>
            ) : (
              <ul className="space-y-2">
                {cards.map((card) => (
                  <CardRow key={`${card.slot}/${card.id}`} card={card} onAdd={() => setAdding({ id: card.id, name: card.name })} onChanged={refresh} onNotice={setNotice} />
                ))}
              </ul>
            )}
            <section className="space-y-2 border-t pt-3">
              <h3 className="text-sm font-medium">Custom</h3>
              <CreateWithAgent
                onStart={(start) => {
                  onCreateWithAgent(start);
                  change(false);
                }}
              />
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
