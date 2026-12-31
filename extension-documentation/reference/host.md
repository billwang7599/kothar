# The host

`host` is how an extension acts on Kothar. Every hook gets it in its context, `{ values, host }`, and a tool gets it in
its `call`. Each extension has a host of its own.

A community extension must list the calls it makes in its manifest's `uses`. A call it didn't list throws an error that
names the missing entry.

| Calls | List in `uses` |
|---|---|
| `chats`, `chat`, `read`, `space`, `messages`, `reaches`, `reachable` | `readChats` |
| `send`, `report`, `createChat`, `retry`, `continue`, `interrupt` | `sendMessages` |
| `reviewSubagent` | `reviewSubagents` |
| `accounts`, `useAccount`, `skipEngine` | `accounts` |
| `run`, `spawn`, `openTerminal`, `reveal`, `openInEditor` | `run` |
| `complete` | `models` |
| `chatStorage`, `everyChatStorage` | `chatFiles` (or `memory`, as before) |
| `globalInstructions` | `memory` |
| `home` | `files` |
| `spaceValues`, `setSpaceValue` | `settings` |
| `setupNeeded` | `setup` |
| `wait`, `endWait`, `askUser`, `processes`, `processAction`, `processesChanged` | `panels` |
| `note`, `changed`, `error`, `notify`, `storage`, `refresh`, `now`, `prompt`, `activity`, `extensionEnabled`, `provide`, `use`, `estimateTokens`, `time` | nothing |

A community extension can't make any other host call, including one added in a later Kothar, until Kothar lists it here.
Core extensions aren't held to `uses`.

## Reading chats

| Call | Returns |
|---|---|
| `chats()` | Every chat you can see: spaces, subagents and extension chats, as [`ChatDetail`](types.md#chats)s. |
| `chat(chatId)` | One chat, or `undefined`. |
| `read(chatId, { last? })` | The chat's log, oldest first, as [`ChatEntry`](types.md#log-entries)s. `last` keeps only the newest entries. |
| `messages(chatId)` | The chat's log as numbered [memory messages](types.md#memory-messages), oldest first. |
| `message(chatId, entry)` | The message at `entry` in the chat's log (the index in `read`), as an [`ExtensionMessage`](panels.md#message-actions), or `undefined` when that entry isn't the user's message, a subagent's report or a reply. |
| `space(chatId)` | The space the chat is in (the chat itself for a space), as a [`SpaceDetail`](types.md#spaces), or `undefined`. |
| `reaches(callerId, chatId)` | Whether chat `callerId` may reach chat `chatId`. See below. |
| `reachable(callerId)` | Every chat `callerId` may reach, by the same rule. |
| `usage(chatId)` | What engines reported the chat used, its subagents (running and removed) and its whole space, as a [`ChatUsage`](types.md#usage). See [`onUsage`](events.md#onusage). |

### Who may reach whom

When an agent calls your tool and names another chat, check that it may act on that chat before you read or message
it. `reaches` uses the same rule as Kothar's own `list_chats`, `read_chat`, `search_chats`, `send_message` and
`stop_chat` tools:

- A chat reaches its own subagents.
- A chat that sees every chat (`seesAll`) also reaches every other chat, except other chats' subagents.
- While **Settings → Permissions → Spaces can see each other** is on (the default), a space also reaches every other
  space, but not their subagents, and not a chat an extension owns. Kothar's own `stop_chat` never
  stops one space from another; if your tool stops or changes a chat, refuse the same.
- No chat reaches itself.

```ts
import type { ExtensionTool } from '@kothar/extension-api'

const lastReply: ExtensionTool = {
  name: 'last_reply',
  description: "Returns another chat's last reply.",
  inputSchema: { type: 'object', properties: { chatId: { type: 'string' } }, required: ['chatId'] },
  offered: () => true,
  run(input, { caller, host }) {
    const chatId = String(input.chatId)
    if (!host.reaches(caller.id, chatId)) throw new Error(`No chat "${chatId}" this chat can reach`)
    const reply = host.read(chatId).findLast((entry) => entry.type === 'text.completed')
    return reply?.type === 'text.completed' ? reply.text : 'No reply yet.'
  },
}

export { lastReply }
```

```ts
import type { ExtensionHost } from '@kothar/extension-api'

// The last thing the user asked in a chat.
function lastQuestion(host: ExtensionHost, chatId: string) {
  const entries = host.read(chatId, { last: 50 })
  return entries.findLast((entry) => entry.type === 'user.message')
}

// The folder a chat's agent works in.
function workFolder(host: ExtensionHost, chatId: string) {
  return host.space(chatId)?.workDir
}

export { lastQuestion, workFolder }
```

## Sending messages

| Call | What it does |
|---|---|
| `send(chatId, text)` | Sends a message as if you typed it. If a turn is running, it waits in the queue behind it. It's logged with `from` set to your extension's id. |
| `report(chatId, { name, text, error? })` | Hands the chat's agent the result of background work it started, as a subagent's final reply reaches its lead: shown in the transcript as a folded report under `name`, queued behind a running turn (or sent at once when the chat is idle), and waking the agent to tell the user. `text` is what the agent reads; `error` says why the work failed or ended early. Research uses it for runs the agent didn't wait for. Throws when the chat is gone or archived. |
| `newSpacePermissions()` | What a space made now with `createChat` (no `parentId`) may do without asking: `{ name, about }`, the permission profile's name and a line on what it lets run. For telling the user before making one. Optional: older Kothar versions don't have it. |
| `createChat({ name?, folders?, files?, engine?, parentId?, role?, quiet?, task? })` | Makes a new chat and returns `{ id }`. Without `parentId` it's a space and needs a `name`; `folders` and `files` are absolute paths that go into its context. With `parentId` it's a subagent: see [Start a subagent](#start-a-subagent). |
| `retry(chatId)` | Sends the chat's last message again, ahead of anything queued. The chat still shows it once: its log gets a copy marked `again`. |
| `continue(chatId, text)` | Carries on the chat's last turn with a prompt from Kothar, as a turn of its own. The agent sees the turn so far in its memory. The prompt isn't shown or logged as a message, and queued messages run after it. The chat must be idle. |
| `interrupt(chatId)` | Asks a running turn to stop, as the Stop button does. For a subagent, that ends it, as `stop_chat` does: it reports what it has and is removed. One a restart cut off has reported already, so it's just removed. |
| `addInstruction(text, chatId?)` | Adds `- text` on a line of its own at the end of an `AGENTS.md` the user edits: the chat's own with `chatId` (a subagent's goes to its space's), else the global one. Those files are the user's, so call it only in answer to the user's own click in your panel, such as "Move to instructions". Throws a short message for the user when the chat keeps no `AGENTS.md` (an extension's own chat). |
| `addContextFile(chatId, path)` | Adds a file to the chat's context (**Context → Files**), as the user adding it there does. It's pasted into the instructions of the chat's next sessions and its subagents'. A subagent's goes to its space. Throws a short message for the user when there's no such file, it's already there, or the chat keeps no files (an extension's own chat). |

```ts
import type { Extension } from '@kothar/extension-api'

const reviewer: Extension = {
  id: 'auto-review',
  name: 'Auto review',
  description: 'After a turn edits files, asks the agent to review its own changes.',
  enabledByDefault: false,
  onTurnCompleted({ chat, files, error }, { host }) {
    if (error || chat.worker || !files.length) return
    host.send(chat.id, `Review your changes to ${files.join(', ')} for bugs. Fix any you find.`)
  },
}

export default reviewer
```

This extension lists `events` and `sendMessages`. Careful: an extension that sends a message after every turn can loop.
Here the review turn only sends again if it edited files.

### Start a subagent

`createChat` with `parentId` starts a subagent below that chat, exactly as `spawn_subagent` does. Subagents are part of
Kothar, so this needs no other extension:

- Give it a `task`: that's its first message, sent at once (or as soon as a slot frees, see below), and its name in the
  sidebar unless you give a `name`. Without a `task`, give a `name` and send its first message with `send`.

- It's listed under its parent, and it's view only: you can watch it and stop it, not write to it.
- It works in its space's work folder, so it takes no `folders` or `files` of its own. In a space with git folders,
  `checkout: 'own'` gives it a worktree of each on a branch of its own, made from the space's checkout (or the
  folder's last commit, for a folder edited in place), and its changes
  wait in its report for review (merge, squash, discard or keep); `checkout: 'shared'` has it work in the space's
  checkouts. Without `checkout`, a quiet child shares and any other follows **Settings → Agents → Subagents → Own worktree per
  subagent** (on by default).
- It sees its parent's memory as it was at launch.
- It runs on the model list named by `role`: `chat`, `workers` (the default), or a role an extension that's on declares
  ([`modelRoles`](extension.md#model-roles)), such as Research's `searching`. Any other role is refused. Use
  `role` only with `parentId`.
- `avoidEngine: '<engine id>'` (with `parentId`, without `engine`) starts it on the first model in its role's list
  that runs on another engine, such as a reviewer on a different provider from its parent's (`avoidEngine:
  caller.engine`). When no model there runs on another engine, it runs on its list as usual; `chat(id).engine` says
  which it got. Second opinion uses it.
- Its final reply joins the parent's queue as a report and wakes the parent. Then the child is removed.
- With `quiet: true`, its final reply goes to your extension instead: read it in
  [`onTurnCompleted`](events.md) (`turn.text`, with `turn.chat` the child). The parent gets no report and isn't woken.
  Use it for children whose work you gather yourself, such as research subagents. Use `quiet` only with `parentId`.
- With `quiet: true` and `showReport: true`, the reply still goes to your extension, and is also logged in the parent's
  transcript as a subagent's report, folded like any other, so the user can read it. It's marked `quiet` in the log
  (`worker.report` with `quiet: true`): it isn't queued for the parent's agent, doesn't wake it and starts no turn,
  though the parent's memory includes it. Research uses it for its "Show research subagents’ reports in the chat" setting.
- Stop it with `interrupt(id)`, as `stop_chat` does: it reports what it has and is removed.
- Its parent must not be archived. An extension may start a subagent below a subagent (one level, no deeper), so a subagent
  that runs your tool can hand parts of it out; the agent's own `spawn_subagent` is never offered to subagents.

Every running child counts toward **Settings → Agents → Subagents → Max running per chat**, the same limit `spawn_subagent` keeps,
whether it's quiet or not and whichever extension started it. A child started while its parent is at the limit isn't
refused: its task (or the message you `send` it) waits in its queue, and it starts as soon as one of the parent's subagents is done (the
parent's Activity says so). So start as many as your work needs; don't keep your own count. The user's **Let agents
start subagents** switch only concerns `spawn_subagent`; your extension can start subagents either way.

```ts
import type { ExtensionHost } from '@kothar/extension-api'

// With modelRoles: [{ id: 'my-research', label: 'My research' }] on the extension.
function research(host: ExtensionHost, parentId: string, question: string) {
  const task = `Find out: ${question}. Reply with a short answer and your sources.`
  return host.createChat({ name: 'Research', parentId, role: 'my-research', task }).id
}

export { research }
```

### Decide on a subagent's changes

A subagent with its own worktree leaves its changes on a branch of its own, waiting for review under its report.
`reviewSubagent(chatId, subagentId, action)` decides on them as the buttons under that report do, so a review view of
your own can offer the same choice. `subagentId` is a [`WorkerCheckoutDetail`](types.md#spaces)'s `worker`, from
`host.space(chatId).workerCheckouts`; `chatId` is the space or any chat in it.

| `action` | What it does |
|---|---|
| `merge`, `squash` | Merges or squashes the changes into the space's branch (`from`), then removes the worktree and branch. |
| `keep` | Keeps them for later (`state` becomes `kept`). |
| `discard` | Removes the worktree and branch, uncommitted changes too. |
| `done` | For work the subagent sent for review on a branch of its own (`head` is set): removes its worktree and keeps that branch. |

It resolves to `{ ok: true, text }`, with the note it left in the space's chat, or `{ ok: false, reason }` in plain
words, and never throws for a refusal. The guards are the buttons': a merge that would bring in other branches' work
(`under`), touch uncommitted changes in the space's checkout, or conflict does nothing, and `done` refuses while
anything would be lost. Call it only when the user clicks, never on your own: it changes their branches. Optional: older
hosts don't have it. List `reviewSubagents` in `uses`.

```ts
import type { ExtensionHost, WorkerCheckoutDetail } from '@kothar/extension-api'

// The Merge button of a review view: the error line under it on a refusal.
async function merge(host: ExtensionHost, spaceId: string, checkout: WorkerCheckoutDetail) {
  if (!host.reviewSubagent) return 'Update Kothar to merge from here'
  const result = await host.reviewSubagent(spaceId, checkout.worker, checkout.under ? 'keep' : 'merge')
  return result.ok ? undefined : result.reason
}

export { merge }
```

## Accounts

| Call | What it does |
|---|---|
| `accounts(engine)` | The engine's saved accounts, in the order Settings lists them: `{ engine, active, accounts: { id, name, signedIn?, provider? }[] }`. `name` is what Kothar calls the account: the email it's signed in as, or "API key ending 1234" (accounts have no names of their own). `provider` is set on engines whose accounts each sign in to one model provider (OpenCode): a model runs only on an account of its own provider. `undefined` if the engine keeps none. |
| `useAccount(engine, accountId)` | Makes that account the engine's active one, for every chat. Turns already running keep theirs. |
| `skipEngine(engine, until)` | Passes over the engine in model choice until `until` (ISO time), for every chat, such as one whose every account hit its usage limit. A chat runs on the first model in its list (Settings → Engines → Models) on another engine that can run, and its own pick on this engine waits. Idle chats move at once and come back when it's over; turns already running keep theirs. A chat with nothing else that can run stays on the engine. A time already past ends the skip. Optional: older hosts don't have it. |

## Running programs

### run

`run(command, args, options?)` runs a command and waits for it to end. It resolves with `{ code, stdout, stderr }`.
`options` are `{ cwd?, env?, timeoutMs?, onStdout? }`; `onStdout` gets output as it arrives. `cwd` defaults to `/`.

A command that prints more than 256 MB is stopped: it resolves with `code: null`, an empty `stdout` and the reason in
`stderr`, never with part of its output.

`run` isn't sandboxed: it's the extension's own command, not an agent's.

```ts
import type { ExtensionHost } from '@kothar/extension-api'

async function currentBranch(host: ExtensionHost, folder: string) {
  const { code, stdout } = await host.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: folder, timeoutMs: 5000 })
  return code === 0 ? stdout.trim() : undefined
}

export { currentBranch }
```

### spawn

`spawn(command, args, options?)` starts a long-running command and resolves once it has started, without waiting for it
to end. Nothing times it out. It resolves with a `ExtensionProcess`:

| Member | What it does |
|---|---|
| `onOutput(listener)` | Calls `listener` with stdout as it arrives. For stderr too, run it through a shell with `2>&1`. |
| `onExit(listener)` | Calls `listener(code, stderrTail)` when it ends. `stderrTail` is the end of what it wrote to stderr. |
| `stop()` | Stops it and everything it started: SIGTERM, then SIGKILL if it hasn't gone after a grace period. |

`options` are `{ cwd?, env?, chat? }`. With `chat`, the command runs as that chat's own commands do: sandboxed to its
space's work folder and checkouts, unless the chat may edit anywhere. `cwd` then defaults to the space's work folder; without `chat`, it defaults to `/`.

Everything an extension started stops when the extension is turned off or updated, or Kothar quits. `onStop` runs first, and its
promise is waited for (up to 5 seconds), before any of its processes is told to stop: an extension can set a flag
there and tell those exits from a process that died on its own. Processes does this to note a process killed outside
Kothar, without a false note at quit.

```ts
import type { ExtensionHost } from '@kothar/extension-api'

async function startWatcher(host: ExtensionHost, chatId: string) {
  const proc = await host.spawn('/bin/sh', ['-c', 'exec 2>&1\nnpm run watch'], { chat: chatId })
  proc.onOutput((chunk) => {
    if (chunk.includes('error')) host.note(chatId, 'The watcher printed an error')
  })
  proc.onExit((code) => host.note(chatId, `The watcher exited with code ${code}`))
  return proc
}

export { startWatcher }
```

### openTerminal

`openTerminal(path)` opens your terminal app at a folder, in a new window or tab. The folder must be in some space: one
of its folders, its work folder or a checkout, or inside one. It rejects with a short message for you when it can't,
such as when the folder doesn't exist.

### reveal

`reveal(path)` shows a file or folder in Finder, selected. It reaches only Kothar's own folders: the main folder (your
extension's `storage.dir` and the chats' folders are in it), the work folder, and each chat's folders, files, work folder
and checkouts, or anything inside them. It rejects with a short message for you otherwise, or when the path doesn't
exist. A symlink counts where it points.

For a path the user should be able to find, a `text` view with `reveal: true` draws the button for you (see
[Panels](panels.md)).

### openInEditor

`openInEditor(chatId, path, line?)` opens a file in the user's editor, the one they picked in Settings, at `line` where
the editor can. The file must be in that chat's folders, work folder or checkouts. It rejects with a short message for
the user otherwise, or when the file isn't there. A `diff` view's `open` sends the line to open (see
[Panels](panels.md#diffs)).

## Notes

`note(chatId, text, { panel?, action?, card? })` writes a short line into the chat's transcript, for you. Agents don't see it. With
`panel`, clicking the note opens that panel of your extension's; it must be one of your extension's panel ids. With
`view: { id, key }`, the note is a live card your extension draws (see
[Live cards](panels.md#live-cards)); `text` shows only while it can't be drawn.

With `replacesError: true`, the note says how the chat got past the error its last turn ended with, such as a usage
limit you switched around in [`onLimitReached`](events.md#onlimitreached). The transcript then drops that error's red line
and shows the note in its place, in view even when the turn's steps fold. Leave it off when nothing got past the error,
so the error still shows with its own words. A note with no error before it in its turn shows as any other.

```ts
import type { ExtensionHost } from '@kothar/extension-api'

function tellUser(host: ExtensionHost, chatId: string) {
  host.note(chatId, 'The dev server stopped', { panel: 'processes' })
}

export { tellUser }
```

With `card: { title, badge?, detail? }`, the note is a card with your extension's icon: `title` in bold, then `text`,
with `badge` (such as a kind) and a quieter `detail` (such as a version) beside the title. Clicking it opens `panel`,
sending `action` first. A card can also carry up to three icon `buttons` at its end, for the quick things it's opened
for, such as an artifact's **Expand** and **Open in browser**. Each has a `label` (its name for screen readers and on
hover, with `hint` after it), an `icon` (Kothar's or one of your own), and an `action` it sends to `panel` (the note's
when it names none), then opens that panel, as a click on the card does. `open: false` only sends the action. With
`keys`, such as `'Mod+Shift+F'`, pressing them while focus is on the card presses the button; they show after its name
on hover, and follow the rules of an Actions entry's `keys` ([Views](panels.md#views)), so taken ones do nothing.

```ts
import type { ExtensionHost } from '@kothar/extension-api'

function madeChart(host: ExtensionHost, chatId: string) {
  const chart = { slug: 'sales', version: 2 }
  host.note(chatId, 'Made a chart', {
    panel: 'library',
    action: { name: 'show', value: chart },
    card: {
      title: 'Sales chart',
      badge: 'Chart',
      detail: 'v2',
      buttons: [
        // Opens the full-window popup (size: 'full') on the chart.
        { label: 'Expand', icon: 'maximize', panel: 'page', action: { name: 'expand', value: chart }, keys: 'Mod+Shift+F' },
        // Sends only: the extension opens it in the browser itself.
        { label: 'Open in browser', icon: 'external', panel: 'page', open: false, action: { name: 'browser', value: chart } },
      ],
    },
  })
}

export { madeChart }
```

## Changes

`changed?(chatId, change)` says your extension changed something for the chat's running turn, such as a note an
agent's tool call wrote. Kothar lists it in the quiet changes line under the reply, beside the files the turn changed,
and keeps it there after a restart. Agents don't see it. It needs nothing listed. It's optional: check it's there
before calling it, since older hosts don't have it.

`change` is `{ kind, label, plural?, detail?, count?, added?, removed?, panel?, action?, view? }`:

- `kind` is one word for what changed, such as `'note'`, `'artifact'` or `'rule'`. The line counts and groups by it
  ("2 notes · 1 rule changed"). `plural` names more than one when adding an s is wrong. `'file'` is Kothar's own:
  Kothar finds the files a turn changed itself.
- `label` names the thing as the user knows it ("Trip ideas"), and `detail` adds a quiet word ("new", "v3").
  `added` and `removed` are line counts, when your change has them.
- `panel` and `action`: what clicking its row opens, as a note's do.
- `view: { id, key }`: one of your `noteViews`, drawn for `key` in the opened line, for live state and its button, such
  as a rule's **Undo**. `label` stands in for it while your extension is off or gone. `count` says how many things that
  row stands for, when the view lists several.

Kothar finds a turn's files itself: each file an edit tool call names (it keeps a copy of how the file was before the
call ran), and, in a git folder, files a command changed (it compares `git status` from before the turn with after,
leaving out lockfiles). Each file shows lines added and removed, and its diff shows it as it was when the reply ended.
Binary files and files over 1 MB show with no counts.

Called while the turn runs, or from [`onTurnCompleted`](events.md#turns), the change joins that turn's line.
Called while the chat is idle, it gets a line of its own under the last reply. Report what an agent changed, not what
the user did in one of your panels.

```ts
import type { ExtensionHost } from '@kothar/extension-api'

function wroteNote(host: ExtensionHost, chatId: string) {
  host.changed?.(chatId, { kind: 'note', label: 'Trip ideas', detail: 'new', panel: 'notes', action: { name: 'open', value: 'trip-ideas' } })
}

export { wroteNote }
```

## Errors

`error(text)` shows an error to you, the same way as one from a hook that throws: after the extension's name. Use it for
background work, where there's no hook to throw from. It needs nothing listed.

## Notifications

`notify({ chatId?, title, body? })` shows a system notification, for something you'd want to hear of while you're away
from Kothar: a wait gave up, a browser needs you to log in. It needs nothing listed. Title and body are plain text; a
title past 120 characters or a body past 400 is cut.

Kothar shows it as it shows its own (**Settings → General → Notifications**): not at all if you turned notifications
off, and not while you're looking at the chat it names (or that chat's space). Several arriving within a second show as
one. With `chatId`, clicking it brings Kothar to the front and opens that chat, or the space of a subagent. An unknown
`chatId` throws.

```ts
import type { ExtensionHost } from '@kothar/extension-api'

function gaveUp(host: ExtensionHost, chatId: string) {
  host.notify({ chatId, title: 'Reconnect gave up', body: 'Still offline after 2 hours' })
}

export { gaveUp }
```

Don't notify for every step: a note in the chat is for the record, a notification for when the user should come back.

## Model calls

`complete({ system, prompt, schema?, timeoutMs })` makes one call to the model picked for summaries in **Settings →
Engines → Models → Summaries** (the cheapest available unless the user picks one), on your own login, with no tools and no session. It resolves with the model's text. `schema` asks for JSON of
that shape where the engine supports it. It rejects when no engine that's on can make the call.

When Kothar can tell why a call failed, the error carries a `kind` (`CompletionErrorKind`):

- `'slept'`: the computer slept during the call and cut it short. Nothing is wrong with the engine or your request,
  so call again, without backing off or telling the user.
- `'timeout'`: the call ran its whole `timeoutMs` with the computer awake. Asking for less in one call usually helps.
- `'offline'`: Kothar is offline. Either the computer says so and the call wasn't made, or the call failed on the
  network. Nothing is wrong with your request: wait for `whenOnline()`, then call again, without telling the user.

Any other failure (a usage limit, a sign-in, an engine error) has no `kind`.

`whenOnline()` resolves once Kothar can reach the internet, and at once if it can now. Kothar sends nothing to find
out. It waits for the computer to say it's back online. If Kothar is offline only because calls failed on the network,
it also resolves after a wait (30 seconds, doubling up to 5 minutes), so your own call can find out. It needs nothing
in `uses`.

```ts
import type { ExtensionHost } from '@kothar/extension-api'

async function summaryOf(host: ExtensionHost, text: string): Promise<string> {
  try {
    return await host.complete({ system: 'Summarize in one line.', prompt: text, timeoutMs: 60_000 })
  } catch (error) {
    if ((error as { kind?: string }).kind !== 'offline') throw error
    await host.whenOnline()
    return summaryOf(host, text)
  }
}

export { summaryOf }
```

```ts
import type { ExtensionHost } from '@kothar/extension-api'

async function titleFor(host: ExtensionHost, text: string) {
  const title = await host.complete({
    system: 'You write short titles.',
    prompt: `A title of at most five words for:\n\n${text}`,
    timeoutMs: 30_000,
  })
  return title.trim()
}

export { titleFor }
```

List `models` in the manifest's `uses`: each call runs on your account.

Each call is listed in the Inspector's **Activity**, with your extension's name, the model, what was sent and the reply.
Pass `chatId` (the chat the call is for, such as the chat a summary is of) to list it under that chat; without it, it's
listed as not tied to a chat. What the call used, if the engine says, counts toward that chat's usage (or the main folder's
own `usage.jsonl` without one) and reaches [`onUsage`](events.md#onusage) under your extension's id.

## Activity

`activity({ kind, title, label?, chatId?, detail?, sections?, result?, error? })` lists something your extension did on its own
in the chat's **Activity** (the Inspector), labelled with your extension's name: it opened a tab, handed one to the
user, checked a source. `kind` is one of the [`ActivityKind`s](events.md#onactivity), usually `other`, with a short `label` (up to 40
characters, such as `Browser`) that the Activity shows in place of the kind and filters by.
Kothar already lists your model calls, the messages you send (`send`, `continue`, `retry`), the chats you start, account
switches and `callTool` calls, so don't repeat those. Any extension may call it.

```ts
import type { ExtensionHost } from '@kothar/extension-api'

function handedOver(host: ExtensionHost, chatId: string) {
  host.activity({ kind: 'other', label: 'Browser', chatId, title: 'Asked you to take over in Chrome', detail: 'Why: Sign in to GitHub' })
}

export { handedOver }
```

## Settings per space

| Call | What it does |
|---|---|
| `spaceValues(chatId)` | The extension's `spaceSettings` for the chat's space (a subagent's space), defaults filled in. |
| `setSpaceValue(chatId, key, value)` | Saves one for the chat's space, checked as Settings checks, and draws the extension's panels again. Throws for an unknown key or a bad value. |

See [Settings per space](settings.md#settings-per-space).

## Storage

`storage` keeps plain files of the extension's own, in `extensions/<id>/` in Kothar's main folder. Names are relative to
that folder and can't leave it; they may include subfolders.

**Where to keep what:** anything that belongs to one space goes in that space's own folder, with
`chatStorage(spaceId)` (the space's id is `host.space(chatId)?.id`), under a subfolder named for your extension, such
as `chatStorage(spaceId).write('my-extension/state.json', text)`. It then goes when the space is deleted, and renaming
the space changes nothing. Keep only what's shared across spaces in `storage`, such as the user's own library or a
sort choice. Don't name files or folders in `storage` after a space.

| Member | What it does |
|---|---|
| `dir` | The folder's absolute path. |
| `read(name)` | The file's text, or `undefined` if it doesn't exist. |
| `write(name, text, options?)` | Writes the file, making folders as needed. A crash leaves the old text or the new, never half. `{ later: true }` returns without waiting for the disk: `read`, `list` and `append` see the new text at once, but a crash within moments can bring the old text back. Use it for what you write often and can make again, such as a cache. |
| `append(name, text)` | Adds to the end of the file, making it if it's missing. |
| `remove(name)` | Deletes the file, if it's there. |
| `list(folder?)` | The plain files directly in that folder (the top without one) as `{ name, size }[]`, `size` in bytes, sorted by name. Folders and links aren't listed; a missing folder lists nothing. |

`chatStorage(chatId)` is the same, for files of the extension's own that belong to one chat. They live in the chat's
folder and go when the chat is deleted. Kothar's own files there are out of reach, and `list` leaves them out. Once the
chat is gone, such as a subagent that has reported, writes and appends are dropped and reads return `undefined`. It needs
`chatFiles` listed.

`globalInstructions()` returns the user's global instructions (the global `AGENTS.md`, **Settings → Agents → About
you**) as they are now, or `''` when there are none or the file can't be read just now. It's read-only: to add a line, use
`addInstruction`, which throws rather than write over a file it can't read. Memory uses it so Learned never keeps a rule those instructions already say. It needs `memory` listed.

`everyChatStorage()` returns `{ chatId, storage }[]`: the `chatStorage` of every chat Kothar keeps, including chats
the user can't see right now, such as an extension's own chat while that extension is off. It's for housekeeping across chats, such as
showing how much disk your files take or deleting them all. It isn't for reading chats the user can't see. It needs
`chatFiles` listed. Memory's Settings readout uses it:

```ts
import type { Extension } from '@kothar/extension-api'

export default {
  settingsView: {
    render({ host }) {
      const used = host
        .everyChatStorage()
        .flatMap(({ storage }) => storage.list().filter((file) => file.name === 'summaries.jsonl'))
        .reduce((sum, file) => sum + file.size, 0)
      return { type: 'text', text: `Summaries take ${used} bytes` }
    },
  },
} satisfies Partial<Extension>
```

```ts
import type { ExtensionHost } from '@kothar/extension-api'

type Counts = Record<string, number>

function bump(host: ExtensionHost, key: string) {
  const counts = JSON.parse(host.storage.read('counts.json') ?? '{}') as Counts
  counts[key] = (counts[key] ?? 0) + 1
  host.storage.write('counts.json', JSON.stringify(counts, null, 2))
}

export { bump }
```

The folder stays when the extension is turned off or uninstalled.

## Home folder and clock

| Member | What it is |
|---|---|
| `home` | The user's home folder, as the core has it. A test, or a core on another machine, can give a different one, so read it here rather than from `node:os`. Needs `files` listed. |
| `now()` | The core's clock, as a `Date`. Use it instead of `Date.now()` or `new Date()`, so your times match the core's and tests can fix them. |

## Times in words

`time` words a time the way the rest of Kothar does, so a list row in your panel reads like the app's own. Words are
English; clock times, weekdays and dates follow the user's locale and time zone. Each takes an ISO string, epoch ms or
a `Date`, and an optional `now` (the core's clock by default). A time that doesn't parse gives `''`.

| Call | For | Gives |
|---|---|---|
| `time.ago(at)` | how long ago, in a list row | `just now`, `5m`, `3h`, `2d`, then `Dec 3` (`Dec 3, 2025` another year) |
| `time.agoSentence(at)` | the same in a sentence ("Edited …") | `just now`, `5m ago`, `3h ago`, `on Dec 3` |
| `time.moment(at, { withTime, today, seconds })` | when something happened | `3:40 PM` today, `Yesterday`, `Dec 3`; withTime: `Yesterday 3:40 PM` |
| `time.ahead(at)` | something ahead | `6:00 PM`, `tomorrow at 9:30 AM`, `Monday at 6:00 PM` |
| `time.reset(at)` | the same, ending a sentence | `at 6:00 PM`, `tomorrow at 9:30 AM`, `on Monday at 6:00 PM` |
| `time.span(ms, { seconds })` | how long | `5m`, `1h 30m`, `2h`, `3d`; under a minute: `under a minute`, or `40s` with seconds |
| `time.full(at)` | a hint with everything | `Saturday, November 28, 2026 at 10:30:00 PM EST` |

Use these rather than `toLocaleString`, and never a fixed locale.


`estimateTokens(text)` returns `{ tokens, label }`: roughly how many tokens `text` adds to a message, by the one
estimate every count in Kothar uses (characters / 4, rounded up), and the count as Kothar writes it (`≈840`, `≈1.2k`).
Use it to show what something you add to sessions costs, so your numbers match Settings → Tools and context.

It returns `undefined` while the user has **Show token counts** off (Settings → Appearance; off by default): show no
count then. When the user switches it, Kothar draws your open panels again, so counts appear or go at once. It's for
showing a count only; don't decide what a session gets by it.

```ts
import type { Extension } from '@kothar/extension-api'

export default {
  panels: [
    {
      id: 'rules',
      title: 'Rules',
      render: (_chat, { host }) => {
        const text = 'Answer briefly.'
        const count = host.estimateTokens(text)
        return { type: 'section', title: 'Rules', badges: count ? [{ text: count.label, tone: 'muted' }] : [], children: [] }
      },
    },
  ],
} satisfies Partial<Extension>
```

## refresh

`refresh(chatId?)` draws the extension's panels and commands for that chat again, and re-renders its open panels.
Without a chat, it does so for every chat. Call it when what your panels show has changed. See
[Panels](panels.md#panels).

## Waiting for the user: `wait`

`wait(chatId, { text, buttons })` puts a running chat in **waiting**, as an unanswered permission request does: it
turns amber in the sidebar, and a bar above the composer shows `text` and the buttons. A subagent's bar shows in its
space too, where the user is. Each button is `{ id, label, primary?, hint?, closes?, inbox?, confirm? }`.

`confirm: { text, body?, ok?, danger? }` asks first, in Kothar's own dialog, as a [`button` view's](panels.md#views)
does. The wait is answered only if the user confirms; Cancel or Esc leaves the bar as it was, a `closes` button
included. Use it on a button that drops something, such as Plan's Cancel.

`closes: true` marks a button that answers the wait for good, such as Done. Clicking it ends the wait at once, in the
bar and in the core, before `onWaitAction` runs. The bar goes on the click even if the extension then does slow work
(closing a window, say), and a second click finds nothing to answer. Without it, the wait stays until `endWait`.

`inbox: true` shows a button only on the wait's card in the Inbox, not in the bar above the
composer. Use it for an answer that's handy from afar but has a fuller place in the chat: Plan's bar says **Plan ready**
with **Show plan**, and its Inbox card adds **Approve**, which approves as the plan's own card does.

When the user clicks a button, Kothar calls the extension's `onWaitAction(chat, { button }, context)`. When they send
the chat a message instead, it calls `onWaitAction(chat, { message }, context)`, and the message still goes to the
agent.

The wait stays until the extension calls `endWait(chatId)`, the turn ends, or the extension is turned off. Calling
`wait` again replaces the extension's wait. `wait` throws if the chat's turn isn't running, so call it from a tool's
`run` or a hook that runs during the turn, or as it ends (see [Holding a chat after its turn](#holding-a-chat-after-its-turn)). The usual shape is a tool that waits on a promise the button resolves:

```ts
import type { Extension } from '@kothar/extension-api'

let answered: (() => void) | undefined

export default {
  tools: [
    {
      name: 'ask_user',
      description: 'Waits until the user clicks Done.',
      inputSchema: { type: 'object', properties: { why: { type: 'string' } } },
      offered: () => true,
      async run(input, { caller, host }) {
        host.wait(caller.id, { text: String(input.why), buttons: [{ id: 'done', label: 'Done', primary: true, closes: true }] })
        await new Promise<void>((resolve) => (answered = resolve))
        host.endWait(caller.id)
        return 'The user is done.'
      },
    },
  ],
  onWaitAction: () => answered?.(),
} satisfies Partial<Extension>
```

Kothar's Browser's `ask_user_in_browser` works this way.

### Holding a chat after its turn

Call `wait` from `onTurnCompleted` or `onSessionEnded`, before any `await`, and it holds the chat after its turn
ended, for something the extension waits on, such as the network coming back:

- The chat shows **waiting** with your bar, as above.
- A subagent doesn't report to its lead yet, and isn't removed.
- Messages sent to the chat, the user's included, are queued. The user's message still reaches `onWaitAction` as
  `{ message }`.

The hold ends one of two ways:

- `endWait(chatId)`, the user's **Stop**, or the extension being turned off. The chat then ends its turn as it would
  have without the hold: a subagent reports, with the turn's error, and goes; queued messages run.
- [`continue` or `retry`](#sending-messages). They carry the turn on, and the turn they start ends it as usual, so a
  subagent reports once.

Hear about Stop from `onStatusChanged`: the chat leaves `waiting`. Kothar's Reconnect works this way.

Two more fields of the wait fit a hold:

- `goesOn: true` says the chat goes on by itself once the wait is over, so the user needn't answer. The bar is one calm
  line above the box instead of an amber card, the wait never badges the Inbox, and the box says a message is sent now.
  Reconnect's pause until a usage limit resets uses it.
- `keep: true` makes the hold outlive a restart. Kothar saves it in the chat's folder, and on the next start the chat
  comes back waiting with your bar, still held (a subagent still doesn't report). Keep what you need to pick it up
  again (a time, a count) in [`storage`](#storage), and call `wait` again from `onStart`. If your extension isn't on at
  the next start, the hold ends then, as `endWait` would.

## Calling another extension's tool

`callTool(chatId, name, input)` runs another extension's agent tool as if the chat's agent called it, and resolves to
what the tool returns. Use it to hand work to another extension through its public tools, not its files: say, saving a
report with the Artifacts extension's `create_artifact`. Only a tool that's on for that chat and offered to it counts;
otherwise it rejects with `No tool "…" is on for …`, which also tells you the other extension is off, so you can fall
back. The tool's own errors reject too. List `tools` in the manifest's `uses`, and `browser` as well to run
Browser's tools (they act in the user's signed-in Chrome, so the install confirm shows a **Browser** tag).

```ts
import type { ExtensionHost } from '@kothar/extension-api'

async function saveReport(host: ExtensionHost, chatId: string, title: string, content: string) {
  try {
    await host.callTool(chatId, 'create_artifact', { title, type: 'markdown', content })
  } catch {
    host.chatStorage(chatId).write('report.md', content)
  }
}
```

## Sharing an API with other extensions

`provide(name, api)` shares an API under a capability name listed in your extension's `provides`; `use(name)` gets the
API of whichever running extension provides that capability, or `undefined`. Use it when your code needs another
extension's code, not just its tools; name capabilities for what they do so another extension can provide the same one.
See [Capabilities](dependencies.md#capabilities-provide-and-use).

## Asking the user's leave: `requestPermission`

`requestPermission(chatId, request, options?)` asks for leave to do something for the chat's running turn, such as
calling a tool your extension relays from another MCP server. It goes the way an engine's tool request goes: Kothar's
own rules, then every extension's `onPermissionRequested` (yours too, so a per-server "allow" setting can live there),
else the permission card in the chat. It resolves to `{ allow, rule, message? }`, where `rule` names what answered
("You", "Read-only turn", an extension's name), and the Activity records it with that rule.

- `request`: `{ name, summary, kind?, input?, path?, command?, buttons? }`, as the card shows it. `kind` defaults to
  `'mcp'`.
- `request.buttons`: `{ allow, deny, danger? }`, labels of your own (40 characters at most) in place of Approve and
  Deny. The card then asks "`name`?", so make `name` what a yes does, such as `Publish "Notes"`. `danger` makes the yes
  red, for what can't be undone.
- `options.changes`: `false` for something that only reads. Otherwise a read-only turn (`turnOptions`) refuses it
  without asking.
- `options.userOnly`: `true` for what no rule should wave through, such as giving an agent new folders. Only the user
  answers, on the card: Kothar's switches and extensions' policies are skipped. **Allow all** still approves it, except
  in a read-only turn, where the card asks. Kothar versions before this option ignore it and use their usual rules.
- It rejects when the chat has no turn running. A request still open when the turn ends is denied.

List `permissions` in the manifest's `uses`.

```ts
import type { ExtensionTool } from '@kothar/extension-api'

const createIssue: ExtensionTool = {
  name: 'create_issue',
  description: 'Creates a GitHub issue.',
  inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
  offered: () => true,
  result: 'mcp',
  async run(input, { caller, host }) {
    const { allow, message } = await host.requestPermission(caller.id, {
      name: 'mcp__github__create_issue',
      summary: 'GitHub: create_issue',
      input,
    })
    if (!allow) return { content: [{ type: 'text', text: message ?? 'The user said no' }], isError: true }
    return { content: [{ type: 'text', text: 'Created' }] }
  },
}
```

## Asking the user a question: `askUser`

`askUser(chatId, questions)` asks the user one to four multiple-choice questions in the chat's running turn, on the
same card an engine's own questions use (Claude Code's AskUserQuestion, and agents' `ask_user`). The chat shows
waiting, and the card is in the Inbox. The user can type an answer of their own, too. It resolves with the answers
keyed by question text, the labels picked and then any typed text (`{ "Which database?": ["SQLite"] }`), or with
`undefined` when the turn ends or stops before the user answers.

- `questions`: `{ question, header?, options, multiSelect? }[]`. Each has 2 to 6 options, `{ label, description? }`,
  and a text of its own. `header` is a word or two shown above the question.
- It rejects when the chat has no turn running, as from a tool's `run`, or when the questions aren't valid.
- It's optional (`host.askUser?.(…)`): Kothar versions before it don't have it.

List `panels` in the manifest's `uses`.

```ts
import type { ExtensionTool } from '@kothar/extension-api'

const BRANCH = 'Which branch should the release go out from?'

export const release: ExtensionTool = {
  name: 'release',
  description: 'Tag a release, asking the user which branch it goes out from.',
  inputSchema: { type: 'object', properties: {} },
  offered: () => true,
  async run(_input, { caller, host }) {
    const answers = await host.askUser?.(caller.id, [
      { question: BRANCH, options: [{ label: 'main' }, { label: 'release/2.x' }] },
    ])
    const branch = answers?.[BRANCH]?.[0]
    return branch ? `Releasing from ${branch}` : 'The user didn’t pick a branch'
  },
}
```

## Composer modes

| Call | What it does |
|---|---|
| `prompt(id)` | One of this extension's [prompts](settings.md#prompts) as it's sent now: the user's edit from Settings, else its default. Throws for a prompt the extension doesn't declare. Needs nothing in `uses`. |
| `toggled(chatId, id, options?)` | Whether one of this extension's [composer modes](panels.md#composer-modes) is on in the chat: picked for the next message (its `default` if the chat never set it), or sent with the turn that's running. With `{ lastMessage: true }`: whether the chat's latest message was sent with it and still has it, also between the turns that carry it on; a pick for the next message doesn't count. Throws for a mode the extension doesn't have. |
| `setToggle(chatId, id, on, options?)` | Picks or clears it in the chat, as the user does, without calling `onChange`. Picking it turns any other mode off; clearing it also ends it for the running turn and for anything that carries that turn on. Clearing with `{ lastMessage: true }` does only that, and leaves a pick for the next message. The picker redraws. |

## Processes rows

The Processes tab lists the commands agents start. An extension can add rows of its own for something it runs in a
space, such as a server it runs, with `processes(spaceId, context)` on the extension (see [The extension
object](extension.md#optional-fields)):

```ts
import type { Extension } from '@kothar/extension-api'

declare const startedAt: number
declare function stopTunnel(spaceId: string): void

export default {
  processes: (spaceId) => [
    { key: 'tunnel', label: 'Tunnel', detail: 'https://abc.example', since: startedAt, dot: 'success',
      actions: [{ name: 'stop', label: 'Stop' }] },
  ],
  onProcessAction(spaceId, key, action) {
    if (action === 'stop') stopTunnel(spaceId)
  }
} satisfies Partial<Extension>
```

Kothar asks for the rows each time the tab draws. When yours change, call `host.processesChanged(spaceId)` so the tab
draws again. A row's buttons call your `onProcessAction(spaceId, key, action, context)`.

The other calls are for an extension that draws the tab, as the Processes extension does: `processes(spaceId)` returns
every other extension's rows, each with its `extension` id; `processAction(spaceId, extension, key, action)` runs a
row's button in the extension that owns it; and its `onProcessesChanged(spaceId, context)` hook runs when another
extension calls `processesChanged`.
