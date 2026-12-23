/**
 * Whether a newer build of the dashboard than the page's own is out (#858).
 * The service worker carries its build's id, so the page has the browser look
 * for a newer worker and then asks that worker which build it is from.
 *
 * Pure apart from what it is handed (the registration, the visibility, the
 * timers, the message), so a test drives it with fakes; `new-version.tsx`
 * holds the browser's. Every failure is ignored: the page works without this.
 */

/** An installed app stays open for days, so an open page asks again this often. */
export const ASK_EVERY_MS = 60 * 60 * 1000;
/** A worker that fails to install never answers; its port is not kept open for longer than this. */
export const ANSWER_WAIT_MS = 10_000;

/** The parts of a `ServiceWorkerRegistration` this reads. */
export interface Registration<Worker> {
  readonly installing: Worker | null;
  readonly waiting: Worker | null;
  readonly active: Worker | null;
  update(): Promise<unknown>;
}

export interface NewVersionDeps<Worker> {
  /** The build the page itself came from. */
  buildId: string;
  register: () => Promise<Registration<Worker>>;
  visibility: { hidden: () => boolean; onChange: (listener: () => void) => () => void };
  onControllerChange: (listener: () => void) => () => void;
  /** Asks a worker for its build id; answers how to give up on it. */
  send: (worker: Worker, onAnswer: (answer: unknown) => void) => () => void;
  timers: { set: (run: () => void, ms: number) => unknown; clear: (handle: unknown) => void };
}

export interface NewVersionWatch {
  /** Registers the worker and keeps asking, until the function it answers is called. */
  start(): () => void;
  /** Whether the notice shows. */
  ready(): boolean;
  /** Hides the notice until yet another build is reported. */
  dismiss(): void;
  subscribe(listener: () => void): () => void;
}

export function createNewVersionWatch<Worker>(deps: NewVersionDeps<Worker>): NewVersionWatch {
  const { buildId, timers, visibility } = deps;
  let reported = buildId;
  let dismissed: string | null = null;
  const listeners = new Set<() => void>();
  const emit = (): void => listeners.forEach((listener) => listener());

  const start = (): (() => void) => {
    let stopped = false;
    let hourly: unknown;
    let asked = 0;
    let heard = 0;
    const cleanups = new Set<() => void>();

    const askWorker = (registration: Registration<Worker>): void => {
      // The active worker only when no newer one is on its way: a page just
      // loaded from a new build is still controlled by the old worker for a
      // moment, and would announce a new version while it is the new version.
      const worker = registration.installing ?? registration.waiting ?? registration.active;
      if (worker === null) return;
      const turn = ++asked;
      let giveUp = (): void => {};
      const done = (): void => {
        timers.clear(timeout);
        cleanups.delete(done);
        giveUp();
      };
      const timeout = timers.set(done, ANSWER_WAIT_MS);
      cleanups.add(done);
      try {
        giveUp = deps.send(worker, (answer) => {
          if (!cleanups.has(done)) return;
          done();
          // An older question answered late may be from an older worker.
          if (turn < heard || typeof answer !== "string" || answer === "") return;
          heard = turn;
          reported = answer;
          emit();
        });
      } catch {
        done();
      }
    };

    let registration: Registration<Worker> | null = null;
    const askForUpdate = async (): Promise<void> => {
      // Set before the update, so one that never settles does not end the asking.
      timers.clear(hourly);
      hourly = timers.set(() => void askForUpdate(), ASK_EVERY_MS);
      try {
        // Here, not once at the start: a page opened as the network dropped
        // registers the next time it asks. Registering twice is harmless.
        const current = (registration ??= await deps.register());
        if (stopped) return;
        await current.update();
        if (!stopped) askWorker(current);
      } catch {
        // No worker, or not known to be the newest, so its id would say nothing.
      }
    };

    cleanups.add(
      visibility.onChange(() => {
        if (!visibility.hidden()) void askForUpdate();
      }),
    );
    // Another tab brought the new worker in: there is nothing left to update.
    cleanups.add(
      deps.onControllerChange(() => {
        if (registration !== null) askWorker(registration);
      }),
    );
    void askForUpdate();

    return () => {
      stopped = true;
      timers.clear(hourly);
      for (const cleanup of cleanups) cleanup();
      cleanups.clear();
    };
  };

  return {
    start,
    ready: () => reported !== buildId && reported !== dismissed,
    dismiss() {
      dismissed = reported;
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
