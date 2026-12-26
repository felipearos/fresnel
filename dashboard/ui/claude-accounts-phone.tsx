/**
 * The Factory's Claude accounts on a phone (#1048): the spent and logged out
 * accounts first, one row each, and a sheet with everything about one and what
 * can be done to it. The logins found on the machine wait in a closed fold, and
 * a new account has a sheet of its own. What the rows and the question before a
 * removal say is decided in `claude-accounts-model.ts`.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { LoaderCircle, Plus, RotateCcw, SquareTerminal, Trash2 } from "lucide-react";

import { CLAUDE_ACCOUNT_NAME_PATTERN, type ClaudeAccountDetectedView, type ClaudeAccountsRequest, type ClaudeAccountsView, type ClaudeAccountView } from "../contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  accountCounts,
  accountMark,
  accountsByNeed,
  accountState,
  accountWho,
  defaultDir,
  loginCommand,
  normalizeName,
  removalGroups,
  removalLine,
  timeLeftWritten,
  unregistered,
  waitingOn,
} from "./claude-accounts-model";
import { type Said, SaidLine, useAccountsCommand } from "./claude-accounts-shared";
import { CopyFoot } from "./copy-foot";
import { DetailFields, DetailSheet, type SheetRecord, type SheetView } from "./detail-sheet";
import { rowMark } from "./detail-sheet-model";
import { Fold, useFold } from "./fold";
import { SkeletonRows } from "./loading";
import { NoticeWords, PageHelp } from "./page-frame";
import { RecordList, RecordRow } from "./record-row";
import { scrollToPlace } from "./scroll-to-place";
import { TONE_TEXT } from "./shell-parts";
import { SummaryStrip, type Counter } from "./summary-strip";
import { useDetailSheet } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";

const SHEET = "claude-account";
const NEW = "new";
const REMOVE = "remove";
const accountKey = (name: string): string => `account:${name}`;
const foundKey = (dir: string): string => `found:${dir}`;

const BUTTON = "min-h-11 w-full";

const BLURB = "Registered here, usable by every project's agents.";
const HELP = "The accounts live on this machine. A change applies at each agent's next iteration: nothing is committed and no agent restarts.";

/** What the sheet can be open on. */
type Shown = { kind: "account"; account: ClaudeAccountView } | { kind: "found"; entry: ClaudeAccountDetectedView } | { kind: "new" };

/** An account being registered from the sheet `from`, which becomes that account's once a read has it. */
interface Landing {
  from: string;
  name: string;
  /** The harness said yes: until then a read that has the name shows another account's. */
  added: boolean;
}

export function AccountsOnPhone({
  phone,
  project,
  view,
  failed,
  now,
  refresh,
}: {
  /** Whether the rows show. The sheet stays either way, so a phone turned on its side keeps an open one. */
  phone: boolean;
  project: string;
  /** Null until the first read. */
  view: ClaudeAccountsView | null;
  /** Why there is no list to show. */
  failed: string | null;
  now: number;
  refresh: () => void;
}) {
  const tf = useTimeFormat();
  const sheet = useDetailSheet(SHEET);
  const fold = useFold();
  const command = useAccountsCommand(project, refresh);
  /** What the command in flight does, and to which record. */
  const [acting, setActing] = useState<{ record: string; action: ClaudeAccountsRequest["action"] } | null>(null);
  /** What a command answered, in the sheet it was sent from. */
  const [inSheet, setInSheet] = useState<{ record: string; said: Said } | null>(null);
  /** The same with no sheet to say it in: it was closed, or its account is gone. */
  const [onPage, setOnPage] = useState<Said>(null);
  const [underFound, setUnderFound] = useState<Said>(null);
  const [landing, setLanding] = useState<Landing | null>(null);
  /** The accounts whose login was started from here: the page waits for it to land. */
  const [awaiting, setAwaiting] = useState<readonly string[]>([]);
  /** The name typed for a found login, and which one it is for. */
  const [renamed, setRenamed] = useState<{ record: string; name: string } | null>(null);
  const [name, setName] = useState("");
  const [custom, setCustom] = useState(false);
  const [typedDir, setTypedDir] = useState("");

  // A read that says why it has no list has empty ones. An open sheet goes on by the last good
  // list: from an empty one, the question before a removal would say that no agent uses the account.
  const [good, setGood] = useState<ClaudeAccountsView | null>(null);
  if (view !== null && view.problem === null && view !== good) setGood(view);
  const list = view !== null && view.problem === null ? view : good;
  const found = list === null ? [] : unregistered(list.detected);
  const taken = new Set(list?.accounts.map((account) => account.name));
  const { open, close } = sheet;
  const shown = sheet.isOpen ? sheet.record : null;

  /** The record on show now, for an answer that comes later. */
  const showing = useRef(shown);
  const asking = useRef(false);
  useEffect(() => {
    asking.current = sheet.view === REMOVE;
  }, [sheet.view]);
  useEffect(() => {
    showing.current = shown;
    if (shown === null) setInSheet(null);
    else setOnPage(null);
  }, [shown]);
  const say = (record: string, said: Said): void => {
    if (showing.current === record) setInSheet({ record, said });
    else setOnPage(said);
  };

  const find = (record: string): Shown | null | undefined => {
    if (record === NEW) return { kind: "new" };
    if (list === null) return undefined;
    const account = list.accounts.find((one) => accountKey(one.name) === record);
    if (account !== undefined) return { kind: "account", account };
    const entry = found.find((one) => foundKey(one.configDir) === record);
    return entry === undefined ? null : { kind: "found", entry };
  };

  // Registered, and the list has it: its sheet takes the place of the form, so the login is the next tap.
  const landed = landing !== null && landing.added && taken.has(landing.name) ? landing : null;
  useEffect(() => {
    if (landed === null) return;
    setLanding(null);
    if (landed.from === NEW) {
      setName("");
      setTypedDir("");
      setCustom(false);
    }
    const said = { ok: true, text: `Added ${landed.name}` };
    if (showing.current !== landed.from) return setOnPage(said);
    const record = accountKey(landed.name);
    setInSheet({ record, said });
    open(record);
  }, [landed, open]);

  // An account removed elsewhere has nothing left to say or to do. One that is being registered leaves the found ones first.
  const gone = shown !== null && landing?.from !== shown && find(shown) === null;
  const left = gone && inSheet !== null && inSheet.record === shown ? inSheet.said : null;
  useEffect(() => {
    if (!gone) return;
    // Refused because it is gone: the answer outlives the sheet it was in.
    if (left !== null) setOnPage(left);
    close();
  }, [gone, left, close]);

  // Say so when a login lands: the next read flips the row, and nothing else would.
  const wasIn = useRef(new Map<string, boolean>());
  useEffect(() => {
    if (list === null) return;
    for (const account of list.accounts) {
      if (!account.loggedIn || wasIn.current.get(account.name) !== false) continue;
      const record = accountKey(account.name);
      const said = { ok: true, text: `${account.name} is logged in${account.email === null ? "" : ` as ${account.email}`}` };
      if (showing.current === record) setInSheet({ record, said });
      else if (awaiting.includes(account.name)) setOnPage(said);
    }
    wasIn.current = new Map(list.accounts.map((account) => [account.name, account.loggedIn]));
    // One that is logged in, or gone, is waited for no longer.
    const waits = awaiting.filter((one) => wasIn.current.get(one) === false);
    if (waits.length < awaiting.length) setAwaiting(waits);
  }, [list, awaiting]);

  const send = async (record: string, request: ClaudeAccountsRequest): Promise<Said> => {
    setActing({ record, action: request.action });
    setInSheet(null);
    try {
      return await command.run(request);
    } finally {
      setActing(null);
    }
  };
  // With no list ever read, nothing says what a command would do.
  const off = command.disabled || command.pending || list === null;
  const waits = (account: string): void => setAwaiting((now) => (now.includes(account) ? now : [...now, account]));

  const clearLimit = (account: ClaudeAccountView): void => {
    const record = accountKey(account.name);
    void send(record, { action: "clear-limit", name: account.name }).then((said) => say(record, said));
  };
  const login = (account: ClaudeAccountView): void => {
    const record = accountKey(account.name);
    void send(record, { action: "login", name: account.name }).then((said) => {
      say(record, said);
      if (said?.ok === true) waits(account.name);
    });
  };
  const remove = (account: ClaudeAccountView): void => {
    const record = accountKey(account.name);
    void send(record, { action: "remove", name: account.name }).then((said) => {
      const here = showing.current === record;
      if (said?.ok === true) {
        if (here) sheet.close();
        // After the close, which would otherwise be the moment the page's line is cleared.
        setOnPage(said);
        return;
      }
      // Refused: the answer stands beside the button it is about.
      // Only from the question: the operator may have gone back while it ran, and one more step closes the sheet.
      if (here && asking.current) sheet.back();
      say(record, said);
    });
  };
  const add = (from: string, account: string, dir: string): void => {
    setLanding({ from, name: account, added: false });
    void send(from, { action: "add", name: account, dir }).then((said) => {
      if (said?.ok !== true) {
        setLanding(null);
        say(from, said);
        return;
      }
      setLanding({ from, name: account, added: true });
      // At once: the read that has the account may be a poll away.
      say(from, said);
    });
  };

  /** What a sheet's command answered, over its buttons, and why they are off. */
  const answer = (record: string): ReactNode => (
    <>
      {failed !== null && <p className={cn("line-clamp-3 w-full text-xs [overflow-wrap:anywhere]", TONE_TEXT.warn)}>The accounts could not be read again: {failed}</p>}
      {command.why !== null && <p className={cn("w-full text-xs", TONE_TEXT.warn)}>{command.why}</p>}
      {inSheet !== null && inSheet.record === record && inSheet.said !== null && (
        // A long refusal scrolls in its own box: the buttons under it stay in reach.
        <div className="max-h-[30dvh] w-full overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
          <SaidLine said={inSheet.said} />
        </div>
      )}
    </>
  );

  const accountSheet = (account: ClaudeAccountView): SheetRecord => {
    const record = accountKey(account.name);
    const state = accountState(account, now);
    const busy = acting?.record === record ? acting.action : null;
    const line = loginCommand(account.configDir);
    const waiting = list === null ? [] : waitingOn(list, account.name);
    const fields: { label: string; value: ReactNode }[] = [
      {
        label: "Status",
        value: (
          <span className={state === "available" ? TONE_TEXT.good : TONE_TEXT.warn}>
            {state === "limited" ? "Out of usage" : accountMark(account, now).label}
          </span>
        ),
      },
    ];
    if (state === "limited") {
      fields.push(
        { label: "Resets", value: `${tf.stamp(account.limitedUntil!)}, in ${timeLeftWritten(account.limitedUntil!, now)}` },
        { label: "Waiting for it", value: waiting.length === 0 ? "No agent" : <span className="font-mono">{waiting.join(", ")}</span> },
      );
    }
    fields.push({ label: "Email", value: accountWho(account) });
    if (account.organization !== null) fields.push({ label: "Organization", value: account.organization });
    fields.push({ label: "Directory", value: <span className="font-mono">{account.configDir}</span> });

    return {
      title: <span className="font-mono">{account.name}</span>,
      body: (
        <div className="space-y-3">
          <DetailFields fields={fields} />
          {state === "logged-out" && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {/* Selectable: this is the way out when the copy is refused. */}
              Or run <code className="rounded bg-muted px-1 select-text [overflow-wrap:anywhere]">{line}</code> in a terminal on the machine. Then type{" "}
              <code className="rounded bg-muted px-1">/login</code>.
            </p>
          )}
        </div>
      ),
      foot: (
        <>
          {answer(record)}
          {state === "limited" && (
            <>
              <Button className={BUTTON} disabled={off} onClick={() => clearLimit(account)}>
                <RotateCcw />
                {busy === "clear-limit" ? "Trying…" : "Try again now"}
              </Button>
              <p className="w-full text-xs text-muted-foreground">Use this if the limit was lifted early (new plan, extra usage).</p>
            </>
          )}
          {state === "logged-out" && (
            <>
              <Button className={BUTTON} disabled={off} onClick={() => login(account)}>
                <SquareTerminal />
                {busy === "login" ? "Opening…" : "Log in…"}
              </Button>
              <p className="w-full text-xs text-muted-foreground">Opens a terminal on the machine.</p>
              <CopyFoot text={line} label="Copy command" variant="outline" onCopied={() => waits(account.name)} />
              {awaiting.includes(account.name) && (
                <p role="status" className="flex w-full items-center gap-1.5 text-xs text-muted-foreground">
                  <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin" />
                  Waiting for the login; this page updates by itself.
                </p>
              )}
            </>
          )}
          <div className={cn("w-full", state !== "available" && "mt-1 border-t pt-3")}>
            <Button variant="ghost" className={cn(BUTTON, TONE_TEXT.bad)} disabled={off} onClick={() => sheet.show(REMOVE)}>
              <Trash2 />
              Remove…
            </Button>
          </div>
        </>
      ),
      views: { [REMOVE]: removeView(account, busy === "remove") },
    };
  };

  const removeView = (account: ClaudeAccountView, busy: boolean): SheetView => {
    const groups = list === null ? [] : removalGroups(list, account.name);
    return {
      title: `Remove ${account.name}?`,
      body: (
        <div className="space-y-3 text-sm">
          {groups.length === 0 && <p>No agent uses {account.name}.</p>}
          {groups.length > 0 && (
            <ul className="space-y-3">
              {groups.map((group) => (
                <li key={`${group.keeps} ${group.fallsTo}`}>
                  <p className={cn("font-medium", group.toMachine && TONE_TEXT.warn)}>{removalLine(group)}</p>
                  {group.agents.length > 0 && <p className="font-mono text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">{group.agents.join(", ")}</p>}
                  {group.project && group.agents.length > 0 && <p className="text-xs leading-5 text-muted-foreground">So does the project's default.</p>}
                  {group.keeps && <p className="text-xs leading-5 text-muted-foreground">Without {account.name} as a fallback.</p>}
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">The login stays in {account.configDir}, so it can be registered again later.</p>
        </div>
      ),
      foot: (
        <>
          {answer(accountKey(account.name))}
          <div className="flex w-full gap-2">
            <Button variant="outline" className="h-11" disabled={busy} onClick={sheet.back}>
              Cancel
            </Button>
            <Button variant="destructive" className="h-auto min-h-11 min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere]" disabled={off} onClick={() => remove(account)}>
              {busy ? "Removing…" : `Remove ${account.name}`}
            </Button>
          </div>
        </>
      ),
    };
  };

  /** Why a typed name cannot be used, or null; an empty one is only not there yet. */
  const nameProblem = (typed: string): string | null => {
    const normalized = normalizeName(typed);
    if (normalized === "") return null;
    if (!CLAUDE_ACCOUNT_NAME_PATTERN.test(normalized)) return "Letters, digits, - or _, starting with a letter or digit";
    // Its own name, for the moment between the list that has it and the sheet that shows it.
    return taken.has(normalized) && landing?.name !== normalized ? `${normalized} is registered already` : null;
  };

  const foundSheet = (entry: ClaudeAccountDetectedView): SheetRecord => {
    const record = foundKey(entry.configDir);
    const typed = renamed?.record === record ? renamed.name : entry.suggestedName;
    const fields = [{ label: "Login", value: accountWho(entry) }];
    if (entry.organization !== null) fields.push({ label: "Organization", value: entry.organization });
    return {
      title: "Found on this machine",
      body: (
        <div className="space-y-3">
          <NameForm
            form="claude-found-form"
            value={typed}
            problem={nameProblem(typed)}
            disabled={command.disabled}
            onChange={(next) => setRenamed({ record, name: next })}
            onSubmit={() => !off && add(record, normalizeName(typed), entry.configDir)}
          />
          <DetailFields fields={[...fields, { label: "Directory", value: <span className="font-mono">{entry.configDir}</span> }]} />
        </div>
      ),
      foot: submitFoot(record, "claude-found-form", typed, "Register", "Registering…"),
    };
  };

  const normalized = normalizeName(name);
  const fresh = normalized !== "" && nameProblem(name) === null ? defaultDir(normalized) : null;
  const newSheet = (): SheetRecord => ({
    title: "New account",
    body: (
      <NameForm
        form="claude-new-form"
        value={name}
        placeholder="work"
        problem={nameProblem(name)}
        disabled={command.disabled}
        onChange={setName}
        onSubmit={() => !off && add(NEW, normalized, typedDir.trim() === "" || !custom ? defaultDir(normalized) : typedDir.trim())}
      >
        {custom ? (
          <div className="space-y-1.5">
            <Label htmlFor="claude-new-dir">Directory</Label>
            <Input
              id="claude-new-dir"
              className="h-11 font-mono"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={fresh ?? "~/.claude-<name>"}
              value={typedDir}
              disabled={command.disabled}
              onChange={(event) => setTypedDir(event.target.value)}
            />
          </div>
        ) : (
          <>
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{fresh === null ? "Saved in a directory named after it." : `Saved in ${fresh}`}</p>
            <Button type="button" variant="outline" className="h-11" onClick={() => setCustom(true)}>
              Custom directory
            </Button>
          </>
        )}
      </NameForm>
    ),
    foot: submitFoot(NEW, "claude-new-form", name, "Add", "Adding…"),
  });

  const submitFoot = (record: string, form: string, typed: string, label: string, busy: string): ReactNode => {
    const running = landing?.from === record;
    return (
      <>
        {answer(record)}
        <Button type="submit" form={form} className={BUTTON} disabled={off || running || normalizeName(typed) === "" || nameProblem(typed) !== null}>
          {running ? busy : label}
        </Button>
      </>
    );
  };

  const counts = list === null ? null : accountCounts(list, now);
  /** One account opens; of several, the first is shown in the list. */
  const goTo = (names: readonly string[]): void => {
    if (names.length === 1) return open(accountKey(names[0]!));
    const row = document.querySelector<HTMLElement>(`[data-record="${CSS.escape(rowMark(SHEET, accountKey(names[0]!)))}"]`);
    if (row !== null) scrollToPlace(row);
  };
  const counters: Counter[] =
    counts === null
      ? []
      : [
          { id: "limited", count: counts.limited.length, label: "out of usage", tone: "warn", onJump: () => goTo(counts.limited) },
          { id: "logged-out", count: counts.loggedOut.length, label: "not logged in", tone: "warn", onJump: () => goTo(counts.loggedOut) },
          { id: "found", count: counts.found, label: "found", onJump: () => fold.reveal() },
        ];
  const newRow = sheet.row(NEW);

  return (
    <>
      {phone && (
        <div className="space-y-4" aria-label="Claude accounts" role="group">
          <PageHelp>{BLURB}</PageHelp>
          <PageHelp>{HELP}</PageHelp>
          {onPage !== null && <SaidLine said={onPage} />}
          {failed !== null ? (
            <p className={cn("text-sm [overflow-wrap:anywhere]", TONE_TEXT.bad)}>{failed}</p>
          ) : list === null ? (
            <div data-page-bleed className="border-y">
              {/* The first and last row get back the padding a list inside a card does without. */}
              <SkeletonRows count={5} className="[&>div]:px-4 [&>div:first-child]:pt-3 [&>div:last-child]:pb-3" />
            </div>
          ) : (
            <>
              {list.problems.length > 0 && (
                <ul className={cn("text-xs", TONE_TEXT.warn)}>
                  {list.problems.map((problem) => (
                    <li key={problem} className="flex">
                      <NoticeWords>{problem}</NoticeWords>
                    </li>
                  ))}
                </ul>
              )}
              <SummaryStrip label="Accounts in short" counters={counters} />
              {list.accounts.length === 0 && <p className="text-sm text-muted-foreground">No account yet. Add one, then log it in.</p>}
              <div data-page-bleed className="divide-y border-y empty:hidden [&_[data-slot=collapsible-trigger]]:px-4">
                {list.accounts.length > 0 && (
                  <RecordList
                    groups={[{ items: accountsByNeed(list.accounts, now) }]}
                    itemKey={(account) => account.name}
                    render={(account) => (
                      <RecordRow
                        className="px-4"
                        title={<span className="font-mono">{account.name}</span>}
                        status={accountMark(account, now)}
                        facts={[accountWho(account)]}
                        {...sheet.row(accountKey(account.name))}
                      />
                    )}
                  />
                )}
                {found.length > 0 && (
                  <Fold fold={fold} memory="claude-accounts-found" title="Found on this machine" count={found.length} summary="Not registered">
                    <RecordList
                      groups={[{ items: found }]}
                      itemKey={(entry) => entry.configDir}
                      render={(entry) => (
                        <RecordRow className="px-4" title={<span className="font-mono">{entry.suggestedName}</span>} facts={[accountWho(entry)]} {...sheet.row(foundKey(entry.configDir))} />
                      )}
                    />
                    {found.length > 1 && (
                      <div className="border-t px-4 py-3">
                        <Button
                          variant="outline"
                          className={BUTTON}
                          disabled={off}
                          onClick={() => {
                            setUnderFound(null);
                            void command.runAll(found.map((entry) => ({ action: "add", name: entry.suggestedName, dir: entry.configDir }))).then(setUnderFound);
                          }}
                        >
                          {command.pending && acting === null ? "Registering…" : `Register all found (${found.length})`}
                        </Button>
                      </div>
                    )}
                  </Fold>
                )}
              </div>
              {/* Under the fold and not in it: with all of them registered there is no fold left. */}
              {underFound !== null && <SaidLine said={underFound} />}
              <Button
                variant="outline"
                className={BUTTON}
                data-record={newRow.record}
                aria-haspopup="dialog"
                onClick={(event) => {
                  // Safari gives a tapped button no focus, and the sheet gives the focus back to what had it.
                  event.currentTarget.focus({ preventScroll: true });
                  newRow.onOpen();
                }}
              >
                <Plus />
                New account
              </Button>
            </>
          )}
        </div>
      )}
      {/* The sheet works on a phone turned on its side, so what it leaves behind is said there too. */}
      {!phone && onPage !== null && <SaidLine said={onPage} />}
      <DetailSheet sheet={sheet} find={find}>
        {(on) => (on.kind === "account" ? accountSheet(on.account) : on.kind === "found" ? foundSheet(on.entry) : newSheet())}
      </DetailSheet>
    </>
  );
}

/** A name to register under, with what is wrong with it; the button is in the sheet's foot. */
function NameForm({
  form,
  value,
  placeholder,
  problem,
  disabled,
  onChange,
  onSubmit,
  children,
}: {
  form: string;
  value: string;
  placeholder?: string;
  problem: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
  children?: ReactNode;
}) {
  const id = `${form}-name`;
  return (
    <form
      id={form}
      noValidate
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (problem === null && normalizeName(value) !== "") onSubmit();
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor={id}>Name</Label>
        <Input
          id={id}
          className="h-11 font-mono"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          aria-invalid={problem !== null}
          aria-describedby={problem === null ? undefined : `${id}-problem`}
          onChange={(event) => onChange(event.target.value)}
        />
        {problem !== null && (
          <p id={`${id}-problem`} className={cn("text-xs", TONE_TEXT.warn)}>
            {problem}
          </p>
        )}
      </div>
      {children}
    </form>
  );
}
