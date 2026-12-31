# Events and hooks

Hooks let an extension react as chats run. They all run in Kothar's core. Each gets the extension's
[context](../anatomy.md#the-context), `{ values, host }`, as its last argument.

Every hook on this page except `onPermissionRequested`, `turnOptions` and the transforms needs `events` in the manifest's `uses`.

## Background work

| Hook | Called when |
|---|---|
| `onStart(context)` | Kothar is ready for model calls (engines found, a work folder chosen), or the extension was turned on after that. Start background work here, such as summarizing chats. |
| `onStop(context)` | The extension was turned off or updated, or Kothar is quitting. Stop everything it has going: timers, servers, watchers, programs. Kothar waits for the promise it returns, for up to 5 seconds. It's called with or without an `onStart`, but not for an extension whose `onStart` hasn't run yet. |

```ts
import type { Extension } from '@kothar/extension-api'

let timer: ReturnType<typeof setInterval> | undefined

const heartbeat: Extension = {
  id: 'heartbeat',
  name: 'Heartbeat',
  description: 'Writes a line to its log every minute while it runs.',
  enabledByDefault: false,
  onStart({ host }) {
    timer = setInterval(() => host.storage.append('heartbeat.log', `${new Date().toISOString()}\n`), 60_000)
  },
  onStop() {
    clearInterval(timer)
    timer = undefined
  },
}

export default heartbeat
```

### Updating without a restart: `busy`

An update can take your extension's place while Kothar runs, so nobody has to stop their agents for it. Kothar loads the
new version, waits until the old one isn't in the middle of anything, calls the old one's `onStop`, moves its settings
over (`migrateSettings`) and calls the new one's `onStart`. If the new version doesn't load or start, the old one comes
back, with its files, settings and approval as they were.

| Your extension | Updates while Kothar runs |
|---|---|
| Lists none of `network`, `files` and `run` | Yes, as it is: everything it has goes through Kothar, which can end it. |
| Lists any of those | Only if the version that's running has `busy`. |
| Lists `chats` | No: an extension's own chats load as Kothar starts. |

`busy(context)` is a promise and a question. Having it promises that once `onStop` has ended, **nothing of yours goes
on**: no timer, watcher, server, program, request or open file. Kothar can't see those itself, and two versions at work
on the same files would lose the user's data. What it returns is why the update should wait, in words that finish
"Updates when …", or `undefined` when it's fine to stop now:

```ts
import type { Extension } from '@kothar/extension-api'

const jobs = new Set<{ stop(): Promise<void> }>()

const recorder: Extension = {
  id: 'recorder',
  name: 'Recorder',
  description: 'Records an episode in the background.',
  enabledByDefault: false,
  // Settings then says "Running 1.0.0. Updates to 1.1.0 when the episode is ready."
  busy: () => (jobs.size ? 'the episode is ready' : undefined),
  async onStop() {
    await Promise.all([...jobs].map((job) => job.stop()))
  },
}

export default recorder
```

- It's called about once a second while an update waits. Keep it quick and synchronous: a promise, or a throw, counts as
  busy.
- Kothar already waits for what it sees: a tool, hook or host call of yours that's still running, a question to the
  user, a chat you hold with `host.wait`, your `setup`'s download, an upgrade, text typed into your forms and editors and
  not sent, and an open popup. It doesn't wait for a whole turn. Calls that come while the update waits still go to the
  old version.
- `onStop` has 5 seconds. If it takes longer or throws, Kothar leaves the extension off until it restarts, and tells the
  user, since something of the old version may still run.
- What you only kept in memory is gone in the new version, as after a restart. Save it with `host.storage`.
- A `host` the old version kept refuses every call once it's replaced ("This copy of … was replaced").
- If the new version changed files in `host.storage` before it failed to start, Kothar doesn't change those back. Do
  risky moves in [`upgrades`](extension.md), which the user starts.
- `busy` needs nothing in `uses`, and Kothar versions without it ignore it. `onStop` needs `events`.
- Node never unloads code, so each update keeps some memory until Kothar restarts: 0.1 to 1 MB for most of the
  official extensions, about 4 MB for the largest. A new version whose code never gives the turn back (an endless loop)
  freezes Kothar, which leaves that extension off at the next start.

Background work has no hook to throw from, so report failures with [`host.error`](host.md#errors).

`onDependencyChanged({ id, enabled }, context)` is called when an extension this one depends on is turned on or off.
See [Depending on other extensions](dependencies.md#ondependencychanged).

## Chats

| Hook | Called when |
|---|---|
| `onChatCreated(chat, context)` | A chat is made: a space, a subagent or an extension's chat. |
| `onChatArchived(chat, archived, context)` | Not called after Kothar 0.6.3, which was the last to archive spaces. Kept so extensions that have it still load. |
| `onMessagesRemoved(removed, context)` | The user deleted messages from a chat, or cut it back to edit or undo a message. `removed` is `{ chat, entries, firstMessage, since }`: the log entries that are now `entry.removed`, the first memory message id that's gone or renumbered (memory numbers only what's left), and when the oldest was logged. Drop whatever you kept that quotes them, such as summaries from `firstMessage` on or prompts sent from `since` on: users delete secrets they pasted by mistake. |
| `onChatRemoved(chat, context)` | A chat is deleted. By now it's gone from Kothar, with its log and folder. |
| `onSpaceRemoved(space, context)` | A space is deleted, after `onChatRemoved` for it and each of its subagents. `space` is its `SpaceDetail` as it was, with its work folder and checkouts. Kothar removes the work folder and the checkouts itself, since it made them; use this to forget what your extension kept about them. |
| `onStatusChanged(chat, status, context)` | A chat's status changes: `idle`, `running`, `waiting` (on the user, such as a permission request) or `stopping`. |

```ts
import type { Extension } from '@kothar/extension-api'

const waitingNote: Extension = {
  id: 'waiting-log',
  name: 'Waiting log',
  description: 'Keeps a log of when chats waited for you.',
  enabledByDefault: false,
  onStatusChanged(chat, status, { host }) {
    if (status !== 'waiting') return
    const log = host.storage.read('waiting.log') ?? ''
    host.storage.write('waiting.log', `${log}${new Date().toISOString()} ${chat.name}\n`)
  },
}

export default waitingNote
```

## Turns

A turn is one message and the agent's work on it. Each message runs its own engine session.

| Hook | Called when |
|---|---|
| `onTurnStarted(turn, context)` | A turn starts. `turn` is `{ chat, text, continued }`: the message as sent, before any transform, and whether it's a [continuation](host.md#sending-messages). Return a promise to look at the files before the agent changes any: see below. |
| `onTurnCompleted(turn, context)` | A turn ends. See below. |
| `onSessionEnded({ chat, error? }, context)` | The engine session ends, after every turn. `error` is set if the engine quit early. |
| `onLimitReached(limit, context)` | A turn ran into its account's usage limit. See below. |

### Looking before the agent starts

By the time `onTurnStarted` is called, the message shows in the chat and the chat reads as running. If it returns a
promise, the agent's session starts once every extension's promise has settled, or after half a second, whichever is
first. That's time to note how the files are, such as with `git status`, to compare in `onTurnCompleted`.

- Do that first and await only that. Start anything slower without awaiting it, so the user's message isn't held up.
- Don't count on the time: past half a second the agent works while you still look. A promise that rejects shows as an
  error and holds nothing up.
- If the user stops the turn meanwhile, the agent never starts, and `onTurnCompleted` still runs, with `errorKind`
  `interrupted`.
- In a space whose agents work in worktrees, the first turn's worktree may still be on its way.

A hook that returns nothing costs the turn no time.

`onTurnCompleted` gets a `TurnSummary`:

| Field | What it is |
|---|---|
| `chat` | The chat, as a [`ChatDetail`](types.md#chats). |
| `text` | The turn's last reply. |
| `error` | Set if the turn failed. |
| `errorKind` | Why it failed, read by the engine's adapter: `interrupted` (Stop), `rate_limit`, `network`, `overloaded` (the engine's service is busy or down), `auth` (the account's sign-in expired or was refused) or `other`. Absent if nothing labelled the error. |
| `tools` | Each tool call: `{ name, kind, summary, path?, isError? }`. |
| `files` | The paths the turn's edit tools named, in order, without repeats. |
| `resetsAt` | ISO. The turn ran into its account's usage limit and the engine said when it lifts. |

```ts
import type { Extension } from '@kothar/extension-api'

const touched: Extension = {
  id: 'touched-files',
  name: 'Touched files',
  description: 'Lists the files each turn edited.',
  enabledByDefault: false,
  onTurnCompleted({ chat, files, error }, { host }) {
    if (error || !files.length) return
    host.note(chat.id, `Edited: ${files.join(', ')}`)
  },
}

export default touched
```

### onLimitReached

Kothar stops the turn before calling it, so the chat is idle. An extension that only sometimes reacts adds
`watchesLimits(context)`: asked at each limit, `false` leaves the limit to the engine (which may wait it out), as if
the extension had no `onLimitReached`, and Kothar doesn't stop the turn for it. `limit` has:

| Field | What it is |
|---|---|
| `chat` | The chat, as a [`ChatSummary`](types.md#chats). |
| `engine` | The engine's id. |
| `account` | The account the turn ran on, if the engine keeps accounts. The active account may have changed since. |
| `model` | The model the turn ran on, in the engine's own id, if Kothar picked one. It can differ from the chat's `model` now, if Settings changed since. |
| `message` | The engine's message. |
| `resetsAt` | When the limit lifts (ISO time), if the engine said. |
| `output` | `true` if the agent had already written, thought or called a tool since the chat's last message. Sending that message again would redo work, so [`host.continue`](host.md#sending-messages) fits better than `host.retry`. |

The Account switching extension uses it: once it's on, it reacts to every limit (it has no `watchesLimits`). It
switches accounts with `host.useAccount`, and once every account is
used up, passes over the engine with [`host.skipEngine`](host.md#accounts) so the chat carries on on the next model in
its list. See [Examples](../examples.md).

## Every event

`onEvent(chat, event, context)` gets every event from the engine as it arrives, including each piece of streamed text.
It's read-only, and it runs often, so keep it quick. It doesn't return anything.

```ts
import type { Extension } from '@kothar/extension-api'

const shellCount = new Map<string, number>()

const shellCounter: Extension = {
  id: 'shell-counter',
  name: 'Shell counter',
  description: 'Counts the commands each chat runs.',
  enabledByDefault: false,
  onEvent(chat, event) {
    if (event.type === 'tool.started' && event.kind === 'shell') {
      shellCount.set(chat.id, (shellCount.get(chat.id) ?? 0) + 1)
    }
  },
}

export default shellCounter
```

Events are the same for every engine. See [Engine events](types.md#engine-events) for the full list.

## onPermissionRequested

A policy for permission requests. Kothar asks the extension about each request it would otherwise ask you about, or
would allow on its own. Return a verdict to answer it, or nothing to leave it.

```ts
import type { Extension } from '@kothar/extension-api'

const noForcePush: Extension = {
  id: 'no-force-push',
  name: 'No force push',
  description: 'Denies git push --force.',
  enabledByDefault: false,
  onPermissionRequested(request) {
    if (request.kind !== 'shell' || !request.command) return undefined
    if (/\bgit\s+push\b.*(--force\b|-f\b)/.test(request.command)) {
      return { allow: false, message: 'Force pushing is turned off. Push without --force.' }
    }
    return undefined
  },
}

export default noForcePush
```

- The `request` has the tool's `name`, its `kind` (`shell`, `edit`, `read`, `search`, `fetch`, `mcp` or `other`), a
  `summary`, its raw `input`, and `path` (edits) or `command` (shell) when there is one.
- A verdict is `{ allow: boolean, message? }`. `message` is shown to the agent when the request is denied.
- Extensions are asked in load order. The first verdict wins.
- Kothar waits for a promise before asking the next extension. Don't keep it waiting long: the agent is stopped until
  then.
- Kothar's own denials, such as edits outside the work folder in a sandbox, always stand.
- pi never asks before running a tool, so pi sessions have no permission requests.

List `permissions` in the manifest's `uses`.

## turnOptions

`turnOptions(chat, context)` says how the chat's next turn runs. Kothar asks it as each turn starts (continuations
too), before the turn's session opens. It can only make a turn stricter, or pick which model list it runs on: nothing
it returns gives a turn more than the chat's own settings.

```ts
import type { Extension } from '@kothar/extension-api'

const lookOnly: Extension = {
  id: 'look-only',
  name: 'Look only',
  description: 'A switch in the composer that makes the chat read only.',
  enabledByDefault: false,
  composerToggles: [{ id: 'look', label: 'Look only' }],
  // Its own model list in Settings → Engines → More (see Model roles in extension.md).
  modelRoles: [{ id: 'look-only', label: 'Look only', description: 'Turns while Look only is on.' }],
  turnOptions(chat, { host }) {
    if (!host.toggled(chat.id, 'look')) return undefined
    return { readOnly: true, reason: 'Look only is on: read and explain, change nothing.', role: 'look-only' }
  },
}

export default lookOnly
```

- `readOnly: true` makes the turn read only, and Kothar enforces it rather than asking the agent:
  - **Sandboxed chats** (the usual case on macOS, and on Linux with bubblewrap): the sandbox has nothing writable but the session's scratch `.tmp`
    folder and the engine's own state, so nothing in the work folder, checkouts or folders can change, whatever runs.
  - **Every chat:** edit requests are refused, and so is any command Kothar can't tell only reads (`git log`, `git
    diff`, `ls`, `grep`, `cat` and the like pass). Reads, searches and fetches are answered as the chat's switches say.
    These refusals are Kothar's own, so no extension's `onPermissionRequested` can allow them.
  - **Engines** start in their own read-only mode where they have one: Codex in its `read-only` sandbox (when Kothar
    isn't sandboxing it), OpenCode with edits denied, Claude Code without its Edit, Write, MultiEdit and NotebookEdit
    tools. pi never asks before using a tool, so outside the sandbox (Allow edits outside the work folder, asking first, on) nothing stops it writing.
- `reason` is what the agent is told when a request is refused for being read only.
- `role` runs the turn on that model list (Settings → Engines → More) when the user has put models in it, and on the chat's own
  model otherwise. The chat's saved engine and model don't change. It's `chat`, `workers`, or a role an extension
  that's on declares ([`modelRoles`](extension.md#model-roles)); any other shows as the extension's error.
- Every extension that's on for the chat is asked. The turn is read only if any of them says so, with the first one's
  `reason`, and runs on the first `role` given.
- Keep it quick and synchronous. If it throws, its error shows and the turn runs as if it had returned nothing.

List `permissions` in the manifest's `uses`.

## onTurnSent

`onTurnSent(sent, context)` gets everything a turn's session was sent, as the session opens, in labelled sections in
the order they were sent (`SentTurn`). It's what the Inspector shows. Kothar only builds it when an extension that's on
has this hook.

- `sent.kind` is `turn` when a session opens, and `steer` when the user's message enters the running turn (its `turn`
  is the id of the turn it entered).
- Each section has a `source`: `you`, `core` (Kothar's own rules), `context` (context items), `extension`
  (with `extension`, its id, and the `prompts` it carries with whether the user `edited` each), `tools`, `turn` (engine,
  model, account, sandbox, read only and who set it) or `engine`.
- `part` says where it went. Joined with a blank line, the `instructions` sections are exactly the session's
  instructions and the `prompt` sections exactly the prompt.
- The engine adds its own system prompt and tools, which Kothar can't see; the last section says so. So does a section
  for each MCP server an extension starts, whose tools the engine asks for itself.

List `readChats` in the manifest's `uses`: the sections hold the chat's messages and context files.

## onActivity

`onActivity(event, context)` gets each thing Kothar or an extension does on its own, outside the agent's own tool calls
(`ActivityEvent`), as it happens. It's what the Inspector's **Activity** tab lists. Like `onTurnSent`, Kothar builds
nothing unless an extension that's on has this hook. An event for a chat that has been removed since (such as a model
call that ends after its subagent was discarded) is dropped, never delivered, as are its usage reports to `onUsage`.

| `kind` | What it is | Emitted by |
|---|---|---|
| `model` | A model call outside the chat's turn: `model`, the `sections` sent (instructions and prompt), the `result` or `error` | `host.complete` (under `chatId` if the call gave one) |
| `permission` | A permission request answered: `decision` (`allowed` or `denied`) and the `rule` that answered it: a switch, a folder mode, the sandbox, a read-only turn, an extension (`Extension: <name>`) or `You` | Kothar |
| `turn` | How an extension changed a turn: read only (with the reason), another model list, a composer mode that was on, a message rewritten by `transformMessage` (before and after) | Kothar |
| `worker` | A child chat an extension started (quiet or not), a message it sent a chat (`host.send`; a subagent's is listed under its parent too), or a report it handed a chat (`host.report`) | `host.createChat`, `host.send`, `host.report` |
| `tool` | Tools an extension called (`host.callTool`). Those it calls while the agent's call to one of its own tools runs come as **one** event when that call ends: the title says what was asked and how many steps it took (and how many failed), each step is a section (its input, then its result or error), `result` and `error` are the agent call's own, and `detail` lists failed steps. A call made outside any agent call (a hook, a timer) is an event of its own. Inputs read as text: short fields one to a line, a long one (a page script) after them with its size | `host.callTool` |
| `retry` | A turn carried on (`host.continue`, with what was sent) or run again (`host.retry`) | `host.continue`, `host.retry` |
| `account` | An account switch, not tied to a chat | `host.useAccount` |
| `other` | What an extension reports itself, with its own `label` if it gave one (such as `Browser`) | `host.activity` |

`by` is who did it: `{ name: 'Kothar' }`, or the extension's `id` and `name`. `turn` is the id of the chat's turn
running then, if any (as in `SentTurn`). Long texts are cut at 100,000 characters (a section) or 20,000 (a result).

List `readChats` in the manifest's `uses`.

## onUsage

`onUsage({ usage, chat? }, context)` gets each report of what an engine's model calls used, as Kothar saves it in the
chat's `usage.jsonl` (a [`UsageRecord`](types.md#usage)): a turn's (`source: 'turn'`, once per model, with the turn's id
as in `SentTurn`) and each `host.complete` call's, whichever extension made it (`source: 'complete'`). `chat` is absent
for a one-shot call no chat asked for. Read totals with [`host.usage`](host.md#reading-chats). Together they're enough
for a budget:

```ts
import type { Extension } from '@kothar/extension-api'

const LIMIT_USD = 5

const budget: Extension = {
  id: 'budget',
  name: 'Budget',
  description: 'Stops a space’s turns once it has cost $5.',
  enabledByDefault: false,
  onUsage({ chat }, { host }) {
    if (!chat || host.usage(chat.id).space.costUsd < LIMIT_USD) return
    if (host.chat(chat.id)?.status === 'running') host.interrupt(chat.id)
    host.note(chat.id, `This space has cost over $${LIMIT_USD}.`)
  },
}

export default budget
```

Costs are what engines report at API prices, so read them as a guide: a subscription is billed its own way, and Codex
reports no cost (`unpriced` counts those reports). List `readChats` in the manifest's `uses`.

## Transforms

`transformMessage(text, chat, context)` rewrites each message on its way to the engine. The chat's log, and you, keep
the original.

`transformOutput(text, chat, context)` rewrites each finished reply before it's logged, shown and remembered. While it
streams, the chat shows the engine's own text; your version replaces it when the reply finishes.

```ts
import type { Extension } from '@kothar/extension-api'

const britishSpelling: Extension = {
  id: 'british-spelling',
  name: 'British spelling',
  description: 'Asks for British spelling, and fixes a few words in replies.',
  enabledByDefault: false,
  transformMessage(text) {
    return `${text}\n\n(Use British spelling.)`
  },
  transformOutput(text) {
    return text.replace(/\bcolor\b/g, 'colour').replace(/\bfavorite\b/g, 'favourite')
  },
}

export default britishSpelling
```

- Both must return text, synchronously.
- Extensions chain in load order: each gets the text the last one returned.
- If a transform throws, or returns something that isn't text, Kothar shows the error and keeps the text as it was.

List `transforms` in the manifest's `uses`.
