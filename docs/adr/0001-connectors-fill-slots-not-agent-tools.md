# Connectors fill slots; agents get no tools

The Connector screen copies the look of an "add apps" modal, but its
connectors are not MCP servers handed to agents. Each Connector fills one Slot
(issue tracker, error monitoring, deploys, CI, chat and notifications,
secrets, and at the time code review, since retired with Qodo) behind that slot's existing interface and contract
tests, and only the harness's own code calls it. Agents keep running with no
MCP servers (`--strict-mcp-config` and the executor rails probe), because a
tool an agent can call is a path for a ticket's text to drive outside writes,
and a slot's contract is what keeps guarantees such as a read-only error
reporter.

## Considered options

- **Composio for agent tools, in-house for slots.** Rejected: it reopens the
  no-MCP rule for every role, for tools no current role needs.
- **Composio as a way to connect slot apps.** Dropped for now; it could return
  as another way to fill a slot without changing this decision.
- **Custom connectors by MCP URL or webhooks.** Dropped. A custom connector is
  instead written by an agent as harness code and is usable only once merged,
  so it passes the same contract tests as the built-in ones.

## Consequences

Connectors are chosen per project, one per slot, except chat and
notifications, where several can be on at once. Tokens typed on the screen
stay on the host, under `~/.config/ralph/connectors/<project>/` (mode 0600),
and are never sent back to the browser. Turning a connector on changes
`.ralph/config.json` through a setup PR.
