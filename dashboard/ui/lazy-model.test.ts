import { describe, expect, it } from "vitest";

import { CHUNK_RELOAD_WINDOW_MS, chunkFailure } from "./lazy-model";

describe("chunkFailure", () => {
  const now = 1_000_000;

  it("reloads on the first failure", () => {
    expect(chunkFailure(now, null)).toBe("reload");
  });

  it("shows a failure that follows a reload within the window, so a tab never reloads in a loop", () => {
    expect(chunkFailure(now, String(now - 1_000))).toBe("show");
    expect(chunkFailure(now, String(now))).toBe("show");
  });

  it("reloads again once the window has passed: a later deploy is a new stale tab", () => {
    expect(chunkFailure(now, String(now - CHUNK_RELOAD_WINDOW_MS))).toBe("reload");
  });

  it("treats a malformed or future stamp as no reload yet", () => {
    expect(chunkFailure(now, "soon")).toBe("reload");
    expect(chunkFailure(now, "")).toBe("reload");
    expect(chunkFailure(now, String(now + 60_000))).toBe("reload");
  });
});
