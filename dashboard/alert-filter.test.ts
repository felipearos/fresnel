import { describe, expect, it } from "vitest";

import { ALERT_PAGE_MAX, alertQueryString, NO_ALERT_FILTER, parseAlertQuery } from "./alert-filter";

describe("the page query", () => {
  it("round-trips a filtered page through the URL", () => {
    const query = { filter: { unreadOnly: true, loop: "remo", kind: "pr-merged", query: " login fix " }, offset: 30, limit: 15 };
    const text = alertQueryString(query);
    expect(text).toBe("offset=30&limit=15&unread=1&loop=remo&kind=pr-merged&q=login+fix");
    expect(parseAlertQuery(new URLSearchParams(text), 50)).toEqual({ ...query, filter: { ...query.filter, query: "login fix" } });
  });

  it("leaves the bare route alone: no offset and no limit asks for no page", () => {
    expect(parseAlertQuery(new URLSearchParams(""), 50)).toBeNull();
    expect(parseAlertQuery(new URLSearchParams("loop=remo"), 50)).toBeNull();
  });

  it("clamps numbers out of range and falls back on ones that are not whole", () => {
    expect(parseAlertQuery(new URLSearchParams("offset=-5&limit=9999"), 50)).toEqual({ filter: NO_ALERT_FILTER, offset: 0, limit: ALERT_PAGE_MAX });
    expect(parseAlertQuery(new URLSearchParams("offset=abc&limit=1.5"), 50)).toEqual({ filter: NO_ALERT_FILTER, offset: 0, limit: 50 });
  });
});
