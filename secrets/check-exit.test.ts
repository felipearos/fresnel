import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CHECK_UNREACHABLE_EXIT, isOutageStatus, isSendable } from "./check-exit";

describe("the exit of a check that could not ask its service (#653)", () => {
  it("is the number ralph.sh treats as unread", () => {
    const supervisor = readFileSync(join(import.meta.dirname, "..", "ralph.sh"), "utf8");
    expect(supervisor).toContain(`[ "$secret_status" = ${CHECK_UNREACHABLE_EXIT} ]`);
  });

  it("covers a timeout, a throttle and a 5xx, and no refusal", () => {
    expect([408, 429, 500, 503].every(isOutageStatus)).toBe(true);
    expect([400, 401, 403, 404].some(isOutageStatus)).toBe(false);
  });

  it("knows a token no header can carry", () => {
    expect(isSendable("bkua_0123")).toBe(true);
    expect(["bkua_••••", "one\ntwo", ""].some(isSendable)).toBe(false);
  });
});
