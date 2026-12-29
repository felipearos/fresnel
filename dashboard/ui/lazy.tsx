/**
 * Loads a module's exported component on demand, as a chunk of its own (#119):
 * `lazyNamed` the first time it renders, `lazyDialog` the first time it is
 * opened, each behind a placeholder. The heavier screens (settings, evals, the
 * lineup editor, setup, agents, the states gallery, the intake, a ticket's and
 * a pull request's detail) and the Add project dialog go through it, so the
 * first load carries only the overview and loop pages.
 *
 * A screen is split only if no entry module imports it statically: import it
 * through here everywhere, or a single static import pulls it back into the
 * entry. A type-only import does not. `remote/vercel-config.test.ts` builds the
 * shell and fails when a screen in its `SPLIT_SCREENS` is in the entry, so a
 * newly split screen is added to that list.
 *
 * A chunk that will not load reloads the page once, then says so in its own
 * place, so the rest of the page keeps working (`lazy-model.ts`).
 */
import { lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CHUNK_RELOAD_KEY, chunkFailure } from "./lazy-model";
import { SkeletonCards } from "./loading";

/** The props a module's exported component takes. */
type PropsOf<T> = T extends ComponentType<infer P> ? P : never;

/**
 * What a screen shows while its chunk loads. It serves every split screen, so
 * it cannot know their headings: it draws the shape most of them open with (a
 * heading, an intro line, a few cards) rather than one grey block, and the
 * page that replaces it does not jump as far.
 */
export function ScreenLoading() {
  return (
    <div className="space-y-6">
      {/* The cards below announce the load; the heading lines are decoration. */}
      <div aria-hidden="true" className="space-y-2">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-3.5 w-2/3 max-w-xl" />
      </div>
      <SkeletonCards count={3} />
    </div>
  );
}

/** What a screen shows when its chunk would not load twice running: the page itself keeps working. */
function ChunkFailed() {
  return (
    <Alert variant="destructive" role="alert">
      <AlertTitle>This part of the dashboard did not load</AlertTitle>
      <AlertDescription>
        <p>The dashboard may have been updated since this page opened, or the connection dropped.</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/**
 * What a dialog or sheet shows when its chunk would not load twice running.
 * It takes the dialog's place, which sits inline in a card or a rail, so like
 * {@link DialogLoading} it floats in the corner, only while the dialog is
 * open, and closes the way the dialog would.
 */
function DialogChunkFailed({ open, onOpenChange }: { open?: boolean; onOpenChange?: (open: boolean) => void }) {
  if (!open) return null;
  return (
    <div role="alert" data-corner-note className="fixed right-4 bottom-4 z-50 max-w-sm rounded-md border border-destructive bg-background px-3 py-2 text-sm shadow-md">
      <p className="font-medium text-destructive">This part of the dashboard did not load</p>
      <p className="text-muted-foreground">The dashboard may have been updated since this page opened, or the connection dropped.</p>
      <div className="mt-2 flex gap-2">
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
          Reload
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onOpenChange?.(false)}>
          Close
        </Button>
      </div>
    </div>
  );
}

/**
 * A chunk that would not load. Without this, `React.lazy` throws the rejection
 * during render and keeps it, so one stale chunk name after a redeploy took
 * the whole route down until a full reload. The first failure reloads the
 * tab (the new document names the new chunks); a second one soon after is
 * shown in place, as `failed` ({@link chunkFailure}).
 */
function recover(failed: ComponentType<object>): Promise<{ default: ComponentType<object> }> {
  let last: string | null = null;
  try {
    last = window.sessionStorage.getItem(CHUNK_RELOAD_KEY);
  } catch {
    // Storage blocked: decide as if this tab had not reloaded yet.
  }
  if (chunkFailure(Date.now(), last) === "show") return Promise.resolve({ default: failed });
  try {
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    // Without storage a second failure cannot be told apart, so show it now
    // rather than risk reloading in a loop.
    return Promise.resolve({ default: failed });
  }
  window.location.reload();
  // Stays suspended, showing the fallback, until the reload replaces the page.
  return new Promise(() => {});
}

/**
 * `name` exported by the module `load` imports, as a component that fetches
 * the module the first time it renders and shows `fallback` until then.
 */
export function lazyNamed<M extends Record<K, ComponentType<never>>, K extends keyof M & string>(
  load: () => Promise<M>,
  name: K,
  fallback: ReactNode = <ScreenLoading />,
): ComponentType<PropsOf<M[K]>> {
  return lazyWith(load, name, fallback, ChunkFailed) as ComponentType<PropsOf<M[K]>>;
}

/** {@link lazyNamed}, showing `failed` when the chunk would not load twice running. */
function lazyWith<M extends Record<K, ComponentType<never>>, K extends keyof M & string>(
  load: () => Promise<M>,
  name: K,
  fallback: ReactNode,
  failed: ComponentType<object>,
): ComponentType<object> {
  // Typed loosely inside: the caller's props pass through untouched, and the
  // exported signatures hold them to the exported component's own.
  const Lazy = lazy(() =>
    load().then(
      (module) => ({ default: module[name] as unknown as ComponentType<object> }),
      () => recover(failed),
    ),
  );
  function Loaded(props: object) {
    return (
      <Suspense fallback={fallback}>
        <Lazy {...props} />
      </Suspense>
    );
  }
  Loaded.displayName = name;
  return Loaded;
}

/**
 * What a dialog or sheet shows while its chunk loads on its first open: it
 * overlays nothing yet, so a small status in the corner says the click took.
 */
export function DialogLoading({ label = "Loading…" }: { label?: string }) {
  return (
    <div role="status" data-corner-note className="fixed right-4 bottom-4 z-50 rounded-md border bg-background px-3 py-2 text-sm text-muted-foreground shadow-md">
      {label}
    </div>
  );
}

/**
 * A dialog exported as `name`, fetched the first time it is opened: it sits
 * closed on every page, so a page load fetches none of it. Once opened it
 * stays mounted, so closing it still animates out (the `ChatSheet` pattern).
 */
export function lazyDialog<M extends Record<K, ComponentType<never>>, K extends keyof M & string>(
  load: () => Promise<M>,
  name: K,
  fallback: ReactNode = <DialogLoading />,
): ComponentType<PropsOf<M[K]> & { open: boolean }> {
  // A failure floats like the loading status and closes with the dialog,
  // rather than a block alert left inline where the closed dialog sits.
  const Loaded = lazyWith(load, name, fallback, DialogChunkFailed as ComponentType<object>) as ComponentType<{ open: boolean }>;
  function Dialog(props: { open: boolean }) {
    const [opened, setOpened] = useState(props.open);
    useEffect(() => {
      if (props.open) setOpened(true);
    }, [props.open]);
    if (!opened && !props.open) return null;
    return <Loaded {...props} />;
  }
  Dialog.displayName = name;
  return Dialog as ComponentType<PropsOf<M[K]> & { open: boolean }>;
}
