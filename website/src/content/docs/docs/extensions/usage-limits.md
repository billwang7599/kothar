---
title: Usage limits
description: When a turn hits its usage limit, carry on on another account or another engine.
---

**Usage limits** is part of Kothar: always on, with no switch. It shows how much of your limits you've used (the
circle in the chat's header and `/usage`). Switching accounts on its own is a setting inside it, **Switch
automatically**, off by default. With it on, when a turn hits its usage limit, it carries on:

1. on the engine's next saved account (**Settings → Engines**), then
2. on the next model in the chat's list (**Settings → Engines → Models**) that runs on another engine.

Whatever hit its limit is skipped until it resets.

## Settings

**Settings → Extensions → Usage limits**:

- **Switch automatically:** at a usage limit, carry on on another account, as above. Off by default; off, a turn that
  hits a limit stops. If you had Usage limits turned on before it became always on, this starts on.
- **Then move to the next model in the list** (inside Switch automatically): once every account on an engine is used
  up. On by default.

The messages it sends to carry on are under **Prompts** on the same page.
