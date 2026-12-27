/** The T3 Code link of a ticket. Pure: `open-ticket-in.tsx` draws it. */

/** T3 Code refuses a longer prompt. */
const PROMPT_MAX = 8_000;

/**
 * A new T3 Code thread with the ticket written in its composer, not sent. The
 * repository picks the project there; without one T3 Code asks.
 */
export function t3Link(ticket: { ref: string; title: string; url: string }, repoUrl: string | null): string {
  const prompt = `Work on ${ticket.ref} ${ticket.title}\n${ticket.url}\n\nRead the ticket and its comments first.`.slice(0, PROMPT_MAX);
  // Not URLSearchParams: its `+` for a space is only a form's.
  return `t3code://new?prompt=${encodeURIComponent(prompt)}${repoUrl === null ? "" : `&repo=${encodeURIComponent(repoUrl)}`}`;
}
