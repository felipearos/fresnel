import { describe, expect, it } from "vitest";
import { ALLOWED_FUNCTIONS, checkStatement, explainSql, statementHash } from "./statement";

function reasonOf(text: string): string {
  const verdict = checkStatement(text);
  if (verdict.ok) throw new Error(`expected a refusal for: ${text}`);
  return verdict.reason;
}

describe("checkStatement accepts", () => {
  const accepted = [
    `SELECT u.id, u.email, count(o.id) AS orders
       FROM users u
       LEFT JOIN orders o ON o.user_id = u.id AND o.created_at >= now() - interval '30 days'
      WHERE u.org_id = ANY($1) AND u.email ILIKE '%@example.org'
      GROUP BY u.id, u.email
      ORDER BY orders DESC NULLS LAST
      LIMIT $2`,
    `WITH recent AS (
       SELECT id, payload->>'kind' AS kind, created_at::date AS day
         FROM events
        WHERE created_at > $1::timestamptz
     ), ranked(id, kind, rn) AS (
       SELECT id, kind, row_number() OVER (PARTITION BY kind ORDER BY id DESC) FROM recent
     )
     SELECT kind, count(*) FILTER (WHERE rn <= 10) FROM ranked GROUP BY kind`,
    `SELECT p.id, p.title
       FROM posts p
      WHERE p.status IN ('published', 'draft')
        AND p.meta @> '{"pinned": true}'::jsonb
        AND EXISTS (SELECT 1 FROM comments c WHERE c.post_id = p.id)
        AND p.score::numeric(10, 2) > 1.5`,
    `SELECT date_trunc('day', e.created_at) AS day, jsonb_agg(e.id ORDER BY e.id) AS ids
       FROM events e, generate_series(1, 3) AS g(n)
      WHERE e.tags ? $1 AND CAST(e.count AS varchar(20)) <> ''
      GROUP BY 1`,
    `select coalesce(max(t.updated_at), now()) from "Tickets" t where t."orgId" = $1`,
    `SELECT substring(name FROM 1 FOR 3), $body$ a ; delete $body$ AS lit FROM t`,
  ];
  for (const [n, statement] of accepted.entries()) {
    it(`a realistic reporting query (${n + 1})`, () => {
      expect(checkStatement(statement)).toEqual({ ok: true, statement: statement.trim() });
    });
  }

  it("trims the statement it hands back", () => {
    expect(checkStatement("  SELECT 1\n")).toEqual({ ok: true, statement: "SELECT 1" });
  });

  it("ignores keywords and ';' inside strings, comments and quoted identifiers", () => {
    expect(checkStatement("SELECT 'delete; drop' AS x").ok).toBe(true);
    expect(checkStatement('SELECT "update" FROM t').ok).toBe(true);
    expect(checkStatement("SELECT 1 -- delete from t;\nFROM t").ok).toBe(true);
    expect(checkStatement("SELECT /* insert /* nested; */ update */ 1").ok).toBe(true);
    expect(checkStatement("SELECT E'it\\'s; delete' AS x").ok).toBe(true);
    expect(checkStatement("SELECT 'it''s; update' AS x").ok).toBe(true);
  });
});

describe("checkStatement refuses", () => {
  it("an empty statement", () => {
    expect(reasonOf("   \n ")).toContain("empty");
    expect(reasonOf("-- only a comment")).toContain("only comments");
  });

  it("an unterminated literal, identifier, dollar quote or comment", () => {
    expect(reasonOf("SELECT 'abc")).toContain("unterminated string");
    expect(reasonOf("SELECT E'abc\\'")).toContain("unterminated string");
    expect(reasonOf('SELECT "abc FROM t')).toContain("unterminated quoted identifier");
    expect(reasonOf("SELECT $x$ abc")).toContain("unterminated dollar quote");
    expect(reasonOf("SELECT 1 /* a /* b */")).toContain("unterminated block comment");
  });

  it("a ';' between statements", () => {
    expect(reasonOf("SELECT 1; DROP TABLE users")).toContain("';'");
  });

  it("even a single trailing ';'", () => {
    expect(reasonOf("SELECT 1;")).toContain("';'");
  });

  it("a statement that already starts with EXPLAIN, in any case and after a comment", () => {
    expect(reasonOf("EXPLAIN SELECT 1")).toBe("already starts with EXPLAIN; pass the bare statement");
    expect(reasonOf("explain analyze select 1")).toContain("already starts with EXPLAIN");
    expect(reasonOf("/* why */ -- note\n  Explain SELECT 1")).toContain("already starts with EXPLAIN");
  });

  it("a first keyword other than SELECT or WITH", () => {
    for (const statement of ["DELETE FROM t", "UPDATE t SET a = 1", "INSERT INTO t VALUES (1)", "COPY t TO STDOUT", "VALUES (1)", "TABLE t", "SHOW work_mem", "SET work_mem = '1GB'", "DO $$ BEGIN END $$", "CALL p()", "BEGIN"]) {
      expect(reasonOf(statement)).toContain("only a SELECT or WITH");
    }
  });

  it("a leading '(' before SELECT", () => {
    expect(reasonOf("(SELECT 1)")).toContain("starts with '('");
  });

  it("DELETE anywhere", () => {
    expect(reasonOf("SELECT 1 FROM t WHERE delete")).toContain("DELETE");
  });

  it("UPDATE anywhere", () => {
    expect(reasonOf("SELECT * FROM t UNION SELECT update FROM u")).toContain("UPDATE");
  });

  it("INSERT anywhere", () => {
    expect(reasonOf("WITH x AS (INSERT INTO t VALUES (1) RETURNING id) SELECT * FROM x")).toContain("INSERT");
  });

  it("a data-modifying CTE", () => {
    expect(reasonOf("WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x")).toContain("DELETE");
    expect(reasonOf("with x as (merge into t using s on true when matched then do nothing) select 1")).toContain("MERGE");
  });

  it("SELECT … INTO", () => {
    expect(reasonOf("SELECT * INTO newtable FROM t")).toContain("INTO");
  });

  it("FOR UPDATE and the other row locks", () => {
    expect(reasonOf("SELECT * FROM t FOR UPDATE")).toContain("row locks in production");
    expect(reasonOf("SELECT * FROM t FOR NO KEY UPDATE")).toContain("row locks");
    expect(reasonOf("SELECT * FROM t FOR SHARE SKIP LOCKED")).toContain("row locks");
  });

  it("a function that is not on the allow list", () => {
    expect(reasonOf("SELECT pg_sleep(10)")).toBe("function 'pg_sleep' is not on the allow list");
    expect(reasonOf("SELECT set_config('a', 'b', false)")).toContain("'set_config'");
    expect(reasonOf("SELECT pg_terminate_backend(pid) FROM pg_stat_activity")).toContain("'pg_terminate_backend'");
    expect(reasonOf("SELECT lo_import('/etc/passwd')")).toContain("'lo_import'");
    expect(reasonOf("SELECT * FROM dblink('host=x', 'select 1') AS t(a int)")).toContain("'dblink'");
    expect(reasonOf("SELECT nextval('seq')")).toContain("'nextval'");
    expect(reasonOf("SELECT setval('seq', 1)")).toContain("'setval'");
    expect(reasonOf("SELECT pg_read_file('/etc/passwd')")).toContain("'pg_read_file'");
    expect(reasonOf("SELECT PG_SLEEP (1)")).toContain("'PG_SLEEP'");
    expect(reasonOf('SELECT "pg_sleep"(1)')).toContain("'pg_sleep'");
    expect(reasonOf("SELECT pg_catalog.pg_sleep(1)")).toContain("'pg_catalog.pg_sleep'");
    expect(reasonOf("SELECT app.count(1)")).toContain("'app.count'");
  });

  it("a non-ASCII character outside a string, which Postgres lexes differently", () => {
    // U+00A0 before $a$ is an identifier character to Postgres, so this is
    // two aliased columns and pg_sleep runs; it must not read as one string.
    expect(reasonOf("SELECT 1 \u00a0$a$, pg_sleep(30) \u00a0$a$")).toContain("non-ASCII");
    expect(reasonOf("SELECT 1 \u3000$a$, pg_sleep(30) \u3000$a$")).toContain("non-ASCII");
    expect(checkStatement("SELECT 'café' AS x, \"ñ\" FROM t").ok).toBe(true);
  });

  it("an unreserved keyword used as a call outside its own clause", () => {
    expect(reasonOf("SELECT range(1)")).toContain("'range'");
    expect(reasonOf("SELECT filter(1)")).toContain("'filter'");
    expect(reasonOf("SELECT over(1)")).toContain("'over'");
    expect(checkStatement("SELECT count(*) FILTER (WHERE a > 1) OVER (PARTITION BY b ORDER BY (c)) FROM t").ok).toBe(true);
    expect(checkStatement("WITH x AS MATERIALIZED (SELECT 1), y AS NOT MATERIALIZED (SELECT 2) SELECT * FROM x, y").ok).toBe(true);
  });

  it("a quoted function or schema name, which keeps its case in Postgres", () => {
    expect(reasonOf('SELECT "COUNT"(1)')).toContain("'COUNT'");
    expect(reasonOf('SELECT "PG_CATALOG".count(1)')).toContain("'PG_CATALOG.count'");
    expect(checkStatement('SELECT "count"(1)').ok).toBe(true);
  });

  it("but takes allowed functions in any case, and schema-qualified to pg_catalog", () => {
    expect(checkStatement("SELECT COUNT(*), Lower(name), pg_catalog.upper(name) FROM t").ok).toBe(true);
  });
});

describe("ALLOWED_FUNCTIONS", () => {
  it("is lower case and holds no side-effecting function", () => {
    for (const name of ALLOWED_FUNCTIONS) expect(name).toBe(name.toLowerCase());
    for (const name of ["pg_sleep", "set_config", "nextval", "setval", "dblink", "lo_import"]) {
      expect(ALLOWED_FUNCTIONS).not.toContain(name);
    }
  });
});

describe("explainSql and statementHash", () => {
  it("wraps the statement in EXPLAIN (ANALYZE, BUFFERS)", () => {
    expect(explainSql("SELECT 1")).toBe("EXPLAIN (ANALYZE, BUFFERS) SELECT 1");
  });

  it("hashes the trimmed statement, stably, and differently per statement", () => {
    const hash = statementHash("SELECT 1");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(statementHash("  SELECT 1\n")).toBe(hash);
    expect(statementHash("SELECT 2")).not.toBe(hash);
  });
});
