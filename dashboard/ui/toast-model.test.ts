import { describe, expect, it } from "vitest";

import { createToastStore, TOAST_LIMIT, TOAST_MS, type ToastTimers } from "./toast-model";

/** Timers the test fires by hand, by how long they were set for. */
function fakeTimers() {
  const pending = new Map<number, { run: () => void; ms: number }>();
  let next = 1;
  const timers: ToastTimers = {
    set: (run, ms) => {
      const id = next++;
      pending.set(id, { run, ms });
      return id;
    },
    clear: (handle) => pending.delete(handle as number),
  };
  const fire = (ms: number): void => {
    for (const [id, timer] of Array.from(pending)) {
      if (timer.ms > ms) continue;
      pending.delete(id);
      timer.run();
    }
  };
  return { timers, fire, pending };
}

describe("the toast store", () => {
  it("shows a toast, tells subscribers, and drops it when its time is up", () => {
    const { timers, fire } = fakeTimers();
    const store = createToastStore(timers);
    let heard = 0;
    store.subscribe(() => (heard += 1));
    store.show({ tone: "success", title: "Added widget" });
    expect(store.list()).toMatchObject([{ title: "Added widget" }]);
    fire(TOAST_MS);
    expect(store.list()).toEqual([]);
    expect(heard).toBe(2);
  });

  it("keeps an error twice as long", () => {
    const { timers, fire } = fakeTimers();
    const store = createToastStore(timers);
    store.show({ tone: "error", title: "widget did not wake" });
    fire(TOAST_MS);
    expect(store.list()).toHaveLength(1);
    fire(TOAST_MS * 2);
    expect(store.list()).toEqual([]);
  });

  it("replaces a toast with the same key, and lets the oldest go past the limit", () => {
    const { timers, pending } = fakeTimers();
    const store = createToastStore(timers);
    store.show({ tone: "info", title: "Sleeping", key: "sleep:widget" });
    store.show({ tone: "success", title: "Asleep", key: "sleep:widget" });
    expect(store.list().map((toast) => toast.title)).toEqual(["Asleep"]);
    expect(pending.size).toBe(1);
    for (let n = 0; n < TOAST_LIMIT; n += 1) store.show({ tone: "info", title: `t${n}` });
    expect(store.list().map((toast) => toast.title)).toEqual(["t0", "t1", "t2"]);
    expect(pending.size).toBe(TOAST_LIMIT);
  });

  it("dismisses by id, once", () => {
    const { timers } = fakeTimers();
    const store = createToastStore(timers);
    const id = store.show({ tone: "info", title: "x" });
    let heard = 0;
    store.subscribe(() => (heard += 1));
    store.dismiss(id);
    store.dismiss(id);
    expect(store.list()).toEqual([]);
    expect(heard).toBe(1);
  });
});
