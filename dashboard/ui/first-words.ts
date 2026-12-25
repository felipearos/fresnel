/**
 * A Markdown comment as one line of plain text (#1017), for a place that
 * has room for its first words only, a row or three lines: the marks go, the words and all code stay.
 */
import { visibleText } from "./pull-detail-model";

/** More than any row shows, and little enough that a huge comment costs nothing. */
const FIRST_WORDS_CHARS = 1000;

/** Quote and list marks, nested or not, with a task's box. */
const BLOCK_MARKS = /^(?:\s*(?:>|(?:[-*+]|\d{1,9}[.)])(?:\s+\[[ xX]\])?(?=\s|$)))+\s*/;
const RULE = /^([-*_=])(?:[ \t]*\1){2,}[ \t]*$/;
/** The line under a table's head, and a row of it: the cells are words, the bars are not. */
const TABLE_RULE = /^\|?(?:\s*:?-+:?\s*\|)+(?:\s*:?-+:?)?$/;
const TABLE_ROW = /^\|.*[^\\|]\s*\|$/;
const cellsOf = (row: string): string =>
  row
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim())
    .filter((cell) => cell !== "")
    .join(" · ");
/** An escaped mark, a code span, or a bare link in angle brackets: what no later rule may read as marks. */
const LITERAL = /\\([!-/:-@[-`{-~])|(?<!`)(`+)(?!`)([\s\S]*?[^`])\2(?!`)|<(https?:\/\/[^\s<>]+)>/g;
/** Images and links: the text may hold one pair of brackets, the address one pair of parentheses. */
const IMAGE = /!\[((?:[^[\]]|\[[^[\]]*\])*)\]\((?:[^()]|\([^()]*\))*\)/g;
const LINK = /\[((?:[^[\]]|\[[^[\]]*\])*)\]\((?:[^()]|\([^()]*\))*\)/g;

/** HTML, which GitHub draws and some reviewers open every comment with; an image keeps its alt. `a < b` is no tag. */
const HTML_IMAGE = /<img\b[^<>]*?\balt="([^"<>]*)"[^<>]*>/gi;
const HTML_TAG = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi;
const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
const ENTITY = /&(amp|lt|gt|quot|#39|nbsp);/g;

/**
 * Drops the marks of bold, italic and strike that pair up. Stricter than
 * GitHub on purpose: a mark against a letter or a slash on its outer side
 * (`snake_case_name`, `2*3*4`, a glob) is text, since eating it changes what is said.
 */
function dropEmphasis(text: string): string {
  const runs = [...text.matchAll(/\*+|_+|~~+/g)].map((match) => ({ char: match[0][0]!, at: match.index, size: match[0].length, left: match[0].length }));
  // Any letter for `_`, which joins words in every alphabet. For the others Latin alone: Japanese sets no space around bold.
  const outside = (char: string, mark: string): boolean => !(mark === "_" ? /[\p{L}\p{N}/]/u : /[\p{Script=Latin}\p{N}/]/u).test(char);
  const inside = (char: string): boolean => /[^\s/]/.test(char);
  let open: typeof runs = [];
  for (const run of runs) {
    const before = text.charAt(run.at - 1);
    const after = text.charAt(run.at + run.size);
    if (inside(before) && outside(after, run.char)) {
      while (run.left > 0) {
        const at = open.map((opener) => opener.char).lastIndexOf(run.char);
        if (at === -1) break;
        const opener = open[at]!;
        const paired = Math.min(opener.left, run.left);
        opener.left -= paired;
        run.left -= paired;
        // Marks opened inside a pair and never closed there are text.
        open = open.slice(0, opener.left > 0 ? at + 1 : at);
      }
    }
    if (run.left > 0 && outside(before, run.char) && inside(after)) open.push(run);
  }
  let plain = "";
  let from = 0;
  for (const run of runs) {
    plain += text.slice(from, run.at) + run.char.repeat(run.left);
    from = run.at + run.size;
  }
  return plain + text.slice(from);
}

/** A comment as one line of plain text, for a row that CSS cuts: its Markdown marks go, their words and all code stay. */
export function firstWords(body: string): string {
  // Code waits outside the text, behind two private-use characters, while the marks around it are dropped.
  const literals: string[] = [];
  const keep = (literal: string): string => `\uE000${literals.push(literal) - 1}\uE001`;

  const lines: string[] = [];
  let fence: { mark: string; quoted: boolean } | null = null;
  // Cut after the hidden markers are gone: one can be longer than the cut and stand before the words.
  const source = visibleText(body).slice(0, FIRST_WORDS_CHARS).replace(/[\uE000\uE001]/g, "").split(/\r?\n/);
  let inTable = false;
  for (const [at, line] of source.entries()) {
    // A quote that ends takes its open fence with it.
    if (fence?.quoted && !/^\s*>/.test(line)) fence = null;
    if (fence !== null) {
      const code: string = fence.quoted ? line.replace(/^[\s>]*>/, "") : line;
      const mark = code.trim();
      if (mark.startsWith(fence.mark) && mark === fence.mark.charAt(0).repeat(mark.length)) fence = null;
      else lines.push("", keep(code), "");
      continue;
    }
    const marks = BLOCK_MARKS.exec(line)?.[0] ?? "";
    const text = line.slice(marks.length).trim();
    const opened = /^(?:(`{3,})[^`]*|(~{3,}).*)$/.exec(text);
    // Only the rule under its head makes a table: `|a| > |b|` alone is text.
    inTable = TABLE_ROW.test(text) && (inTable || TABLE_RULE.test((source[at + 1] ?? "").replace(/^[\s>]*/, "").trim()));
    if (opened !== null) fence = { mark: (opened[1] ?? opened[2])!, quoted: marks.includes(">") };
    else if (inTable && TABLE_RULE.test(text)) continue;
    else if (inTable) lines.push(cellsOf(text));
    else if (!RULE.test(text)) lines.push(/^#{1,6}(?:\s|$)/.test(text) ? text.replace(/^#+\s*/, "").replace(/(?:^|\s)#+$/, "") : text);
  }

  return lines
    .join("\n")
    // A paragraph at a time: a mark never pairs with one in another.
    .split(/\n{2,}/)
    .map((paragraph) =>
      dropEmphasis(
        paragraph
          .replace(LITERAL, (_, escaped?: string, _ticks?: string, code?: string, link?: string) => keep(escaped ?? code ?? link ?? ""))
          .replace(HTML_IMAGE, "$1")
          .replace(HTML_TAG, "")
          .replace(ENTITY, (_, name: string) => ENTITIES[name]!)
          .replace(IMAGE, "$1")
          .replace(LINK, "$1"),
      ),
    )
    .join(" ")
    .replace(/\uE000(\d+)\uE001/g, (_, at: string) => literals[Number(at)] ?? "")
    .replace(/\s+/g, " ")
    .trim();
}
