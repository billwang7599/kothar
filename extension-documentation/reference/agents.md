---
title: Tools, MCP servers, instructions and memory
description: Give agents tools to call, MCP servers to start, text for their instructions, and a view of the chat's history.
---

# Tools, MCP servers, instructions and memory

These fields give agents something to do. They work the same on every engine: Kothar hands them to each session as it
starts, through its own MCP server and the session's instructions. A message's session starts fresh, so what you return
applies from the next message on.

| Field | What it gives | Needs in `uses` |
|---|---|---|
| [`tools`](#tools) | Tools agents can call, the same for every chat | `tools` |
| [`toolsFor`](#tools) | More tools, made for each chat as its session starts | `tools` |
| [`mcpServers`](#mcp-servers) | MCP servers started with each session | `mcpServers` |
| [`instructions`](#instructions) | Text added to each session's instructions | `instructions` |
| [`memory`](#memory) | What each session sees of the chat's history | `memory` |

## Tools

A tool is something an agent calls. Kothar offers your tools on its own MCP server, named `kothar`, which every engine
gets, beside Kothar's own tools such as `zoom`. `run` runs in Kothar's core, with your extension's context.

```ts
import type { Extension } from '@kothar/extension-api'

const extension: Extension = {
  id: 'word-count',
  name: 'Word count',
  description: 'Lets agents count the words in a chat.',
  enabledByDefault: false,
  tools: [
    {
      name: 'count_words',
      description: 'Counts the words the user has written in this chat.',
      inputSchema: { type: 'object', properties: {} },
      offered: (caller) => !caller.worker,
      run(_input, { caller, host }) {
        const words = host
          .read(caller.id)
          .flatMap((entry) => (entry.type === 'user.message' ? entry.text.split(/\s+/).filter(Boolean) : []))
        return `${words.length} words`
      },
    },
  ],
}

export default extension
```

| Field | What it is |
|---|---|
| `name` | The name agents call it by. Make it unique and specific, such as `create_artifact`: a tool whose name Kothar or another extension already uses is left out, with a line in Kothar's log. Engines show it with the server's name in front, such as `mcp__kothar__count_words`. |
| `description` | What it does and when to call it, as the agent reads it. The user can edit it in Settings, on the extension's page under **Prompts** (its id is `tool:<name>`); agents get their edit. |
| `inputSchema` | A JSON Schema of an object: `type`, `properties`, `required` and the usual keywords. A schema Kothar can't read leaves the tool out, with a line in Kothar's log. |
| `offered(caller)` | Whether the chat `caller` gets the tool. Return `true` to offer it everywhere. Asked as each session starts. |
| `run(input, { caller, values, host })` | Does the work. `caller` is the chat whose agent called it. Return text, or anything else, which is sent as JSON. Throw to send the agent an error with your message. It may be async. |
| `result` | Optional. `'mcp'`: `run` returns an `McpToolResult` (`{ content, isError? }`, as the MCP spec's tool result), passed to the agent as it is, pictures and all, instead of as text. For an extension that relays another MCP server's tools. A value that isn't one is sent as text. |

- Engines run the tools on Kothar's MCP server without asking the user, so yours runs as soon as an agent calls it. If it changes
  something the user should approve, ask with [`host.requestPermission`](host.md#asking-the-users-leave-requestpermission) first.
- `caller` can be any chat: a space's chat, a worker or another extension's chat. Before acting on another chat, check
  [`host.reaches(caller.id, …)`](host.md).
- A tool that waits for the user, such as for a button, can hold the chat with [`host.wait`](host.md).
- Another extension can call your tool with [`host.callTool`](host.md#calling-another-extensions-tool), and you can
  call theirs.

### toolsFor

`toolsFor(caller, context)` returns more tools for one chat, made as its session lists them: once per turn, as the
session starts. Use it for tools you only know at run time, such as tools relayed from another MCP server the user set
up. They join your `tools`, and `offered` still counts. Keep it quick and synchronous. If it throws, its error shows as a
notice in Kothar's window, and the chat gets only your `tools`.

```ts
import type { Extension, ExtensionTool } from '@kothar/extension-api'

const relayed = new Map<string, ExtensionTool[]>()

export default {
  toolsFor: (caller) => relayed.get(caller.id) ?? [],
} satisfies Partial<Extension>
```

## MCP servers

`mcpServers(session)` returns MCP servers for Kothar to start with each session, as the engine's own MCP servers. Use
it for a server that already exists, such as Playwright's. To write tools yourself, use [`tools`](#tools) instead: they
need no process of their own.

```ts
import type { Extension } from '@kothar/extension-api'

export default {
  mcpServers: ({ values }) =>
    values.enabled === false ? [] : [{ name: 'playwright', command: 'npx', args: ['@playwright/mcp@latest', '--headless'] }],
} satisfies Partial<Extension>
```

`session` has:

| Field | What it is |
|---|---|
| `chat` | The chat the session is for. |
| `workDir` | The folder the session runs in. |
| `sandboxed` | Whether the session runs in Kothar's sandbox. |
| `values` | The extension's settings. |

A server has a `name`, `command`, `args?` and `env?`. With `allowTools: true`, the engine runs its tools without asking;
without it, each call asks first wherever the engine asks before running a tool.

- Every server needs its own name, and `kothar` is taken. Two servers with one name stop the session from starting,
  with that error.
- An extension with a [setup](settings.md) gets its servers started only once its setup is ready.
- Every engine Kothar drives takes MCP servers.

## Instructions

`instructions(session, context)` returns text for each session's instructions, or nothing to add none. `session` has
the `chat` (a `ChatDetail`) and `tools`: whether the session has Kothar's MCP server, and so your tools.

```ts
import type { Extension } from '@kothar/extension-api'

export default {
  instructions: ({ chat }) => (chat.worker ? undefined : 'Before you finish, say which files you changed.'),
} satisfies Partial<Extension>
```

- Your text goes after Kothar's rules on where the chat may write and the tools it can use, and before the memory and
  the chat's context. Extensions' texts are joined in the order the extensions load.
- It's trimmed. If the hook throws or returns something other than text, its error shows as a notice in Kothar's
  window and nothing is added.
- It runs as each session starts, so keep it quick.
- To let the user edit the text, declare it as a [prompt](settings.md#prompts) and return `host.prompt(id)`.
- The [Inspector](../using-extensions.md#inspector) shows what each turn was sent, with your text labelled by your
  extension.

## Memory

Each message starts a fresh session, so the chat's history has to be sent again. `memory` decides how. The first
extension that's on with a `memory` provides it. With none, Kothar sends the latest messages in full and says how many
older ones it left out. The built-in Memory extension uses this.

```ts
import type { Extension } from '@kothar/extension-api'

export default {
  memory: {
    view: ({ messages }) =>
      messages
        .slice(-20)
        .map((message) => `${message.id} ${message.kind}: ${message.text}`)
        .join('\n'),
    instructions: () => 'The conversation so far shows only its last 20 messages.',
  },
} satisfies Partial<Extension>
```

- `view(request, context)` returns the history as text. Kothar puts it before the new message, as "This is the
  conversation so far". It's also called for a worker's frozen view of its parent at launch, with the parent's chat and
  messages.
- `request` has the `chat`, its `messages` oldest first, and `tools`: whether the session has Kothar's MCP server, so
  that tools you offer, such as one to read older messages in full, reach it.
- Each message is `{ id, kind, at, text }`. `kind` is `user`, `work`, `talk`, `tool`, `echo` or `note`. Ids are numbered
  the same way by every memory, and change when the user deletes messages ([`onMessagesRemoved`](events.md)).
- `instructions(request, context)`, optional, returns how to read the view. It goes in the session's instructions after
  the extensions' texts.
- If `view` throws or returns something other than text, its error shows and Kothar uses its own window for that
  session.
- Keep what you work out for a chat in [`host.chatStorage(chatId)`](host.md). It goes when the chat is deleted.
  `host.everyChatStorage()` reaches every chat's, for housekeeping such as showing the disk they take. Both need
  `memory` in `uses`.
