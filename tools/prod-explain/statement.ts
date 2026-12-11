/**
 * The statement guard for prod-explain (#346): decides whether one SQL
 * statement may be run under `EXPLAIN (ANALYZE, BUFFERS)` in production.
 *
 * ANALYZE executes the statement, so this is a real safety layer, one of
 * three (the read-only DB role and `BEGIN READ ONLY` are the others). It
 * therefore refuses anything doubtful: a loop can always rewrite a query, but
 * a write or a `pg_sleep` that slips through runs against production.
 *
 * No SQL parser: the text is lexed into words, quoted identifiers, params and
 * punctuation, with string literals ('…', E'…', $tag$…$tag$) and comments
 * dropped, so a keyword or a `;` inside them never counts. The checks then
 * run over those tokens.
 */
import { createHash } from "node:crypto";

export type StatementVerdict =
  | { ok: true; statement: string }
  | { ok: false; reason: string };

/**
 * Functions a statement may call. Kept small on purpose: every entry runs in
 * production under ANALYZE, so only side-effect-free built-ins belong here.
 */
export const ALLOWED_FUNCTIONS: readonly string[] = [
  "count", "sum", "avg", "min", "max", "coalesce", "nullif", "greatest", "least",
  "lower", "upper", "length", "char_length", "now", "date_trunc", "extract",
  "array_agg", "string_agg", "json_agg", "jsonb_agg", "json_build_object",
  "jsonb_build_object", "to_jsonb", "row_number", "rank", "dense_rank", "lag",
  "lead", "exists", "any", "all", "in", "cast", "abs", "round", "floor", "ceil",
  "unnest", "array_length", "cardinality", "bool_or", "bool_and",
  "jsonb_array_length", "to_char", "age", "interval", "position", "substring",
  "trim", "concat", "left", "right", "replace", "split_part", "generate_series",
  "lateral", "values", "row", "ts_rank", "to_tsvector", "to_tsquery",
  "plainto_tsquery", "websearch_to_tsquery", "similarity", "word_similarity",
  "st_dwithin", "st_distance", "st_makepoint", "st_setsrid",
];

const allowedFunctions = new Set(ALLOWED_FUNCTIONS);

// Keywords that legitimately stand before a "(" without being a call. Only
// words Postgres reserves (or that cannot name a function where they stand)
// belong here: an unreserved keyword such as `range` or `filter` can also be
// a function name, so those are allowed only in their own context below.
const KEYWORDS_BEFORE_PAREN = new Set([
  "as", "in", "and", "or", "not", "on", "using", "from", "join", "where",
  "select", "with", "case", "when", "then", "else", "values", "lateral",
  "having", "union", "intersect", "except", "all", "any", "some", "exists",
  "array", "is", "like", "ilike", "between", "returning", "distinct", "limit",
  "offset", "similar", "to",
]);

// Unreserved keywords that take a "(" only right after a given word or
// symbol: `… ) OVER (`, `… ) FILTER (`, `ORDER BY (`, `GROUP BY (`,
// `PARTITION BY (`, `AS MATERIALIZED (`, `NOT MATERIALIZED (`. Anywhere else
// they are read as a call and checked against the allow list.
const CONTEXTUAL_BEFORE_PAREN: Record<string, (prev: Token | undefined) => boolean> = {
  over: (prev) => isPunct(prev, ")"),
  filter: (prev) => isPunct(prev, ")"),
  by: (prev) => isWord(prev, "order") || isWord(prev, "group") || isWord(prev, "partition"),
  materialized: (prev) => isWord(prev, "as") || isWord(prev, "not"),
};

// Postgres's own whitespace. JavaScript's \s also matches U+00A0, U+3000 and
// friends, which Postgres lexes as identifier characters: reading them as
// whitespace let `\u00a0$a$, pg_sleep(30) \u00a0$a$` pass as one string.
const PG_WHITESPACE = /[ \t\n\r\f\v]/;

// Words that make a statement write. UPDATE also covers `FOR UPDATE`.
const DATA_MODIFYING = new Set(["insert", "update", "delete", "merge", "truncate"]);

// What follows FOR in a row-locking clause: FOR UPDATE, FOR NO KEY UPDATE,
// FOR SHARE, FOR KEY SHARE.
const ROW_LOCK_AFTER_FOR = new Set(["update", "share", "no", "key"]);

type Token =
  | { kind: "word"; text: string; lower: string }
  | { kind: "qident"; text: string; lower: string }
  | { kind: "param"; text: string }
  | { kind: "number"; text: string }
  | { kind: "punct"; text: string };

type LexResult = { ok: true; tokens: Token[] } | { ok: false; reason: string };

const WORD_START = /[A-Za-z_\u0080-￿]/;
const WORD_PART = /[A-Za-z0-9_$\u0080-￿]/;

// Reads a '…' literal starting at the opening quote; returns the index after
// the closing quote, or -1 when it never closes. `backslash` is E'…' syntax.
function skipQuoted(text: string, start: number, backslash: boolean): number {
  let i = start + 1;
  while (i < text.length) {
    const c = text[i];
    if (backslash && c === "\\") {
      i += 2;
      continue;
    }
    if (c === "'") {
      if (text[i + 1] === "'") {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return -1;
}

function lex(text: string): LexResult {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text.charAt(i);
    const next = text.charAt(i + 1);
    if (PG_WHITESPACE.test(c)) {
      i += 1;
    } else if (c.charCodeAt(0) > 0x7f) {
      // Outside a string or quoted identifier, a non-ASCII character is where
      // this lexer and Postgres's could disagree; no reporting query needs one.
      return { ok: false, reason: "non-ASCII character outside a string or quoted identifier" };
    } else if (c === "-" && next === "-") {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end + 1;
    } else if (c === "/" && next === "*") {
      // Postgres nests block comments, so a lone "*/" inside one does not end it.
      let depth = 1;
      i += 2;
      while (i < text.length && depth > 0) {
        if (text[i] === "/" && text[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (text[i] === "*" && text[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      if (depth > 0) return { ok: false, reason: "unterminated block comment (/* without */)" };
    } else if (c === "'") {
      const end = skipQuoted(text, i, false);
      if (end === -1) return { ok: false, reason: "unterminated string literal" };
      i = end;
    } else if (c === '"') {
      let j = i + 1;
      let name = "";
      let closed = false;
      while (j < text.length) {
        if (text[j] === '"') {
          if (text[j + 1] === '"') {
            name += '"';
            j += 2;
            continue;
          }
          closed = true;
          j += 1;
          break;
        }
        name += text[j];
        j += 1;
      }
      if (!closed) return { ok: false, reason: "unterminated quoted identifier" };
      tokens.push({ kind: "qident", text: name, lower: name.toLowerCase() });
      i = j;
    } else if (c === "$") {
      const param = /^\$\d+/.exec(text.slice(i));
      const tag = /^\$(?:[A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/.exec(text.slice(i));
      if (param) {
        tokens.push({ kind: "param", text: param[0] });
        i += param[0].length;
      } else if (tag) {
        const close = text.indexOf(tag[0], i + tag[0].length);
        if (close === -1) return { ok: false, reason: `unterminated dollar quote (${tag[0]} without its closing tag)` };
        i = close + tag[0].length;
      } else {
        tokens.push({ kind: "punct", text: c });
        i += 1;
      }
    } else if (WORD_START.test(c)) {
      let j = i + 1;
      while (j < text.length && WORD_PART.test(text.charAt(j))) j += 1;
      const word = text.slice(i, j);
      if ((word === "e" || word === "E") && text[j] === "'") {
        // E'…' is a string with backslash escapes, not the word E.
        const end = skipQuoted(text, j, true);
        if (end === -1) return { ok: false, reason: "unterminated string literal" };
        i = end;
        continue;
      }
      tokens.push({ kind: "word", text: word, lower: word.toLowerCase() });
      i = j;
    } else if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(next))) {
      let j = i + 1;
      while (j < text.length && /[0-9.eE_]/.test(text.charAt(j))) j += 1;
      tokens.push({ kind: "number", text: text.slice(i, j) });
      i = j;
    } else {
      tokens.push({ kind: "punct", text: c });
      i += 1;
    }
  }
  return { ok: true, tokens };
}

function isPunct(token: Token | undefined, text: string): boolean {
  return token?.kind === "punct" && token.text === text;
}

function isWord(token: Token | undefined, lower: string): boolean {
  return token?.kind === "word" && token.lower === lower;
}

// Index just past the ")" matching the "(" at `open`, or tokens.length.
function skipParens(tokens: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i += 1) {
    if (isPunct(tokens[i], "(")) depth += 1;
    else if (isPunct(tokens[i], ")")) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return tokens.length;
}

// Token indices that name a CTE (`WITH name AS (`, `WITH name(a, b) AS (`,
// and each further `, name …` in the same WITH list), so `name(` there is a
// column list, not a call.
function cteNames(tokens: Token[]): Set<number> {
  const names = new Set<number>();
  tokens.forEach((token, at) => {
    if (!isWord(token, "with")) return;
    let j = at + 1;
    if (isWord(tokens[j], "recursive")) j += 1;
    while (tokens[j]?.kind === "word" || tokens[j]?.kind === "qident") {
      names.add(j);
      j += 1;
      if (isPunct(tokens[j], "(")) j = skipParens(tokens, j);
      if (!isWord(tokens[j], "as")) break;
      j += 1;
      if (isWord(tokens[j], "not")) j += 1;
      if (isWord(tokens[j], "materialized")) j += 1;
      if (isPunct(tokens[j], "(")) j = skipParens(tokens, j);
      if (!isPunct(tokens[j], ",")) break;
      j += 1;
    }
  });
  return names;
}

function refuse(reason: string): StatementVerdict {
  return { ok: false, reason };
}

export function checkStatement(text: string): StatementVerdict {
  const statement = text.trim();
  if (statement === "") return refuse("empty statement");
  const lexed = lex(statement);
  if (!lexed.ok) return refuse(lexed.reason);
  const tokens = lexed.tokens;
  const first = tokens[0];
  if (first === undefined) return refuse("no statement, only comments");

  if (tokens.some((token) => isPunct(token, ";"))) {
    return refuse("contains ';': pass exactly one statement, with no ';' (not even a trailing one)");
  }

  if (isWord(first, "explain")) return refuse("already starts with EXPLAIN; pass the bare statement");
  // A leading "(" is refused too: only a statement that plainly starts with
  // SELECT or WITH is read, which keeps the guard simple to reason about.
  if (!isWord(first, "select") && !isWord(first, "with")) {
    return refuse(`starts with '${first.text}': only a SELECT or WITH … SELECT statement may be explained`);
  }

  const ctes = cteNames(tokens);
  for (const [at, token] of tokens.entries()) {
    if (token.kind === "word") {
      const after = tokens[at + 1];
      if (token.lower === "for" && after?.kind === "word" && ROW_LOCK_AFTER_FOR.has(after.lower)) {
        return refuse("row-locking clause (FOR UPDATE / FOR SHARE): it takes row locks in production");
      }
      if (DATA_MODIFYING.has(token.lower)) {
        return refuse(`contains ${token.text.toUpperCase()}: only read-only statements may be explained (ANALYZE executes it)`);
      }
      if (token.lower === "into") {
        return refuse("contains INTO: SELECT … INTO creates a table");
      }
    }

    if ((token.kind === "word" || token.kind === "qident") && isPunct(tokens[at + 1], "(")) {
      if (token.kind === "word" && KEYWORDS_BEFORE_PAREN.has(token.lower)) continue;
      if (ctes.has(at)) continue;
      const prev = tokens[at - 1];
      if (token.kind === "word" && CONTEXTUAL_BEFORE_PAREN[token.lower]?.(prev)) continue;
      // `AS t(a, b)` is an alias column list; `AS numeric(10, 2)` in a CAST
      // and `::varchar(20)` are type modifiers. None of them is a call.
      if (isWord(prev, "as")) continue;
      if (isPunct(prev, ":") && isPunct(tokens[at - 2], ":")) continue;
      let name = token.text;
      if (isPunct(prev, ".")) {
        const schema = tokens[at - 2];
        const schemaName = schema && (schema.kind === "word" || schema.kind === "qident") ? schema.text : "";
        name = `${schemaName}.${token.text}`;
        // Only the built-in schema: `myschema.count` could be anything. A
        // quoted name keeps its case in Postgres, so `"PG_CATALOG"` is not it.
        const schemaLower = schema?.kind === "word" ? schemaName.toLowerCase() : schemaName;
        if (schemaLower !== "pg_catalog") {
          return refuse(`function '${name}' is not on the allow list`);
        }
      }
      // A quoted name keeps its case: `"COUNT"(1)` calls a function named
      // COUNT, not count, so only the exact lower-case spelling is allowed.
      const callee = token.kind === "word" ? token.lower : token.text;
      if (!allowedFunctions.has(callee)) {
        return refuse(`function '${name}' is not on the allow list`);
      }
    }
  }

  return { ok: true, statement };
}

export function explainSql(statement: string): string {
  return `EXPLAIN (ANALYZE, BUFFERS) ${statement}`;
}

export function statementHash(statement: string): string {
  return createHash("sha256").update(statement.trim()).digest("hex");
}
