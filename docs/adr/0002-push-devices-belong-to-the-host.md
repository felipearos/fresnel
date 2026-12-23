# A push device belongs to the host and is not a Connector

Alerts can reach the operator's own phone or desktop as push notifications. A
Device is registered once on the host, under `~/.config/ralph/push/`, and hears
of every project there unless it chose some. It is not a Connector: a Connector joins one project to
an outside app and is switched on in that project's committed config, while a
Device is one person's phone, and which phone that is says nothing about a
project.

So the `webpush` plugin that sends to the Devices is switched on by the host's
plugin list (`~/.config/ralph/plugins.json`), which offers a plugin the `notify`
hook and nothing else. Registering the first Device puts it there and removing
the last one takes it out. No config pull request is needed.

## Considered options

- **A Connector in the chat and notifications Slot.** Rejected: every project
  would need its own registration of the same phone and a setup pull request, and
  a phone's address would be filed under a project that others work on.
- **A push provider's app or account.** Rejected: it adds an account and a secret
  to manage. The host signs with a key pair it makes itself, and the message is
  encrypted for the Device.

## Consequences

A Device's endpoint and keys are secrets of the host: they stay in files only
the user can read, and everything names a Device by its id. A lock screen shows
what arrives, so a push carries the alert's subject and never its body. Losing
the host's key pair silences every Device until it is registered again. A run
with its own `RALPH_PLUGINS` decides its plugins alone, so it reaches no Device
unless it names `webpush`.
