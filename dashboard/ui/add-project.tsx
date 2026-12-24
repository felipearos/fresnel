/**
 * The add-project dialog, reached from the switcher's last item: a project
 * from a local checkout, or cloned from GitHub. The view logic is in
 * `onboarding-model.ts`; every rule is the server's.
 */
import { Check, CircleAlert, CloudDownload, FolderGit2, FolderOpen, Loader2, Lock, Plus, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { AddProjectResult, FolderPickResult, GithubReposView, ProjectSourcesView } from "../contracts";
import { CommandNotice, send, useCommandAvailability } from "./command";
import { settleCommand } from "./form-draft-session";
import {
  addRequest,
  cloneTarget,
  fieldRefusal,
  filterRepos,
  pathOf,
  readAs,
  refusalView,
  tildify,
  type AddTab,
  type RefusalView,
} from "./onboarding-model";
import { HelpTip } from "./help-tip";
import { TrackerMark } from "./tracker-marks";
import { toast } from "./toast";
import { useGithubRepos, useProjectSources } from "./use-reads";
import { Tip } from "./tip";

/** Each source says what adding from it does, so the choice is made knowing the outcome. */
const SOURCES: readonly { id: AddTab; title: string; blurb: ReactNode; icon: LucideIcon | "github" }[] = [
  {
    id: "local",
    title: "Local checkout",
    blurb: "A git checkout already on this host. Pick one Ralph found, or give its path.",
    icon: FolderGit2,
  },
  {
    id: "github",
    title: "Clone from GitHub",
    blurb: (
      <>
        Cloned with <code className="font-mono">gh</code> next to your other projects, then added like a local
        checkout.
      </>
    ),
    icon: "github",
  },
];

function SourcePicker({ source, onPick }: { source: AddTab; onPick: (source: AddTab) => void }) {
  return (
    <div className="grid grid-cols-1 overflow-hidden border sm:grid-cols-2" role="group" aria-label="Add from">
      {SOURCES.map(({ id, title, blurb, icon: Icon }) => {
        const picked = id === source;
        const iconClass = cn("size-4 shrink-0", picked ? "text-foreground" : "text-muted-foreground");
        return (
          <button
            key={id}
            type="button"
            aria-pressed={picked}
            onClick={() => onPick(id)}
            className={cn(
              "-mr-px -mb-px border-r border-b px-3.5 py-3 text-left transition-colors outline-none hover:bg-muted/40 focus-visible:bg-muted/40",
              picked && "bg-foreground/[0.07] shadow-[inset_2px_0_0_var(--foreground)] hover:bg-foreground/[0.07]",
            )}
          >
            <span className="flex items-center gap-2">
              {Icon === "github" ? <TrackerMark kind="github" className={iconClass} /> : <Icon aria-hidden className={iconClass} />}
              <span className="flex-1 text-xs font-semibold">{title}</span>
              {picked && <Check aria-hidden className="size-3.5 shrink-0" />}
            </span>
            <span className="mt-1 block pl-6 text-xs text-muted-foreground">{blurb}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * The operator's own repos (`gh repo list` leaves out org repos they do not
 * own), counted as the filter narrows them so an empty list reads as "no
 * match" rather than "nothing loaded".
 */
function RepoList({
  repos,
  query,
  onPick,
  onRetry,
}: {
  repos: Repos;
  query: string;
  onPick: (nameWithOwner: string) => void;
  onRetry: () => void;
}) {
  if (repos.state === "error") {
    return (
      <div className="flex items-center justify-between gap-3 border px-3 py-2.5 text-xs text-status-bad">
        <span className="min-w-0">Could not list repositories: {repos.message}</span>
        <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  }
  const total = repos.state === "ready" ? repos.data.repos.length : null;
  const shown = repos.state === "ready" ? filterRepos(repos.data.repos, query) : [];
  return (
    <div className="border">
      <div className="flex justify-between border-b px-3 py-1.5 text-xs font-semibold text-muted-foreground">
        <span>Your repositories</span>
        <span aria-live="polite">
          {total === null ? (
            "…"
          ) : shown.length === total ? (
            <span className="text-foreground">{total}</span>
          ) : (
            <>
              {shown.length} of <span className="text-foreground">{total}</span> match
            </>
          )}
        </span>
      </div>
      <div className="max-h-56 overflow-y-auto">
        {repos.state === "loading" ? (
          // Shaped as the rows they stand for: a name, a description under it.
          <ul role="status" aria-label="Listing your repositories">
            {["w-40", "w-32", "w-48"].map((width, index) => (
              <li key={width} aria-hidden="true" className={cn("grid gap-1.5 border-b border-border/50 px-3 py-2 last:border-b-0", index === 2 && "opacity-60")}>
                <Skeleton className={cn("h-3.5", width)} />
                <Skeleton className="h-3 w-2/3" />
              </li>
            ))}
          </ul>
        ) : shown.length === 0 ? (
          <p className="px-3 py-3.5 text-xs text-muted-foreground">
            {total === 0 ? "You have no repositories of your own." : "None of your repos match."} A full{" "}
            <code className="font-mono">owner/name</code> still clones any repo you can read, org repos included.
          </p>
        ) : (
          <ul>
            {shown.map((entry) => {
              const picked = query.trim() === entry.nameWithOwner;
              const slash = entry.nameWithOwner.indexOf("/");
              return (
                <li key={entry.nameWithOwner} className="border-b border-border/50 last:border-b-0">
                  <button
                    type="button"
                    aria-pressed={picked}
                    onClick={() => onPick(entry.nameWithOwner)}
                    className={cn(
                      "grid w-full grid-cols-[1fr_auto] items-center gap-2.5 px-3 py-2 text-left transition-colors outline-none hover:bg-muted/40 focus-visible:bg-muted/40",
                      picked && "bg-foreground/[0.07] shadow-[inset_2px_0_0_var(--foreground)] hover:bg-foreground/[0.07]",
                    )}
                  >
                    <span className="grid min-w-0">
                      <span className="truncate font-mono text-xs max-md:break-all max-md:whitespace-normal">
                        <span className="text-muted-foreground">{entry.nameWithOwner.slice(0, slash + 1)}</span>
                        <span className="font-semibold">{entry.nameWithOwner.slice(slash + 1)}</span>
                      </span>
                      {entry.description !== null && (
                        <span className="mt-0.5 truncate text-xs text-muted-foreground max-md:whitespace-normal">{entry.description}</span>
                      )}
                    </span>
                    <span className="flex items-center gap-2">
                      {entry.isPrivate && (
                        <span className="flex items-center gap-1 border px-1.5 py-0.5 text-xs font-semibold text-muted-foreground">
                          <Lock aria-hidden className="size-2.5" />
                          Private
                        </span>
                      )}
                      {picked && <Check aria-hidden className="size-3.5" />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

type Sources = { state: "loading" } | { state: "ready"; data: ProjectSourcesView } | { state: "error"; message: string };

/**
 * The checkouts the server found on this host, so adding one is a click. A
 * project already added is shown, marked and not pickable, so a checkout that
 * seems missing is explained rather than absent. A failed scan only hides the
 * list: the path field and Browse stand beside it.
 */
function CheckoutList({ sources, picked, into, onPick }: { sources: Sources; picked: string; into?: string; onPick: (path: string) => void }) {
  // Another project's checkout can join this one, and the plan says what that takes; this one's own cannot again.
  const taken = (registered: string | null): boolean => (into === undefined ? registered !== null : registered === into);
  if (sources.state === "error") return null;
  const home = sources.state === "ready" ? sources.data.home : null;
  const checkouts = sources.state === "ready" ? sources.data.checkouts : [];
  if (sources.state === "ready" && checkouts.length === 0) return null;
  const free = checkouts.filter((checkout) => !taken(checkout.registered)).length;
  return (
    <div className="border">
      <div className="flex justify-between border-b px-3 py-1.5 text-xs font-semibold text-muted-foreground">
        <span>Found on this machine</span>
        <span aria-live="polite" className="text-foreground">
          {sources.state === "loading" ? "…" : free}
        </span>
      </div>
      <div className="max-h-48 overflow-y-auto">
        {sources.state === "loading" ? (
          <ul role="status" aria-label="Looking for checkouts">
            {["w-56", "w-44"].map((width, index) => (
              <li key={width} aria-hidden="true" className={cn("border-b border-border/50 px-3 py-2 last:border-b-0", index === 1 && "opacity-60")}>
                <Skeleton className={cn("h-3.5", width)} />
              </li>
            ))}
          </ul>
        ) : (
          <ul>
            {checkouts.map(({ path, registered }) => {
              const shown = tildify(path, home);
              const slash = shown.lastIndexOf("/");
              const chosen = pathOf(picked) === path || pathOf(picked) === shown;
              return (
                // A disabled button takes no hover, so its reason hangs on the row.
                <Tip key={path} content={registered === null ? undefined : taken(registered) ? `Already added as ${registered}` : `The dashboard has it as ${registered}`}>
                  <li className="border-b border-border/50 last:border-b-0">
                    <button
                      type="button"
                      aria-pressed={chosen}
                      disabled={taken(registered)}
                      title={registered === null ? path : undefined}
                      onClick={() => onPick(shown)}
                      className={cn(
                        "flex w-full items-center gap-2.5 px-3 py-1.5 text-left transition-colors outline-none hover:bg-muted/40 focus-visible:bg-muted/40 max-md:min-h-8 disabled:cursor-default disabled:hover:bg-transparent",
                        chosen && "bg-foreground/[0.07] shadow-[inset_2px_0_0_var(--foreground)] hover:bg-foreground/[0.07]",
                      )}
                    >
                      <span className={cn("min-w-0 flex-1 truncate font-mono text-xs max-md:break-all max-md:whitespace-normal", taken(registered) && "opacity-50")}>
                        <span className="text-muted-foreground">{shown.slice(0, slash + 1)}</span>
                        <span className="font-semibold">{shown.slice(slash + 1)}</span>
                      </span>
                      {registered !== null ? (
                        <span className="shrink-0 text-xs text-muted-foreground">{taken(registered) ? "already added" : `project ${registered}`}</span>
                      ) : (
                        chosen && <Check aria-hidden className="size-3.5 shrink-0" />
                      )}
                    </button>
                  </li>
                </Tip>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Under a field: what it will be sent as, or why it was refused. */
function FieldNote({ id, error, readAs }: { id: string; error: string | null; readAs: string | null }) {
  // Always drawn, empty when there is nothing to say: the field's
  // aria-describedby names this id.
  if (error !== null) {
    return (
      <p id={id} className="text-xs text-status-bad">
        {error}
      </p>
    );
  }
  return (
    <p id={id} className={cn("flex items-center gap-1 text-xs text-status-good", readAs === null && "hidden")}>
      {readAs !== null && (
        <>
          <Check aria-hidden className="size-3" />
          Read as <code className="font-mono">{readAs}</code>
        </>
      )}
    </p>
  );
}

/** What a project goes by when nobody names it: its folder. */
const projectLabel = (place: string): string => place.replace(/\/+$/, "").split("/").at(-1) ?? "";

function NameField({ value, placeholder, onChange }: { value: string; placeholder: string; onChange: (name: string) => void }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor="add-project-name">Project name</Label>
      <Input id="add-project-name" value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
      <p className="text-xs text-muted-foreground">Optional. Left blank, it goes by its folder.</p>
    </div>
  );
}

/** Seconds since `busy` turned on, for a clone that takes a while; null while idle. */
function useElapsed(busy: boolean): number | null {
  const [elapsed, setElapsed] = useState<number | null>(null);
  useEffect(() => {
    if (!busy) {
      setElapsed(null);
      return;
    }
    const start = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  return elapsed;
}

/** The button on the right, and on the left what pressing it will do. */
function FormFooter({ note, children }: { note: ReactNode; children: ReactNode }) {
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t pt-4">
      <p className="min-w-0 flex-1 text-xs text-muted-foreground">{note}</p>
      {children}
    </div>
  );
}

/**
 * The first-run screen's two ways in, each opening the add dialog with its
 * source already picked: one click to the form, instead of a generic Add
 * button and then the same choice again inside the dialog.
 */
export function FirstProjectSources({ disabled, onPick }: { disabled: boolean; onPick: (source: AddTab) => void }) {
  const cards: { id: AddTab; title: string; blurb: string; icon: LucideIcon | "github" }[] = [
    { id: "local", title: "On this machine", blurb: "Pick a folder you've already cloned", icon: FolderGit2 },
    { id: "github", title: "On GitHub", blurb: "Ralph clones it for you", icon: "github" },
  ];
  return (
    <div className="grid gap-2" role="group" aria-label="Where is the repo?">
      {cards.map(({ id, title, blurb, icon: Icon }) => (
        <button
          key={id}
          type="button"
          disabled={disabled}
          onClick={() => onPick(id)}
          className="flex items-center gap-3 border px-3.5 py-3 text-left transition-colors outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          {Icon === "github" ? (
            <TrackerMark kind="github" className="size-5 shrink-0" />
          ) : (
            <Icon aria-hidden className="size-5 shrink-0" />
          )}
          <span className="grid min-w-0 flex-1">
            <span className="text-sm font-semibold">{title}</span>
            <span className="text-xs text-muted-foreground">{blurb}</span>
          </span>
          <Plus aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      ))}
    </div>
  );
}

type Repos = { state: "loading" } | { state: "ready"; data: GithubReposView } | { state: "error"; message: string };

export function AddProjectDialog({
  open,
  onOpenChange,
  onAdded,
  into,
  onPicked,
  initialTab = "local",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the registered project once the server accepts it. */
  onAdded?: (result: AddProjectResult) => void;
  /** The project a repository is picked for (#926): nothing is added here, and the folder goes to `onPicked`. */
  into?: string;
  onPicked?: (path: string) => void;
  /** The source picked when the dialog opens: the empty state opens it on the card that was clicked. */
  initialTab?: AddTab;
}) {
  const [tab, setTab] = useState<AddTab>(initialTab);
  const joining = into !== undefined;
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [repo, setRepo] = useState("");
  // Null until the operator asks to change it: the server's default is used.
  const [parent, setParent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [refusal, setRefusal] = useState<RefusalView | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [parentError, setParentError] = useState<string | null>(null);
  const parentInput = useRef<HTMLInputElement>(null);
  const elapsed = useElapsed(busy && tab === "github");
  // Read each time the dialog opens: a clone made since then is listed.
  const sourcesRead = useProjectSources(open).read;
  const sources: Sources =
    sourcesRead.state === "ready"
      ? { state: "ready", data: sourcesRead.data }
      : sourcesRead.state === "error"
        ? { state: "error", message: sourcesRead.message }
        : { state: "loading" };
  const home = sources.state === "ready" ? sources.data.home : null;
  const defaultParent = sources.state === "ready" ? tildify(sources.data.cloneParent, home) : "~";
  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);
  // Listed once per open: the repo list does not change while picking. The
  // read is held from the first time the GitHub tab shows until the dialog
  // closes, so switching tabs does not list again; closing lets the store
  // forget it, and the next open lists afresh.
  const [listing, setListing] = useState(false);
  const { read: reposRead, reload: reloadRepos, busy: reposBusy } = useGithubRepos(listing);
  const reposFailed = reposRead.state === "error";
  useEffect(() => {
    if (!open) setListing(false);
    else if (tab === "github") {
      setListing(true);
      // A failed listing is asked again on coming back to the tab, as it was
      // before the store: the operator may have just fixed `gh auth`.
      if (reposFailed) reloadRepos();
    }
    // Only a tab change retries; a failure arriving must not re-ask at once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab]);
  // A retry keeps the failed snapshot while it asks, so the busy flag is what shows it is listing again.
  const repos: Repos =
    reposBusy && reposRead.state === "error"
      ? { state: "loading" }
      : reposRead.state === "ready"
      ? { state: "ready", data: reposRead.data }
      : reposRead.state === "error"
        ? { state: "error", message: reposRead.message }
        : { state: "loading" };

  // A blank Clone into means the default, in the preview as in the request.
  const target = cloneTarget(repo, parent === null || parent.trim() === "" ? defaultParent : parent.trim());

  const reset = () => {
    setName("");
    setPath("");
    setRepo("");
    setParent(null);
    setRefusal(null);
    setFieldError(null);
    setParentError(null);
    setBusy(false);
  };

  // The server opens the host's own folder dialog: a page cannot learn a
  // folder's absolute path from the browser's picker. Only the machine has
  // one, so the remote page is not offered it.
  const picker = useCommandAvailability("/api/projects/pick-folder");

  const browse = async () => {
    setPicking(true);
    setRefusal(null);
    setFieldError(null);
    const answer = settleCommand(await send<FolderPickResult>("/api/projects/pick-folder"));
    setPicking(false);
    if (answer.kind === "cancelled") return;
    if (answer.kind === "refused") {
      // A pick refusal (or an empty answer) names no checkout to register.
      setRefusal({ error: answer.error, registerLocal: null });
      return;
    }
    if (answer.value.path !== null) setPath(answer.value.path);
  };

  const submit = async (as: AddTab, input: string) => {
    const request = addRequest(as, input, as === "github" ? parent : null, joining ? "" : name);
    setRefusal(null);
    if ("error" in request) {
      setFieldError(request.error);
      return;
    }
    setBusy(true);
    setFieldError(null);
    setParentError(null);
    if (joining && request.body.source === "local") {
      const picked = request.body.path;
      reset();
      onPicked?.(picked);
      return;
    }
    const answer = settleCommand(
      await send<{ path: string } | AddProjectResult>(joining ? "/api/repos/clone" : "/api/projects", request.body),
    );
    setBusy(false);
    if (answer.kind === "cancelled") return;
    if (answer.kind === "refused") {
      // A refusal about what was typed goes under the field; the rest (an
      // empty answer included), and the clone-target offer, in the alert.
      const onField = fieldRefusal(answer.error);
      // A missing or relative folder on a clone is the Clone into field's, when it is shown.
      const aboutParent = as === "github" && parent !== null && /RelativePath|NoSuchDirectory/.test(answer.error.kind);
      if (onField !== null && aboutParent) setParentError(onField);
      else if (onField !== null) setFieldError(onField);
      else setRefusal(refusalView(answer.error));
      return;
    }
    if ("path" in answer.value) {
      reset();
      onPicked?.(answer.value.path);
      return;
    }
    const { project, nameProblem } = answer.value;
    toast({
      tone: "success",
      title: `Added ${project.id}`,
      description: `From ${tildify(project.path, home)}`,
      key: `add:${project.id}`,
    });
    // It is added either way: a second Add would be refused as a duplicate.
    if (nameProblem !== undefined) toast({ tone: "error", title: `Not named ${name.trim()}`, description: `${nameProblem}. Name it in Settings, General.`, key: `name:${project.id}` });
    reset();
    onAdded?.(answer.value);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      {/* Wide enough to show a whole checkout path, not just its first folders. */}
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{joining ? "Add repository" : "Add project"}</DialogTitle>
          <DialogDescription>
            {joining
              ? "Pick a checkout on this machine, or clone one of your GitHub repos. You see what changes before anything does."
              : "Pick a checkout on this machine, or clone one of your GitHub repos next to your other projects."}
          </DialogDescription>
        </DialogHeader>

        <SourcePicker
          source={tab}
          onPick={(next) => {
            setTab(next);
            setRefusal(null);
            setFieldError(null);
          }}
        />

        {tab === "local" ? (
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submit("local", path);
            }}
          >
            <CheckoutList
              sources={sources}
              into={into}
              picked={path}
              onPick={(next) => {
                setPath(next);
                setFieldError(null);
                setRefusal(null);
              }}
            />
            <div className="grid gap-1.5">
              <span className="flex items-center gap-1.5">
                <Label htmlFor="add-project-path">Checkout path</Label>
                <HelpTip label="About the checkout path">
                  A full path to any folder in the repo, a worktree included; <code className="font-mono">~/</code> means your
                  home folder. Ralph adds the repo's main checkout{joining ? "." : " and names the project after its folder."}
                </HelpTip>
              </span>
              <div className="flex gap-2">
                <Input
                  id="add-project-path"
                  className="font-mono"
                  placeholder="~/… or /…"
                  value={path}
                  aria-invalid={fieldError !== null}
                  aria-describedby="add-project-path-note"
                  onChange={(event) => {
                    setPath(event.target.value);
                    setFieldError(null);
                  }}
                  autoFocus
                />
                {!picker.disabled && (
                  <Button type="button" variant="outline" className="shrink-0" disabled={busy || picking} onClick={() => void browse()}>
                    {picking ? <Loader2 className="animate-spin" /> : <FolderOpen />}
                    Browse…
                  </Button>
                )}
              </div>
              <FieldNote id="add-project-path-note" error={fieldError} readAs={readAs("local", path)} />
            </div>
            {!joining && <NameField value={name} placeholder={projectLabel(readAs("local", path) ?? path)} onChange={setName} />}
            <FormFooter
              note={joining ? "Next you'll see what this changes." : "Next you'll choose its checks and loops, unless the repo already has a Ralph config."}
            >
              <Button type="submit" disabled={busy}>
                {busy ? <Loader2 className="animate-spin" /> : <Plus />}
                {joining ? "Continue" : "Add project"}
              </Button>
            </FormFooter>
          </form>
        ) : (
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submit("github", repo);
            }}
          >
            <div className="grid gap-1.5">
              <span className="flex items-center gap-1.5">
                <Label htmlFor="add-project-repo">Repository</Label>
                <HelpTip label="About cloning">
                  Pick one of yours, or paste any owner/name you can read. It is cloned with gh into ~/&lt;name&gt;; if that
                  folder already exists nothing is cloned, and you can add the folder as a local checkout instead.
                </HelpTip>
              </span>
              <Input
                id="add-project-repo"
                className="font-mono"
                placeholder="owner/name, a GitHub URL, or filter the list"
                value={repo}
                aria-invalid={fieldError !== null}
                aria-describedby="add-project-repo-note"
                onChange={(event) => {
                  setRepo(event.target.value);
                  setFieldError(null);
                }}
                autoFocus
              />
              <FieldNote id="add-project-repo-note" error={fieldError} readAs={readAs("github", repo)} />
            </div>
            <RepoList repos={repos} query={repo} onPick={setRepo} onRetry={reloadRepos} />
            {parent !== null && (
              <div className="grid gap-1.5">
                <Label htmlFor="add-project-parent">Clone into</Label>
                <Input
                  id="add-project-parent"
                  ref={parentInput}
                  className="font-mono"
                  value={parent}
                  disabled={busy}
                  aria-invalid={parentError !== null}
                  aria-describedby="add-project-parent-note"
                  onChange={(event) => {
                    setParent(event.target.value);
                    setParentError(null);
                  }}
                />
                <FieldNote id="add-project-parent-note" error={parentError} readAs={null} />
              </div>
            )}
            {!joining && <NameField value={name} placeholder={projectLabel(readAs("github", repo) ?? repo)} onChange={setName} />}
            <FormFooter
              note={
                busy && elapsed !== null ? (
                  <span role="status" className="text-foreground">
                    Cloning {target?.repo ?? "the repo"} into <code className="font-mono">{target?.folder}</code>… {elapsed} s
                  </span>
                ) : target === null ? (
                  "Pick a repo, or paste owner/name or its GitHub URL."
                ) : (
                  <>
                    Clones <span className="font-medium text-foreground">{target.repo}</span> into{" "}
                    {/* Until the scan names the default folder, `target.folder` is built on a guessed "~": it waits instead. */}
                    {parent === null && sources.state === "loading" ? (
                      <span className="inline-block h-3 w-32 animate-pulse rounded-md bg-muted align-middle">
                        <span className="sr-only">the default folder</span>
                      </span>
                    ) : (
                      <code className="font-mono">{target.folder}</code>
                    )}
                    {joining ? ", then shows what adding it changes." : ", then adds it."}
                    {/* Offered once the default is known, so Change never starts from a guess. */}
                    {parent === null && sources.state !== "loading" && (
                      <>
                        {" "}
                        <button
                          type="button"
                          className="text-foreground underline underline-offset-2 max-md:min-h-8"
                          onClick={() => {
                            setParent(defaultParent);
                            // Focused once it is drawn.
                            setTimeout(() => parentInput.current?.focus(), 0);
                          }}
                        >
                          Change
                        </button>
                      </>
                    )}
                  </>
                )
              }
            >
              <Button type="submit" disabled={busy}>
                {busy ? <Loader2 className="animate-spin" /> : <CloudDownload />}
                {busy ? "Cloning…" : joining ? "Clone and continue" : "Clone and add"}
              </Button>
            </FormFooter>
          </form>
        )}

        {refusal !== null && (
          <div role="alert" className="flex items-start gap-2.5 border border-l-2 border-status-bad/35 border-l-status-bad bg-status-bad/[0.05] px-3 py-2.5 text-sm">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-status-bad" />
            <div className="min-w-0">
              <p className="font-semibold text-status-bad">Not added</p>
              {/* A div, not a p: a refusal's problems can be a list. */}
              <div className="mt-0.5 break-words text-muted-foreground">
                <CommandNotice error={refusal.error} />
              </div>
              {refusal.registerLocal !== null && (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2.5"
                  disabled={busy}
                  onClick={() => {
                    // A local add from here on: the Local tab shows the path and any refusal of it.
                    const checkout = refusal.registerLocal!;
                    setTab("local");
                    setPath(checkout);
                    void submit("local", checkout);
                  }}
                >
                  <FolderGit2 />
                  Add {refusal.registerLocal} as a local checkout
                </Button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
