# Software Factory

A crew of AI coding agents that works a project's backlog on its own. These
are the words the harness, the dashboard and their docs use for its parts.

## Projects

**Project**:
What one crew works: a name, one tracker with one backlog, and one or more
Repositories. Most projects have one.
_Avoid_: workspace, product, group

**Repository**:
One GitHub repository of a Project, with its own checkout, base branch, gates,
prompts and merge rule. A ticket is built in exactly one.
_Avoid_: app, package, subproject

**Home repository**:
The first Repository of a Project. The Project's id and its shared state are
the ones this repository had before it had siblings.
_Avoid_: main repo, primary

**Repo label**:
The tracker label that says which Repository a ticket is built in, `repo:<key>`
unless the project names another. Only a Project with several needs it.
_Avoid_: scope label (which narrows a shared team to one Project)

**Loop turn**:
A loop's right to work in one of its Project's Repositories, held by one of its
supervisors at a time.
_Avoid_: lock, lease

**Loop labels**:
The three tracker labels made from a loop's name: `<loop>-wip` while it holds a
ticket, `<loop>-blocked` when it is stuck on one, `<loop>-done` once its work
is merged, or handed to the merge queue or to a person to merge.
_Avoid_: status labels, claim tags

**Next actor**:
Who has to act before a ticket can move: the operator, a loop, another person,
something it waits for, or nobody. "Nobody" means its pull request is red and no
one is on it. A ticket that is ready, or whose pull request is green or in
tests, needs no one and has no next actor.
_Avoid_: owner, assignee (the tracker's own field)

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

## Alerts

**Device**:
One phone or desktop browser of the operator's, registered on this host to get
alerts as push notifications. It belongs to the host and hears of every
project unless it chose some, so it is not a Connector and fills no Slot.
_Avoid_: subscription, client, push connector

## Merging

**Hand-off**:
A coder leaving its green pull request with the merge queue so it can take its
next ticket. The ticket stays open until the merge, and the pull request
carries `merge-handoff`. Not the `merge: "human"` one, where a person merges.
_Avoid_: release, park

**Rescue**:
A pr-medic taking a handed-off pull request that the merge queue gave back,
labelled `merge-rescue`, while the loop that opened it works on another ticket.
_Avoid_: takeover

**Put down**:
A pr-medic letting go of a pull request it cannot move, so it can take another
case. One that only waits on another open pull request is labelled `waits-on-pr`,
and a medic picks it up again once the other closes. One it waited its whole
backoff budget on is labelled `<loop>-blocked`, and only a person taking that
label off gives it back.
_Avoid_: park, which is a ticket's
