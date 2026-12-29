/**
 * The life of a form's draft (#328), out of the views that each kept it by
 * hand: seeded from the first read, rebased on each later read only where that
 * loses nothing, saved through the command module, and settled into the one
 * notice or refusal the form shows. Its lower settle step (`settleResult`,
 * `settleWrite`) is also the one every write with no draft goes through (#336).
 *
 * Pure and framework-free: the send, the re-read and the clock are handed in,
 * and a view subscribes to the snapshot (shaped for `useSyncExternalStore`).
 * The seed-and-rebase rule is the one the reviewer's sheet held in an effect;
 * a form can bring its own rebase and after-save rules instead (the settings
 * form merges per key against the view).
 */
import { EMPTY_ANSWER, type CommandError, type Result } from "./command-model";
import type { SaveNotice } from "./rules-save-model";

/**
 * What a form supplies: its fields. All pure.
 *
 * A new form exports one of these as `<name>Fields` from its form model, with
 * the optional members only where it needs them. Its view binds them with
 * `useFormDraft(fields, read, command, refresh)` (`form-draft.ts`) and writes no
 * seeding effect, result type or settle step of its own. The fields are tested
 * beside the model, in node, by driving `createFormDraftSession` with an injected
 * send and clock as `form-draft-session.test.ts` does; the session's own rules
 * are tested there and nowhere else.
 */
export interface FormFields<View, Form, Body, Answer> {
  /** Build a form from the read's view. */
  fromView(view: View): Form;
  /** Fields that differ; 0 = "equals". */
  changedCount(a: Form, b: Form): number;
  /**
   * `view` is the newest read (the settings form checks the draft against it).
   * The session always passes it; optional only so a form's own callers may omit it.
   */
  problems(form: Form, view?: View): string[];
  /** The request body; null = none can be built. `view` as in `problems`. */
  body(form: Form, view?: View): Body | null;
  /** The form's "Not saved: …" notice for a save refused before sending. `view` as in `problems`. */
  notSaved(form: Form, view?: View): SaveNotice;
  /** The answer the form can read, or null when it lacks a field it needs, which settles as `EMPTY_ANSWER`. */
  answer(value: unknown): Answer | null;
  settle(answer: Answer): { landed: boolean; notice: SaveNotice };
  /**
   * The always-follow field (the kill switch): a new read's value wins even over an edited draft.
   * Omitted = an edited draft keeps every field through a new read.
   */
  follows?: keyof Form;
  /**
   * The form's own rebase of an existing draft onto a later read, in place of
   * the built-in follow rule. Not called on the first read, which seeds.
   */
  rebase?(draft: Form, from: View, to: View): Form;
  /**
   * The form's own draft after a save landed: `current` is the draft now (edits
   * typed during the flight included), `submitted` what was sent, `latest` the
   * newest read. Its result is the draft, so no read is awaited.
   */
  afterSave?(current: Form, submitted: Form, latest: View): Form;
  /** The notice stays until dismissed: an edit, a reset or a cancelled send leaves it. */
  keepsOutcome?: boolean;
  /**
   * A draft kept from an earlier visit to the form, asked once when the first
   * read seeds the draft: `draft` is used in place of the read's form only when
   * `from` (the form of the read it was edited over) equals that read's form
   * (`changedCount(from, fromView(view)) === 0`); otherwise it is dropped and the
   * draft is seeded from the read. Null/omitted = no kept draft.
   */
  kept?(): { draft: Form; from: Form } | null;
}

export type Outcome =
  | { kind: "notice"; verb: string; notice: SaveNotice; at: number }
  | { kind: "refused"; verb: string; error: CommandError; at: number };

export interface DraftSnapshot<Form> {
  /** Null until the first read. */
  draft: Form | null;
  /** The form built from the newest read. */
  base: Form | null;
  dirty: number;
  /** `fields.problems(draft, view)`, [] when there is no draft or no read. */
  problems: string[];
  /** Which send is in flight: "save", or the verb of a second body (the reviewer's kill switch sends "switched"). */
  busy: null | "save" | string;
  outcome: Outcome | null;
  /** A landed save is waiting for the next read. */
  awaitingRead: boolean;
}

export interface SessionDeps<Body> {
  /** Never throws (the command module's send). */
  send(body: Body): Promise<Result<unknown, CommandError>>;
  /** Re-read what a save makes stale. */
  refresh(): void;
  /** The clock; stamps outcomes. */
  now(): number;
}

export interface FormDraftSession<View, Form, Body, Answer> {
  /** Stable object identity between changes (for useSyncExternalStore). */
  snapshot(): DraftSnapshot<Form>;
  subscribe(listener: () => void): () => void;
  /** A read landed. */
  read(view: View): void;
  /** A read failed (stale data or none). */
  readFailed(): void;
  edit(form: Form): void;
  reset(): void;
  /** True only when the save landed (the settle said so); every early return and unlanded send is false. */
  save(): Promise<boolean>;
  sendOther(verb: string, body: Body, settle?: (answer: Answer) => { landed: boolean; notice: SaveNotice }): Promise<void>;
  /** Show a notice for a send refused before sending (e.g. the switch's "Not switched: …"). */
  refused(verb: string, notice: SaveNotice): void;
  /** Clear the outcome (the operator closed the notice). */
  dismiss(): void;
}

/**
 * The reader most writes hand the settle step: their routes answer an object,
 * so an object is the answer and anything else is unreadable (the step then
 * says so in the command module's words). A view whose answer needs a field
 * checks it on top of this.
 */
export const readAnswer = <T>(value: unknown): T | null => (typeof value === "object" && value !== null ? (value as T) : null);

/** A write's result as one of three things: nothing to show (cancelled), a refusal, or an answer. */
export type Settled<Answer> = null | { ok: false; error: CommandError } | { ok: true; answer: Answer };

/**
 * The lower settle step every write goes through, with a draft or without
 * (#336): the one place a cancelled request, a refusal and an empty answer are
 * told apart. Never throws.
 */
export function settleResult<Answer>(result: Result<unknown, CommandError>, answer: (value: unknown) => Answer | null): Settled<Answer> {
  if (!result.ok) {
    // A cancelled send is the operator's own doing: nothing to show.
    if (result.error.kind === "Aborted") return null;
    return { ok: false, error: result.error };
  }
  // A 2xx the caller cannot read is a failure, never read as a write that happened.
  if (result.value === null) return { ok: false, error: EMPTY_ANSWER };
  let read: Answer | null;
  try {
    read = answer(result.value);
  } catch {
    // A reader that trips over a missing field is the same unreadable answer, never a throw that leaves a view busy.
    return { ok: false, error: EMPTY_ANSWER };
  }
  if (read === null) return { ok: false, error: EMPTY_ANSWER };
  return { ok: true, answer: read };
}

/**
 * Settle a write with no draft (a toggle, a one-click action, a confirm
 * dialog): re-read what it makes stale first, whatever the answer, since a
 * refused or cancelled write may still have landed upstream.
 */
export function settleWrite<Answer>(
  result: Result<unknown, CommandError>,
  answer: (value: unknown) => Answer | null,
  refresh: () => void,
): Settled<Answer> {
  try {
    refresh();
  } catch {
    // A re-read that fails to start is the read's own problem (it shows its
    // own error); the write's outcome must still be shown, not lost to it.
  }
  return settleResult(result, answer);
}

/** What one command's answer settles to, before a form reads it (#335). */
export type CommandSettled<T> =
  | { kind: "cancelled"; error: CommandError }
  | { kind: "refused"; error: CommandError }
  | { kind: "answered"; value: T };

/**
 * The settle every one-off command shares (#335), so each connector form reads
 * a cancel, a refusal and an empty answer the same way instead of by hand. It
 * sits on `settleResult`, so it agrees with every other write on what those
 * are; it differs only in keeping a cancel's error, so a step that follows a
 * landed one can still say it was not done.
 */
export function settleCommand<T>(result: Result<T | null, CommandError>): CommandSettled<T> {
  if (!result.ok && result.error.kind === "Aborted") return { kind: "cancelled", error: result.error };
  // Any non-null value is the answer: the caller reads its own fields.
  const settled = settleResult<T>(result, (value) => value as T);
  if (settled?.ok) return { kind: "answered", value: settled.answer };
  // settleResult reads only a cancel as nothing, and that returned above.
  return { kind: "refused", error: settled?.error ?? EMPTY_ANSWER };
}

/** The draft form's settle step, on top of `settleResult`, exported so it is tested directly. */
export function settleAnswer<Answer>(
  result: Result<unknown, CommandError>,
  verb: string,
  answer: (v: unknown) => Answer | null,
  settle: (a: Answer) => { landed: boolean; notice: SaveNotice },
  at: number,
): { outcome: Outcome | null; landed: boolean } {
  const settledResult = settleResult(result, answer);
  if (settledResult === null) return { outcome: null, landed: false };
  if (!settledResult.ok) return { outcome: { kind: "refused", verb, error: settledResult.error, at }, landed: false };
  // A settle that cannot read the answer (a field its notice needs is missing) is the same failure, never a throw that leaves the form busy.
  let settled: { landed: boolean; notice: SaveNotice };
  try {
    settled = settle(settledResult.answer);
  } catch {
    return { outcome: { kind: "refused", verb, error: EMPTY_ANSWER, at }, landed: false };
  }
  return { outcome: { kind: "notice", verb, notice: settled.notice, at }, landed: settled.landed };
}

export function createFormDraftSession<View, Form, Body, Answer>(
  fields: FormFields<View, Form, Body, Answer>,
  deps: SessionDeps<Body>,
): FormDraftSession<View, Form, Body, Answer> {
  let draft: Form | null = null;
  let base: Form | null = null;
  // The newest read: the form's own rules and its problems and body are keyed on it.
  let view: View | null = null;
  // The draft a landed save sent: until the next read, a draft equal to it is saved, not dirty.
  let sentDraft: Form | null = null;
  // The same draft, kept through a failed re-read: the wait ends there (so the
  // form does not read as saved forever), but the next good read must still
  // see this draft as the one just saved. In "pr" mode that read's rules are
  // still the base branch's, and without this the PR's rules would stay in the
  // form as unsaved edits (#329).
  let followDraft: Form | null = null;
  let busy: null | string = null;
  let outcome: Outcome | null = null;
  const listeners = new Set<() => void>();

  const dirtyCount = (): number => {
    if (draft === null || base === null) return 0;
    if (sentDraft !== null && fields.changedCount(draft, sentDraft) === 0) return 0;
    return fields.changedCount(draft, base);
  };
  const build = (): DraftSnapshot<Form> => ({
    draft,
    base,
    dirty: dirtyCount(),
    problems: draft === null || view === null ? [] : fields.problems(draft, view),
    busy,
    outcome,
    awaitingRead: sentDraft !== null,
  });
  let snap = build();
  // A new object only on change, so a subscriber's equality check sees "nothing happened" as such.
  const changed = () => {
    snap = build();
    for (const listener of listeners) listener();
  };

  const send = async (verb: string, label: string, body: Body, settle: (a: Answer) => { landed: boolean; notice: SaveNotice }): Promise<boolean> => {
    busy = label;
    // A new send owes a new outcome: the last one must not sit beside "Saving…".
    const previous = outcome;
    outcome = null;
    changed();
    const result = await deps.send(body);
    const settled = settleAnswer(result, verb, fields.answer, settle, deps.now());
    busy = null;
    // Only a cancelled send settles to no outcome; a kept notice outlives it.
    outcome = settled.outcome === null && fields.keepsOutcome === true ? previous : settled.outcome;
    return settled.landed;
  };

  return {
    snapshot: () => snap,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read(nextView) {
      const next = fields.fromView(nextView);
      const previous = view;
      view = nextView;
      if (draft !== null && previous !== null && fields.rebase !== undefined) {
        draft = fields.rebase(draft, previous, nextView);
        base = next;
        sentDraft = null;
        followDraft = null;
        changed();
        return;
      }
      // The draft follows a new read only where that loses nothing: an untouched
      // draft, or one the read now holds because it was just saved. An edited
      // draft keeps its edits and only takes the always-follow field. A read
      // that brings the same value back changes nothing to follow, so the draft
      // is kept as typed: "untouched" is judged by `changedCount`, which may not
      // see every keystroke (the time zone compares zones, not spellings, #331).
      const justSaved = followDraft !== null && draft !== null && fields.changedCount(draft, followDraft) === 0;
      const sameRead = base !== null && fields.changedCount(next, base) === 0;
      const follow = draft === null || justSaved || (!sameRead && base !== null && fields.changedCount(draft, base) === 0);
      // A kept draft comes back only over the file it was edited from: over any
      // other read its edits would silently undo changes made since (#333).
      const keptDraft = draft === null && fields.kept !== undefined ? fields.kept() : null;
      if (keptDraft !== null && fields.changedCount(keptDraft.from, next) === 0) draft = keptDraft.draft;
      else if (follow || draft === null) draft = next;
      else if (fields.follows !== undefined) {
        const kept: Form = { ...draft };
        kept[fields.follows] = next[fields.follows];
        draft = kept;
      }
      base = next;
      sentDraft = null;
      followDraft = null;
      changed();
    },
    readFailed() {
      // The wait ends either way: a draft kept equal to the sent one must not read as saved forever.
      if (sentDraft === null) return;
      sentDraft = null;
      changed();
    },
    edit(form) {
      draft = form;
      // A send in flight still owes its outcome; an edit must not hide it.
      if (busy === null && fields.keepsOutcome !== true) outcome = null;
      changed();
    },
    reset() {
      draft = base;
      if (fields.keepsOutcome !== true) outcome = null;
      changed();
    },
    async save() {
      if (busy !== null || draft === null || view === null) return false;
      const body = fields.problems(draft, view).length > 0 ? null : fields.body(draft, view);
      if (body === null) {
        outcome = { kind: "notice", verb: "saved", notice: fields.notSaved(draft, view), at: deps.now() };
        changed();
        return false;
      }
      const submitted = draft;
      const landed = await send("saved", "save", body, fields.settle);
      // The form's own rule settles against the newest read (one may have landed in flight), not the view at Send.
      if (landed && fields.afterSave !== undefined && draft !== null && view !== null) draft = fields.afterSave(draft, submitted, view);
      else if (landed) {
        sentDraft = submitted;
        followDraft = submitted;
      }
      changed();
      // Whatever the answer, the read may be stale: a refused or cancelled save can still have landed upstream.
      deps.refresh();
      return landed;
    },
    async sendOther(verb, body, settle) {
      if (busy !== null) return;
      await send(verb, verb, body, settle ?? fields.settle);
      changed();
      deps.refresh();
    },
    refused(verb, notice) {
      outcome = { kind: "notice", verb, notice, at: deps.now() };
      changed();
    },
    dismiss() {
      outcome = null;
      changed();
    },
  };
}
