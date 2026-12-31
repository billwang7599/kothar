# Types

All of these come from the extension API's types. The full source is
[`packages/extension-api/index.ts`](https://github.com/billwang7599/kothar/blob/main/packages/extension-api/index.ts).

## Chats

`ChatSummary` is a chat's identity. Tools, MCP servers and `onLimitReached` get one.

| Field | What it is |
|---|---|
| `id` | The chat's id. |
| `name` | Its name. |
| `engine` | The engine it runs on, such as `claude-code`, `pi`, `codex` or `opencode`. |
| `parentId` | Set for a subagent: the chat that started it. |
| `worker` | `true` for a subagent. |

`ChatDetail` is a `ChatSummary` plus:

| Field | What it is |
|---|---|
| `model` | The model its next message runs on, as Kothar picks it (the chat's own pick, then its model list's), in the engine's own id, such as `claude-sonnet-5-5` or `anthropic/claude-sonnet-4-5`. Absent when nothing can run. When that model is on another engine than `engine`, `runEngine` names it. |
| `runEngine` | The engine `model` is on, when it isn't `engine`: a chat busy with a turn when its model list changes moves when its next message starts, and a chat's own pick on an engine skipped for now ([`host.skipEngine`](host.md#accounts)) runs on its list meanwhile. Absent otherwise. |
| `status` | `idle`, `running`, `waiting` (on the user) or `stopping`. |
| `archived` | Always `false` after Kothar 0.6.3, which was the last to archive spaces. |
| `extension` | Set on an extension's own chat: the extension's id. It says who owns the chat, not what it can do: don't check it for that. |
| `keepsContext` | Whether the chat keeps context of its own: folders, files and a work folder. True for spaces and their subagents, false for an extension's own chat and its subagents. Check this before offering anything that needs a space. |
| `folders` | The folders in its context. |
| `files` | The files in its context. |
| `createdAt` | When it was made (ISO time). |
| `parentMessages` | Set for a subagent: how many of its parent's messages there were when it started, so a memory extension can freeze its view of the parent there. |

A **space** is a chat with no `parentId` and no `extension`.

## Spaces

`host.space(chatId)` returns a `SpaceDetail`:

| Field | What it is |
|---|---|
| `id`, `name` | The space's. |
| `workDir` | The folder its agents work in. Absent until the space's first message picks one. |
| `folders` | `{ path, git }[]`: its folders, and whether each is a git repository. |
| `checkouts` | `{ folder, path, branch, from? }[]`: each git folder's checkout in the work folder. `path` and `branch` are the checkout's; `from` is the branch the folder was on when Kothar checked it out. |
| `workerCheckouts?` | `{ folder, path, branch, from, worker, name, about?, state, countFrom?, head?, pr?, under? }[]`: subagents' own checkouts (Settings → Agents → Subagents → Own worktree per subagent). `from` is the space's branch the subagent's branch merges into; `worker` and `name` are the subagent's id and short name (the name its task gave it, else its task cut at a word), with `about` holding the whole text only when `name` is a cut of it; `state` is `working`, or `review` / `kept` once it reported and its changes wait. `countFrom`, once Kothar has counted the subagent's work, is the commit its own work starts after: count from it rather than `from`, since a subagent may have moved its copy onto a branch above others still waiting for review. Where its branch lands in the stack, from the same count: `head` is the branch it moved its copy onto to send for review (a pull request, numbered `pr`), only when that isn't its own branch, so `done` applies rather than `merge`; `under` is how many other branches, not yet in `from`, its work sits on, so a merge would bring those in and is refused. Decide on them with [`host.reviewSubagent`](host.md#decide-on-a-subagents-changes). Kothar makes and removes them; leave them out of any cleanup. |

## Log entries

`host.read(chatId)` returns `ChatEntry`s. Each has `at` (ISO time) and a `type`:

| `type` | Fields | What it is |
|---|---|---|
| `user.message` | `text`, `attachments?`, `midTurn?`, `from?`, `modes?`, `sent?`, `again?` | A message you sent. `midTurn` is set when it was sent while a turn ran and taken in by that turn. `from` is set, to the extension's id, when an extension sent it with `host.send` instead. `modes` lists the [composer modes](panels.md#composer-modes) it was sent with, each as the extension's id, a newline and the mode's id; for a `midTurn` one, those on for the turn it joined. `sent` is the id the window gave it, so the same message sent again after a dropped connection runs once. `again` marks a copy: the turn ran again with this message ([`host.retry`](host.md#sending-messages), or your **Try again**), and the chat shows only the first. Skip copies when you list or count messages. |
| `worker.report` | `text`, `chatId`, `name`, `error?`, `changes?`, `summary?`, `space?`, `upTo?`, `again?` | A subagent's final reply, delivered to its lead. `upTo` is how many entries the subagent's log held when it reported. `changes` says what it changed in its own worktree, for the lead; `summary` says the same in plain words. With `space` (`{ hops, reply?, allowed? }`) it's a message from another space instead (`chatId` and `name` are the sender's): its agent sent it, or, with `reply`, it's that space's answer to a message this chat sent. `hops` counts the space-to-space messages that led to it. `allowed` says the user agreed to it on a card, as this space was on Allow all. |
| `permission.resolved` | `requestId`, `allow`, `auto?`, `outside?` | A permission request was answered. `auto` is set when Kothar or an extension answered it, and `outside` too when Kothar refused an edit of a file in none of the chat's folders. |
| `permission.requested` | the engine event's fields, plus `sshHost?`, `alwaysMessage?` and `buttons?` | As the engine sent it. `sshHost` (`{ host, key? }`) is set by Kothar when the command reaches one SSH server that its card can offer to always allow. `alwaysMessage` (`{ chatId, name }`) is set on the card before a chat messages a space on Allow all: the space its Always allow covers. `buttons` (`{ allow, deny, danger? }`) is set on Kothar's own cards that ask in their own words: `forget`'s Forget and Cancel, and a subagent review's Merge, Squash or Discard and Cancel. `danger` marks a yes that can't be undone (Forget, Discard), drawn red; without it the yes is the card's primary button. |
| `question.resolved` | `requestId`, `answers?` | An agent's question was answered, or declined if there are no answers. |
| `extension.note` | `text`, `extension?`, `panel?`, `replacesError?`, `reviewed?` | A note from [`host.note`](host.md#notes). `replacesError` is `true` when it shows in place of its turn's error. `reviewed` is only on Kothar's own note that the user merged, squashed or discarded a subagent's changes: `{ worker, action, into? }`. |
| `turn.changes` | `key`, `items` | What a turn changed, logged once as it ends: the changes line under its reply. Each item has `kind`, `label` and maybe `plural`, `detail`, `count`, `added`, `removed`. An extension's ([`host.changed`](host.md#changes)) also has `extension` and maybe `panel`, `action`, `view`; a file (`kind: 'file'`) has `path`, `folder`, and maybe `state` (`'new'` or `'deleted'`), `binary`, `big` and `by: 'command'` (a shell command changed it). Memory and agents never see it. |
| Any engine event | | Every [engine event](#engine-events) except streamed deltas and steering. Completed text is logged as `text.completed`. |

## Memory messages

`host.messages(chatId)` and a memory's `view` get a chat's log as `MemoryMessage`s: `{ id, kind, at, text }`. They're
the entries a conversation is made of, numbered from 0 in log order. Every memory numbers them the same way.

| `kind` | What it is |
|---|---|
| `user` | Your words. |
| `work` | A report from a subagent, or a message from another chat. |
| `talk` | The agent's reply. |
| `tool` | A tool call. |
| `echo` | A tool call's output. |
| `note` | A turn that ended early. |

## Engine events

Every engine's events are translated into these, so an extension reads the same stream from every engine. `onEvent` gets
all of them.

| `type` | Fields | What it is |
|---|---|---|
| `turn.started` | | A turn began. |
| `text.delta` | `text` | A piece of the reply, as it streams. |
| `text.completed` | `text` | A finished block of reply text. |
| `thinking.delta` | `text` | A piece of the agent's thinking. |
| `tool.started` | `toolId`, `name`, `kind`, `summary`, `input`, `path?`, `diffs?` | The agent called a tool. `diffs` (`EditDiff[]`: `path`, `change?`, `hunks`, `added`, `removed`, `omitted?`): what an edit call changes, when its input says. |
| `tool.completed` | `toolId`, `output`, `isError`, `stopped?`, `diffs?` | A tool call finished. `stopped`: it was cut short and the engine never reported its result. `diffs`: what an edit call changed, when the result says more than its start (line numbers); they replace the start's. |
| `permission.requested` | `requestId`, `toolId?`, `name`, `kind`, `summary`, `path?`, `command?`, `input` | The agent asks to do something. |
| `question.asked` | `requestId`, `toolId?`, `questions` | The agent asks you questions with options to pick. |
| `limit.reached` | `message`, `resetsAt?` | The account ran into a usage or rate limit. |
| `usage.updated` | `windows` (`UsageWindow[]`: `kind`, `usedFraction?`, `status?`, `resetsAt?`, `label?`) | Where the account's usage limits stand, as the engine reported them (Claude Code and Codex). |
| `steer.landed` | `id` | A message you sent mid-turn entered the running turn. |
| `steer.returned` | `id` | A message you sent mid-turn was handed back unsent. |
| `tools.listed` | `names` | The engine's own tools for this session, by its own names, as it starts (Claude Code only). |
| `turn.usage` | `usage` | What the turn's model calls used, as a [`Usage`](#usage), just before `turn.completed`; once per model. Engines that report nothing never send it. Not in the log. |
| `turn.completed` | `error?`, `errorKind?` | A turn ended. `errorKind` says why it failed (see [`onTurnCompleted`](events.md)). |
| `session.ended` | `error?`, `errorKind?` | The engine session ended. |

A tool's `kind` is one of `shell`, `edit`, `read`, `search`, `fetch`, `mcp` or `other`, the same across engines. So one
permission policy works for every engine.

## Usage

What engines report their model calls used, in words every engine shares. A field the engine doesn't report is absent.

| Type | Fields |
|---|---|
| `Usage` | `inputTokens?` (input read fresh, without the cache), `outputTokens?` (thinking included), `cacheReadTokens?`, `cacheWriteTokens?`, `costUsd?`, `model?` |
| `UsageRecord` | A `Usage` as Kothar saves it in the chat's `usage.jsonl`: plus `at`, `engine`, `source` (`'turn'` or `'complete'`), `chatId?`, `turn?` (the turn's id, as in `SentTurn`) and `extension?` (whose `host.complete` call it was) |
| `UsageTotals` | `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `costUsd`, `turns`, `calls` (one-shot calls) and `unpriced` (reports with tokens but no cost) |
| `ChatUsage` | `chat` (its own), `workers` (its subagents', running and removed) and `space` (the whole space) |

Which engines report what:

| Engine | Tokens | Cost |
|---|---|---|
| Claude Code | Each result's usage per model (`model_usage_since_last_result`, or the change in `modelUsage` on older versions), one-shot calls too | Yes, at API prices, even on a subscription |
| Codex | The thread's token totals (`thread/tokenUsage/updated`), and `exec`'s for one-shot calls; cached input counted apart | No |
| pi | Each assistant message's `usage` | Yes (`cost.total`); its one-shot calls report nothing |
| OpenCode (ACP) | `session/prompt`'s `usage` | The change in `usage_update`'s running cost, in dollars |

## Tool capabilities

`ToolCapability` names what an engine's own tool is for, the same across engines: `shell`, `edit`, `read`,
`search`, `web`, `questions`, `tool-search`, `subagents`, `background-shell`, `skills`, `todos`, `plan-mode`,
`scheduling`, `worktrees`, `messaging`, `notifications` and `publishing`. An extension lists the ones it stands in for
in [`replaces`](../working-together.md#replacing-engines-own-tools).
