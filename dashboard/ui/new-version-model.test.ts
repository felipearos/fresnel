import { describe, expect, it } from "vitest";

import { ANSWER_WAIT_MS, ASK_EVERY_MS, createNewVersionWatch, type Registration } from "./new-version-model";

/** A worker is its build id here; null is one that never answers. */
interface FakeWorker {
  id: unknown;
}

/** Lets every settled promise run its continuations; nothing here waits on a clock. */
const settle = async (): Promise<void> => {
  for (let n = 0; n < 10; n += 1) await Promise.resolve();
};

/** The page of build "one", with a browser the test drives by hand. */
function fakePage() {
  const timers = new Map<number, { run: () => void; ms: number }>();
  let nextTimer = 1;
  const onVisibility = new Set<() => void>();
  const onController = new Set<() => void>();
  const page = {
    registers: 0,
    updates: 0,
    hidden: false,
    register: (): Promise<unknown> => Promise.resolve(),
    update: (): Promise<unknown> => Promise.resolve(),
    /** The workers asked, in order, and how to answer each by hand. */
    asked: [] as FakeWorker[],
    answers: [] as ((answer: unknown) => void)[],
    byHand: false,
    sendFails: false,
    openPorts: 0,
  };
  const registration = {
    installing: null as FakeWorker | null,
    waiting: null as FakeWorker | null,
    active: { id: "one" } as FakeWorker | null,
    update: () => {
      page.updates += 1;
      return page.update();
    },
  } satisfies Registration<FakeWorker>;
  const listen = (listeners: Set<() => void>) => (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const watch = createNewVersionWatch<FakeWorker>({
    buildId: "one",
    register: async () => {
      page.registers += 1;
      await page.register();
      return registration;
    },
    visibility: { hidden: () => page.hidden, onChange: listen(onVisibility) },
    onControllerChange: listen(onController),
    send: (worker, onAnswer) => {
      if (page.sendFails) throw new Error("DataCloneError");
      page.asked.push(worker);
      page.answers.push(onAnswer);
      page.openPorts += 1;
      if (!page.byHand && worker.id !== null) void Promise.resolve().then(() => onAnswer(worker.id));
      return () => void (page.openPorts -= 1);
    },
    timers: {
      set: (run, ms) => {
        timers.set(nextTimer, { run, ms });
        return nextTimer++;
      },
      clear: (handle) => timers.delete(handle as number),
    },
  });
  const pending = (ms: number): number => [...timers.values()].filter((timer) => timer.ms === ms).length;
  const fire = async (ms: number): Promise<void> => {
    // Picked first: an hourly timer sets the next one as it runs.
    const due = [...timers].filter(([, timer]) => timer.ms === ms);
    for (const [id, timer] of due) {
      timers.delete(id);
      timer.run();
    }
    await settle();
  };
  const show = async (hidden: boolean): Promise<void> => {
    page.hidden = hidden;
    onVisibility.forEach((listener) => listener());
    await settle();
  };
  const controllerChange = async (): Promise<void> => {
    onController.forEach((listener) => listener());
    await settle();
  };
  const listening = (): number[] => [onVisibility.size, onController.size];
  return { page, registration, watch, timers, pending, fire, show, controllerChange, listening };
}

describe("the new version watch", () => {
  it("registers, asks for an update once, and shows nothing for the page's own build", async () => {
    const { page, watch, pending } = fakePage();
    watch.start();
    await settle();
    expect([page.registers, page.updates, page.asked.length]).toEqual([1, 1, 1]);
    expect(watch.ready()).toBe(false);
    expect(page.openPorts).toBe(0);
    expect(pending(ANSWER_WAIT_MS)).toBe(0);
  });

  it("shows the notice for another build, and tells subscribers", async () => {
    const { registration, watch } = fakePage();
    let heard = 0;
    watch.subscribe(() => (heard += 1));
    registration.active = { id: "two" };
    watch.start();
    await settle();
    expect(watch.ready()).toBe(true);
    expect(heard).toBe(1);
  });

  it("asks no worker after an update that failed, and still asks again in an hour", async () => {
    const { page, registration, watch, fire } = fakePage();
    registration.active = { id: "old" };
    page.update = () => Promise.reject(new Error("offline"));
    watch.start();
    await settle();
    expect(page.asked).toEqual([]);
    expect(watch.ready()).toBe(false);
    page.update = () => Promise.resolve();
    await fire(ASK_EVERY_MS);
    expect(page.asked).toHaveLength(1);
  });

  it("asks the installing worker, then the waiting one, before the active one", async () => {
    const { page, registration, watch, show } = fakePage();
    registration.active = { id: "old" };
    registration.waiting = { id: "one" };
    watch.start();
    await settle();
    registration.waiting = { id: "old" };
    // The update itself is what brings the installing worker in.
    page.update = async () => void (registration.installing = { id: "one" });
    await show(false);
    expect(page.asked.map((worker) => worker.id)).toEqual(["one", "one"]);
    expect(watch.ready()).toBe(false);
  });

  it("ignores a worker that does not answer, answers late or answers nonsense", async () => {
    const { page, registration, watch, fire, controllerChange } = fakePage();
    registration.active = { id: null };
    watch.start();
    await settle();
    expect(page.openPorts).toBe(1);
    await fire(ANSWER_WAIT_MS);
    expect(page.openPorts).toBe(0);
    page.answers[0]!("two");
    expect(watch.ready()).toBe(false);
    registration.active = { id: 7 };
    await controllerChange();
    expect(page.asked).toHaveLength(2);
    expect(watch.ready()).toBe(false);
  });

  it("ignores no worker at all, and a message that cannot be sent", async () => {
    const none = fakePage();
    none.registration.active = null;
    none.watch.start();
    await settle();
    expect(none.page.asked).toEqual([]);

    const unsendable = fakePage();
    unsendable.page.sendFails = true;
    unsendable.watch.start();
    await settle();
    expect(unsendable.pending(ANSWER_WAIT_MS)).toBe(0);
    expect(unsendable.watch.ready()).toBe(false);
  });

  it("tries a failed registration again the next time it asks, then keeps the one it has", async () => {
    const { page, registration, watch, fire, show, controllerChange } = fakePage();
    registration.active = { id: "two" };
    page.register = () => Promise.reject(new Error("offline"));
    watch.start();
    await settle();
    await controllerChange();
    await show(false);
    expect([page.registers, page.updates, page.asked.length]).toEqual([2, 0, 0]);
    expect(watch.ready()).toBe(false);

    page.register = () => Promise.resolve();
    await fire(ASK_EVERY_MS);
    expect(watch.ready()).toBe(true);
    await show(false);
    expect([page.registers, page.updates]).toEqual([3, 2]);
  });

  it("does not let an older question's late answer replace a newer one's", async () => {
    const { page, watch, controllerChange } = fakePage();
    page.byHand = true;
    watch.start();
    await settle();
    await controllerChange();
    page.answers[1]!("one");
    page.answers[0]!("old");
    expect(watch.ready()).toBe(false);
  });

  it("asks when the page is shown, not when it is hidden, and counts the hour from there", async () => {
    const { page, watch, timers, pending, fire, show } = fakePage();
    watch.start();
    await settle();
    const [first] = timers.keys();
    await show(true);
    expect(page.updates).toBe(1);
    await show(false);
    expect(page.updates).toBe(2);
    expect(pending(ASK_EVERY_MS)).toBe(1);
    expect(timers.has(first!)).toBe(false);
    await fire(ASK_EVERY_MS);
    expect(page.updates).toBe(3);
    await fire(ASK_EVERY_MS);
    expect(page.updates).toBe(4);
    expect(pending(ASK_EVERY_MS)).toBe(1);
  });

  it("keeps asking every hour when an update never settles", async () => {
    const { page, watch, fire } = fakePage();
    page.update = () => new Promise(() => {});
    watch.start();
    await settle();
    await fire(ASK_EVERY_MS);
    expect(page.updates).toBe(2);
  });

  it("asks the new worker when it takes over, without another update", async () => {
    const { page, registration, watch, controllerChange } = fakePage();
    watch.start();
    await settle();
    registration.active = { id: "two" };
    await controllerChange();
    expect(page.updates).toBe(1);
    expect(watch.ready()).toBe(true);
  });

  it("stays dismissed for the same build, and shows for a third", async () => {
    const { registration, watch, show } = fakePage();
    registration.active = { id: "two" };
    watch.start();
    await settle();
    let heard = 0;
    watch.subscribe(() => (heard += 1));
    watch.dismiss();
    expect(heard).toBe(1);
    expect(watch.ready()).toBe(false);
    await show(false);
    expect(watch.ready()).toBe(false);
    registration.active = { id: "three" };
    await show(false);
    expect(watch.ready()).toBe(true);
  });

  it("stops: no timer, listener or open port is left, and a late answer changes nothing", async () => {
    const { page, watch, timers, listening } = fakePage();
    page.byHand = true;
    const stop = watch.start();
    await settle();
    expect(listening()).toEqual([1, 1]);
    stop();
    expect(timers.size).toBe(0);
    expect(listening()).toEqual([0, 0]);
    expect(page.openPorts).toBe(0);
    page.answers[0]!("two");
    expect(watch.ready()).toBe(false);
  });

  it("asks no worker when stopped during the update", async () => {
    const { page, watch, timers } = fakePage();
    let finish = (): void => {};
    page.update = () => new Promise<void>((resolve) => (finish = resolve));
    const stop = watch.start();
    await settle();
    stop();
    finish();
    await settle();
    expect(page.asked).toEqual([]);
    expect(timers.size).toBe(0);
  });

  it("started, stopped and started at once, as StrictMode does, has one timer and one of each listener", async () => {
    const { page, watch, pending, listening } = fakePage();
    watch.start()();
    watch.start();
    await settle();
    expect(page.updates).toBe(1);
    expect(pending(ASK_EVERY_MS)).toBe(1);
    expect(listening()).toEqual([1, 1]);
  });
});
