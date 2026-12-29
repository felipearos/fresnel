/**
 * The Settings page's Prompts section (#695), as the page draws it, over
 * `GET /api/settings/prompts`: each fragment the config names, flagged when its
 * file is missing, and the chosen role's rendered prompt. Pure, so
 * every state the server can answer is tested without React.
 */
import type { ProjectPromptsView, PromptFragmentView, PromptRenderView } from "../contracts";

/** What one fragment or render draws as: its text as source, or why there is none. */
export type PromptBody =
  | { kind: "text"; text: string }
  | { kind: "missing" }
  | { kind: "problem"; text: string };

export interface PromptFragmentItem {
  label: string;
  path: string;
  body: PromptBody;
}

export interface PromptRenderOption {
  /** The value the role choice keys on; one render per role, so the role is unique. */
  id: string;
  label: string;
}

export interface PromptsModel {
  fragments: PromptFragmentItem[];
  options: PromptRenderOption[];
  /** The render drawn: the one chosen, else the first; null when there are none. */
  chosen: { id: string; label: string; body: PromptBody } | null;
  problems: string[];
}

export const FRAGMENT_LABEL: Record<PromptFragmentView["kind"], string> = {
  prompt: "Prompt fragment",
  coder: "Coder fragment",
  plan: "Plan",
};

export function fragmentBody(fragment: PromptFragmentView): PromptBody {
  // Missing is told first: a named file that is absent is the broken config
  // an operator must see, never an empty block.
  if (fragment.missing) return { kind: "missing" };
  if (fragment.text !== null) return { kind: "text", text: fragment.text };
  return { kind: "problem", text: fragment.problem ?? "The fragment could not be read" };
}

export function renderBody(render: PromptRenderView): PromptBody {
  if (render.prompt !== null && render.error === null) return { kind: "text", text: render.prompt };
  return { kind: "problem", text: render.error ?? "The prompt could not be rendered" };
}

export const renderLabel = (render: PromptRenderView): string => `${render.role} (as ${render.loop})`;

export function promptsModel(view: ProjectPromptsView, chosenRole: string | null): PromptsModel {
  const options = view.renders.map((render) => ({ id: render.role, label: renderLabel(render) }));
  // A choice the new snapshot no longer holds falls back to the first, not to nothing.
  const render = view.renders.find((each) => each.role === chosenRole) ?? view.renders[0] ?? null;
  return {
    fragments: view.fragments.map((fragment) => ({ label: FRAGMENT_LABEL[fragment.kind], path: fragment.path, body: fragmentBody(fragment) })),
    options,
    chosen: render === null ? null : { id: render.role, label: renderLabel(render), body: renderBody(render) },
    problems: view.problems,
  };
}

/** One fragment or render as the phone lists it; its text opens on a screen of its own. */
export interface PromptRow {
  id: string;
  title: string;
  /** The fragment's file; null for a render, which has none. */
  path: string | null;
  /** Why there is no text to open, in words; null when there is. */
  broken: string | null;
  body: PromptBody;
}

export interface PromptsPhone {
  fragments: PromptRow[];
  renders: PromptRow[];
  problems: string[];
}

export const MISSING_FRAGMENT = "missing: the config names this file, but it does not exist";

function brokenLine(body: PromptBody): string | null {
  if (body.kind === "text") return null;
  return body.kind === "missing" ? MISSING_FRAGMENT : body.text;
}

export function promptsPhone(view: ProjectPromptsView): PromptsPhone {
  const fragments = view.fragments.map((fragment): PromptRow => {
    const body = fragmentBody(fragment);
    // The path, not the position, tells two of a kind apart: a refresh that
    // reorders them must not swap the one that is open.
    const shared = view.fragments.filter((each) => each.kind === fragment.kind).length > 1;
    return {
      id: shared ? `fragment:${fragment.kind}:${fragment.path}` : `fragment:${fragment.kind}`,
      title: FRAGMENT_LABEL[fragment.kind],
      path: fragment.path,
      broken: brokenLine(body),
      body,
    };
  });
  const renders = view.renders.map((render): PromptRow => {
    const body = renderBody(render);
    return { id: `render:${render.role}`, title: `${render.role}, as ${render.loop}`, path: null, broken: brokenLine(body), body };
  });
  return {
    // The broken ones first: they are what the operator has to act on.
    fragments: [...fragments.filter((row) => row.broken !== null), ...fragments.filter((row) => row.broken === null)],
    renders,
    problems: view.problems,
  };
}
