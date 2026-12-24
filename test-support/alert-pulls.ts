/**
 * Which pull request an alert is about, case by case. The rule is written
 * twice, because the dashboard may not import harness code: `pullRequest` in
 * `plugins/webpush/plugin.ts` and `alertPull` in `dashboard/ui/feed-model.ts`.
 * Both suites run every case, so the two cannot drift apart.
 */
const LINK = "https://github.com/example-org/acme-shop/pull/42";

export const ALERT_PULLS: { what: string; subject: string; body: string; pull: number | null }[] = [
  { what: "the subject names it", subject: "CI is red on PR #41", body: "The test job failed", pull: 41 },
  { what: "the body is only its link", subject: "Opened a pull request", body: LINK, pull: 42 },
  { what: "the link has white space around it", subject: "Opened a pull request", body: `\n  ${LINK} \n`, pull: 42 },
  { what: "the body's link wins over the subject's number", subject: "PR #41 is replaced", body: LINK, pull: 42 },
  { what: "the body only mentions a link", subject: "The gate failed", body: `See ${LINK} for the log`, pull: null },
  { what: "the link is one line of many", subject: "The gate failed", body: `The gate failed\n${LINK}\nTry again`, pull: null },
  { what: "the body mentions a link and the subject names another", subject: "CI is red on PR #41", body: `See ${LINK}`, pull: 41 },
  { what: "a number with no PR before it", subject: "Parked #41", body: "", pull: null },
  { what: "PR #0", subject: "CI is red on PR #0", body: "", pull: null },
  { what: "a link to pull 0 leaves the subject's number", subject: "CI is red on PR #41", body: "https://github.com/example-org/acme-shop/pull/0", pull: 41 },
  { what: "a number too large to be exact", subject: "CI is red on PR #9007199254740993", body: "", pull: null },
  { what: "lower-case pr", subject: "CI is red on pr #41", body: "", pull: null },
  { what: "letters glued before PR", subject: "CI is red on XPR #41", body: "", pull: null },
  { what: "letters glued after the number", subject: "CI is red on PR #41abc", body: "", pull: null },
  { what: "punctuation around it", subject: "CI is red (PR #41)", body: "", pull: 41 },
  { what: "an http link", subject: "Opened a pull request", body: LINK.replace("https:", "http:"), pull: null },
  { what: "a link with a tail", subject: "Opened a pull request", body: `${LINK}/files`, pull: null },
  { what: "two numbers in the subject, the first", subject: "PR #41 waits on PR #43", body: "", pull: 41 },
  { what: "neither names one", subject: "The gate failed", body: "", pull: null },
];
