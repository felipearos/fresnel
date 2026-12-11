/**
 * The life of a form's draft (#328), out of the views that each kept it by
 * hand: seeded from the first read, rebased on each later read only where that
 * loses nothing, saved through the command module, and settled into the one
 * notice or refusal the form shows.
 *
 * Pure and framework-free: the send, the re-read and the clock are handed in,
 * and a view subscribes to the snapshot (shaped for `useSyncExternalStore`).
 * The seed-and-rebase rule is the one the reviewer's sheet held in an effect.
 */
import { EMPTY_ANSWER, type CommandError, type Result } from "./command-model";
import type { SaveNotice } from "./rules-save-model";

/** What a form supplies: its fields. All pure. */
export interface FormFields<View, Form, Body, Answer> {
  /** Build a form from the read's view. */
  fromView(view: View): Form;
  /** Fields that differ; 0 = "equals". */
  changedCount(a: Form, b: Form): number;
  problems(form: Form): string[];
  /** The request body; null = none can be built. */
  body(form: Form): Body | null;
  /** The form's "Not saved: …" notice for a save refused before sending. */
  notSaved(form: Form): SaveNotice;
  /** The answer the form can read, or null when it lacks the field it needs. */
  answer(value: unknown): Answer | null;
  settle(answer: Answer): { landed: boolean; notice: SaveNotice };
  /**
   * The always-follow field (the kill switch): a new read's value wins even over an edited draft.
   * Omitted = an edited draft keeps every field through a new read.
   */
  follows?: keyof Form;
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
  /** `fields.problems(draft)`, [] when there is no draft. */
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
  save(): Promise<void>;
  sendOther(verb: string, body: Body, settle?: (answer: Answer) => { landed: boolean; notice: SaveNotice }): Promise<void>;
  /** Show a notice for a send refused before sending (e.g. the switch's "Not switched: …"). */
  refused(verb: string, notice: SaveNotice): void;
}

/** The one settle step, exported so it is tested directly. */
export function settleAnswer<Answer>(
  result: Result<unknown, CommandError>,
  verb: string,
  answer: (v: unknown) => Answer | null,
  settle: (a: Answer) => { landed: boolean; notice: SaveNotice },
  at: number,
): { outcome: Outcome | null; landed: boolean } {
  if (!result.ok) {
    // A cancelled send is the operator's own doing: nothing to show.
    if (result.error.kind === "Aborted") return { outcome: null, landed: false };
    return { outcome: { kind: "refused", verb, error: result.error, at }, landed: false };
  }
  // A 2xx the form cannot read is a failure, never read as a save that happened.
  const read = result.value === null ? null : answer(result.value);
  if (read === null) return { outcome: { kind: "refused", verb, error: EMPTY_ANSWER, at }, landed: false };
  const settled = settle(read);
  return { outcome: { kind: "notice", verb, notice: settled.notice, at }, landed: settled.landed };
}

export function createFormDraftSession<View, Form, Body, Answer>(
  fields: FormFields<View, Form, Body, Answer>,
  deps: SessionDeps<Body>,
): FormDraftSession<View, Form, Body, Answer> {
  let draft: Form | null = null;
  let base: Form | null = null;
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
    problems: draft === null ? [] : fields.problems(draft),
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
    outcome = null;
    changed();
    const result = await deps.send(body);
    const settled = settleAnswer(result, verb, fields.answer, settle, deps.now());
    busy = null;
    outcome = settled.outcome;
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
    read(view) {
      const next = fields.fromView(view);
      // The draft follows a new read only where that loses nothing: an untouched
      // draft, or one the read now holds because it was just saved. An edited
      // draft keeps its edits and only takes the always-follow field. A read
      // that brings the same value back changes nothing to follow, so the draft
      // is kept as typed: "untouched" is judged by `changedCount`, which may not
      // see every keystroke (the time zone compares zones, not spellings, #331).
      const justSaved = followDraft !== null && draft !== null && fields.changedCount(draft, followDraft) === 0;
      const sameRead = base !== null && fields.changedCount(next, base) === 0;
      const follow = draft === null || justSaved || (!sameRead && base !== null && fields.changedCount(draft, base) === 0);
      if (follow || draft === null) draft = next;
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
      if (busy === null) outcome = null;
      changed();
    },
    reset() {
      draft = base;
      outcome = null;
      changed();
    },
    async save() {
      if (busy !== null || draft === null) return;
      const body = fields.problems(draft).length > 0 ? null : fields.body(draft);
      if (body === null) {
        outcome = { kind: "notice", verb: "saved", notice: fields.notSaved(draft), at: deps.now() };
        changed();
        return;
      }
      const submitted = draft;
      const landed = await send("saved", "save", body, fields.settle);
      if (landed) {
        sentDraft = submitted;
        followDraft = submitted;
      }
      changed();
      // Whatever the answer, the read may be stale: a refused or cancelled save can still have landed upstream.
      deps.refresh();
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
  };
}
