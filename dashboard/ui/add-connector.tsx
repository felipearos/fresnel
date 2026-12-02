/**
 * The Add connector modal on the Connectors page (#160): app cards from the
 * catalog, searched by name and filtered by Slot, and for Sentry a form that
 * tests the token, stores it in the host connector store and, when the
 * project's config does not yet read Sentry, opens the sentinel setup PR. A
 * connected Sentry card disconnects the same two ways back.
 *
 * Linear, Jira and Doppler (#161) connect through the same cards and forms
 * project setup draws (`connector-forms.tsx`): Linear and Jira store their
 * credential on Connect, then open the setup PR writing the tracker block;
 * Doppler opens the PR writing the secrets runner. Their Disconnect opens the
 * PR taking the block back out; for Linear and Jira the stored credential
 * stays while the loops may still read it, and is removed by a Disconnect
 * once the base branch reads no Linear or Jira tracker. Every decision is in
 * `add-connector-model.ts`; this file only draws.
 *
 * A token lives in its form's state only, never drawn back into the page
 * except as the password input's value. Sentry's is cleared after a
 * successful save; a Linear or Jira token stays in the form's draft until the
 * dialog closes, since a team pick re-tests with it, and is sent nowhere but
 * the tracker test and save routes.
 */
import { useState } from "react";
import { Plus, Search } from "lucide-react";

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
import { cn } from "@/lib/utils";
import {
  ALL_SLOTS,
  dopplerDisconnectBody,
  EMPTY_SENTRY,
  trackerDisconnectBody,
  configNotice,
  dopplerConnectBody,
  dopplerDisconnectNotice,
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
  slotChips,
  heldByPendingPr,
  keptNotice,
  switchedOff,
  testNotice,
  tokenRequest,
  type AppCard,
  type SentryField,
  type SentryForm,
} from "./add-connector-model";
import { LocalOnlyNote, useCommand } from "./command";
import { noticeText } from "./command-model";
import { ConnectorTile, DopplerConnect, TrackerConnect, type DopplerScope } from "./connector-forms";
import { ConnectorMark } from "./connector-marks";
import { EMPTY_TRACKER, trackerHold, type TrackerDraft } from "./onboarding-model";
import type { SaveNotice } from "./rules-save-model";
import { SaveBanner } from "./rules-ui";
import { useSentinel } from "./use-reads";

const SENTINEL_ROUTE = "/api/agents/sentinel";
const CONNECTOR_ROUTE = "/api/settings/connector";
const TRACKER_REMOVE_ROUTE = "/api/setup/tracker/remove";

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
        onChange={(event) => onChange(event.target.value)}
      />
      <p className={cn("text-xs", error ? "text-status-bad" : "text-muted-foreground")}>{error ?? hint}</p>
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
    const result = await test.send<ConnectorTestResult>(body);
    setBusy(null);
    if (!result.ok) {
      if (result.error.kind !== "Aborted") setNotice({ tone: "bad", text: noticeText(result.error) });
      setTested(false);
      return;
    }
    if (result.value === null) {
      setNotice({ tone: "bad", text: "The server answered nothing" });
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
      const saved = await test.send<ConnectorSaveResult>(body, {}, "/api/connectors/save");
      if (!saved.ok || saved.value === null) {
        setNotice({ tone: "bad", text: saved.ok ? "The server answered nothing" : noticeText(saved.error) });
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
        const setup = await test.send<RulesSaveResult>(sentinelConnectBody(form), {}, SENTINEL_ROUTE);
        if (!setup.ok || setup.value === null) {
          const why = setup.ok ? "the server answered nothing" : noticeText(setup.error);
          setNotice({ tone: "bad", text: `Token stored on this host, but the setup PR was not opened: ${why}` });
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
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <ConnectorMark id="sentry" className="size-5 shrink-0" />
        <h3 className="text-sm font-medium">Connect Sentry</h3>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onBack}>
          Back
        </Button>
      </div>
      {notice !== null && <SaveBanner notice={notice} />}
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
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={busy !== null || test.disabled} title={test.why ?? undefined} onClick={runTest}>
              {busy === "test" ? "Testing…" : "Test"}
            </Button>
            <Button size="sm" disabled={!tested || busy !== null || test.disabled} title={test.why ?? undefined} onClick={connect}>
              {busy === "connect" ? "Connecting…" : "Connect"}
            </Button>
            <LocalOnlyNote route="/api/connectors/test" />
          </div>
        </>
      )}
    </div>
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

/**
 * The Linear or Jira form: setup's own TrackerConnect, which stores the
 * credential on Connect, then the setup PR writing the tracker block once a
 * team or project and its states are picked.
 */
function TrackerAdd({ kind, name, onBack, onChanged }: { kind: "linear" | "jira"; name: string; onBack: () => void; onChanged: () => void }) {
  const propose = useCommand(CONNECTOR_ROUTE);
  const [draft, setDraft] = useState<TrackerDraft>({ ...EMPTY_TRACKER, kind });
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const [done, setDone] = useState(false);
  const hold = trackerHold(draft, saved);

  const open = async () => {
    if (trackerHold(draft, saved) !== null) return;
    const result = await propose.send<ProposeProjectResult>(trackerConnectBody(draft));
    if (!result.ok || result.value === null) {
      if (!result.ok && result.error.kind === "Aborted") return;
      const why = result.ok ? "the server answered nothing" : noticeText(result.error);
      setNotice({ tone: "bad", text: `Token stored on this host, but the setup PR was not opened: ${why}` });
      return;
    }
    setNotice(configNotice(name, result.value, { stored: true }));
    if (configSettled(result.value)) setDone(true);
    onChanged();
  };

  return (
    <div className="space-y-4">
      <FormHead id={kind} title={`Connect ${name}`} onBack={onBack} />
      {notice !== null && <SaveBanner notice={notice} />}
      {!done && (
        <>
          <TrackerConnect kind={kind} draft={draft} onDraft={setDraft} saved={saved} onSaved={setSaved} />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={hold !== null || propose.disabled || propose.pending} title={hold !== null ? `First ${hold}.` : (propose.why ?? undefined)} onClick={open}>
              {propose.pending ? "Opening…" : "Open setup PR"}
            </Button>
            <LocalOnlyNote route={CONNECTOR_ROUTE} />
          </div>
        </>
      )}
    </div>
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
    const result = await propose.send<ProposeProjectResult>(body);
    if (!result.ok || result.value === null) {
      if (!result.ok && result.error.kind === "Aborted") return;
      setNotice({ tone: "bad", text: `The setup PR was not opened: ${result.ok ? "the server answered nothing" : noticeText(result.error)}` });
      return;
    }
    setNotice(configNotice("Doppler", result.value, { stored: false }));
    if (configSettled(result.value)) setDone(true);
    onChanged();
  };

  return (
    <div className="space-y-4">
      <FormHead id="doppler" title="Connect Doppler" onBack={onBack} />
      {notice !== null && <SaveBanner notice={notice} />}
      {!done && (
        <>
          <DopplerConnect value={scope} onChange={(patch) => setScope((current) => ({ ...current, ...patch }))} />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={body === null || propose.disabled || propose.pending}
              title={body === null ? "First pick the Doppler project and config." : (propose.why ?? undefined)}
              onClick={open}
            >
              {propose.pending ? "Opening…" : "Open setup PR"}
            </Button>
            <LocalOnlyNote route={CONNECTOR_ROUTE} />
          </div>
        </>
      )}
    </div>
  );
}

/** What the inline confirm asks before each Disconnect. */
const CONFIRM: Record<string, string> = {
  sentry: "Remove the token and switch the sentinel off?",
  linear: "Open the PR taking Linear out?",
  jira: "Open the PR taking Jira out?",
  doppler: "Open the PR taking Doppler out of the project config?",
};

/**
 * A connected card's Disconnect, confirmed inline. Sentry: the sentinel
 * switched off and, only once that PR is opened, the stored token removed; a
 * refused switch-off keeps the token, so an enabled sentinel never loses it.
 * Linear and Jira: the config PR taking the tracker out, keeping the stored
 * credential while it is open; only when the base branch already reads no
 * Linear or Jira tracker is the credential removed. Doppler: the PR alone,
 * there is no token.
 */
function Disconnect({ card, onChanged, onNotice }: { card: AppCard; onChanged: () => void; onNotice: (notice: SaveNotice) => void }) {
  const remove = useCommand("/api/connectors/remove");
  const [confirming, setConfirming] = useState(false);
  const sentry = async () => {
    const off = await remove.send<RulesSaveResult>(SENTINEL_DISCONNECT_BODY, {}, SENTINEL_ROUTE);
    const result = off.ok ? off.value : null;
    if (!switchedOff(result)) {
      onNotice(keptNotice(result, off.ok ? null : noticeText(off.error)));
    } else {
      const removed = await remove.send<ConnectorRemoveResult>({ connector: "sentry" });
      onNotice(disconnectNotice(result, removed.ok ? removed.value : null, removed.ok ? null : noticeText(removed.error)));
    }
  };
  const tracker = async (from: "linear" | "jira") => {
    const out = await remove.send<ProposeProjectResult>(trackerDisconnectBody(from), {}, CONNECTOR_ROUTE);
    const result = out.ok ? out.value : null;
    if (!trackerCredentialFree(result)) {
      onNotice(trackerDisconnectNotice(card.name, result, null, out.ok ? null : noticeText(out.error)));
      return;
    }
    const removed = await remove.send<TrackerRemoveResult>({}, {}, TRACKER_REMOVE_ROUTE);
    onNotice(trackerDisconnectNotice(card.name, result, removed.ok ? removed.value : null, removed.ok ? null : noticeText(removed.error)));
  };
  const doppler = async () => {
    const out = await remove.send<ProposeProjectResult>(dopplerDisconnectBody(), {}, CONNECTOR_ROUTE);
    onNotice(dopplerDisconnectNotice(out.ok ? out.value : null, out.ok ? null : noticeText(out.error)));
  };
  const run = async () => {
    if (card.id === "sentry") await sentry();
    else if (card.id === "linear" || card.id === "jira") await tracker(card.id);
    else if (card.id === "doppler") await doppler();
    setConfirming(false);
    onChanged();
  };
  if (!confirming) {
    return (
      <Button size="sm" variant="outline" disabled={remove.disabled} title={remove.why ?? undefined} onClick={() => setConfirming(true)}>
        Disconnect
      </Button>
    );
  }
  return (
    <span className="flex items-center gap-1.5">
      <span className="text-xs text-muted-foreground">{CONFIRM[card.id] ?? `Disconnect ${card.name}?`}</span>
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
            // A disabled button takes no hover: the title sits on the wrapper so the reason still shows.
            <span title={card.reason}>
              <Button size="sm" variant="outline" disabled>
                <Plus className="size-3.5" />
                Add
              </Button>
            </span>
          )}
        </>
      }
    />
  );
}

export function AddConnectorDialog({ open, onOpenChange, view, refresh }: { open: boolean; onOpenChange: (open: boolean) => void; view: ConnectorsView; refresh: () => void }) {
  const [search, setSearch] = useState("");
  const [slot, setSlot] = useState(ALL_SLOTS);
  // Which form shows in place of the cards; remounted on each open so a closed dialog keeps no token.
  // The card's name rides along, so a form titles itself from the catalog, not a guess.
  const [adding, setAdding] = useState<{ id: string; name: string } | null>(null);
  const trackerKind = adding?.id === "linear" ? "linear" : adding?.id === "jira" ? "jira" : null;
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const cards = filterCards(appCards(view), search, slot);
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
        {adding?.id === "sentry" ? (
          <SentryConnect onBack={() => setAdding(null)} onChanged={refresh} />
        ) : adding !== null && trackerKind !== null ? (
          <TrackerAdd key={trackerKind} kind={trackerKind} name={adding.name} onBack={() => setAdding(null)} onChanged={refresh} />
        ) : adding?.id === "doppler" ? (
          <DopplerAdd onBack={() => setAdding(null)} onChanged={refresh} />
        ) : (
          <div className="space-y-4">
            {notice !== null && <SaveBanner notice={notice} />}
            <div className="relative">
              <Search className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input aria-label="Search connectors" className="pl-8" placeholder="Search apps" value={search} onChange={(event) => setSearch(event.target.value)} />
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
            <section className="space-y-1 border-t pt-3">
              <h3 className="text-sm font-medium">Custom</h3>
              <p className="text-xs text-muted-foreground">No custom connectors yet.</p>
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
