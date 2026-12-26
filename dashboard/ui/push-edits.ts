/**
 * What is being changed on the Notifications page and not saved yet (#1049):
 * the choices of alerts and the names. Kept by the page and not by a form,
 * since a phone's sheet closes at a stray tap and a phone turned on its side
 * swaps the sheets for the desktop's cards: neither may cost what was typed.
 */
import { useCallback, useEffect, useState } from "react";

import type { PushDeviceView, PushView } from "../contracts";
import { choicePatch, type ChoiceDraft } from "./push-model";
import { holdDraft } from "./unsaved-text";

type ById<T> = Readonly<Record<string, T>>;

const without = <T,>(all: ById<T>, id: string): ById<T> => (id in all ? Object.fromEntries(Object.entries(all).filter(([one]) => one !== id)) : all);

export interface DeviceEdits {
  /** By device id; only what was touched. */
  drafts: ById<ChoiceDraft>;
  names: ById<string>;
  /** Null drops it. */
  setDraft: (id: string, draft: ChoiceDraft | null) => void;
  setName: (id: string, name: string | null) => void;
  draftUnsaved: (device: PushDeviceView) => boolean;
  /** The devices with a change that is not saved. */
  unsaved: PushDeviceView[];
  /** Drops what was opened and left as it was, which would otherwise hide what another page changes. */
  tidy: (id: string) => void;
}

export function useDeviceEdits(view: PushView | null): DeviceEdits {
  const [drafts, setDrafts] = useState<ById<ChoiceDraft>>({});
  const [names, setNames] = useState<ById<string>>({});

  const kinds = view?.kinds;
  const draftUnsaved = ({ id }: PushDeviceView): boolean => {
    const draft = drafts[id];
    return draft !== undefined && kinds !== undefined && choicePatch(kinds, draft.before, draft.after) !== null;
  };
  const nameUnsaved = ({ id, name }: PushDeviceView): boolean => names[id] !== undefined && names[id].trim() !== name;
  // Of the devices in the list: a change to one that has left it can never be saved, so it holds nothing.
  const unsaved = view?.devices.filter((device) => draftUnsaved(device) || nameUnsaved(device)) ?? [];
  const dirty = unsaved.length > 0;
  useEffect(() => (dirty ? holdDraft() : undefined), [dirty]);

  const setDraft = useCallback((id: string, draft: ChoiceDraft | null) => setDrafts((all) => (draft === null ? without(all, id) : { ...all, [id]: draft })), []);
  const setName = useCallback((id: string, name: string | null) => setNames((all) => (name === null ? without(all, id) : { ...all, [id]: name })), []);
  const tidy = (id: string): void => {
    const device = view?.devices.find((one) => one.id === id);
    if (device === undefined) return;
    if (!draftUnsaved(device)) setDraft(id, null);
    if (!nameUnsaved(device)) setName(id, null);
  };
  return { drafts, names, setDraft, setName, draftUnsaved, unsaved, tidy };
}
