# Quick start

This page takes you from nothing to your own extension running in Kothar. It starts from **Hello**, the example
extension in the [kothar-sample-extension](https://github.com/billwang7599/kothar-sample-extension) repo. You'll need Node.js 22 or
later, Git and Kothar.

## What Hello does

Hello is small, but it shows the main parts of an extension:

- **A Hello tab** in the right sidebar. It counts your messages and the agent's replies in the chat, shows the time
  since your last message, and has a **Say hello** button.
- **A Say hello command** in the command palette (⌘K) of each chat. It writes a greeting into the chat, for you only.
- **A Greeting setting**, on Hello's own page in Settings (its row under **Installed**), for what Say hello writes.
- **A `hello_stats` tool** that agents can call to learn how many messages you've sent in the chat and how many of
  their turns have finished.

Its `manifest.json` lists only what it uses:

```json
{
  "id": "hello",
  "name": "Hello",
  "version": "1.1.0",
  "author": "Kothar",
  "description": "An example community extension: a tab counting the messages in each space, a greeting command, and a tool.",
  "api": 1,
  "uses": ["panels", "commands", "settings", "tools", "events", "readChats"]
}
```

It never runs programs, reaches the network or sends messages, so it doesn't list `run` or `sendMessages`.

## 1. Try Hello first

To see a finished extension before you build one, install Hello itself. The Marketplace lists example extensions
only in Debug mode, so turn that on first:

1. Turn on **Debug mode** in **Settings → General**, under **Advanced** (or type "debug" in Settings' search).
2. Open the Marketplace with **⌘⇧X** (**Alt+Shift+X** on Windows and Linux), find **Hello** and click **Install**.
3. Click **Turn on…** and confirm. If **Community extensions** is off, the same confirm turns it on too.
4. Click **Restart** (from source, it says **Restart the dev server** instead: stop `npm run dev` and start it again).
5. Open any space, then open the right sidebar with the panel button at the top right of the window. Hello's tab is
   the **H** in the row of icons at its top: a tab without an icon of its own shows its title's first letter. Hover an
   icon to see its name.

You can turn Debug mode off again once Hello is installed; it only shows background errors that fix themselves.
Skipping this step is fine too: steps 2 to 5 build and install the same Hello from your own copy.

## 2. Start from the template

On GitHub, open [kothar-sample-extension](https://github.com/billwang7599/kothar-sample-extension) and click **Use this template**
to make a repo of your own from it. Then:

```sh
git clone https://github.com/you/my-extension.git
cd my-extension
npm install
```

What's inside:

| File | What it is |
|---|---|
| `src/index.ts` | The extension: one object, the default export. |
| `manifest.json` | The extension's id, name, version, author, description, API version and `uses`. |
| `types/extension-api.ts` | Kothar's extension API types, copied in. `npm run update-types` fetches the latest. |
| `scripts/check.mjs` | Checks the built extension the way Kothar will. |
| `.github/workflows/` | Checks every push, publishes a release when you push a version tag, and checks weekly that the copied types are current. |

The extension API isn't on npm, so the types are copied into the repo. They're types only, so none of it ends up in your
built extension. The template imports them from `'../types/extension-api.ts'`, as below; the other pages write
`'@kothar/extension-api'` for short.

## 3. Read the code

`src/index.ts` is about 120 lines: a few helpers, then one `extension` object, the default export. The parts, in order:

**The types and the id.** `ID` is the extension's id, and must match `manifest.json`'s.

```ts
import type {
  ChatDetail,
  ChatEntry,
  Extension,
  ExtensionContext,
  ExtensionHost,
  ExtensionView,
} from '../types/extension-api.ts'

const ID = 'hello'
const PANEL = 'hello'
```

**The counts.** `host.read` reads the chat's log, and `host.space` names its space. Those two calls are why the
manifest lists `readChats`.

Excerpt from [src/index.ts](https://github.com/billwang7599/kothar-sample-extension/blob/main/src/index.ts):

```ts
function countsOf(host: ExtensionHost, chatId: string): Counts {
  const entries: ChatEntry[] = host.read(chatId)
  const yours = entries.filter((e) => e.type === 'user.message')
  return {
    yours: yours.length,
    replies: entries.filter((e) => e.type === 'turn.completed' && !e.error).length,
    ...(yours.length && { last: Date.parse(yours[yours.length - 1]!.at) }),
  }
}

const spaceName = (host: ExtensionHost, chat: ChatDetail) => host.space(chat.id)?.name ?? chat.name
```

**The greeting.** `host.note` writes a line into the chat that agents don't see. It needs nothing listed.
`values.greeting` is the setting below.

Excerpt from [src/index.ts](https://github.com/billwang7599/kothar-sample-extension/blob/main/src/index.ts):

```ts
const greet = (chat: ChatDetail, { values, host }: ExtensionContext) => host.note(chat.id, String(values.greeting))
```

**The tab's view.** `panelView` returns the tab as data; Kothar draws it. The button sends a `greet` action back to
the panel's `onAction`.

Excerpt from [src/index.ts](https://github.com/billwang7599/kothar-sample-extension/blob/main/src/index.ts):

```ts
function panelView(chat: ChatDetail, { host }: ExtensionContext): ExtensionView {
  const counts = countsOf(host, chat.id)
  return {
    type: 'stack',
    children: [
      { type: 'heading', text: `Hello, ${spaceName(host, chat)}` },
      { type: 'list', items: [{ key: 'yours', label: 'Your messages', detail: String(counts.yours) } /* … */] },
      { type: 'row', children: [{ type: 'button', label: 'Say hello', action: { name: 'greet' }, variant: 'primary' }] },
      // …
    ],
  }
}
```

**The extension.** One object lists the setting, the tab, the command and the tool. Agents see `hello_stats` on
Kothar's MCP server; `caller` is the chat that called it. The two turn hooks redraw the tab as turns run
(`host.refresh` only redraws panels that are open); they're why the manifest lists `events`.

Excerpt from [src/index.ts](https://github.com/billwang7599/kothar-sample-extension/blob/main/src/index.ts):

```ts
const extension: Extension = {
  id: ID,
  name: 'Hello',
  description: 'An example community extension: a tab counting the messages in each space, a greeting command, and a tool.',
  enabledByDefault: false,
  settings: [
    { key: 'greeting', label: 'Greeting', description: 'What Say hello writes into the chat.', type: 'text', default: 'Hello from the Hello extension.' },
  ],
  panels: [
    {
      id: PANEL,
      title: 'Hello',
      render: panelView,
      onAction(action, chat, context) {
        if (action.name === 'greet') greet(chat, context)
      },
    },
  ],
  commands: [{ id: 'greet', label: 'Say hello', hint: "Writes the greeting from this extension's settings into the chat. Agents don't see it.", run: greet }],
  tools: [
    {
      name: 'hello_stats',
      description: 'Tells you how many messages the user has sent in this chat and how many of your turns have finished.',
      inputSchema: { type: 'object', properties: {} },
      offered: () => true,
      run(_input, { caller, host }) {
        const { yours, replies } = countsOf(host, caller.id)
        return `${plural(yours, 'message', 'messages')} from the user, ${plural(replies, 'finished turn', 'finished turns')}.`
      },
    },
  ],
  onTurnStarted: ({ chat }, { host }) => host.refresh(chat.id),
  onTurnCompleted: ({ chat }, { host }) => host.refresh(chat.id),
}

export default extension
```

## 4. Make it yours

1. Pick an id: lowercase letters, digits and dashes, such as `my-extension`. Put it in `manifest.json`'s `id` and in
   `const ID` at the top of `src/index.ts`; the two must match. Change `name`, `description` and `author` too, and the
   panel's `title` (`'Hello'`), which names your tab.
2. Change what the extension does. For instance, change the greeting's default, or add a row to the tab.
3. Keep `uses` honest. If you add a call such as `host.send`, add `sendMessages`; if you drop the tool, remove `tools`.
   [The manifest and uses](reference/manifest.md) says what each field and host call needs.

Then build and check it:

```sh
npm run typecheck
npm run build      # bundles src/ into main.mjs
npm run check      # checks main.mjs and manifest.json as Kothar will
```

`main.mjs` must be one ES module that imports only Node's built-in modules (`node:fs`, `node:path` and so on). The
build bundles any npm packages you use into it.

## 5. Install it in Kothar

1. Open the Marketplace (**⌘⇧X**, or **Browse…** in **Settings → Marketplace**).
2. Click **⋯** in its header, then **Install from folder…**, and pick your extension's folder.
3. It installs as **Local**, turned off, and the Marketplace shows it.
4. Click **Turn on…** and confirm. If **Community extensions** is off, the same confirm turns it on too.
5. Click **Restart** (from source, it says **Restart the dev server** instead: stop `npm run dev` and start it again).

## 6. Try it

- Open a space and the right sidebar, pick your tab's icon (its title's first letter), and click **Say hello**. You can
  drag the icon onto the left sidebar to keep it there: its tab bar shows, with Spaces first.
- Press ⌘K (Ctrl+K off the Mac) and run **Say hello**.
- Change the greeting on your extension's page in Settings, under **Extensions**, and say hello again.
- Ask the agent: "Call hello_stats and tell me what it says."

To change the extension, edit `src/index.ts`, run `npm run build`, press **Reinstall** on its entry in the Marketplace
window, and restart Kothar (from source, restart `npm run dev`).

## Next

- [Extension anatomy](anatomy.md) explains each part of an extension.
- The [API reference](reference/extension.md) lists everything an extension can do.
- [Publishing](publishing.md) shows how to share it.
