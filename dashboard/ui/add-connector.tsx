/**
 * The Add connector modal on the Connectors page (#160): app cards from the
 * catalog, searched by name and filtered by Slot, and for Sentry a form that
 * tests the token, stores it in the host connector store and, when the
 * project's config does not yet read Sentry, opens the sentinel setup PR. A
 * connected Sentry card disconnects the same two ways back. Every decision is
 * in `add-connector-model.ts`; this file only draws.
 *
 * The token lives in this component's state only: it is cleared after a
 * successful save and when the dialog closes, and never drawn back into the
 * page except as the password input's value.
 */
import { useState } from "react";
import { Plus, Search } from "lucide-react";

import type { ConnectorRemoveResult, ConnectorSaveResult, ConnectorTestResult, ConnectorsView, RulesSaveResult } from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  ALL_SLOTS,
  EMPTY_SENTRY,
  NOT_ADDABLE,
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
import { ConnectorMark } from "./connector-marks";
import type { SaveNotice } from "./rules-save-model";
import { SaveBanner } from "./rules-ui";
import { useSentinel } from "./use-reads";

const SENTINEL_ROUTE = "/api/agents/sentinel";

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

/**
 * A connected Sentry card's Disconnect: confirmed inline, then the sentinel
 * switched off and, only once that PR is opened, the stored token removed. A
 * refused switch-off keeps the token, so an enabled sentinel never loses it.
 */
function Disconnect({ onChanged, onNotice }: { onChanged: () => void; onNotice: (notice: SaveNotice) => void }) {
  const remove = useCommand("/api/connectors/remove");
  const [confirming, setConfirming] = useState(false);
  const run = async () => {
    const off = await remove.send<RulesSaveResult>(SENTINEL_DISCONNECT_BODY, {}, SENTINEL_ROUTE);
    const result = off.ok ? off.value : null;
    if (!switchedOff(result)) {
      onNotice(keptNotice(result, off.ok ? null : noticeText(off.error)));
    } else {
      const removed = await remove.send<ConnectorRemoveResult>({ connector: "sentry" });
      onNotice(disconnectNotice(result, removed.ok ? removed.value : null, removed.ok ? null : noticeText(removed.error)));
    }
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
      <span className="text-xs text-muted-foreground">Remove the token and switch the sentinel off?</span>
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
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2.5">
      <ConnectorMark id={card.id} className="size-5 shrink-0" />
      <span className="flex flex-col">
        <span className="text-sm">{card.name}</span>
        <span className="text-xs text-muted-foreground">{card.slotTitle}</span>
      </span>
      <span className="ml-auto flex items-center gap-2">
        {card.action === "added" && (
          <Badge variant="secondary" className="text-[11px]">
            Added
          </Badge>
        )}
        {card.action === "added" && card.disconnectable && <Disconnect onChanged={onChanged} onNotice={onNotice} />}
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
          <span title={NOT_ADDABLE}>
            <Button size="sm" variant="outline" disabled>
              <Plus className="size-3.5" />
              Add
            </Button>
          </span>
        )}
      </span>
    </li>
  );
}

export function AddConnectorDialog({ open, onOpenChange, view, refresh }: { open: boolean; onOpenChange: (open: boolean) => void; view: ConnectorsView; refresh: () => void }) {
  const [search, setSearch] = useState("");
  const [slot, setSlot] = useState(ALL_SLOTS);
  // Which form shows in place of the cards; remounted on each open so a closed dialog keeps no token.
  const [adding, setAdding] = useState<string | null>(null);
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
        {adding === "sentry" ? (
          <SentryConnect onBack={() => setAdding(null)} onChanged={refresh} />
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
                  <CardRow key={`${card.slot}/${card.id}`} card={card} onAdd={() => setAdding(card.id)} onChanged={refresh} onNotice={setNotice} />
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
