import { lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";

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
  const Lazy = lazy(() => load().then((module) => ({ default: module[name] as unknown as ComponentType<object> })));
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
 * A dialog exported as `name`, fetched the first time it is opened: it sits
 * closed on every page, so a page load fetches none of it. Once opened it
 * stays mounted, so closing it still animates out (the `ChatSheet` pattern).
 */
export function lazyDialog<M extends Record<K, ComponentType<never>>, K extends keyof M & string>(
  load: () => Promise<M>,
  name: K,
): ComponentType<PropsOf<M[K]> & { open: boolean }> {
  const Loaded = lazyNamed(load, name, null) as ComponentType<{ open: boolean }>;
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
