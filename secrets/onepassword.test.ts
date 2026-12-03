// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { secretSourceContract } from "./contract";
import { FIXTURE_ITEM, FIXTURE_VALUE, SECTION_FIELD, writeFakeOp, writeStoreOp } from "./onepassword-fixture";
import { EXIT_UNREADABLE, EXIT_USAGE, exportRecords, main, onePasswordSource } from "./onepassword";
import { MAX_WHY_CHARS, secretSourceFor, type ProcessRunner, type RunResult } from "./source";

subprocessSuite("op, a fake 1Password CLI script on PATH");

const ok = (stdout: string, stderr = ""): RunResult => ({ code: 0, stdout, stderr, timedOut: false });
const failed = (stderr: string, code = 1): RunResult => ({ code, stdout: "", stderr, timedOut: false });

/** `op`'s not-found error for a field `name` of item `i`. */
const notAField = (name: string): string =>
  `[ERROR] 2026/12/02 10:00:00 could not read secret 'op://v/i/${name}': error initializing client: "${name}" isn't a field in the "i" item\n`;

/** An item holding no field: what `op item get` answers unless a test says otherwise. */
const EMPTY_ITEM = ok(JSON.stringify({ id: "abc123", fields: [] }));

/**
 * A runner answering `op read --no-newline op://V/I/<NAME>` by the field name
 * and `op item get` with `item`, recording each argv.
 */
const fakeRunner = (answer: (name: string) => RunResult | Error, calls: string[][] = [], item: RunResult | Error = EMPTY_ITEM): ProcessRunner =>
  async (argv) => {
    calls.push(argv);
    const result = argv[1] === "item" ? item : answer((argv[3] ?? "").split("/").pop() ?? "");
    if (result instanceof Error) throw result;
    return result;
  };

secretSourceContract("1password, through a fake process", {
  kind: "1password",
  supportsUnread: true,
  make: ({ stored, unread }) =>
    onePasswordSource({
      vault: "v",
      item: "i",
      run: fakeRunner((name) => {
        if (name in stored) return ok(stored[name] ?? "");
        if (unread.includes(name)) {
          return failed("[ERROR] 2026/12/02 10:00:00 You are not currently signed in.\nPlease run `op signin`\n");
        }
        return failed(notAField(name));
      }),
    }),
});

// The same contract through the real process path: `runProcess` spawns the
// `op` first on PATH, a script answering from the arrangement's store.
describe("1password secret source, the contract through a fake op on PATH", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  secretSourceContract("1password, through a fake op on PATH", {
    kind: "1password",
    supportsUnread: true,
    make: (arrangement) => {
      vi.stubEnv("PATH", `${writeStoreOp(scratchDir("ralph-store-op-"), arrangement)}:${process.env.PATH ?? ""}`);
      return onePasswordSource({ vault: "V", item: "I" });
    },
  });
});

describe("1password secret source", () => {
  const read = (result: RunResult | Error, name = "TOKEN") =>
    onePasswordSource({ vault: "v", item: "i", run: fakeRunner(() => result) }).read(name);

  it("reads the field named by the secret from the configured vault and item", async () => {
    const calls: string[][] = [];
    await onePasswordSource({ vault: "acme-vault", item: "acme-item", run: fakeRunner(() => ok("v"), calls) }).read("TOKEN");
    expect(calls).toEqual([["op", "read", "--no-newline", "op://acme-vault/acme-item/TOKEN"]]);
  });

  it("passes its deadline to the runner, 30 s unless told otherwise", async () => {
    const deadlines: number[] = [];
    const run: ProcessRunner = async (_argv, timeoutMs) => {
      deadlines.push(timeoutMs);
      return ok("v");
    };
    await onePasswordSource({ vault: "v", item: "i", run }).read("A");
    await onePasswordSource({ vault: "v", item: "i", run, timeoutMs: 250 }).read("A");
    expect(deadlines).toEqual([30_000, 250]);
  });

  it("returns stdout verbatim, trailing newline and all", async () => {
    expect(await read(ok("tok\n", "a notice"))).toEqual({ kind: "value", value: "tok\n" });
  });

  it("reads an empty value on success as absent", async () => {
    expect(await read(ok(""))).toEqual({ kind: "absent" });
  });

  it("reads a timeout as unread", async () => {
    expect(await read({ code: null, stdout: "", stderr: "", timedOut: true })).toEqual({
      kind: "unread",
      why: "the read timed out",
    });
  });

  it("reads a CLI that cannot start as unread, with the error on one line", async () => {
    expect(await read(new Error("spawn op ENOENT\nmore"))).toEqual({ kind: "unread", why: "spawn op ENOENT more" });
  });

  it("reads a missing field, in any case, as absent", async () => {
    expect(await read(failed(notAField("TOKEN")))).toEqual({ kind: "absent" });
    expect(await read(failed('"TOKEN" ISN\'T A FIELD in the "i" item'))).toEqual({ kind: "absent" });
  });

  it("finds a field inside a custom section through the whole item when the reference misses it", async () => {
    const calls: string[][] = [];
    const item = ok(JSON.stringify({ fields: [{ id: "x1", section: { id: "s1", label: "API" }, label: "TOKEN", type: "CONCEALED", value: " tok_section\n" }] }));
    const source = onePasswordSource({ vault: "acme-vault", item: "acme-item", run: fakeRunner(() => failed(notAField("TOKEN")), calls, item) });
    expect(await source.read("TOKEN")).toEqual({ kind: "value", value: " tok_section\n" });
    expect(calls).toEqual([
      ["op", "read", "--no-newline", "op://acme-vault/acme-item/TOKEN"],
      ["op", "item", "get", "acme-item", "--vault", "acme-vault", "--format", "json", "--reveal"],
    ]);
  });

  it("reads a missed reference as unread when the whole item cannot be read either, never with a value", async () => {
    const missed = (item: RunResult | Error) =>
      onePasswordSource({ vault: "v", item: "i", run: fakeRunner(() => failed(notAField("TOKEN")), [], item) }).read("TOKEN");
    expect(await missed(failed("[ERROR] 2026/12/02 10:00:00 You are not currently signed in.\n"))).toEqual({
      kind: "unread",
      why: "You are not currently signed in.",
    });
    expect(await missed({ code: null, stdout: "", stderr: "", timedOut: true })).toEqual({ kind: "unread", why: "the read timed out" });
    expect(await missed(new Error("spawn op ENOENT"))).toEqual({ kind: "unread", why: "spawn op ENOENT" });
    expect(await missed(ok('{"title":"sk_live_secret_value"'))).toEqual({ kind: "unread", why: "op did not answer with an item" });
    expect(await missed(failed(""))).toEqual({ kind: "absent" });
  });

  it("never reads a built-in field out of the whole item", async () => {
    const item = ok(JSON.stringify({ fields: [{ id: "k1", purpose: "PASSWORD", label: "TOKEN", value: "hunter2" }] }));
    const source = onePasswordSource({ vault: "v", item: "i", run: fakeRunner(() => failed(notAField("TOKEN")), [], item) });
    expect(await source.read("TOKEN")).toEqual({ kind: "absent" });
  });

  it("reads a missing item or vault as unread: a setup fault every name shares", async () => {
    expect(await read(failed('[ERROR] 2026/12/02 10:00:00 "i" isn\'t an item in the "v" vault\n'))).toEqual({
      kind: "unread",
      why: '"i" isn\'t an item in the "v" vault',
    });
    expect(await read(failed('[ERROR] 2026/12/02 10:00:00 "v" isn\'t a vault in this account\n'))).toEqual({
      kind: "unread",
      why: '"v" isn\'t a vault in this account',
    });
  });

  it("reads signed out as unread, the [ERROR] prefix stripped", async () => {
    for (const message of [
      "You are not currently signed in. Please run `op signin --help` for instructions",
      "account is not signed in",
      "session expired, sign in to create a new session",
    ]) {
      expect(await read(failed(`[ERROR] 2026/12/02 10:00:00 ${message}\n`))).toEqual({ kind: "unread", why: message });
    }
  });

  it("reads other error text as unread, on one line and bounded", async () => {
    const long = `connection refused\n${"x".repeat(400)}`;
    expect(await read(failed(long))).toEqual({ kind: "unread", why: long.replace(/\n/g, " ").slice(0, MAX_WHY_CHARS) });
  });

  it("reads a silent failure as absent: no evidence of an outage", async () => {
    expect(await read(failed(""))).toEqual({ kind: "absent" });
    expect(await read(failed("\n\n"))).toEqual({ kind: "absent" });
  });

  it("answers absent for a name that is not an environment variable name, running nothing", async () => {
    const calls: string[][] = [];
    const source = onePasswordSource({ vault: "v", item: "i", run: fakeRunner(() => ok("leak"), calls) });
    for (const name of ["", "A/B", "A?attribute=otp", "1ABC", "A B", "../x"]) {
      expect(await source.read(name)).toEqual({ kind: "absent" });
    }
    expect(calls).toEqual([]);
  });

  it("answers absent for a built-in field's label, running nothing, as the exporter skips it", async () => {
    const calls: string[][] = [];
    const source = onePasswordSource({ vault: "v", item: "i", run: fakeRunner(() => ok("leak"), calls) });
    for (const name of ["password", "username", "notesPlain"]) {
      expect(await source.read(name)).toEqual({ kind: "absent" });
    }
    expect(calls).toEqual([]);
  });

  it("is the source the 1password runner reads through, vault and item from the environment", async () => {
    const source = secretSourceFor("1password", { RALPH_SECRETS_VAULT: "v", RALPH_SECRETS_ITEM: "i" });
    expect(source.kind).toBe("1password");
  });
});

describe("1password secret source, through the default runner and a fake op", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const withFakeOp = (): void => {
    vi.stubEnv("PATH", `${writeFakeOp(scratchDir("ralph-fake-op-"))}:${process.env.PATH ?? ""}`);
  };
  const source = (timeoutMs?: number) => onePasswordSource({ vault: "acme-vault", item: "acme-item", timeoutMs });

  it("returns the stored value exactly", async () => {
    withFakeOp();
    expect(await source().read("STORED")).toEqual({ kind: "value", value: FIXTURE_VALUE });
  });

  it("tells a missing field, signed out and a silent failure apart", async () => {
    withFakeOp();
    expect(await source().read("NOT_THERE")).toEqual({ kind: "absent" });
    expect(await source().read("LOCKED")).toEqual({
      kind: "unread",
      why: "You are not currently signed in. Please run `op signin --help` for instructions",
    });
    expect(await source().read("SILENT")).toEqual({ kind: "absent" });
  });

  it("reads a field inside a custom section, as the exporter exports it", async () => {
    withFakeOp();
    expect(await source().read(SECTION_FIELD.label)).toEqual({ kind: "value", value: SECTION_FIELD.value });
  });

  it("gives up on a hung CLI at its deadline, grandchildren and all", async () => {
    withFakeOp();
    expect(await source(300).read("HANG")).toEqual({ kind: "unread", why: "the read timed out" });
  });

  it("reads a missing CLI as unread", async () => {
    vi.stubEnv("PATH", scratchDir("ralph-no-op-"));
    const read = await source().read("STORED");
    expect(read.kind).toBe("unread");
    if (read.kind === "unread") expect(read.why).toContain("ENOENT");
  });
});

describe("bun secrets/onepassword.ts export", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const capture = () => {
    const out = { stdout: "", stderr: "" };
    return {
      out,
      sink: { stdout: (text: string) => (out.stdout += text), stderr: (text: string) => (out.stderr += text) },
    };
  };
  const EXPECTED = `STORED=${FIXTURE_VALUE}\0API_TOKEN=tok_api\0${SECTION_FIELD.label}=${SECTION_FIELD.value}\0`;

  it("keeps env-named, non-empty fields, the first of a repeated label winning", () => {
    expect(exportRecords(JSON.stringify(FIXTURE_ITEM))).toBe(EXPECTED);
  });

  it("never exports a Login's or a Secure Note's built-in fields, only the custom ones", () => {
    // Shaped as `op item get --format json --reveal` prints a Login item.
    const login = {
      id: "abc123",
      title: "acme",
      category: "LOGIN",
      fields: [
        { id: "username", type: "STRING", purpose: "USERNAME", label: "username", value: "acme-bot" },
        { id: "password", type: "CONCEALED", purpose: "PASSWORD", label: "password", value: "hunter2" },
        { id: "notesPlain", type: "STRING", purpose: "NOTES", label: "notesPlain", value: "remember me" },
        { id: "k3x", type: "CONCEALED", label: "RALPH_TOKEN", value: "tok_ralph" },
      ],
    };
    expect(exportRecords(JSON.stringify(login))).toBe("RALPH_TOKEN=tok_ralph\0");
    // An older CLI may leave `purpose` off the note: its id still marks it.
    expect(exportRecords(JSON.stringify({ fields: [{ id: "notesPlain", label: "notesPlain", value: "n" }] }))).toBe("");
  });

  it("refuses JSON that is not an item with fields", () => {
    for (const json of ["", "not json", "[]", "null", '"x"', "{}", '{"fields":{}}']) {
      expect(exportRecords(json)).toBeNull();
    }
    expect(exportRecords('{"fields":[null,1,{"label":"A","value":2},{"label":"B","value":"b"}]}')).toBe("B=b\0");
  });

  it("asks op for the whole item, revealed, with a 30 s deadline", async () => {
    const calls: Array<[string[], number]> = [];
    const { sink } = capture();
    const run: ProcessRunner = async (argv, timeoutMs) => {
      calls.push([argv, timeoutMs]);
      return ok(JSON.stringify(FIXTURE_ITEM));
    };
    expect(await main(["export", "acme-vault", "acme-item"], sink, run)).toBe(0);
    expect(calls).toEqual([
      [["op", "item", "get", "acme-item", "--vault", "acme-vault", "--format", "json", "--reveal"], 30_000],
    ]);
  });

  it("prints the fake op's item as NUL-terminated records", async () => {
    vi.stubEnv("PATH", `${writeFakeOp(scratchDir("ralph-fake-op-"))}:${process.env.PATH ?? ""}`);
    const { out, sink } = capture();
    expect(await main(["export", "acme-vault", "acme-item"], sink)).toBe(0);
    expect(out).toEqual({ stdout: EXPECTED, stderr: "" });
  });

  it("exits 4 with one stderr line naming the item when it cannot be read, never a value", async () => {
    const cases: Array<RunResult | Error> = [
      failed('[ERROR] 2026/12/02 10:00:00 "acme-item" isn\'t an item in the "acme-vault" vault\n'),
      failed(""),
      { code: null, stdout: "", stderr: "", timedOut: true },
      new Error("spawn op ENOENT"),
      ok('{"title":"sk_live_secret_value"'),
      ok('{"title":"x","fields":"sk_live_secret_value"}'),
    ];
    for (const result of cases) {
      const { out, sink } = capture();
      const run: ProcessRunner = async () => {
        if (result instanceof Error) throw result;
        return result;
      };
      expect(await main(["export", "acme-vault", "acme-item"], sink, run)).toBe(EXIT_UNREADABLE);
      expect(out.stdout).toBe("");
      expect(out.stderr).toMatch(/^1password: acme-vault\/acme-item: unreadable \(.+\)\n$/);
      expect(out.stderr).not.toContain("sk_live_secret_value");
      expect(out.stderr).not.toContain("[ERROR]");
    }
  });

  it("exits 2 on a usage error, running nothing", async () => {
    const run: ProcessRunner = async () => {
      throw new Error("ran");
    };
    for (const argv of [[], ["export"], ["export", "v"], ["export", "", "i"], ["export", "v", "i", "x"], ["get", "v", "i"]]) {
      const { out, sink } = capture();
      expect(await main(argv, sink, run)).toBe(EXIT_USAGE);
      expect(out.stderr).toContain("usage:");
    }
  });
});
