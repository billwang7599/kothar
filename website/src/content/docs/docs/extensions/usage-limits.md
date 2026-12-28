---
title: Account switching
description: When a turn hits its usage limit, carry on on another account or another engine.
---

**Account switching** is a community extension with
[its own repo](https://github.com/billwang7599/kothar-account-rotation), MIT licensed. Install it from the Marketplace
(⌘⇧X), then **Turn on…** and restart Kothar. How much of your limits you've used (the circle in the chat's header and
`/usage`) is part of Kothar and needs nothing installed: see [Usage](/docs/usage/). Once it's on, when a turn hits its
usage limit, Account switching carries on:

1. on the engine's next saved account (**Settings → Engines**), then
2. on the next model in the chat's list (**Settings → Engines → Models**) that runs on another engine.

Whatever hit its limit is skipped until it resets. Turning it on is all it takes. Turned off, or with nothing left to
switch to, a turn that hits its limit pauses until the first limit that lets it go on resets, and then continues
([Reconnect](/docs/extensions/reconnect/#usage-limits)).

## Settings

Account switching's page in **Settings**, under **Installed**, once it's installed:

- **Accounts to rotate through:** which signed-in accounts take part, and in what order.
- **Then move to the next model in the list:** once every account on an engine is used up. On by default.

Versions before 1.1.0 had a separate **Switch automatically** setting, off by default, so turning the extension on
wasn't enough. It's gone: update the extension and it switches whenever it's on.

The messages it sends to carry on are under **Prompts** on the same page.
