# Examples

Kothar's core extensions, and the ones that used to ship with Kothar and now live in their own repos
(Account switching and others), use only the public extension API, the same one every community extension uses. So
they're good patterns to copy. The core extensions' source is in the Kothar repo's [`extensions/`
folder](https://github.com/billwang7599/kothar/tree/main/extensions); the others link to their own repos below.

## An assistant: a chat of its own, with a tool

A pinned chat above your spaces that sees all of them. The whole extension is two fields:

- **`chats`** declares one chat, with role instructions and `seesAll: true`, so it can list, read and message every
  space.
- **`tools`** gives that chat a tool that makes a new space once the user says yes. Kothar's own `create_chat`
  ([source](https://github.com/billwang7599/kothar/blob/main/extensions/home/index.ts)) does the same for the agent in
  any space, and checks more.

The tool's `offered` limits it to the extension's own chat. Its `run` checks the input, asks the user, then calls the host:

```ts
import type { Extension } from '@kothar/extension-api'

type NewSpace = { name: string; prompt?: string; folders?: string[] }

const assistant: Extension = {
  id: 'assistant',
  name: 'Assistant',
  description: 'A pinned assistant chat that can make spaces.',
  enabledByDefault: false,
  chats: [{ id: 'assistant', name: 'Assistant', instructions: 'You are the user’s assistant.', seesAll: true }],
  tools: [
    {
      name: 'make_space',
      description: 'Make a space with these folders. Give a prompt to start it. Returns its id.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1 },
          prompt: { type: 'string' },
          folders: { type: 'array', items: { type: 'string' } },
        },
        required: ['name'],
      },
      offered: (caller) => caller.id === 'assistant',
      async run(input, { caller, host }) {
        const { prompt, ...spec } = input as NewSpace
        const { allow } = await host.requestPermission(
          caller.id,
          {
            name: `Make the space "${spec.name}"`,
            summary: [...(spec.folders ?? []), prompt ?? 'No first message'].join('\n'),
            kind: 'other',
            input,
            buttons: { allow: 'Make space', deny: 'Don’t make it' },
          },
          { userOnly: true },
        )
        if (!allow) return 'The user said no: nothing was made.'
        const chat = host.createChat(spec)
        if (prompt) host.send(chat.id, prompt)
        return { chatId: chat.id }
      },
    },
  ],
}

export default assistant
```

**The pattern:** an extension chat is a role (its instructions) plus tools only that chat is offered. What an agent
read may be what asks for a space, so nothing is made before the user's yes
([`userOnly`](reference/host.md#asking-the-users-leave-requestpermission)).

## Processes: tools, a live panel and cleanup

[Source](https://github.com/billwang7599/kothar/blob/main/extensions/processes/index.ts)

Processes lets agents run dev servers and watchers that outlive a turn. It uses most of the API:

- **`instructions`** tell agents to use its tools instead of running things in the background. It returns text only
  when `tools` is `true`, since a session without Kothar's MCP server can't call them.
- **`tools`**: `start_process`, `list_processes`, `read_output` and `stop_process`. Each finds the caller's space with
  `host.space(caller.id)`, so a lead and its subagents share one list.
- **`host.spawn`** with `chat` set runs each command sandboxed as the space's own commands are. `onOutput` collects
  the output; `onExit` records how it ended and writes a `host.note` that opens the panel.
- **`panels`**: a Processes tab and a `placement: 'popup'` panel for one process's output. `shown` hides the tab
  until the space has run something. Its `render` builds a `list` of processes, each with a status `dot`, an uptime in
  `since` and a link to its address; a row's `popup` opens the output panel, a `code` view with `follow: true`. Both
  send the same `stop`, `restart` and `terminal` actions to one `onAction`.
- **`onStop`** marks what Kothar's quitting stopped and saves the list; **`onStart`** reads it back, so after a restart
  the tab lists those processes with **Run again** and one note per space says so. Nothing starts again on its own.
- **`host.refresh`**, throttled, redraws the panel as output arrives.
- **`host.storage.dir`** holds each process's log file.
- **`onChatArchived`** and **`onChatRemoved`** stop a space's processes when it's archived or deleted.

**The pattern:** keep state in the extension (a map by space id), let tools and the panel read the same state, and call
`refresh` when it changes.

## Account switching: one hook

[Source](https://github.com/billwang7599/kothar-account-rotation/blob/main/src/index.ts)

Account switching is a community extension (Kothar's usage meter is part of Kothar). Once it's on, it switches to the
next saved account when a turn hits its usage limit; it has no `watchesLimits`, so it reacts to every limit. Its Settings page
(`settingsView`) lists `host.accounts` for each engine, and keeps which ones are on and their order in
`host.storage`. The work is one hook, `onLimitReached`:

1. `host.accounts(limit.engine)` lists the engine's saved accounts.
2. It picks the next account that isn't limited, and calls `host.useAccount`. On engines where each account signs in
   to one provider (OpenCode), it skips accounts of another `provider`, since the chat's model won't run there. An
   account with no `provider` (the engine's own login) is a fallback for every provider. From one, the chat's provider
   comes from `limit.model`, the model the turn ran on: the part before `/` when a saved account has that `provider`
   (OpenCode's ids look like `anthropic/claude-sonnet-4-5`). When the model can't tell it, it rotates only to other
   accounts without a `provider` rather than guess.
3. If the turn hadn't produced anything yet (`limit.output` is `false`), `host.retry` sends the message again.
   Otherwise `host.continue` carries on the turn, with a prompt that tells the agent not to redo finished work.
4. `host.note` tells you what happened, with `{ replacesError: true }` so it shows in place of the limit's red line.
5. When no account is left (or the engine keeps none), and its one setting `nextModel` is on, it calls
   `host.skipEngine(limit.engine, until)` with the first reset time. Kothar then runs the chat on the next model in
   its list on another engine; `host.chat(id)` shows where (`runEngine ?? engine`, and `model`). If that's still the
   same engine, nothing else could run, and it leaves the limit to show.

The sample below keeps to step 1–4.

```ts
import type { Extension } from '@kothar/extension-api'

const rotate: Extension = {
  id: 'simple-rotation',
  name: 'Simple rotation',
  description: 'On a usage limit, switch to the next saved account and carry on.',
  enabledByDefault: false,
  onLimitReached(limit, { host }) {
    const saved = host.accounts(limit.engine)
    if (!saved || saved.accounts.length < 2) return
    const at = saved.accounts.findIndex((account) => account.id === saved.active)
    const next = saved.accounts[(at + 1) % saved.accounts.length]!
    host.useAccount(limit.engine, next.id)
    host.note(limit.chat.id, `Switched to ${next.name}`, { replacesError: true })
    if (limit.output) host.continue(limit.chat.id, 'Continue from where you stopped. Don’t redo finished work.')
    else host.retry(limit.chat.id)
  },
}

export default rotate
```

Its manifest would list `events`, `accounts` and `sendMessages`.

**The pattern:** one hook, a few host calls, and a note so you know what the extension did.

## Browser: a relay to the user's Chrome, and handing it to the user

[Source](https://github.com/billwang7599/kothar/blob/main/extensions/browser/index.ts)

Browser gives agents a few browser tools of its own, which speak the Chrome DevTools Protocol to the user's own Chrome
through a Chrome extension of Kothar's, in one Kothar tab group. Parts worth copying:

- **Tools of its own instead of an MCP server.** `tools` lists `browser_open`, `browser_snapshot`, `browser_find`,
  `browser_act`, `browser_type`, `browser_eval`, `browser_tabs`, `browser_screenshot`, `browser_console`,
  `browser_network` and `browser_cdp`, about 1,600 tokens in all. Rather than a tool per action, `browser_act` takes an
  action (or a list of `steps`) and `browser_snapshot` takes what part of the page to read, so the list stays short. They connect through
  a small local relay (`relay.ts`) that `onStart` and `onStop` start and stop, and that the Chrome extension pairs with.
  `browser_screenshot` sets `result: 'mcp'` to return a picture.
- **Fail fast, and say why.** While the Chrome extension isn't connected, every tool call throws at once with a message
  that says where to set it up, so the agent tells the user instead of waiting.
- **A raw escape hatch, with rules.** `browser_cdp` sends any DevTools command to the agent's own tab, checked first
  (`safety.ts`): browser-wide and cookie commands are refused, page reads and interaction run, and the rest ask the
  user with [`host.requestPermission`](reference/host.md), which shows the method and its parameters.
- **A tool that waits for the user.** `ask_user_in_browser` brings the agent's tab to the front in the user's Chrome,
  then calls [`host.wait`](reference/host.md#waiting-for-the-user-wait) with **Show tab** and **Done** buttons and waits.
  The user signs in there themselves; `onWaitAction` ends the wait and the tool returns the open tabs. Hand-offs in a
  space queue, so the user is asked one thing at a time.
- **A settings page that walks through setup.** `settingsView` shows whether the Chrome extension is connected, the
  steps to load it and the pairing code; `migrateSettings` drops settings that no longer exist.
- **Commands.** **Show browser** in the command palette (⌘K), `shown` only while Chrome is connected.

**The pattern:** keep what the agent needs running in the extension, not in the session, so it outlives each turn; and
hand the user the page with a wait when the agent can't go on alone.
