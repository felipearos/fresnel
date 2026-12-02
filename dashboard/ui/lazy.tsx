import { lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CHUNK_RELOAD_KEY, chunkFailure } from "./lazy-model";

/*
 * The heavier screens (settings, evals, the lineup editor, onboarding, the
 * states gallery, the intake) are their own chunks, fetched the first time
 * one renders, so the first load carries only the overview and loop pages
 * (#119). A screen is split only if no entry module imports it statically:
 * import it through `lazyNamed` everywhere, or a single static import pulls
 * it back into the entry. A type-only import does not.
 */

/** The props a module's exported component takes. */
type PropsOf<T> = T extends ComponentType<infer P> ? P : never;

/** What a screen shows while its chunk loads: the same block the pages show while their read loads. */
export function ScreenLoading() {
  return <Skeleton className="h-64" />;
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
 * A chunk that would not load. Without this, `React.lazy` throws the rejection
 * during render and keeps it, so one stale chunk name after a redeploy took
 * the whole route down until a full reload. The first failure reloads the
 * tab (the new document names the new chunks); a second one soon after is
 * shown in place ({@link chunkFailure}).
 */
function recover(): Promise<{ default: ComponentType<object> }> {
  let last: string | null = null;
  try {
    last = window.sessionStorage.getItem(CHUNK_RELOAD_KEY);
  } catch {
    // Storage blocked: decide as if this tab had not reloaded yet.
  }
  if (chunkFailure(Date.now(), last) === "show") return Promise.resolve({ default: ChunkFailed });
  try {
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    // Without storage a second failure cannot be told apart, so show it now
    // rather than risk reloading in a loop.
    return Promise.resolve({ default: ChunkFailed });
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
  // Typed loosely inside: the caller's props pass through untouched, and the
  // signature below holds them to the exported component's own.
  const Lazy = lazy(() => load().then((module) => ({ default: module[name] as unknown as ComponentType<object> }), recover));
  function Loaded(props: object) {
    return (
      <Suspense fallback={fallback}>
        <Lazy {...props} />
      </Suspense>
    );
  }
  Loaded.displayName = name;
  return Loaded as ComponentType<PropsOf<M[K]>>;
}

/**
 * What a dialog or sheet shows while its chunk loads on its first open: it
 * overlays nothing yet, so a small status in the corner says the click took.
 */
export function DialogLoading({ label = "Loading…" }: { label?: string }) {
  return (
    <div role="status" className="fixed right-4 bottom-4 z-50 rounded-md border bg-background px-3 py-2 text-sm text-muted-foreground shadow-md">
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
  const Loaded = lazyNamed(load, name, fallback) as ComponentType<{ open: boolean }>;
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
