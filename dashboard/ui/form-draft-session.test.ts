// @vitest-environment node
import { describe, expect, it } from "vitest";

import { EMPTY_ANSWER, type CommandError, type Result } from "./command-model";
import { createFormDraftSession, readAnswer, settleAnswer, settleCommand, settleResult, settleWrite, type FormFields, type Settled } from "./form-draft-session";
import type { SaveNotice } from "./rules-save-model";

interface Form {
  on: boolean;
  a: string;
  b: string;
}
type View = Form;
type Body = { rules: { on: boolean; a: string; b: string } };
type Answer = { outcome: "committed" | "refused" };

// Like `reviewerChangedCount`: the kill switch is not an edit of the form.
const changedCount = (x: Form, y: Form) => (x.a !== y.a ? 1 : 0) + (x.b !== y.b ? 1 : 0);

const FIELDS: FormFields<View, Form, Body, Answer> = {
  fromView: (view) => ({ ...view }),
  changedCount,
  problems: (form) => (form.a === "" ? ["a is empty"] : []),
  body: (form) => (form.b === "nobody" ? null : { rules: { ...form } }),
  notSaved: (form) => ({ tone: "bad", text: `Not saved: ${form.a === "" ? "a is empty" : "no body"}` }),
  answer: (value) => {
    const outcome = (value as { outcome?: unknown }).outcome;
    return outcome === "committed" || outcome === "refused" ? { outcome } : null;
  },
  settle: (answer) =>
    answer.outcome === "committed"
      ? { landed: true, notice: { tone: "good", text: "Saved" } }
      : { landed: false, notice: { tone: "bad", text: "Refused by the form" } },
  follows: "on",
};

const ABORTED: CommandError = { kind: "Aborted", message: "", status: null };
const DOWN: CommandError = { kind: "Unreachable", message: "server down", status: null };
const COMMITTED: Result<unknown, CommandError> = { ok: true, value: { outcome: "committed" } };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function harness(extra: Partial<FormFields<View, Form, Body, Answer>> = {}) {
  const sent: Body[] = [];
  const pending: ReturnType<typeof deferred<Result<unknown, CommandError>>>[] = [];
  let refreshed = 0;
  let clock = 1000;
  let notified = 0;
  const session = createFormDraftSession({ ...FIELDS, ...extra }, {
    send: (body) => {
      sent.push(body);
      const next = deferred<Result<unknown, CommandError>>();
      pending.push(next);
      return next.promise;
    },
    refresh: () => {
      refreshed += 1;
    },
    now: () => clock,
  });
  session.subscribe(() => {
    notified += 1;
  });
  return {
    session,
    sent,
    /** Answer the oldest send still in flight. */
    answer: (result: Result<unknown, CommandError>) => pending.shift()!.resolve(result),
    refreshed: () => refreshed,
    notified: () => notified,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

const VIEW: View = { on: true, a: "one", b: "two" };

/** Save the current draft and answer it with `result`. */
async function saveWith(h: ReturnType<typeof harness>, result: Result<unknown, CommandError>) {
  const saving = h.session.save();
  h.answer(result);
  await saving;
}

describe("seeding and rebasing", () => {
  it("is empty and clean before the first read", () => {
    const h = harness();
    expect(h.session.snapshot()).toEqual({ draft: null, base: null, dirty: 0, problems: [], busy: null, outcome: null, awaitingRead: false });
  });

  it("seeds the draft from the first read", () => {
    const h = harness();
    h.session.read(VIEW);
    const snap = h.session.snapshot();
    expect(snap.draft).toEqual(VIEW);
    expect(snap.base).toEqual(VIEW);
    expect(snap.dirty).toBe(0);
  });

  it("follows a new read while the draft equals the previous read", () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.read({ on: true, a: "new", b: "two" });
    expect(h.session.snapshot().draft).toEqual({ on: true, a: "new", b: "two" });
    expect(h.session.snapshot().dirty).toBe(0);
  });

  it("keeps an edited draft over a new read, taking only the always-follow field", () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "mine", b: "two" });
    h.session.read({ on: false, a: "one", b: "theirs" });
    const snap = h.session.snapshot();
    expect(snap.draft).toEqual({ on: false, a: "mine", b: "two" });
    expect(snap.base).toEqual({ on: false, a: "one", b: "theirs" });
    expect(snap.dirty).toBe(2);
  });

  it("keeps every field of an edited draft over a new read when the form has no always-follow field", () => {
    const fields: FormFields<View, Form, Body, Answer> = { ...FIELDS };
    delete fields.follows;
    const session = createFormDraftSession(fields, {
      send: () => Promise.resolve(COMMITTED),
      refresh: () => {},
      now: () => 0,
    });
    session.read(VIEW);
    session.edit({ on: true, a: "mine", b: "two" });
    session.read({ on: false, a: "one", b: "theirs" });
    const snap = session.snapshot();
    expect(snap.draft).toEqual({ on: true, a: "mine", b: "two" });
    expect(snap.base).toEqual({ on: false, a: "one", b: "theirs" });
  });

  it("keeps a draft as typed when the read brings the same value back, still taking the always-follow field", () => {
    // A count that does not see every keystroke (the time zone compares zones, not spellings, #331).
    const fields: FormFields<View, Form, Body, Answer> = {
      ...FIELDS,
      changedCount: (x, y) => (x.a.toLowerCase() !== y.a.toLowerCase() ? 1 : 0) + (x.b !== y.b ? 1 : 0),
    };
    const session = createFormDraftSession(fields, { send: () => Promise.resolve(COMMITTED), refresh: () => {}, now: () => 0 });
    session.read(VIEW);
    session.edit({ on: true, a: "ONE", b: "two" });
    expect(session.snapshot().dirty).toBe(0);
    session.read({ on: false, a: "one", b: "two" });
    expect(session.snapshot().draft).toEqual({ on: false, a: "ONE", b: "two" });
    // A read that brings a different value still replaces a draft the count calls untouched.
    session.read({ on: false, a: "new", b: "two" });
    expect(session.snapshot().draft).toEqual({ on: false, a: "new", b: "two" });
  });

  it("takes the read after a landed save when the draft equals what was sent", async () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "mine", b: "two" });
    await saveWith(h, COMMITTED);
    // The read normalises what was saved; the draft takes it rather than keeping the sent copy.
    h.session.read({ on: true, a: "mine", b: "normalised" });
    const snap = h.session.snapshot();
    expect(snap.draft).toEqual({ on: true, a: "mine", b: "normalised" });
    expect(snap.awaitingRead).toBe(false);
    expect(snap.dirty).toBe(0);
  });
});

describe("fields without an always-follow field", () => {
  it("keeps every edit of an edited draft over a new read, and lets an untouched one follow", () => {
    const { follows: _follows, ...rest } = FIELDS;
    const fields: FormFields<View, Form, Body, Answer> = rest;
    const deps = { send: () => Promise.resolve(COMMITTED), refresh: () => {}, now: () => 0 };

    const edited = createFormDraftSession(fields, deps);
    edited.read(VIEW);
    edited.edit({ on: false, a: "mine", b: "two" });
    edited.read({ on: true, a: "one", b: "theirs" });
    // `on` would follow the read with a `follows`; without one the draft keeps it too.
    expect(edited.snapshot().draft).toEqual({ on: false, a: "mine", b: "two" });
    expect(edited.snapshot().base).toEqual({ on: true, a: "one", b: "theirs" });

    const untouched = createFormDraftSession(fields, deps);
    untouched.read(VIEW);
    untouched.read({ on: false, a: "new", b: "theirs" });
    expect(untouched.snapshot().draft).toEqual({ on: false, a: "new", b: "theirs" });
    expect(untouched.snapshot().dirty).toBe(0);
  });
});

describe("dirty around a save", () => {
  it("counts before, holds during, and clears after a landed save until the read", async () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "mine", b: "two" });
    expect(h.session.snapshot().dirty).toBe(1);

    const saving = h.session.save();
    expect(h.session.snapshot().busy).toBe("save");
    expect(h.session.snapshot().dirty).toBe(1);

    h.answer(COMMITTED);
    await saving;
    const after = h.session.snapshot();
    expect(after.busy).toBeNull();
    expect(after.awaitingRead).toBe(true);
    expect(after.dirty).toBe(0);
    expect(after.outcome).toEqual({ kind: "notice", verb: "saved", notice: { tone: "good", text: "Saved" }, at: 1000 });
    expect(h.sent).toEqual([{ rules: { on: true, a: "mine", b: "two" } }]);
    expect(h.refreshed()).toBe(1);
  });

  it("keeps an edit made while a save is in flight, and counts it once the save lands", async () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "mine", b: "two" });
    const saving = h.session.save();
    h.session.edit({ on: true, a: "mine", b: "later" });
    h.answer(COMMITTED);
    await saving;
    const snap = h.session.snapshot();
    expect(snap.draft).toEqual({ on: true, a: "mine", b: "later" });
    expect(snap.dirty).toBe(2);
    expect(snap.outcome?.kind).toBe("notice");

    // The read of what was saved keeps the later edit, which is still unsaved.
    h.session.read({ on: true, a: "mine", b: "two" });
    expect(h.session.snapshot().draft).toEqual({ on: true, a: "mine", b: "later" });
    expect(h.session.snapshot().dirty).toBe(1);
  });

  it("clears the last outcome when a new send starts", async () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "mine", b: "two" });
    await saveWith(h, { ok: false, error: DOWN });
    expect(h.session.snapshot().outcome?.kind).toBe("refused");
    const saving = h.session.save();
    expect(h.session.snapshot().busy).toBe("save");
    expect(h.session.snapshot().outcome).toBeNull();
    h.answer(COMMITTED);
    await saving;
    expect(h.session.snapshot().outcome?.kind).toBe("notice");
  });

  it("clears the outcome on an edit while no send is in flight", async () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "", b: "two" });
    await h.session.save();
    expect(h.session.snapshot().outcome?.kind).toBe("notice");
    h.session.edit({ on: true, a: "fixed", b: "two" });
    expect(h.session.snapshot().outcome).toBeNull();
  });

  it("ends the wait on a failed re-read and keeps the draft", async () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "mine", b: "two" });
    await saveWith(h, COMMITTED);
    expect(h.session.snapshot().awaitingRead).toBe(true);
    h.session.readFailed();
    const snap = h.session.snapshot();
    expect(snap.awaitingRead).toBe(false);
    expect(snap.draft).toEqual({ on: true, a: "mine", b: "two" });
    expect(snap.base).toEqual(VIEW);
    expect(snap.dirty).toBe(1);
  });

  it("still follows the next good read after a failed re-read, when the draft is the one saved", async () => {
    // "pr" mode: the save opened a PR, so the next good read still holds the base branch's rules.
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "mine", b: "two" });
    await saveWith(h, COMMITTED);
    h.session.readFailed();
    h.session.read(VIEW);
    const snap = h.session.snapshot();
    expect(snap.draft).toEqual(VIEW);
    expect(snap.dirty).toBe(0);
  });

  it("keeps edits made after a failed re-read when the next good read lands", async () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "mine", b: "two" });
    await saveWith(h, COMMITTED);
    h.session.readFailed();
    h.session.edit({ on: true, a: "later", b: "two" });
    h.session.read(VIEW);
    expect(h.session.snapshot().draft).toEqual({ on: true, a: "later", b: "two" });
  });

  it("does nothing harmful on a failed read before any read", () => {
    const h = harness();
    h.session.readFailed();
    expect(h.session.snapshot()).toEqual({ draft: null, base: null, dirty: 0, problems: [], busy: null, outcome: null, awaitingRead: false });
  });
});

describe("reset and refusals before sending", () => {
  it("resets the draft to the read and clears the outcome", async () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "", b: "two" });
    expect(h.session.snapshot().problems).toEqual(["a is empty"]);
    await h.session.save();
    h.session.reset();
    const snap = h.session.snapshot();
    expect(snap.draft).toEqual(VIEW);
    expect(snap.outcome).toBeNull();
    expect(snap.problems).toEqual([]);
    expect(snap.dirty).toBe(0);
  });

  it("refuses a save with problems or no body without sending or refreshing", async () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "", b: "two" });
    await h.session.save();
    expect(h.session.snapshot().outcome).toEqual({ kind: "notice", verb: "saved", notice: { tone: "bad", text: "Not saved: a is empty" }, at: 1000 });
    h.session.edit({ on: true, a: "one", b: "nobody" });
    h.tick(5);
    await h.session.save();
    expect(h.session.snapshot().outcome).toEqual({ kind: "notice", verb: "saved", notice: { tone: "bad", text: "Not saved: no body" }, at: 1005 });
    expect(h.sent).toEqual([]);
    expect(h.refreshed()).toBe(0);
  });

  it("does nothing on save before the first read", async () => {
    const h = harness();
    await h.session.save();
    expect(h.sent).toEqual([]);
    expect(h.session.snapshot().outcome).toBeNull();
  });

  it("shows a notice refused before sending, sending and refreshing nothing", () => {
    const h = harness();
    h.session.read(VIEW);
    const notice: SaveNotice = { tone: "bad", text: "Not switched: fix the rules first" };
    h.session.refused("switched", notice);
    expect(h.session.snapshot().outcome).toEqual({ kind: "notice", verb: "switched", notice, at: 1000 });
    expect(h.sent).toEqual([]);
    expect(h.refreshed()).toBe(0);
  });
});

describe("every settle outcome of a sent save", () => {
  const cases: { name: string; result: Result<unknown, CommandError>; outcome: unknown; landed: boolean }[] = [
    { name: "cancelled", result: { ok: false, error: ABORTED }, outcome: null, landed: false },
    { name: "refused", result: { ok: false, error: DOWN }, outcome: { kind: "refused", verb: "saved", error: DOWN, at: 1000 }, landed: false },
    { name: "an empty answer", result: { ok: true, value: null }, outcome: { kind: "refused", verb: "saved", error: EMPTY_ANSWER, at: 1000 }, landed: false },
    { name: "an unreadable answer", result: { ok: true, value: { nope: 1 } }, outcome: { kind: "refused", verb: "saved", error: EMPTY_ANSWER, at: 1000 }, landed: false },
    { name: "accepted", result: COMMITTED, outcome: { kind: "notice", verb: "saved", notice: { tone: "good", text: "Saved" }, at: 1000 }, landed: true },
    {
      name: "rejected by the form",
      result: { ok: true, value: { outcome: "refused" } },
      outcome: { kind: "notice", verb: "saved", notice: { tone: "bad", text: "Refused by the form" }, at: 1000 },
      landed: false,
    },
  ];

  for (const c of cases) {
    it(`settles ${c.name}, and refreshes`, async () => {
      const h = harness();
      h.session.read(VIEW);
      h.session.edit({ on: true, a: "mine", b: "two" });
      await saveWith(h, c.result);
      const snap = h.session.snapshot();
      expect(snap.outcome).toEqual(c.outcome);
      expect(snap.awaitingRead).toBe(c.landed);
      expect(snap.busy).toBeNull();
      expect(h.refreshed()).toBe(1);
    });

    it(`settleAnswer: ${c.name}`, () => {
      expect(settleAnswer(c.result, "saved", FIELDS.answer, FIELDS.settle, 1000)).toEqual({ outcome: c.outcome, landed: c.landed });
    });
  }
});

describe("a settle that throws", () => {
  it("is refused as an empty answer, and the form is not left busy", async () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "mine", b: "two" });
    const throwing = () => {
      throw new TypeError("no warnings");
    };
    expect(settleAnswer(COMMITTED, "saved", FIELDS.answer, throwing, 1000)).toEqual({
      outcome: { kind: "refused", verb: "saved", error: EMPTY_ANSWER, at: 1000 },
      landed: false,
    });
    const sending = h.session.sendOther("switched", { rules: VIEW }, throwing);
    h.answer(COMMITTED);
    await sending;
    expect(h.session.snapshot().busy).toBeNull();
    expect(h.session.snapshot().outcome).toMatchObject({ kind: "refused", error: EMPTY_ANSWER });
  });
});

describe("the second body (the kill switch)", () => {
  it("sends the given body, never the draft, keeps the draft and refreshes", async () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "mine", b: "two" });
    const body: Body = { rules: { on: false, a: "one", b: "two" } };
    const switched = (answer: Answer) => ({ landed: answer.outcome === "committed", notice: { tone: "good" as const, text: "Switched off" } });
    const sending = h.session.sendOther("switched", body, switched);
    expect(h.session.snapshot().busy).toBe("switched");
    // A save while the switch is in flight waits its turn: nothing is sent.
    await h.session.save();
    expect(h.sent).toEqual([body]);
    h.answer(COMMITTED);
    await sending;
    const snap = h.session.snapshot();
    expect(snap.draft).toEqual({ on: true, a: "mine", b: "two" });
    expect(snap.awaitingRead).toBe(false);
    expect(snap.dirty).toBe(1);
    expect(snap.outcome).toEqual({ kind: "notice", verb: "switched", notice: { tone: "good", text: "Switched off" }, at: 1000 });
    expect(h.refreshed()).toBe(1);

    // The read of the switch keeps the edit and follows the switch.
    h.session.read({ on: false, a: "one", b: "two" });
    expect(h.session.snapshot().draft).toEqual({ on: false, a: "mine", b: "two" });
  });

  it("settles with the form's own settle when none is given, and refreshes on a refusal", async () => {
    const h = harness();
    h.session.read(VIEW);
    const sending = h.session.sendOther("switched", { rules: { on: false, a: "one", b: "two" } });
    h.answer({ ok: false, error: DOWN });
    await sending;
    expect(h.session.snapshot().outcome).toEqual({ kind: "refused", verb: "switched", error: DOWN, at: 1000 });
    expect(h.refreshed()).toBe(1);
  });
});

describe("the snapshot", () => {
  it("keeps its identity until something changes, and notifies on each change", () => {
    const h = harness();
    const first = h.session.snapshot();
    expect(h.session.snapshot()).toBe(first);
    h.session.read(VIEW);
    const second = h.session.snapshot();
    expect(second).not.toBe(first);
    expect(h.session.snapshot()).toBe(second);
    expect(h.notified()).toBe(1);
    h.session.edit({ on: true, a: "mine", b: "two" });
    expect(h.session.snapshot()).not.toBe(second);
    expect(h.notified()).toBe(2);
  });

  it("stops notifying once unsubscribed", () => {
    const h = harness();
    let calls = 0;
    const stop = h.session.subscribe(() => {
      calls += 1;
    });
    h.session.read(VIEW);
    stop();
    h.session.reset();
    expect(calls).toBe(1);
  });
});

describe("a form's own rules", () => {
  // A form keyed on its view, like the settings form: each key takes the new
  // view's value where the draft still held the old one.
  interface KeyedView {
    rev: number;
    x: string;
    y: string;
  }
  type KeyedForm = { x: string; y: string };
  const merge = (mine: KeyedForm, original: KeyedForm, theirs: KeyedForm): KeyedForm => ({
    x: mine.x === original.x ? theirs.x : mine.x,
    y: mine.y === original.y ? theirs.y : mine.y,
  });
  const formOf = (view: KeyedView): KeyedForm => ({ x: view.x, y: view.y });

  function keyedHarness(extra: Partial<FormFields<KeyedView, KeyedForm, Body, Answer>> = {}) {
    const rebases: [KeyedForm, KeyedView, KeyedView][] = [];
    const afterSaves: [KeyedForm, KeyedForm, KeyedView][] = [];
    const seen: { problems: KeyedView[]; body: KeyedView[] } = { problems: [], body: [] };
    const pending: ReturnType<typeof deferred<Result<unknown, CommandError>>>[] = [];
    const sent: Body[] = [];
    const fields: FormFields<KeyedView, KeyedForm, Body, Answer> = {
      fromView: formOf,
      changedCount: (a, b) => (a.x !== b.x ? 1 : 0) + (a.y !== b.y ? 1 : 0),
      problems: (form, view: KeyedView) => {
        seen.problems.push(view);
        return form.x === "" ? ["x is empty"] : [];
      },
      body: (form, view: KeyedView) => {
        seen.body.push(view);
        return { rules: { on: view.rev > 0, a: form.x, b: form.y } };
      },
      notSaved: () => ({ tone: "bad", text: "Not saved" }),
      answer: FIELDS.answer,
      settle: FIELDS.settle,
      rebase: (draft, from, to) => {
        rebases.push([draft, from, to]);
        return merge(draft, formOf(from), formOf(to));
      },
      afterSave: (current, submitted, latest) => {
        afterSaves.push([current, submitted, latest]);
        return merge(current, submitted, formOf(latest));
      },
      ...extra,
    };
    const session = createFormDraftSession(fields, {
      send: (body) => {
        sent.push(body);
        const next = deferred<Result<unknown, CommandError>>();
        pending.push(next);
        return next.promise;
      },
      refresh: () => {},
      now: () => 1000,
    });
    return { session, rebases, afterSaves, seen, sent, answer: (r: Result<unknown, CommandError>) => pending.shift()!.resolve(r) };
  }

  const V1: KeyedView = { rev: 1, x: "x1", y: "y1" };
  const V2: KeyedView = { rev: 2, x: "x2", y: "y2" };
  const V3: KeyedView = { rev: 3, x: "x3", y: "y3" };

  it("seeds on the first read without rebasing, then rebases each later read from the previous view", () => {
    const h = keyedHarness();
    h.session.read(V1);
    expect(h.rebases).toEqual([]);
    expect(h.session.snapshot().draft).toEqual({ x: "x1", y: "y1" });
    h.session.edit({ x: "mine", y: "y1" });
    h.session.read(V2);
    expect(h.rebases).toEqual([[{ x: "mine", y: "y1" }, V1, V2]]);
    expect(h.session.snapshot().draft).toEqual({ x: "mine", y: "y2" });
    h.session.read(V3);
    expect(h.rebases[1]).toEqual([{ x: "mine", y: "y2" }, V2, V3]);
    expect(h.session.snapshot().draft).toEqual({ x: "mine", y: "y3" });
    expect(h.session.snapshot().base).toEqual({ x: "x3", y: "y3" });
    expect(h.session.snapshot().dirty).toBe(1);
  });

  it("runs afterSave on a landed save against a read that landed in flight, with an edit typed in flight as current", async () => {
    const h = keyedHarness();
    h.session.read(V1);
    h.session.edit({ x: "sent", y: "y1" });
    const saving = h.session.save();
    h.session.edit({ x: "sent", y: "later" });
    h.session.read(V2);
    h.answer(COMMITTED);
    await saving;
    expect(h.afterSaves).toEqual([[{ x: "sent", y: "later" }, { x: "sent", y: "y1" }, V2]]);
    const snap = h.session.snapshot();
    // The sent key goes back to the read; the in-flight edit stays.
    expect(snap.draft).toEqual({ x: "x2", y: "later" });
    expect(snap.awaitingRead).toBe(false);
    expect(snap.dirty).toBe(1);
  });

  const unlanded: { name: string; result: Result<unknown, CommandError> }[] = [
    { name: "refused", result: { ok: false, error: DOWN } },
    { name: "cancelled", result: { ok: false, error: ABORTED } },
    { name: "an empty answer", result: { ok: true, value: null } },
    { name: "landed=false", result: { ok: true, value: { outcome: "refused" } } },
  ];
  for (const c of unlanded) {
    it(`does not run afterSave when the save is ${c.name}, and keeps the draft as typed`, async () => {
      const h = keyedHarness();
      h.session.read(V1);
      h.session.edit({ x: "mine", y: "y1" });
      const saving = h.session.save();
      h.answer(c.result);
      await saving;
      expect(h.afterSaves).toEqual([]);
      expect(h.session.snapshot().draft).toEqual({ x: "mine", y: "y1" });
      expect(h.session.snapshot().awaitingRead).toBe(false);
    });
  }

  it("hands problems and body the newest view, and reports no problems before a read", async () => {
    const h = keyedHarness();
    expect(h.session.snapshot().problems).toEqual([]);
    h.session.read(V1);
    h.session.edit({ x: "mine", y: "y1" });
    h.session.read(V2);
    expect(h.seen.problems.at(-1)).toEqual(V2);
    const saving = h.session.save();
    expect(h.seen.body).toEqual([V2]);
    expect(h.sent).toEqual([{ rules: { on: true, a: "mine", b: "y2" } }]);
    h.answer(COMMITTED);
    await saving;
  });

  it("keeps an edited draft as is on the built-in rule when the form names no follow field", () => {
    const h = keyedHarness({ rebase: undefined });
    h.session.read(V1);
    h.session.edit({ x: "mine", y: "y1" });
    h.session.read(V2);
    expect(h.session.snapshot().draft).toEqual({ x: "mine", y: "y1" });
    expect(h.session.snapshot().base).toEqual({ x: "x2", y: "y2" });
  });

  it("keepsOutcome: edit and reset keep the notice, a cancelled send keeps the previous one, dismiss clears it", async () => {
    const h = keyedHarness({ keepsOutcome: true });
    h.session.read(V1);
    h.session.edit({ x: "mine", y: "y1" });
    const saving = h.session.save();
    h.answer(COMMITTED);
    await saving;
    const saved = h.session.snapshot().outcome;
    expect(saved).toEqual({ kind: "notice", verb: "saved", notice: { tone: "good", text: "Saved" }, at: 1000 });
    h.session.edit({ x: "again", y: "y1" });
    expect(h.session.snapshot().outcome).toEqual(saved);
    h.session.reset();
    expect(h.session.snapshot().outcome).toEqual(saved);
    h.session.edit({ x: "again", y: "y1" });
    const cancelled = h.session.save();
    h.answer({ ok: false, error: ABORTED });
    await cancelled;
    expect(h.session.snapshot().outcome).toEqual(saved);
    h.session.dismiss();
    expect(h.session.snapshot().outcome).toBeNull();
  });

  it("dismiss clears the outcome of any form", async () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "", b: "two" });
    await h.session.save();
    expect(h.session.snapshot().outcome).not.toBeNull();
    h.session.dismiss();
    expect(h.session.snapshot().outcome).toBeNull();
  });
});

describe("a kept draft (#333)", () => {
  const MINE: Form = { on: true, a: "mine", b: "two" };

  it("seeds the draft with a kept draft edited over the same read, counting its edits against the read", () => {
    const h = harness({ kept: () => ({ draft: MINE, from: { ...VIEW } }) });
    h.session.read(VIEW);
    const snap = h.session.snapshot();
    expect(snap.draft).toEqual(MINE);
    expect(snap.base).toEqual(VIEW);
    expect(snap.dirty).toBeGreaterThan(0);
  });

  it("drops a kept draft edited over another read and seeds from the read", () => {
    const h = harness({ kept: () => ({ draft: MINE, from: { on: true, a: "one", b: "older" } }) });
    h.session.read(VIEW);
    const snap = h.session.snapshot();
    expect(snap.draft).toEqual(VIEW);
    expect(snap.dirty).toBe(0);
  });

  it("is asked only by the seeding read, never by a later one", () => {
    let asked = 0;
    const h = harness({
      kept: () => {
        asked += 1;
        return { draft: MINE, from: { ...VIEW } };
      },
    });
    h.session.read(VIEW);
    h.session.read({ on: true, a: "one", b: "new" });
    h.session.read(VIEW);
    expect(asked).toBe(1);
  });

  it("seeds from the read when the form keeps no draft", () => {
    const h = harness({ kept: () => null });
    h.session.read(VIEW);
    expect(h.session.snapshot().draft).toEqual(VIEW);
    expect(h.session.snapshot().dirty).toBe(0);
  });
});

describe("what save() resolves to", () => {
  const edited = () => {
    const h = harness();
    h.session.read(VIEW);
    h.session.edit({ on: true, a: "mine", b: "two" });
    return h;
  };
  const saveResolves = async (h: ReturnType<typeof harness>, result: Result<unknown, CommandError>) => {
    const saving = h.session.save();
    h.answer(result);
    return saving;
  };

  it("is true on a landed save", async () => {
    expect(await saveResolves(edited(), COMMITTED)).toBe(true);
  });

  it("is false on a save the form refused, an unreachable server or a cancelled send", async () => {
    expect(await saveResolves(edited(), { ok: true, value: { outcome: "refused" } })).toBe(false);
    expect(await saveResolves(edited(), { ok: false, error: DOWN })).toBe(false);
    expect(await saveResolves(edited(), { ok: false, error: ABORTED })).toBe(false);
  });

  it("is false when nothing is sent: before a read, refused before sending, or while busy", async () => {
    expect(await harness().session.save()).toBe(false);
    const refused = harness();
    refused.session.read(VIEW);
    refused.session.edit({ on: true, a: "", b: "two" });
    expect(await refused.session.save()).toBe(false);
    const busy = edited();
    const first = busy.session.save();
    expect(await busy.session.save()).toBe(false);
    busy.answer(COMMITTED);
    expect(await first).toBe(true);
  });
});

describe("the settle step of a write with no draft", () => {
  const throwingReader = (): Answer | null => {
    throw new TypeError("no outcome");
  };
  const cases: { name: string; result: Result<unknown, CommandError>; reader?: (value: unknown) => Answer | null; settled: Settled<Answer> }[] = [
    { name: "cancelled", result: { ok: false, error: ABORTED }, settled: null },
    { name: "refused", result: { ok: false, error: DOWN }, settled: { ok: false, error: DOWN } },
    { name: "an empty answer", result: { ok: true, value: null }, settled: { ok: false, error: EMPTY_ANSWER } },
    { name: "an answer the reader cannot read", result: { ok: true, value: { nope: 1 } }, settled: { ok: false, error: EMPTY_ANSWER } },
    { name: "a reader that throws", result: COMMITTED, reader: throwingReader, settled: { ok: false, error: EMPTY_ANSWER } },
    { name: "a good answer", result: COMMITTED, settled: { ok: true, answer: { outcome: "committed" } } },
  ];

  for (const c of cases) {
    it(`settleResult: ${c.name}`, () => {
      expect(settleResult(c.result, c.reader ?? FIELDS.answer)).toEqual(c.settled);
    });

    it(`settleWrite: ${c.name}, refreshed once`, () => {
      let refreshed = 0;
      expect(settleWrite(c.result, c.reader ?? FIELDS.answer, () => refreshed++)).toEqual(c.settled);
      expect(refreshed).toBe(1);
    });

    it(`settleWrite: ${c.name}, still settled when the refresh throws`, () => {
      const refresh = () => {
        throw new Error("read failed to start");
      };
      expect(settleWrite(c.result, c.reader ?? FIELDS.answer, refresh)).toEqual(c.settled);
    });
  }
});

describe("readAnswer (#336)", () => {
  it("reads any object as the answer and anything else as unreadable", () => {
    expect(readAnswer<{ run: null }>({ run: null })).toEqual({ run: null });
    expect(readAnswer<unknown[]>([])).toEqual([]);
    for (const value of [null, undefined, "ok", 0, true]) expect(readAnswer(value)).toBeNull();
  });

  it("turns a 2xx that is not an object into the empty-answer failure", () => {
    expect(settleResult({ ok: true, value: "ok" }, readAnswer)).toEqual({ ok: false, error: EMPTY_ANSWER });
  });
});

describe("settleCommand", () => {
  it("settles a cancelled send to nothing to show", () => {
    const aborted: CommandError = { kind: "Aborted", message: "the request was cancelled", status: null };
    expect(settleCommand<string>({ ok: false, error: aborted })).toEqual({ kind: "cancelled", error: aborted });
  });

  it("keeps the error object of any other refusal", () => {
    const error: CommandError = { kind: "Conflict", message: "already connected", status: 409 };
    const settled = settleCommand<string>({ ok: false, error });
    expect(settled).toEqual({ kind: "refused", error });
    expect(settled.kind === "refused" && settled.error).toBe(error);
  });

  it("refuses a 2xx with no value as an empty answer", () => {
    expect(settleCommand<string>({ ok: true, value: null })).toEqual({ kind: "refused", error: EMPTY_ANSWER });
  });

  it("passes an answer's value through", () => {
    const value = { url: "https://example.org/pr/1" };
    const settled = settleCommand({ ok: true, value });
    expect(settled).toEqual({ kind: "answered", value });
    expect(settled.kind === "answered" && settled.value).toBe(value);
  });
});
