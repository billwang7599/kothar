# Working with other extensions

Most of the time, your extension never needs to know about another one. **The agent combines them** when a task calls
for it. Every tool an extension offers reaches every chat it's on for, on every engine, through Kothar's MCP server. So with Research,
Notes and subagents all on, an agent can hand a research run to a subagent, then save the report as a note, with no code
linking the three.

Kothar helps it along. Each session's instructions start with a short **What you can use** section, made from what the
chat can use right now:

```text
What you can use, from Kothar and from the extensions the user turned on, is listed below. Use them when they help with
what the user asked, and do simple work yourself. […]

- Subagents (spawn_subagent, stop_chat)
- Memory (learn, forget_learned, zoom, date, search)
- Research (deep_research): Long, multi-source research that ends in a cited report.
- Notes (list_notes, read_note, write_note, search_notes): …
- Your extension (your_tool): the first sentence of your description.
```

It's made from your extension's `name`, the first sentence of its `description` and the names of the tools it offers
the chat. Kothar's own extensions list only their tools, since their names and instructions say the rest. Only
extensions with a tool for the chat are listed. The user can change the intro in **Settings → Agents → Advanced → Prompts**, and the Inspector shows the whole section under
"What was sent".

## Subagents get your tools too

A subagent (a chat an agent starts with `spawn_subagent`, or an extension with
[`host.createChat({ parentId })`](reference/host.md#start-a-subagent)) gets the same extension tools as the chat that
started it, under the same switches: its per-chat settings apply. The only thing a subagent can't do
is start subagents itself. So "run this in a subagent" works for any tool you write.

Leave a tool out of subagents (`offered: (caller) => !caller.worker`) only when it makes no sense there, such as a tool
that hands the user a plan to approve in their own chat. Extensions that do this today:

| Tool | Extension | Why not in a subagent |
|---|---|---|
| `submit_plan` | Plan | It hands the plan in to the user's own chat for approval. |
| `create_chat` | Spaces and guide | The user is asked first. Not offered to subagents. |
| `deep_research` | Research (community) | Not to its own research subagents: research doesn't nest. Any other subagent can run it. |

## Writing tools an agent can combine

The agent decides what to call from your tool's name and description alone. Write them for an agent that has never
seen your extension, with a dozen others beside it.

- **Name tools for what they do, with a verb and the thing:** `write_note`, `deep_research`, `clip_page`. Not `run`,
  `do_it` or your extension's name alone. Names are global across extensions: a clash leaves your tool out (Kothar logs
  why), so make yours specific.
- **Start the description with what the tool does and returns**, in one sentence. Then when to use it, and when not
  ("not for quick lookups"). Say how long it takes if it's slow, so the agent can hand it to a subagent instead of
  waiting.
- **Say what the result is good for next:** "Returns the note's name, which read_note opens." A result another tool
  can take (a name, a path, an id) is what lets the agent chain them.
- **Return paths, ids and short summaries**, not whole documents. A subagent's report goes back to its lead as text; keep
  it short enough to pass on.
- **Don't name other extensions' tools in your descriptions.** They may be off, renamed or replaced. Describe your
  tool's inputs and outputs, and let the agent find the rest in What you can use.
- **Keep `instructions` for rules, not a tool list.** Kothar already lists your tools. Use `instructions` for what the
  agent must always do or never do with them ("Ask before deleting a note"). Some engines (Claude Code) show the agent
  only your tools' names until it looks one up, so a rule it needs before then belongs in `instructions`, while how a
  tool's inputs work belongs in its description.
- **Make the first sentence of `description` say what the extension is for:** it's the line agents read in What you can
  use.
- **Make tools safe to run from a subagent:** a subagent runs while the user talks with its lead, and nobody watches it.
  Don't wait on the user in a subagent's chat; use `host.requestPermission`, which reaches the user wherever they are.

## Rules

1. **Shared building blocks are Kothar's.** Chats, subagents, sessions, events, memory and permissions are core; reach
   them through the host, and don't rebuild them in an extension (start a subagent with
   [`host.createChat({ parentId, task })`](reference/host.md#start-a-subagent), not a subagent system of your own).
2. **Let the agent combine extensions.** Give your extension clear tools (see above) rather than code that calls other
   extensions.
3. **Use code dependencies only when your extension changes how another one looks or behaves.** See below.
4. **Never check `chat.extension` to decide what a chat can do.** It names the extension that owns the chat, if one
   does; it doesn't say whether the user types in it, or whether it has folders. Check what you need:
   `chat.keepsContext` (folders, files and a work folder of its own: false for an extension's own chat), `chat.worker`, `chat.parentId`,
   or `host.space(chat.id)`'s folders.
5. **Depend on capabilities, not ids.** Share an API under a name for what it does (`search`), not your extension's
   id, so another extension can provide it instead. See
   [Capabilities](reference/dependencies.md#capabilities-provide-and-use).

## Replacing engines' own tools

Engines come with tools of their own: commands, edits, searches, but also subagents, background shells,
skills, todo lists and plan modes. Some of these run out of Kothar's sight, where the user can't open, stop or log
them. When your extension gives agents a better way to do the same job, say so with `replaces`, using the shared
capability names (`ToolCapability` in [Types](reference/types.md)), never an engine's own tool names:

```ts
import type { Extension } from '@kothar/extension-api'

const extension = {
  id: 'processes',
  name: 'Processes',
  replaces: ['background-shell'],
} satisfies Partial<Extension>
```

While your extension is on for a chat, every engine's tools for those capabilities are off in that chat's sessions,
on every engine Kothar can switch tools for (Claude Code's `Monitor` and `TaskStop` here). The user still decides: a
tool they turned back on in Settings → Tools and context stays on, and Settings shows "<your extension> instead" next to
the tools you replace.

The core extensions use it this way:

| Extension | `replaces` | Engines' tools turned off |
|---|---|---|
| Processes | `background-shell` | Claude Code's `Monitor`, `TaskStop` |
| Skills | `skills` | Claude Code's `Skill`, OpenCode's `skill` |
| Plan | `plan-mode` | Claude Code's `EnterPlanMode`, `ExitPlanMode`; OpenCode's `plan_enter`, `plan_exit` |
| (Subagents, in Kothar itself) | `subagents` | Claude Code's `Agent`/`Task`, OpenCode's `task` |

Only replace what you really cover. If an engine tool gave the agent something yours doesn't (Monitor woke the agent
when its command exited), add it first: that's why `start_process` takes `notify: 'exit'`.

## When code has to know about another extension

Use the agent first. Reach for code only when one extension changes how another one looks or behaves, such as a
setting that means nothing without another extension. See
[Depending on other extensions](reference/dependencies.md).
