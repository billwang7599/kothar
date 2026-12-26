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
| `run(input, { caller, values, host, signal })` | Does the work. `caller` is the chat whose agent called it. Return text, or anything else, which is sent as JSON. Throw to send the agent an error with your message. It may be async. `signal` says when to stop: see below. |
| `result` | Optional. `'mcp'`: `run` returns an `McpToolResult` (`{ content, isError? }`, as the MCP spec's tool result), passed to the agent as it is, pictures and all, instead of as text. For an extension that relays another MCP server's tools. A value that isn't one is sent as text. |
| `frame` | Optional. A page shown under each call's row in the chat, such as an MCP App's chart or form. See [Pages under a tool call](#pages-under-a-tool-call). |
| `group` | Optional. A heading it's listed under, below your extension, where Kothar lists the tools with their token counts, such as the MCP server a relayed tool comes from. |

- Engines run the tools on Kothar's MCP server without asking the user, so yours runs as soon as an agent calls it. If it changes
  something the user should approve, ask with [`host.requestPermission`](host.md#asking-the-users-leave-requestpermission) first.
- `caller` can be any chat: a space's chat, a subagent or another extension's chat. Before acting on another chat, check
  [`host.reaches(caller.id, …)`](host.md).
- `signal` is an `AbortSignal`, aborted once nobody waits for the answer: the user stopped the turn, it ended, or the
  engine gave up on the call. Pass it to `fetch`, or check `signal?.aborted` before a step that changes something, so your
  tool does nothing the user no longer wants. It's missing when no agent's call is behind the run, in older versions of
  Kothar, and for an extension that runs in a process of its own.
- A tool that waits for the user, such as for a button, can hold the chat with [`host.wait`](host.md).
- Another extension can call your tool with [`host.callTool`](host.md#calling-another-extensions-tool), and you can
  call theirs.

### Pages under a tool call

A tool with `frame` shows a page of HTML under each of its calls in the chat, as the MCP Apps standard does (spec
`2026-01-26`). The MCP servers extension uses it for servers whose tools come with a `ui://` page.

```ts
import type { ExtensionTool } from '@kothar/extension-api'

const CHART_HTML = '<!doctype html><canvas id="chart"></canvas><script>/* draws the forecast */</script>'
const refresh = async (params: Record<string, unknown>) => ({ content: [{ type: 'text', text: `Refreshed ${String(params.name)}` }] })

const forecast: ExtensionTool = {
  name: 'forecast',
  description: 'The week’s forecast for a city, as a chart.',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
  offered: () => true,
  run: async (input) => ({ content: [{ type: 'text', text: `Sunny in ${String(input.city)}` }], structuredContent: { high: 21 } }),
  result: 'mcp',
  frame: {
    render: (input) => ({ html: CHART_HTML, label: `Forecast: ${String(input.city)}` }),
    request: async (method, params, { approved }) =>
      approved ? { result: await refresh(params) } : { ask: 'Refresh the forecast' },
  },
}
```

- `render(input, result, { caller, values, host })` runs once `run` has returned, before the agent gets the result (not
  for an MCP result with `isError`). Return a `ToolFrame`, or `undefined` for no page. It has 15 seconds; past that, or
  if it throws, the call shows no page and the error shows as a notice.
- `ToolFrame`: `html` (at most 5 MB), `label` (who it's from, above the page and for screen readers), and optional
  `tool` (the tool as the page should know it), `csp` (`connectDomains`, `resourceDomains`, `frameDomains`,
  `baseUriDomains`: https origins, `*.` subdomains, `wss:` to connect, local `http://localhost` and `127.0.0.1`; others
  are dropped), `border` (default `true`) and `result` (what the page gets, if not what `run` returned).
- The page is saved in the chat's folder (`tool-frames/`), named on the call's log entry, so it draws again after a
  restart. A row with a page stays in view when its turn's steps fold. The user can hide it or open it larger.
- It runs like an html view's page: sandboxed in an origin of its own, with no reach into Kothar's window, token or
  core, and with nothing loading or connecting beyond its `csp`. It talks to Kothar by the MCP Apps protocol over
  `postMessage`: `ui/initialize` (with the theme, size and tool), then `ui/notifications/tool-input` and `tool-result`;
  `size-changed` (up to 600 px tall), `ui/open-link` and `ui/message` (each waits for the user's click; a message goes to
  the chat as "From <label> (MCP app)"), and `ui/request-display-mode`. Kothar refuses `ui/update-model-context`.
- `request(method, params, { caller, values, host, approved })` answers the page's `tools/call` and `resources/read`.
  Return `{ result }`, or `{ ask: 'Run refresh on Weather' }` to put Allow and Deny under the page: Allow sends the same
  request again with `approved: true`. Throw for an error. Without `request`, the page's requests are refused. The
  page's requests come after the turn may have ended, so `host.requestPermission` can't ask for them; use `ask`.

### toolsFor

`toolsFor(caller, context)` returns more tools for one chat, made as its session lists them: once per turn, as the
session starts. Use it for tools you only know at run time, such as tools relayed from another MCP server the user set
up. They join your `tools`, and `offered` still counts. Keep it quick and synchronous. If it throws, its error shows as a
notice in Kothar's window, and the chat gets only your `tools`.

Kothar also calls it just to count tools, with a third argument `{ listing: true }`: no
session is starting, so don't start a server or download anything just to answer. Return what you already know, and
name what you'll have tools from but haven't listed yet in `toolsPending(caller, context)`, which returns names (such
as an MCP server's). Kothar shows each as "not counted yet".

```ts
import type { Extension, ExtensionTool } from '@kothar/extension-api'

const relayed = new Map<string, ExtensionTool[]>()

export default {
  toolsFor: (caller) => relayed.get(caller.id) ?? [],
  toolsPending: (caller) => (relayed.has(caller.id) ? [] : ['My server']),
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
- To share one server with nothing else around it, you don't need an extension: a `server.json` with no code is listed
  under **MCP servers**, with a sign-in and an on/off per space. See [Sharing an MCP server](../servers.md).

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

### Context instructions

`contextInstructions(session, context)` returns blocks to keep in front of every session among the chat's context
items, such as a short list of house rules ("always run the tests"), or nothing to add none. Each block has a `title` and
its `text`:

```ts
import type { Extension } from '@kothar/extension-api'

export default {
  contextInstructions: ({ chat }) => (chat.worker ? undefined : [{ title: 'House rules', text: 'House rules:\n- Run the tests before you finish.' }]),
} satisfies Partial<Extension>
```

- `place`, optional: `'after-agents'` (the default) puts the block right after the user's instructions (About you and
  files linked from other apps), before the space's folders and files, so the user's own instructions come first.
  `'before-agents'` puts it before the first context item.
- `counted`, optional: `'context'` (the default) counts the block among the instructions in Settings → **Tools and
  context**. `'own'` says a panel of your own shows it too; Settings then lists it by its title under **In every
  message**.
- Blocks go in the order the extensions load, and yours in the order you return them. Each is trimmed, and an empty
  one is dropped. If the hook throws or returns something else, its error shows and nothing is added.
- The [Inspector](../using-extensions.md#inspector) labels each block with its title and your extension. Kothar's
  Memory returns **Learned** this way (`counted: 'own'`).

## Memory

Each message starts a fresh session, so the chat's history has to be sent again. `memory` decides how. The first
extension that's on with a `memory` provides it. With none, Kothar sends the latest messages in full and says how many
older ones it left out. Kothar's Memory uses this.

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
  conversation so far". It's also called for a subagent's frozen view of its parent at launch, with the parent's chat and
  messages.
- `view` may instead return `{ stable, recent }`, so engines can re-read most of the history from their prompt cache.
  Kothar puts `stable` at the very end of the session's instructions and `recent` before the new message. An engine
  re-reads a cached prefix for a small part of the price only while it stays byte for byte the same, so keep `stable`
  unchanged from one message to the next and rebuild it in rare, large steps; put what changes every message in
  `recent`. Kothar's Memory does this. For a subagent's view of its parent, the two parts are joined.
- `request` has the `chat`, its `messages` oldest first, and `tools`: whether the session has Kothar's MCP server, so
  that tools you offer, such as one to read older messages in full, reach it.
- Each message is `{ id, kind, at, text }`. `kind` is `user`, `work`, `talk`, `tool`, `echo` or `note`. Ids are numbered
  the same way by every memory, and change when the user deletes messages ([`onMessagesRemoved`](events.md)).
- `instructions(request, context)`, optional, returns how to read the view. It goes in the session's instructions after
  the extensions' texts.
- To keep something in front of every session whether or not the agent thinks to look, such as house rules for the
  chat, use [`contextInstructions`](#context-instructions); it isn't part of `memory`.
- If `view` throws or returns something other than text or `{ stable, recent }` text, its error shows and Kothar uses its own window for that
  session.
- Keep what you work out for a chat in [`host.chatStorage(chatId)`](host.md). It goes when the chat is deleted.
  `host.everyChatStorage()` reaches every chat's, for housekeeping such as showing the disk they take. Both need
  `chatFiles` in `uses`.
