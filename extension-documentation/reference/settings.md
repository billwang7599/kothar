# Settings and setup

## Settings

`settings` lists the extension's settings. While the extension is on, Kothar shows them on the extension's own page in
Settings, opened by its row under **Installed**, and saves what the user picks. Every hook gets the current values as `values`, keyed by
each setting's `key`.

```ts
import type { Extension } from '@kothar/extension-api'

const reminders: Extension = {
  id: 'reminders',
  name: 'Reminders',
  description: 'Reminds the agent of your house rules.',
  enabledByDefault: false,
  settings: [
    { key: 'rules', label: 'House rules', type: 'text', default: '', rows: 4 },
    {
      key: 'tone',
      label: 'Tone',
      type: 'select',
      options: [
        { value: 'short', label: 'Short' },
        { value: 'friendly', label: 'Friendly' },
      ],
      default: 'short',
    },
    { key: 'maxWords', label: 'Max words per reply', type: 'number', default: 300, min: 50, integer: true },
    { key: 'onlySpaces', label: 'Only in spaces', description: 'Skip subagents.', type: 'boolean', default: true },
  ],
  instructions({ chat }, { values }) {
    if (values.onlySpaces && (chat.extension !== undefined || chat.worker)) return undefined
    const rules = String(values.rules).trim()
    const tone = values.tone === 'friendly' ? 'Be friendly.' : 'Be brief.'
    return `${tone} Keep replies under ${values.maxWords} words.${rules ? `\n\nHouse rules:\n${rules}` : ''}`
  },
}

export default reminders
```

Every setting has a `key`, a `label` and an optional `description`, plus one of these types. Settings shows the whole
description under the label, so keep it short and lead with what the setting does.

| `type` | Extra fields | Value |
|---|---|---|
| `boolean` | `default: boolean` | A switch. |
| `number` | `default: number`, optional `min`, `max`, `integer`, `empty`, `slider`, `warn` | A number field. With `slider: { steps? }` it's a slider with the number beside it instead, snapping to `steps` (every whole number from `min` to `max` without them). `warn`, a list of `{ from?, upTo?, text }`, shows the first line whose range holds the value under the row in amber, as the slider moves: for a value with a cost the user should know. |
| `select` | `options: { value, label }[]`, `default` | A picker. Values are strings or numbers. |
| `text` | `default: string`, optional `rows` | A text box `rows` lines tall (4 if left out). `rows: 1` draws a one-line field, saved on Enter as well as when you leave it. |

Any setting can also take `requires: '<extension id>'`: while that extension is off, Settings greys the setting out with
"Needs the … extension" and the extension reads its default. See
[Depending on other extensions](dependencies.md#a-settings-requires).

Any setting can take a `hint`: the reason behind it, shown on hover over its description, such as what it costs. Keep
the description to what the setting does and put the why in the hint.

Any setting can take `advanced: true` to sit in the page's folded **More** section instead of with the rest: for
one few people change, such as how many background calls run at once.

A `boolean` can take `under: '<key of another boolean>'`. It's then drawn as a checkbox inside that setting's row, and
only while that switch is on, instead of as a row of its own. Use it for the options of a feature you switch on, such as
which kinds of thing it looks for. A prompt can sit in a setting's row too: give it `setting: '<key>'` (see
[Prompts](#prompts)).

```ts
settings: [
  {
    key: 'notice',
    label: 'Notice rules in new messages',
    description: 'After each turn, one small model call on your own login reads your new messages.',
    hint: 'Off for new installs because it spends your usage after every turn.',
    type: 'boolean',
    default: false,
  },
  { key: 'noticeRules', label: 'Rules and preferences', under: 'notice', type: 'boolean', default: true },
  { key: 'noticeFacts', label: 'Facts about you and the project', under: 'notice', type: 'boolean', default: true },
],
prompts: [{ id: 'notice', label: 'What counts as a rule', text: 'Pin standing rules.', where: 'background', setting: 'notice' }],
```

How values behave:

- A saved value that's no longer valid, such as an option you removed, reads as the default.
- A blank `text` value reads as the default.
- A `number` with `empty: { value, placeholder }` shows an empty box with the placeholder in grey while its value is
  `value`, and clearing the box saves `value`. Use it for a number that means "use the default" or "no limit", such as
  `empty: { value: 0, placeholder: 'Depth default' }`, so nobody has to guess what 0 means. `value` is valid even outside
  `min` and `max`.
- `enabled` isn't allowed as a key. Kothar uses it for the extension's own switch.
- Values are typed `string | number | boolean`, so convert them where you use them, as `String(values.rules)` does above.
- A change applies at each chat's next message. Hooks always get the current values.

List `settings` in the manifest's `uses`.

### When a setting changes

`onSettingsChanged({ key, value, previous }, context)` is called when the user changes one of the extension's
`settings`, while the extension is on. An extension with `onStart` hears of changes only once `onStart` has run; until
then `onStart` reads the values itself. `context.values` has the new values. Use it for work that can't wait for the
next hook to read the value, such as Memory starting to summarize every chat in a newly picked mode.

### A view of its own

`settingsView` adds a part of the extension's own to its page in Settings, below its settings: a readout or buttons
that aren't settings, such as where its files are, how much disk they take, and a button to delete them. It's built of
the same [views](panels.md#views) as a panel, except switches and pickers.

```ts
import type { Extension } from '@kothar/extension-api'

export default {
  settingsView: {
    render({ host }) {
      return {
        type: 'stack',
        children: [
          { type: 'text', text: host.storage.dir, mono: true, copy: true, reveal: true },
          {
            type: 'button',
            label: 'Clear cache',
            action: { name: 'clear' },
            confirm: { text: 'Clear the cache?', body: 'It fills again as you work.', ok: 'Clear', danger: true },
          },
        ],
      }
    },
    onAction(action, { host }) {
      if (action.name === 'clear') host.storage.remove('cache.json')
    },
  }
} satisfies Partial<Extension>
```

- `render(context)` returns the view. It's synchronous, so keep it quick. Kothar draws it again when the page opens,
  when a setting changes, after an action, and when you call `host.refresh()` without a chat.
- `onAction(action, context)` gets the actions of its buttons and list rows. Throw to show an error.
- `advanced: true` puts the view in the page's folded **More** section, for a readout few people need.
- A core extension's view shows while the extension is off too, with its page showing only the view, so the user
  can clean up after it. A community extension's shows only while it runs.

`settingsView` and `onSettingsChanged` need `settings` listed in the manifest's `uses`.

## Prompts

Text an extension sends agents is theirs to read and change. Declare it in `prompts`, read it with `host.prompt(id)`,
and send what that returns. Kothar lists each prompt on the extension's page in Settings, under **More → Prompts**, as a closed
row that opens its text box and **Reset to default**; tool descriptions share one row, **Tool descriptions**. The [Inspector](../using-extensions.md#inspector) shows it, labelled, in what each turn
was sent, with an **Edit** link to it.

```ts
import type { Extension } from '@kothar/extension-api'

const extension: Extension = {
  id: 'tidy',
  name: 'Tidy',
  description: 'Keeps agents from leaving stray files.',
  enabledByDefault: true,
  prompts: [
    {
      id: 'clean-up',
      label: 'Cleaning up',
      text: 'Delete scratch files you made before you finish.',
      where: 'instructions',
    },
  ],
  instructions: (_session, { host }) => host.prompt('clean-up'),
}
```

| Field | What it is |
|---|---|
| `id` | Lowercase letters, digits and dashes; unique in the extension |
| `label` | What it's for, shown in Settings and the Inspector |
| `text` | The default |
| `where` | `instructions` for text in the session's instructions, `message` for text put with the user's message or sent to carry a turn on (such as Reconnect's), `background` for text sent to a model the extension calls on its own, outside the chat's turn (a summarizer's instructions with `host.complete`, a quiet subagent's prompt) |
| `description` | Optional: more about it, under its label |
| `setting` | Optional: the key of a setting it belongs to. Settings draws the prompt in that setting's row (under a `boolean`, only while it's on) instead of under **Prompts** |

- `host.prompt(id)` returns the user's edit, or `text` when there's none. Call it each time you build the text, so an
  edit counts from the next session.
- Build text around a prompt as you like (add a list of files, say). The Inspector shows what was actually sent.
- **Tool descriptions are prompts too**, without declaring them: each of the extension's `tools` gets one with id
  `tool:<name>`, and agents are offered the tool with the user's edit as its description.
- When `text` changes in an update, an edit made against the old default is kept and marked **Updated default**, so the
  user can compare and reset.
- An extension with prompts gets a page in Settings, even with no settings. An `instructions` hook with no
  `instructions` prompt still works; the Inspector shows its text as not editable.
- Every core extension's hidden text is a prompt: Browser, Processes, Skills, Memory (and its summarizers), Plan,
  Reconnect. Their defaults are exactly the text they sent before they were prompts.
- Kothar's own instructions (where agents may write, folder modes, checkouts) are shown in the Inspector but can't be
  edited, since they carry its safety rules.

## Settings per space

`spaceSettings` lists settings kept for each space instead of once for all of Kothar. They take the same types as
`settings`. Every space starts at the defaults, and a subagent uses its space's values.

- **Read** them with `host.spaceValues(chatId)`, which fills in the defaults. Pass any chat; a subagent's id gives its
  space's values.
- **Change** them with `host.setSpaceValue(chatId, key, value)`, which checks the value as Settings does and draws the
  extension's panels again, or let the user change them with a `switch` or `picker` in a
  [panel](panels.md#switches-and-pickers).
- They aren't shown in Settings. An extension that has them shows them in a panel.
- They're saved in the space's `chat.json` (`extensionValues`), so they go when the space is deleted.

```ts
import type { Extension } from '@kothar/extension-api'

const tidy: Extension = {
  id: 'tidy',
  name: 'Tidy',
  description: 'Asks agents to run the formatter before they finish.',
  enabledByDefault: false,
  spaceSettings: [
    { key: 'on', label: 'Format before finishing', type: 'boolean', default: false },
    {
      key: 'tool',
      label: 'Formatter',
      type: 'select',
      options: [
        { value: 'prettier', label: 'Prettier' },
        { value: 'biome', label: 'Biome' },
      ],
      default: 'prettier',
    },
  ],
  instructions({ chat }, { host }) {
    const { on, tool } = host.spaceValues(chat.id)
    return on ? `Before you finish, run ${tool} on the files you changed.` : undefined
  },
  panels: [
    {
      id: 'tidy',
      title: 'Tidy',
      render: () => ({
        type: 'stack',
        children: [
          { type: 'switch', setting: 'on' },
          { type: 'picker', setting: 'tool' },
        ],
      }),
    },
  ],
}
```

`spaceSettings`, `host.spaceValues` and `host.setSpaceValue` need `settings` in the manifest's `uses`.

## Migrating saved settings

When you rename a setting's key or change what its values mean, give the extension a `settingsVersion` (1 or more) and a
`migrateSettings` function. Raise the version each time the saved shape changes again.

```ts
import type { Extension } from '@kothar/extension-api'

export default {
  settingsVersion: 2,
  migrateSettings(saved, from, { spaceId }) {
    // from: the version Kothar has saved; 0 when none was saved.
    if (spaceId) return saved // a space's spaceSettings
    const { colour, ...rest } = saved
    return from < 2 && colour !== undefined ? { ...rest, tint: colour } : saved
  }
} satisfies Partial<Extension>
```

- It runs **once, when Kothar starts**, before the extension is used, if the saved version is older than
  `settingsVersion`.
- It's called with the **saved values as stored**, with no defaults filled in: once for the global values (`{}` if none
  were saved), and once per space that has saved `spaceSettings`, with `spaceId` set.
- A **new install** starts at each core extension's `settingsVersion`, so it never migrates. That lets you change a
  default for new installs only: change `default`, raise `settingsVersion`, and have `migrateSettings` write the old
  default where none is saved, as Memory does for Notice rules:

  ```ts
  settingsVersion: 1,
  migrateSettings: (saved, from, { spaceId }) =>
    from >= 1 || spaceId !== undefined || 'learnedNotice' in saved ? saved : { ...saved, learnedNotice: true },
  ```
- What it returns replaces the saved values, and the new version is saved.
- If it throws, nothing is saved, the error shows on the extension's page in Settings, and it runs again at the next
  start.
- A value it leaves invalid still reads as the default.

`settingsVersion` and `migrateSettings` need `settings` in the manifest's `uses`.

## Offering one-off upgrades

When a new version of your extension wants to change the user's saved data once, such as sorting an old list into a
new layout, declare it in `upgrades`. Kothar never runs one on its own: it offers it, like its own app updates, and runs
it when the user clicks **Update**.

```ts
import type { Extension } from '@kothar/extension-api'

export default {
  upgrades: [
    {
      version: 1,
      title: 'Sort saved rules into topics',
      done: 'Saved rules sorted into topics',
      per: 'space',
      // Quick and read-only: is there anything to do here? Not once it has run, which left a backup.
      pending({ spaceId }, { host }) {
        const storage = host.chatStorage(spaceId!)
        return storage.read('rules.before-update.md') === undefined && (storage.read('rules.md') ?? '').includes('- ')
      },
      async run({ spaceId }, { host }) {
        const storage = host.chatStorage(spaceId!)
        const text = storage.read('rules.md') ?? ''
        storage.write('rules.before-update.md', text) // a backup, for undo
        storage.write('rules.md', text.split('\n').sort().join('\n'))
        return { changed: true }
      },
      undo({ spaceId }, { host }) {
        const storage = host.chatStorage(spaceId!)
        storage.write('rules.md', storage.read('rules.before-update.md') ?? '')
      },
    },
  ],
} satisfies Partial<Extension>
```

- While a version waits, the top of the extension's sidebar tab says **Update available:** and its `title`, with
  **Update** and **Not now**. The extension's page in Settings has an **Updates** section with the same line and an
  **Update** button, shaped like Settings → General → Updates.
- **Not now** hides the tab's notice for that version only; a later version is offered again. Settings keeps **Update**
  until it has run, so the choice is never lost.
- **Update** runs every waiting version, in version order, once per place: once for all of Kothar, or with
  `per: 'space'` once in each space, with `spaceId` set. Each place is recorded as done as it finishes, in
  plain files: `extensions/<id>/upgrades.json` in the main folder, and `chats/<space id>/<id>/upgrades.json` per space.
- `pending` says whether a place has anything to do. Leave it out and every place counts. Keep it quick and synchronous,
  with no model calls: it's asked whenever Settings draws. A place with nothing to do is still marked done on Update.
- Make `pending` say no once the upgrade has run. If Kothar's record of what's done is ever damaged, `pending` alone
  decides whether it's offered again; an upgrade without one isn't.
- A space made after a version shipped starts with it done.
- `run` may take a while and call `host.complete`: the user asked for it. Keep a backup of what it changes. Return
  `{ changed: false }` when it found nothing to change. `progress(text)` shows a short line while it runs; for
  `per: 'space'` Kothar shows which space it's on until you say otherwise.
- Once it ran, the notice says **Updated:** and the `done` line, with **Undo** (when every version that changed something
  has an `undo`) and **OK**. Undo calls `undo` in each place that changed, newest version first. Once a window has shown
  it, the notice goes at the next start; the versions stay done either way.
- If `run` throws, the places it finished stay done, and it's tried again after 30 seconds and then 2 minutes, across a
  restart too. After that the notice shows the error with **Try again**. Kothar works as usual meanwhile.
- Nothing is offered while the extension is off.
- `upgrades` needs `settings` in the manifest's `uses`.

## Setup

A `setup` checks for something the extension needs, such as a program, and installs it if it's missing. Kothar shows the
setup on the extension's page in Settings: the description, whether it's ready, an **Install** button when it isn't, and
a progress bar while it installs.

You also hear of it without opening Settings. Once you turn the extension on and Kothar has checked it, a small question
says what else it needs, with **Download** and **Not now**. Until it's ready it has a card in the Inbox, in a group of its
own under the cards agents wait on. The card shows the download's progress, or why it failed with **Try again**. **Not
now** hides it until an agent needs it. Nothing downloads until you click.

```ts
import type { Extension } from '@kothar/extension-api'

const formatter: Extension = {
  id: 'formatter',
  name: 'Formatter',
  description: 'Gives agents a formatter.',
  enabledByDefault: false,
  setup: {
    description: 'Needs the dprint command. Install downloads it with npm.',
    summary: 'dprint, about 20 MB',
    async check(run) {
      const { code } = await run('dprint', ['--version'])
      return code === 0 ? { ready: true, message: 'dprint is installed' } : { ready: false }
    },
    async install(run, report) {
      report({ text: 'Installing dprint…', progress: 0 })
      const { code, stderr } = await run('npm', ['install', '--global', 'dprint'], { timeoutMs: 5 * 60_000 })
      if (code !== 0) throw new Error(stderr.trim() || `npm exited with code ${code}`)
      report({ progress: 1 })
    },
  },
}

export default formatter
```

| Field | What it is |
|---|---|
| `description` | Text, or a function of the extension's values that returns text. |
| `summary` | Optional. What it downloads and how big, in a few words that follow "needs": `'yt-dlp and Whisper, about 300 MB'`. Text, or a function of the values. The question and the card use it; without it they say "needs an extra download" and show the description. |
| `check(run, values, { host })` | Returns `{ ready, message? }`. A throw counts as not ready, with the error shown. |
| `update(run, report, values, { host })` | Optional. Replaces what's installed with its newest version, when you click **Update**. Called as `install` is. See [below](#when-its-download-is-out-of-date). |
| `install(run, report, values, { host })` | Installs. Call `report({ text?, progress? })` as it goes; `progress` runs from 0 to 1. A throw shows as the install's error. |

How setup behaves:

- Kothar checks again after an install, and whenever one of the extension's settings changes. So a setup can depend on
  the settings.
- `run` here works like [`host.run`](host.md#run): it runs a command and resolves with `{ code, stdout, stderr }`.
- The user can cancel an install. After that, the next `run` call rejects with "Cancelled".
- The last argument is the extension's context, `{ values, host }`, as its other hooks get it. To install into a folder
  of the extension's own, use `host.storage.dir`; there's no need for an `onStart` just to learn it. Host calls need the
  same `uses` as anywhere else.

List `setup` in the manifest's `uses`.

### When an agent needs it

If your tool still runs without its download and only some calls fail, tell Kothar when one does, with
`host.setupNeeded({ reason: 'missing', message })`. Kothar checks the setup again, so a program deleted since is noticed
too, and shows the card if it isn't ready, even after **Not now**. `message` says what for in a few plain words, at most
160 characters. Call it again as often as you like: while the card shows, it does nothing.

```ts
import type { ExtensionTool } from '@kothar/extension-api'

declare function readVideo(url: string): Promise<string>
declare const installed: () => boolean

const tool: ExtensionTool = {
  name: 'read_video',
  description: 'Reads a video.',
  inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  offered: () => true,
  async run({ url }, { host }) {
    if (!installed()) {
      host.setupNeeded?.({ reason: 'missing', message: 'An agent tried to read a video.' })
      return "The video reader isn't installed yet. The user can download it from Kothar's Inbox."
    }
    return readVideo(String(url))
  },
}

export default tool
```

### When its download is out of date

A program that follows other people's sites stops working when they change. When yours fails in a way a newer version
often fixes, say so with `host.setupNeeded({ reason: 'outdated', name, message })`. Its card then says "yt-dlp may be out
of date", with **Update**, which calls `setup.update(run, report, values, { host })`. Without an `update`, it runs
`install`.

```ts
import type { ExtensionHost, ExtensionSetup } from '@kothar/extension-api'

declare function downloadNewest(dir: string, report: (update: { text?: string; progress?: number }) => void): Promise<void>
declare const installed: (dir: string) => Promise<boolean>

export const setup: ExtensionSetup = {
  summary: 'yt-dlp, about 40 MB',
  description: 'For videos: yt-dlp. Web pages need nothing installed.',
  check: async (_run, _values, { host }) => ({ ready: await installed(host.storage.dir) }),
  install: (_run, report, _values, { host }) => downloadNewest(host.storage.dir, report),
  update: (_run, report, _values, { host }) => downloadNewest(host.storage.dir, report),
}

// Where the program's own error is read.
export function siteRefused(host: ExtensionHost) {
  host.setupNeeded?.({ reason: 'outdated', name: 'yt-dlp', message: 'YouTube refused a video.' })
}
```

- Say it only after a real failure. Never look for new versions in the background.
- Keep what's there working until the new version is in place: agents may use it during the update, and the extension's
  MCP servers keep running.
- Kothar ignores it for a day after a download or update: what's there is new, so the failure has another cause.
- An `update` that finds nothing newer just returns, and the card goes.

Kothar 0.6.2 and older don't have the call, so write `host.setupNeeded?.(…)`. An extension whose `mcpServers` are left out
until its setup is ready can't tell when an agent wanted them, so its card doesn't come back after **Not now** by itself;
call `setupNeeded` from a tool or command of its own if it has one.

## Needs

When the extension waits on something the user does outside Kothar, with nothing to install, such as pairing a browser
extension or signing in somewhere, return it from `needs`. While the extension is on, the text shows in amber
at the top of its page in Settings, above its settings, which say how to set it up. Return nothing once it works.

```ts
import type { Extension } from '@kothar/extension-api'

let connected = false // set by your connection code, which then calls host.refresh()

const extension: Extension = {
  id: 'my-browser',
  name: 'My browser',
  description: 'Drives your browser.',
  enabledByDefault: true,
  needs: () => (connected ? undefined : 'Needs the Chrome extension'),
}
```

Keep it quick and synchronous, and call `host.refresh()` when the answer changes, so the row updates. A `needs` that
throws counts as nothing needed. Say how to set it up on the extension's own page, such as in its
[settings view](#a-view-of-its-own). Browser uses it until the Kothar Chrome extension connects.

## Import from your setup

**Import from your setup…** (setup's Where do you want to start?, the New space dialog, ⌘P) brings what the user already has in other agent
apps into Kothar in one click. Engines report their own app's setup. An extension can take part in two ways:

- `findSetup` offers what it finds in an app that isn't one of Kothar's engines, before the user picks. Return a
  `SetupFound`: `source`, the app's name shown on each row (such as `'Cursor'`), its `mcpServers`, its `skills` folders
  (each with how many skills it holds), its recent project `folders` (each a `path` and when, `at`), its slash
  `commands` (offered as skills), and `projectServers`, a file a project folder may keep more servers in (such as
  `'.cursor/mcp.json'`). For `projectServers` the dialog shows an unticked **Also the servers in the projects you
  import** row, so project folders are read only on Import, and only the ones picked. Return nothing when the app
  isn't there. It's asked each time the dialog opens, so keep it read-only and quick. Read only config files under the
  home folder's own config folders (`~/.cursor`). Never read Documents, Desktop or Downloads here: macOS asks the user
  before an app reads those, and a list shouldn't set that prompt off.
- `importSetup` is called once when the user clicks **Import selected**. It gets everything picked: `mcpServers`,
  `skillFolders`, `commands`, and `projectFolders`, the picked project folders whose own servers the user ticked to
  bring too (empty otherwise). Take what's yours and return one short line for each thing done or left out, for the
  dialog's summary.

Servers found here are marked like an engine's (**Needs GITHUB_TOKEN**, **May ask you to sign in**, a program that
isn't installed). Kothar never writes to the other app's files, and neither should an extension.

```ts
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Extension } from '@kothar/extension-api'

const extension: Extension = {
  id: 'my-app-import',
  name: 'My app import',
  description: 'Offers My App’s MCP servers in Import from your setup.',
  enabledByDefault: false,
  findSetup: (context) => {
    const file = join(context.host.home, '.myapp', 'mcp.json')
    if (!existsSync(file)) return undefined
    const servers = (JSON.parse(readFileSync(file, 'utf8')).mcpServers ?? {}) as Record<string, { command: string; args?: string[] }>
    return {
      source: 'My App',
      mcpServers: Object.entries(servers).map(([name, s]) => ({ name, file, transport: 'stdio' as const, command: s.command, args: s.args ?? [] })),
    }
  },
  importSetup: (picked) => ({ done: [], skipped: picked.projectFolders.length ? ['My App keeps no project servers'] : [] }),
}
```
