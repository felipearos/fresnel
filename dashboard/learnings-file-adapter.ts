/**
 * Filing one learning as a ticket, from the page's side of the process
 * boundary.
 *
 * The page never opens an issue itself: it runs the harness's `findings.ts
 * file`, which publishes the entry through the journal publisher, under its
 * lock, so the registry and the per-host record keep it to one ticket however
 * often the button is pressed. This module names that one verb and narrows
 * what it prints.
 *
 * It asks through the harness (`cli-read.ts`), which never rejects, so a
 * timeout, a missing `bun` or a crash all read as a view with a `problem`,
 * never a 500.
 *
 * The CLI runs in the project's registered checkout (its config names the
 * project's learnings file) against the harness checkout the page reads the
 * learnings from, named by `RALPH_JOURNAL_HOME` so the two cannot differ.
 */
import { isRecord } from "./adapter";
import type { Harness, HarnessSurface } from "./cli-read";
import type { LearningFiledView } from "./contracts";

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

/** Narrow one answer. Only a GitHub address is passed on: the page links to it. */
function narrowFiled(value: unknown): { slug: string; url: string | null } {
  if (!isRecord(value) || value.version !== 1 || typeof value.slug !== "string") {
    throw new Error(`printed an unexpected shape: ${JSON.stringify(value).slice(0, 200)}`);
  }
  const url = text(value.url);
  return { slug: value.slug, url: url !== null && url.startsWith("https://github.com/") ? url : null };
}

/** The one write: one verb, one entry, one scope. */
export const LEARNINGS_FILE_SURFACE = {
  file: {
    script: "review/findings.ts",
    args: ["file"],
    // It publishes through the journal lock, which another loop may hold, and opens an issue.
    timeoutMs: 240_000,
    narrow: narrowFiled,
  },
} satisfies Record<string, HarnessSurface<{ slug: string; url: string | null }>>;

export const LEARNINGS_FILE_FLAGS = { scope: "--scope" } as const;

export type LearningScopeName = "project" | "harness";

export interface LearningsFileAdapter {
  file(slug: string, scope: LearningScopeName): Promise<LearningFiledView>;
}

export interface LearningsFileAdapterConfig {
  harness: Harness;
  /** The project's registered checkout: the CLI's cwd, and no state root. */
  root: string;
  /** The harness checkout whose learnings the CLI edits: the one the page reads them from. */
  journal: string;
}

export function createLearningsFileAdapter(config: LearningsFileAdapterConfig): LearningsFileAdapter {
  const at = config.harness.at({ folder: config.root, journal: config.journal });
  return {
    file: async (slug, scope) => {
      const answer = await at.ask(LEARNINGS_FILE_SURFACE.file, { args: [slug, LEARNINGS_FILE_FLAGS.scope, scope] });
      if (!answer.ok) return { slug, url: null, problem: answer.why };
      // Another entry's ticket must not be shown as this one's.
      if (answer.value.slug !== slug) {
        const other = answer.value.slug.slice(0, 200);
        return { slug, url: null, problem: `findings.ts file printed an unexpected shape: an answer for '${other}'` };
      }
      return { slug, url: answer.value.url, problem: null };
    },
  };
}
