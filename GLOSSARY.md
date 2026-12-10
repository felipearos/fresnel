# Software Factory

A crew of AI coding agents that works a project's backlog on its own. These
are the words the harness, the dashboard and their docs use for its parts.

## Connectors

**Connector**:
A project's connection to one outside app, filling exactly one Slot. The
harness's own code calls it; agents never see it as a tool.
_Avoid_: integration, app, MCP server, plugin

**Slot**:
A job the factory needs an outside app for, with one fixed set of operations
every Connector filling it must provide: issue tracker, error monitoring,
deploys, CI, chat and notifications, secrets. (A code review Slot, filled
by Qodo, was retired with Qodo.)
_Avoid_: category, provider type

**Custom connector**:
A Connector a user has an agent write for an app the factory doesn't ship
with. It is only usable once its change is merged into the harness.
_Avoid_: user connector, plugin

**Connector screen**:
The dashboard page where a project adds, connects and removes its Connectors,
grouped by Slot.
_Avoid_: apps modal, integrations page
