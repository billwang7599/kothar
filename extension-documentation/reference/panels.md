# Panels and commands

## Panels

`panels` adds tabs to the right sidebar, or popups over the chat. Each sidebar has its tabs, which show a panel in the sidebar, and its launchers, which open a popup or a dock. The left sidebar's launchers sit right below **Home**; its tab bar (**Spaces** first, and fixed) shows only when a tab has been moved there, since a bar with one tab has nothing to pick. The right sidebar's tab bar hides the same way when it has one tab. Each sidebar shows them as a list or a row of icons, as the user picks in **Settings → Appearance → Sidebar navigation**. The Inbox isn't a panel: its row comes first on the left and opens in the main area, in the chat's place. The user can drag any other icon along its row or onto the other sidebar's row, or move it along its row with ⌥← and ⌥→ (Alt+← and Alt+→ off the Mac) while it has focus; it always stays among icons of its own kind, and the other icons slide aside to show where it will land. Tabs start on the right and launchers on the left; a panel can't choose its side, and a tab works the same in either. A panel's code runs in Kothar's core, not
in the window. It returns its UI as data, a **view**, and Kothar draws it with its own controls. So a panel looks like
the rest of Kothar in every theme, and runs no code in the window.

```ts
import type { Extension } from '@kothar/extension-api'

const counts = new Map<string, number>()

const counter: Extension = {
  id: 'counter',
  name: 'Counter',
  description: 'A tab that counts.',
  enabledByDefault: false,
  panels: [
    {
      id: 'counter',
      title: 'Counter',
      shown: (chat) => chat.extension === undefined, // not in an extension's own chat
      render(chat) {
        const count = counts.get(chat.id) ?? 0
        return {
          type: 'stack',
          children: [
            { type: 'heading', text: 'Counter' },
            { type: 'text', text: `${count} clicks`, tone: count > 9 ? 'accent' : 'normal' },
            {
              type: 'row',
              children: [
                { type: 'button', label: 'Add one', action: { name: 'add' }, variant: 'primary' },
                { type: 'button', label: 'Reset', action: { name: 'reset' }, disabled: count === 0 },
              ],
            },
          ],
        }
      },
      onAction(action, chat) {
        if (action.name === 'add') counts.set(chat.id, (counts.get(chat.id) ?? 0) + 1)
        if (action.name === 'reset') counts.delete(chat.id)
      },
    },
  ],
}

export default counter
```

A `ExtensionPanel` has:

| Field | What it is |
|---|---|
| `id` | The panel's id, unique within the extension. |
| `title` | The tab's name: its tooltip and accessible name, and the heading at the top of the panel while it's open. |
| `icon` | Optional. The panel's icon in the sidebars' rows of icons (a tab's, or a launcher's): any [icon](#icons), Kothar's or the extension's own. Without one, or with a name that's neither, the tab shows the title's first letter. |
| `shown(chat, context)` | Optional. Whether this chat gets the tab. Without it, every chat does. |
| `empty(chat, context)` | Optional, tabs only. `true` while the tab has nothing in it yet, such as a chat with no plan: its icon stays out of the sidebars' tabs until this says `false`. The tab still opens from **⌘P**, its shortcut and [`host.showPanel`](host.md), and its icon stays while it's open, so `render` should still say how to fill it. Without it, the icon always shows. Keep it quick: it's asked whenever `shown` is. |
| `render(chat, context)` | Returns the panel's view, or a promise of one. If it throws, the panel says **Couldn't show** and its title, with the error folded under **Details** and a **Retry** button. |
| `onAction(action, chat, context)` | Optional. Called when the user clicks something with an `action` in the panel. If it throws for a form's submit, the error shows in that form ([Forms](#forms)); otherwise it shows as a notice. |
| `onOpen(chat, context)` | Optional, popups and docks. The user opened the panel from its launcher or its keys: start where a fresh look starts, such as the list, rather than the item open last. Called before it draws; a throw shows as an error and the panel still draws. It isn't called when your extension opens the panel ([`host.showPanel`](host.md)), nor for a button's, a row's or a note's popup, whose action came first and picked what it shows. See [Opening fresh](#opening-fresh). |
| `placement` | Optional. `'tab'` (the default), `'popup'`: a large window over the chat, for work that wants room, such as notes (Esc closes it), or `'dock'`: a column beside the chat, for something to look at while the chat goes on, such as an artifact. Only one right-hand column shows at a time: while a dock is open, the right sidebar hides, and the right sidebar's toggle swaps the two (the dock keeps its scroll and drafts). Closing the dock brings the right sidebar back as the user left it. A dock is kept per chat. Or `'header'`: an icon-only button in the chat's header that opens the panel in a small popover under it (see [A header button](#a-header-button)). Whichever, it draws for the chat that's open, as a tab does. |
| `size` | Optional, popups only. `'full'` opens the popup filling the window but for a narrow margin, for one thing to use at full size, such as an artifact's page (**Expand**). It has no resize corner or **Fill the window** button, and Esc closes it, also when pressed inside a page frame that didn't use the key. Open it with a button's or a card button's `popup`. |
| `tab` | Optional, docks only. `false` keeps the dock out of the right sidebar's tabs, so it shows only when something opens it: [`host.showPanel`](host.md), a note, or a button in a [live card](#live-cards). For a document view, such as a report, that would only crowd the sidebar. |
| `shortcut` | Optional. Keys that open the panel out of the box, such as `'Mod+Shift+N'` (`Mod` is ⌘ on macOS, Ctrl elsewhere). A popup opens or closes; a tab shows in the sidebar it sits in, which opens. The user can change them in **Settings → Shortcuts**. Keys another shortcut already has, or that aren't a shortcut (no ⌘, ⌃ or ⌥), are left off. |
| `launcher` | Optional. `true` gives a popup or a tab-less dock a launcher in the left sidebar, right below **Home** (a named row, or an icon if the user picked **Icons**), that opens it. (A tab already has one.) In the Icons style the user can drag it along the row or onto the right sidebar's. |

When the panel redraws:

- When the user opens the tab, popup or dock (after `onOpen`, if they opened it from its launcher or keys).
- After each `onAction` finishes. Kothar waits for its promise, then calls `render` again.
- When the extension calls [`host.refresh(chatId)`](host.md#refresh). Call it when what the panel shows changes on its
  own, such as when a process prints output. `refresh` also asks `shown` and `empty` again, so a tab can appear or disappear.

List `panels` in the manifest's `uses`.

### Opening fresh

What a popup shows is yours to keep between opens, such as the item being read. When the user opens it from its
launcher or keys, they're starting over: `onOpen` is where to forget it, so the popup shows its list. A button's or a
row's `popup`, a note, and `host.showPanel` don't call it, so what they picked stays picked.

```ts
import type { ExtensionPanel } from '@kothar/extension-api'

// What each chat's popup has open.
const reading = new Map<string, string>()

const library: ExtensionPanel = {
  id: 'library',
  title: 'Library',
  placement: 'popup',
  launcher: true,
  render: (chat) => {
    const open = reading.get(chat.id)
    return {
      type: 'split',
      open: open !== undefined,
      side: { type: 'list', items: [{ key: 'a', label: 'A page', action: { name: 'read', value: 'a' } }] },
      main: open ? { type: 'text', text: open } : { type: 'empty', text: 'Pick a page' },
    }
  },
  onAction: (action, chat) => {
    if (action.name === 'read') reading.set(chat.id, String(action.value))
  },
  onOpen: (chat) => {
    reading.delete(chat.id)
  },
}
```

### Actions

An action is `{ name, value? }`. `name` is a string you choose; `value` is any JSON value. Buttons and list rows carry
one. The same action comes back to `onAction`. An [editor](#editor)'s actions also carry `key`, the editor the text was
typed in.

```ts
import type { ExtensionView } from '@kothar/extension-api'

const row: ExtensionView = {
  type: 'list',
  items: [{ key: 'web', label: 'web', action: { name: 'open', value: { id: 'web', tab: 'log' } } }],
}
```

### Views

A view is one of these, nested with `stack`, `row` and `card`:

| `type` | Fields | What it draws |
|---|---|---|
| `stack` | `children`, `gap?: 'tight' \| 'normal' \| 'relaxed' \| 'loose'`, `maxHeight?`, `header?`, `group?` | Children one under another, 4, 8, 12 or 20 px apart (`normal` when unset): `relaxed` between groups inside a section, `loose` between sections. With `maxHeight` (px), it's at most that tall: past it the children scroll inside, and the top and bottom edges fade where there's more to see. Use it for a list that can grow long in a narrow panel, such as a section's rules. `header`, on the stack a tab's `render` returns, holds buttons and menus drawn on the tab's title line, right-aligned; a button with an `icon` shows only the icon. Use it for actions about the whole tab, such as Refresh. `group` names the stack as one group of a tab: a quiet label in small mono capitals sits 8 px above its children, and each `section` in it draws as a soft filled card with no line above. Put groups in a stack with `gap: 'loose'`, so space alone tells them apart, as the Git tab does. |
| `row` | `children`, `justify?: 'start' \| 'between' \| 'end'` | Children side by side. With `between` and `markdown` first, the text wraps in the room the rest leaves, and the rest (a badge, a switch) stays on its first line. |
| `card` | `title`, `children`, `badges?`, `open?` | A titled card that folds. `open` says how it starts. |
| `heading` | `text`, `hint?`, `rename?` | A section heading. With `rename` (an action name), the name of what the panel shows, renamed in place: see [Renaming a heading](#renaming-a-heading). |
| `section` | `title`, `children`, `hint?`, `badges?`, `buttons?`, `open?`, `fold?`, `key?`, `goTo?`, `action?`, `popup?` | A flat part of a narrow panel, with a thin line above it: its title (with `hint` on hover) and `badges`, `buttons` at the end of its title line, then its children. It folds; `open` says how it starts, and a redraw that changes `open` folds or unfolds it, such as for a **Collapse all** button. With `fold`, the user folding or unfolding it sends that action with `value: { key, open }` (`key` defaults to the title), so you can keep `open` in step and know whether any is open. `goTo` scrolls the section's title to the top of the area it scrolls in, once per new value, such as a file picked from a list above a long run of diffs; send the same value again to leave it where the user scrolled. With `action`, the whole section is one button instead, a summary card: clicking anywhere on it (or Enter or Space once it has focus) sends the action, then opens the extension's popup panel `popup` if given, as a list row's `popup` does. It doesn't fold, its title wraps rather than being cut, and a › at the end of the title line says it opens something. Its children are drawn inside the button, so keep them to `text`, `badge` and `elapsed`; their own hints are dropped (put what they'd say in the section's `hint`), and `buttons` is ignored. The Git extension's Changes tab draws a card a checkout this way. |
| `text` | `text`, `tone?`, `mono?`, `small?`, `hint?`, `copy?`, `reveal?` | A line of text. With `copy`, a button beside it copies the text, such as a path. With `reveal`, a **Show in Finder** button shows the path the text is, by [`host.reveal`](host.md#reveal)'s rule: a path outside Kothar's folders shows an error when clicked. |
| `badge` | `text`, `tone?`, `hint?` | A small label. |
| `notice` | `tone` (`info`, `warning` or `error`), `text`, `busy?`, `since?`, `hint?`, `buttons?` | A notice boxed in with what it's about, drawn as Kothar's own: `info` for news or something under way, `warning` for something that needs the user, `error` for something that failed. Keep it to one short sentence, with at most one primary button in `buttons` (such as **Sign in** or **Try again**); buttons wrap under the words when narrow. `busy` swaps the tone's dot for pulsing dots, for waiting on something outside Kothar, such as the browser. `since` adds a live time after the words. A notice whose `tone` or `busy` changes rises in again, so stepping from one state to the next glides. The MCP servers extension draws its sign-in states this way. |
| `elapsed` | `since` (epoch ms), `tone?`, `mono?`, `small?`, `hint?` | A live time since that moment, such as an uptime. Kothar ticks it, so you needn't redraw. |
| `button` | `label`, `action`, `variant?: 'normal' \| 'primary' \| 'ghost'`, `disabled?`, `hint?`, `confirm?`, `pick?`, `icon?`, `pressed?`, `switch?`, `popup?`, `keys?` | A button. With `popup`, it also opens your popup panel with that id after sending its action. `keys` are those of the [Actions entry](#an-actions-entry-that-opens-a-popup) that does the same thing: the button shows them after its name on hover (only when the entry could have them) and doesn't take them itself. With `switch: true`, it's drawn as the standard on/off switch (see [On/off switches](#onoff-switches)). With `icon` (any [icon](#icons), such as `'refresh'`), it's drawn as that icon alone, a small square ghost button; `label` is its name for screen readers and its tooltip when there's no `hint`. A `pick` button ignores `icon`. With `pressed` (`true` or `false`) it's a toggle, such as a file's Read tick: screen readers hear whether it's on, and an icon toggle is drawn faint when off and in the accent colour when on. Name it for what a click does (**Mark as read** / **Mark as unread**). With `confirm: { text, body?, ok?, danger? }`, Kothar asks first in its own dialog and sends the action only if the user confirms. With `pick: { kind: 'folder' \| 'file', title? }`, it opens the system's picker and sends the action with `value`: the picked path (nothing if the user cancels). The picker is only in the desktop app; in a browser tab a pick button is drawn disabled, with **Needs the desktop app** on hover, so offer another way too, such as a form for a typed path. A menu entry with `pick` behaves the same. |
| `link` | `text`, `url` | A link. A web address opens in the browser. `kothar:settings/<page>#<anchor>` opens a Settings page; `kothar:marketplace/tool` and `kothar:marketplace/skill` open the Marketplace on its MCP servers or Skills list, and `kothar:marketplace/skill/<id>` on that skill (on the list if it's gone). A skill's id is lowercase letters, digits and dashes; a `kothar:` link of any other shape is plain text. A link only opens a page: it never installs, switches or changes anything. |
| `list` | `items`, `empty?`, `label?` | A list of rows. `empty` is shown when there are none. |
| `code` | `text`, `language?`, `maxLines?`, `follow?`, `lineNumbers?`, `fill?`, `goTo?` | Code or output. See below. With `goTo: { key, line }`, it scrolls that line (from 1) to the middle and marks it, moving past `maxLines` if it has to; each new `key` does it once. |
| `diff` | `key`, `text`, `comments?`, `comment?`, `remove?`, `maxLines?`, `fill?`, `open?`, `annotations?`, `annotationButton?`, `jump?`, `viewed?`, `goTo?` | A unified diff (git diff's text) the user can review and comment on. See below. |
| `divider` | none | A line. |
| `form` | `fields`, `submit`, `cancel?`, `key?`, `error?` | Text fields the user fills in. See below. |
| `empty` | `text`, `title?`, `action?` | A quiet placeholder, such as "No processes". See below. |
| `slider` | `label`, `value`, `min`, `max`, `action`, `steps?`, `hint?`, `under?`, `warn?`, `disabled?` | A number picked on a slider, as a row of its own: `label` with `hint` behind a small ⓘ, the `under` views below it (such as where the number comes from), and the slider with the number beside it. It snaps to `steps` (ascending; every whole number from `min` to `max` without them), placed evenly, so uneven steps give the low end more room. Letting go of the thumb, a click on the track or a key (arrows, Page Up/Down, Home/End) sends `{ name: action, value: number }`; nothing is sent while dragging. `warn` is a list of `{ from?, upTo?, text }`: the first whose range holds the value shows under the row in amber, and it follows the thumb before anything is sent. Say what a value costs in plain words, never a token count. Memory's **Messages in full** draws its row this way. |
| `segmented` | `label`, `value`, `action`, `options` | A segmented control: one of a few options chosen, for switching what a view shows or filtering it. See below. |
| `sort` | `value`, `direction`, `action`, `options` | How the list under it is ordered: a **Sort by** select and an arrow that flips the direction. See [Sort controls](#sort-controls). |
| `breadcrumb` | `label`, `items`, `up?` | Where a view is, as a folder path: **All › Research**, top first. The last item is where the view is now; the others are links that send their `action`. With `up`, a ← button before the path sends it, and in a popup so do Backspace and ⌘↑ while the keyboard isn't in a field. Leave `up` out at the top. See [Breadcrumbs](#breadcrumbs). |
| `switch` | `setting`, `label?`, `hint?`, `disabled?` | A switch for one of the extension's boolean `spaceSettings`. See below. |
| `picker` | `setting`, `label?`, `hint?`, `disabled?` | A picker for one of the extension's select `spaceSettings`. See below. |
| `split` | `side`, `main`, `open?`, `back?` | Two columns, for a popup: a narrow `side`, such as a list, and `main`, such as an editor. Each scrolls on its own. See below for a narrow window. |
| `search` | `action`, `key?`, `value?`, `placeholder?`, `label?`, `submit?`, `suggest?` | A search box. As the user types, it sends `{ name: action, value: text }` after a short pause. What's typed stays as the panel redraws; a new `key` starts over at `value`. Esc clears it. With `suggest` (a list of `{ prefix, options: { value, label?, count? }[] }`), typing a prefix such as `#` or `in:` opens a list of its options; ↑/↓ move and Enter or Tab puts one in as a chip. The text sent is the chips and the typed words joined by spaces. |
| `editor` | `key`, `text`, `change`, `links?`, `tags?`, `label?`, `placeholder?`, `autofocus?`, `width?`, `size?`, `fenced?` | A Markdown editor with live preview. See below. |
| `html` | `html`, `label`, `web?`, `height?`, `errors?`, `send?`, `theme?`, `libraries?` | A page of HTML, such as a chart an agent made, in a sandboxed frame. `theme` gives it Kothar's look. See below. |
| `file` | `chat`, `path`, `label` | A file on disk shown as it is, filling the room it's given: today a PDF, in the window's own PDF viewer. See [Files](#files). |
| `message` | `entry`, `author`, `at`, `text`, `buttons?`, `hint?` | A message of the panel's chat, quoted: `author` and its time (`at`, ISO) above `text`, drawn as Markdown and folded with **Show more** when long. Clicking it scrolls the chat to the message at `entry` in its log (loading older history first) and flashes it. `buttons` are small views beside the author line, such as an Unpin button. |
| `copy` | `text`, `label`, `hint?` | A button that copies `text` to the clipboard, such as a file's contents. |
| `download` | `text`, `filename`, `label`, `mimeType?`, `hint?` | A button that saves `text` as a file through the browser's download (a save dialog in the desktop app). `mimeType` defaults to `text/plain`. |
| `actions` | `items`, `label?` | The view's **Actions** button, reading Actions ⌘K: it opens a list of `items` (menu entries: `label`, `action`, `hint?`, `disabled?`, `checked?`, `danger?`, `confirm?`, `pick?`, `keys?`, `popup?`, or `{ type: 'divider' }`, or a Rename entry `{ label, rename }`: see [Renaming a heading](#renaming-a-heading)). Typing filters the list by name, each row shows its `keys`, ↵ runs the highlighted entry and Esc closes it. ⌘K opens it while focus is in its popup or dock (the first one there). Put everything but the view's one main action here; danger entries go last, under a divider. An entry's `keys`, such as `'Mod+Shift+C'`, run it while focus is in the popup or dock; they need Mod, Ctrl or Alt, and keys an app shortcut has or that edit text (⌘C, ⌘V, ⌘Z, ⌘A, ⌘⌫…) are left off. `label` names the list for screen readers, such as `'Actions for Plan.md'`. An entry's `popup` opens your popup panel with that id after its action is sent, as a button's does (see [An Actions entry that opens a popup](#an-actions-entry-that-opens-a-popup)); a `menu` entry's works the same. |

`hint` is a tooltip. Give one only where it earns it: a button of symbols or an icon (its name), a disabled button
whose reason isn't on screen, or a consequence that isn't obvious and doesn't fit the label. Don't repeat the label or
explain what's already beside it. A button whose label is only symbols, such as `‹` or `›`, takes its `hint` as its
name for screen readers ("Earlier version"), so give it one.

### Forms

A `form` takes text from the user, such as a note to save. Each field is
`{ name, label, value?, placeholder?, rows?, mono?, hint?, error?, autofocus? }`: `value` is its starting text, and `rows` above 1
makes it a multi-line box. `autofocus` puts the cursor in that field when the form first shows, such as the question of a
form the user just asked for; drawing the panel again doesn't take it back. Set it on one field at most. Kothar keeps what's typed in the window until the user submits, then sends your `onAction` the action
`{ name: submit.action, value: { [field name]: text } }`. `cancel: { label, action, confirm? }` adds a button that sends its action
as any button does. Its `confirm: { text, body?, ok?, danger? }` asks first, but only once a field differs from its
starting value: with nothing typed, the button acts at once. Esc on the form asks the same. A form whose `key` or starting values change starts over, so give an edit form the key of what it
edits.

**Errors** show by the form, not in a notice above the message box. If your `onAction` throws for a form's submit, Kothar
draws the panel again with the error's message above the form's buttons. Give the thrown error a `field` property
naming one of the fields, and the message shows under that field instead. What the user typed is kept, and a field's
error hides once they type in it. You can also set `error` on the form, or on a field, yourself.

```ts
import type { ExtensionAction } from '@kothar/extension-api'

function save(action: ExtensionAction) {
  const { name } = (action.value ?? {}) as { name?: string }
  if (!name?.trim()) throw Object.assign(new Error('A note needs a name.'), { field: 'name' })
}
```

```ts
import type { ExtensionView } from '@kothar/extension-api'

const newNote: ExtensionView = {
  type: 'form',
  key: 'new-note',
  fields: [
    { name: 'name', label: 'Name' },
    { name: 'body', label: 'Note', rows: 8, mono: true },
  ],
  submit: { label: 'Save', action: 'save' },
  cancel: { label: 'Cancel', action: { name: 'cancel' } },
}
```

A form can also come with its errors set, such as when a check runs before the form is drawn:

```ts
import type { ExtensionView } from '@kothar/extension-api'

const rename: ExtensionView = {
  type: 'form',
  key: 'rename-deploys',
  fields: [{ name: 'name', label: 'Name', value: 'deploys', error: 'A note called deploys already exists.' }],
  submit: { label: 'Rename', action: 'rename' },
  error: 'Nothing was renamed.',
}
```

### Empty states

An `empty` view is one quiet sentence. Give it a short `title` and the one thing to do about it as `action`, a
`button` view (drawn as a quiet button, whatever its `variant`):

```ts
import type { ExtensionView } from '@kothar/extension-api'

const noNotes: ExtensionView = {
  type: 'empty',
  title: 'No notes here yet',
  text: 'Write one, or import a folder of Markdown notes from Actions.',
  action: { type: 'button', label: 'New note', action: { name: 'new' } },
}
```

### Sort controls

Every library popup's side list (Research, Notes, Artifacts) has one `sort` view beside its search box, so a list
that can be ordered is ordered the same way everywhere. It draws **Sort by** with a select of `options`, and an arrow
whose hint names the direction (`asc` or `desc`, such as **Newest first** or **A to Z**). Picking an option or
flipping sends `{ name: action, value: { by, direction } }`; a newly picked option starts in its own `first`
direction. The extension sorts the rows itself and keeps the choice (in `host.storage`), so it can keep rows that always
lead, such as **This space**, on top, and sort a list it shows only part of. Put it in a `row` with the `search` view;
the box takes the room the sort leaves.

```ts
import type { ExtensionView } from '@kothar/extension-api'

const sort: ExtensionView = {
  type: 'row',
  children: [
    { type: 'search', action: 'search', placeholder: 'Search all research' },
    {
      type: 'sort',
      value: 'activity',
      direction: 'desc',
      action: 'sort-folders',
      options: [
        { value: 'activity', label: 'Last activity', asc: 'Oldest first', desc: 'Newest first', first: 'desc' },
        { value: 'name', label: 'Name', asc: 'A to Z', desc: 'Z to A', first: 'asc' },
      ],
    },
  ],
}
```

### Segmented controls

Use a `segmented` view for choices that switch or filter a view, such as **Preview / Code / Changes** or **All / This
space**, and keep `primary` buttons for the view's one real action. The chosen option is drawn pressed, and screen
readers hear each as a pressed or unpressed button. Picking another sends `{ name: action, value: option.value }`.
Each option is `{ value, label, hint?, disabled? }`; `label` names the group for screen readers.

```ts
import type { ExtensionView } from '@kothar/extension-api'

const show: ExtensionView = {
  type: 'segmented',
  label: 'Show',
  value: 'preview',
  action: 'tab',
  options: [
    { value: 'preview', label: 'Preview' },
    { value: 'code', label: 'Code' },
  ],
}
```

### Breadcrumbs

Use a `breadcrumb` for a popup that browses places one level deep, such as one space's items and, above them, every
space as a folder. Open on the place the user is in, and let **All** (or ← and Backspace / ⌘↑) go up:

```ts
import type { ExtensionView } from '@kothar/extension-api'

const path: ExtensionView = {
  type: 'breadcrumb',
  label: 'Note folders',
  items: [{ label: 'All', action: { name: 'folder', value: null } }, { label: 'Kothar' }],
  up: { name: 'folder', value: null },
}
```

At the top, list each place as a row with its count in `detail`, and give the breadcrumb a single item and no `up`.

### Splits in a narrow window

A `split` is side by side when there's room. When it's narrow (under about 560 px, a popup in a small window), set
`open` and it shows one pane at a time: with `open: true` (something is picked), `main` with a **Back** button above
it, named for `side`'s first heading when that's short (**‹ All research**); with `open: false`, only `side`. Back shows `side` again and sends `back`, if you give one, such as an action that
closes the open item. Picking a row in `side` shows `main` again. Without `open`, a narrow split shows `side` above
`main`. Kothar keeps where `main` was scrolled for each thing it has shown, so a report opened again comes back where it
was read to.

```ts
import type { ExtensionView } from '@kothar/extension-api'

const openNote: string | undefined = 'deploys'

const notes: ExtensionView = {
  type: 'split',
  open: openNote !== undefined,
  back: { name: 'close' },
  side: {
    type: 'list',
    items: [
      { key: 'deploys', label: 'Deploys', selected: openNote === 'deploys', action: { name: 'open', value: 'deploys' } },
    ],
  },
  main: openNote ? { type: 'text', text: `# ${openNote}` } : { type: 'empty', text: 'Pick a note' },
}
```

**Tones** colour text, badges and dots: `normal`, `muted`, `faint`, `accent`, `success`, `warning`, `error`. They follow
the user's theme.

**Code:** `language: 'diff'` colours added and removed lines. These languages get syntax colours, by name or file
extension: `javascript` (`js`, `mjs`, `cjs`), `jsx`, `typescript` (`ts`, `mts`, `cts`), `tsx`, `html` (`htm`, `svg`,
`xml`), `css`, `scss`, `sass`, `json`, `python` (`py`, `pyi`), `go` and `yaml` (`yml`). Others are shown plain, and so
is any text over 300,000 characters. For output that grows,
such as a log, set `follow: true`. Then `maxLines` keeps the last lines instead of the first, and the view stays
scrolled to the end as lines arrive, unless the user scrolls up.

### Diffs

A `diff` draws git diff's text with its lines coloured and numbered from the hunk headers, wrapping instead of
scrolling sideways. Each file's code gets syntax colours by its name's extension, from the same languages as a
[code view](#views), and where a removed line and the added line that replaced it still share at least half their text,
the words that changed are marked. With `comment`, the user can comment on a line or a range: saving sends
`{ name: comment, value: { start, end, text } }` (line indexes from 0, as `text.split('\n')` counts them), or
`{ id, text }` for an edit, and `remove` gets the id of one deleted. `comments` are drawn under their end line; a new
`key` drops a half-written one. **Esc** keeps what was typed on its line, marked Not saved, and **Cancel** drops it with
an **Undo**; your extension hears of a comment only once it's saved. Deleting a comment shows a toast with **Undo**,
which sends `comment` with `{ id, text }` of the deleted one: put it back where it was.

A long run of unchanged lines folds to one row, such as **⋯ 42 unchanged lines**, keeping three lines
beside each change; clicking the row, or Enter on it, opens it. A run with a comment in it stays open. So you can get
the diff with plenty of context (`git diff -U25`) and it still reads short.

With `goTo: { key, line }`, the diff scrolls the row of that line of the new file to the middle, opening its fold, and
marks it; if the diff doesn't show that line, it goes to the nearest one it does. Each new `key` does it once, so give
every jump its own, such as a counter.

With `open`, each line's number opens that line in the user's editor: it sends `{ name: open, value: { line } }`, the
line's number in the new file (for a removed line, the line after where it was). Call
[`host.openInEditor`](host.md#openineditor) from your `onAction` with the file's path and that line:

```ts
import type { Extension } from '@kothar/extension-api'

const DIFF = 'diff --git a/src/cart.ts b/src/cart.ts\n--- a/src/cart.ts\n+++ b/src/cart.ts\n@@ -1 +1 @@\n-old\n+new\n'

const extension: Extension = {
  id: 'review',
  name: 'Review',
  description: 'One diff to review, its lines opening in your editor.',
  enabledByDefault: false,
  panels: [
    {
      id: 'diff',
      title: 'Diff',
      render: () => ({ type: 'diff', key: 'cart', text: DIFF, open: 'edit' }),
      async onAction(action, chat, { host }) {
        if (action.name !== 'edit') return
        const line = (action.value as { line?: number } | null)?.line
        await host.openInEditor(chat.id, '/work/app/src/cart.ts', line)
      },
    },
  ],
}

export default extension
```

`annotations` are problems a checker found in the file, for a diff of one file. Each has a `line` (and an optional
`column`) in the new file, counted from 1, a `severity` (`'error'`, `'warning'` or `'info'`), a `message`, its
`source` (the tool, such as ESLint), and an optional `rule` and `id`. One is drawn under the line it names, its severity
shown as an icon and a word as well as a colour, with the tool and rule. One inside a folded run is counted on the fold's
row (**⋯ 22 unchanged lines · 1 problem**), and one on a line the diff doesn't show is listed under the diff, by its
line number, which opens it in the editor when the diff has `open`. Kothar leaves out malformed ones. With
`annotationButton` (`{ label, action, hint? }`), each annotation that has an `id` gets a small button sending
`{ name: action, value: id }`, such as to make it a review comment. **N** moves to the next annotation and **Shift+N** to
the one before, opening folds on the way; past the last (or before the first) it sends `{ name: jump, value: { by } }`,
`by` being 1 or -1, so you can open the next file with problems, whose diff then starts on its first (or last) one.

With `viewed`, **V** anywhere in the diff (outside a text field) sends `{ name: viewed }`, with no value, such as to
tick the file off as viewed, or untick it. Say so in the hint of the button that does the same.

Annotations go with the text they were found in: once the file changed, line numbers may have moved, so leave them out
rather than draw them under lines they may no longer belong to.

```ts
import type { Extension } from '@kothar/extension-api'

const DIFF = 'diff --git a/src/cart.ts b/src/cart.ts\n--- a/src/cart.ts\n+++ b/src/cart.ts\n@@ -1 +1 @@\n-old\n+new\n'

const extension: Extension = {
  id: 'lint-review',
  name: 'Lint review',
  description: 'One diff with the linter’s problems under their lines.',
  enabledByDefault: false,
  panels: [
    {
      id: 'diff',
      title: 'Diff',
      render: () => ({
        type: 'diff',
        key: 'cart',
        text: DIFF,
        annotations: [{ line: 1, column: 1, severity: 'error', message: 'Missing semicolon', source: 'ESLint', rule: 'semi', id: 'p1' }],
        annotationButton: { label: 'Comment', action: 'note-problem' },
      }),
      onAction(action, chat, { host }) {
        if (action.name === 'note-problem') host.note(chat.id, `Problem ${String(action.value)} noted`)
      },
    },
  ],
}

export default extension
```

From the keyboard the diff is one Tab stop: ↑ and ↓ move between lines and folds, Shift+↑ or Shift+↓ takes a range, C
or Enter starts a comment (Enter on a fold opens it), O opens the line in the editor, N and Shift+N move between annotations, ⌘Enter saves a comment, and Esc
backs out one step. A diff longer than 800 lines (or `maxLines`) shows the
first part with **Showing 800 of N lines · Show more**.

### Editor

An `editor` edits Markdown with a live preview, as Obsidian does. The text stays plain Markdown, but outside the line
being edited its marks are hidden and it's drawn as it reads: headings, bold, italics, code, quotes, lists and links.

- **Saving:** it sends `{ name: change, key, value: text }` with the whole text, a moment after the user stops typing,
  and when the editor loses focus or closes. `key` is the `key` of the editor it was typed in. Save by it, not by what's
  open: the last typing in one text can arrive after another has opened. `keep` and `paste` carry it too. An
  older Kothar doesn't send it, so fall back to what's open.
- **Starting over:** a new `key` starts over at `text`. With the same `key`, a new `text` (say, the file changed on
  disk) replaces the editor's only while the user has nothing unsent.
- **Links and tags:** `[[wikilinks]]` and `#tags` are drawn as links. With `links`, clicking one sends
  `{ name: links, value: target }`, where the target is the part before any `|` or `#`. With `tags`, clicking a tag
  sends `{ name: tags, value: tag }`, without the `#`. On the line being edited, ⌘-click (Ctrl-click elsewhere)
  follows them, so a plain click still places the cursor.
- **Width and size:** `width` sets how wide the text runs, as Obsidian's readable line length: `'narrow'` and
  `'medium'` keep it to a centred column of about 560 and 720 px, and `'full'` (or leaving it out) uses the whole
  width. `size` sets the text's size: `'small'`, `'normal'` or `'large'`, about 14, 15 and 17 px, scaled with the app's
  text size; headings grow with it. Without `size`, the editor uses the app's body size. Notes offers both as its
  Text width and Text size settings.
- **One code block:** with `fenced: true`, the text is one fenced code block (```` ```lang ```` on the first line,
  ```` ``` ```` on the last), such as a sheet of code, and only the code is the user's. The cursor stays between the
  fences: clicking below the text puts it at the end of the code, and Select all takes the code only. Typing can't
  reach a fence line (Backspace at the code's start does nothing), so what's typed always lands in the block. The
  fences stay in the text, and a `text` you send goes in as it is. A text that doesn't open with a fence edits as usual,
  so one editor can hold a plain sheet too.

```ts
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'

const note = { path: 'notes/deploys.md', body: '# Deploys\n\nShip on Fridays. See [[Checklist]]. #ops' }

const editor: ExtensionView = { type: 'editor', key: note.path, text: note.body, change: 'save', links: 'open-link', tags: 'filter-tag' }

// Saves each text under its own key, whichever note is open by now (an older Kothar sends no key).
function save(action: ExtensionAction, open: string, write: (path: string, text: string) => void) {
  if (action.name === 'save') write(action.key ?? open, String(action.value))
}

// A sheet of code: the cursor and typing stay inside the block.
const sheet: ExtensionView = { type: 'editor', key: 'sheet-1', text: '```python\n\n```', change: 'save', fenced: true }
```

### HTML

An `html` view draws a page of HTML in a frame, for things to look at or try, such as a chart, a mockup or a small app.
Its scripts run, but it can't reach Kothar:

- **Its own origin.** The frame is sandboxed with scripts only, so the page has an opaque origin. It can't read Kothar's
  window, storage, cookies or token, open windows or popups, submit forms or navigate Kothar, and the core refuses its
  connections.
- **No network.** A Content-Security-Policy goes in ahead of everything in the page, so nothing the page says loosens
  it. Scripts and styles load only inline, and images, fonts and media only as `data:` or `blob:` URLs. `fetch`, XHR,
  WebSockets and beacons are blocked.
- **`web: true`** also lets the page load scripts, styles, images, fonts and media from `https:` URLs, such as a chart
  library from a CDN. `fetch`, XHR and WebSockets stay blocked. Let the user choose this, say with a
  [switch](#switches-and-pickers).
- **It stays on its page.** Clicking a link never navigates the frame. An `http:` or `https:` link shows under the
  frame with **Open in browser** and **Dismiss**, and only the user's click opens it. `#fragment` and `javascript:`
  links work as usual. In the desktop app any other navigation of the frame (`location = …`, a meta refresh) is
  refused. In a browser tab Kothar can't stop that request, but it puts the page back when the frame loads again.

- **`send`: asking to send a message.** With `send: '<action>'`, the page gets `kothar.send(text)`. Kothar shows the
  text under the frame with **Send** and **Dismiss**, and only the user's **Send** passes it on, as the action named
  `send` with `value`: the text (trimmed, at most 2000 characters). The page can't press either button, and a newer
  request replaces an older one. What Send does is up to you, usually `host.send(chatId, value)`. This is how an
  inline widget, such as a picker an agent made, answers back in the chat.

Without a `height`, the frame takes the room it's given, such as the main column of a popup's `split`, and the stacks
around it grow to give it that room. `label` names the frame for screen readers.

```ts
import type { ExtensionView } from '@kothar/extension-api'

const page = '<h1>Sales</h1><canvas id="chart"></canvas>'

const chart: ExtensionView = { type: 'html', html: page, label: 'Sales chart' }
```

```ts
import type { ExtensionView } from '@kothar/extension-api'

const picker = `<button onclick="kothar.send('Use the blue theme')">Blue</button>
<button onclick="kothar.send('Use the green theme')">Green</button>`

// In the note view's (or panel's) onAction: if (action.name === 'pick') context.host.send(chat.id, String(action.value))
const themes: ExtensionView = { type: 'html', html: picker, label: 'Theme picker', height: 120, send: 'pick' }
```

#### Make a custom page look native

Most of the time you don't need a page: Kothar's own views (rows, buttons, switches, tabs, icons) already look right,
and you only say what goes where. When you do want a page of your own, `theme: true` makes it look like the rest of
Kothar for free, so you can spend your time on what it does:

- **Kothar's look, live.** The page gets the user's theme as CSS variables: colours (`--k-bg`, `--k-panel`,
  `--k-raised`, `--k-hover`, `--k-border`, `--k-text`, `--k-muted`, `--k-faint`, `--k-accent`, `--k-on-accent`,
  `--k-green`, `--k-amber`, `--k-red`), fonts (`--k-font`, `--k-mono`), sizes (`--k-text-xs`, `--k-text-sm`,
  `--k-text-ui`, `--k-text-body`), radii (`--k-radius-sm`, `--k-radius`, `--k-radius-lg`, `--k-radius-xl`), shadows
  (`--k-shadow-sunken`, `--k-shadow-raised`, `--k-shadow-floating`, `--k-shadow-overlay`), motion (`--k-ease`,
  `--k-fast`, `--k-base`), control height (`--k-control`), spacing (`--k-space-1` to `--k-space-6`: 4, 8, 12, 16, 20
  and 24 px) and weights (`--k-weight-regular`, `-medium`, `-semibold`, `-bold`, `-heavy`, which follow the user's
  font weight). They change with the
  user's theme, scheme and font while the page stays open; it isn't reloaded.
- **Plain HTML already looks native.** Text, headings, links, buttons, fields, checkboxes, tables, code, rules,
  scrollbars and focus rings are drawn in Kothar's style, in its fonts, which load offline.
- **Ready-made pieces.** A few classes match Kothar's own components:

| Class | What it draws |
|---|---|
| `k-primary`, `k-ghost`, `k-danger` | Button variants (a plain `<button>` is Kothar's default button) |
| `k-small`, `k-icon-button` | A small button, a square one for an icon alone (give it an `aria-label`) |
| `k-button` | A link (`<a>`) drawn as a button |
| `k-switch` | On an `<input type="checkbox" role="switch">`: Kothar's switch |
| `k-card` | A group of rows or any content, as a Settings group |
| `k-row`, `k-row-text`, `k-row-title`, `k-row-subtitle` | A row: a title with a muted subtitle, and anything at its end |
| `k-badge`, with `k-accent`, `k-green`, `k-amber` or `k-red` | A short word beside a name, in mono capitals |
| `k-empty` | An empty state: an icon, a `<strong>` title and a `<p>` under it |
| `k-label` | A section label, Kothar's mono kicker |
| `k-icon` with `data-icon="<name>"` | Any of [Kothar's icons](#icons), in the text's colour |

- **React pages** (`libraries: ['react']`) can import the same pieces: `import { Badge, Button, Card, Empty, Icon,
  Label, Row, Switch } from 'kothar'`. `Button` takes `variant` (`default`, `primary`, `ghost`, `danger`), `size`
  (`normal`, `small`, `icon`), `icon` and `label`; `Row` takes `title`, `subtitle` and `icon`, with its children at its
  end; `Switch` takes `checked`, `onChange(checked)` and `label`; `Badge` takes `tone`; `Empty` takes `icon` and
  `title`; `Icon` takes `name`, `size` and `label`. Every one passes `className` and other props through.
- **Tailwind pages** (`libraries: ['tailwind']`) get the tokens as Tailwind's theme, beside its own palette:
  `bg-panel`, `text-muted`, `border-border`, `bg-accent`, `text-on-accent`, `font-sans`, `font-mono`, `text-ui`,
  `rounded-kothar`, `shadow-raised` and so on. A plain `<button>` still looks like Kothar's; utilities win over it.
- **Your CSS always wins.** Kothar's styles sit in a cascade layer of their own and add no specificity, so any rule of
  yours beats them, however simple. Tune a piece with your own class or `style`, or set a variable (such as
  `--k-accent`) on `:root` or on one element. What you can't do is restyle Kothar outside your page.

Without `theme`, a page draws on white, like a page in a browser, and gets none of this. Leave it off for a page with a
design of its own that shouldn't follow the theme, such as a mockup of another app.

```ts
import type { ExtensionView } from '@kothar/extension-api'

const page = `<span class="k-label">Deploys</span>
<div class="k-card">
  <div class="k-row">
    <span class="k-icon" data-icon="globe"></span>
    <div class="k-row-text">
      <span class="k-row-title">Production</span>
      <span class="k-row-subtitle">Deployed 12 minutes ago</span>
    </div>
    <span class="k-badge k-green">Live</span>
  </div>
  <div class="k-row">
    <div class="k-row-text">
      <span class="k-row-title">Deploy on every merge</span>
      <span class="k-row-subtitle">Runs after the checks pass</span>
    </div>
    <input type="checkbox" role="switch" class="k-switch" aria-label="Deploy on every merge" checked>
  </div>
</div>
<p><button class="k-primary" onclick="kothar.send('Deploy main now')">Deploy now</button> <button class="k-ghost">Logs</button></p>
<style>.k-card { max-width: 480px }</style>`

const deploys: ExtensionView = { type: 'html', html: page, label: 'Deploys', theme: true, send: 'deploy' }
```

```ts
import type { ExtensionView } from '@kothar/extension-api'

const component = `<div id="root"></div>
<script type="text/jsx">
import { useState } from 'react'
import { Button, Card, Row, Switch } from 'kothar'

export default function Settings() {
  const [on, setOn] = useState(true)
  return (
    <Card>
      <Row title="Deploy on every merge" subtitle="Runs after the checks pass">
        <Switch checked={on} onChange={setOn} label="Deploy on every merge" />
      </Row>
      <Row title="Production" icon="globe">
        <Button size="small" icon="bolt">Redeploy</Button>
      </Row>
    </Card>
  )
}
</script>`

const settings: ExtensionView = { type: 'html', html: component, label: 'Deploy settings', theme: true, libraries: ['react'] }
```

### Files

A `file` view shows a file where it is, nothing copied: change the file and the view shows the change. Today only PDFs
(`.pdf`) are drawn, in the window's own PDF viewer; any other kind says there's no preview.

- `chat` is the chat whose places the file is in: its folders, work folder and checkouts, the same places a file link
  in that chat may point to. Kothar serves the file from there only (through symlinks), with the window's token, and
  draws nothing for a path outside them or a file that's gone.
- `label` names the frame for screen readers.

The Artifacts extension uses it for PDFs a space's agents made. Pair it with a `text` of the path with `reveal`, and
a button that opens it in the user's default app (for example with `host.run('open', [path])` on macOS).

```ts
import type { ExtensionView } from '@kothar/extension-api'

// chat.id: the panel's chat, or the space the file belongs to.
declare const chat: { id: string }
const report: ExtensionView = { type: 'file', chat: chat.id, path: '/Users/me/work/report.pdf', label: 'report.pdf' }
```

### Switches and pickers

A `switch` or `picker` shows one of the extension's [settings per space](settings.md#settings-per-space) for the panel's
space (a subagent's panel shows its space's). Name the setting's `key` in `setting`; `label` defaults to the setting's
label.

- Kothar fills in the current value and a picker's options. You don't set them.
- When the user changes one, Kothar checks and saves the value and draws the panel again. No `onAction` is needed.
- A `switch` needs a `boolean` setting and a `picker` a `select` one. Naming anything else shows an error in place of
  the panel.

### On/off switches

A `button` view, or a list row's `button`, with `switch: true` is drawn as the on/off switch Settings uses. Use it to
turn something on or off for the extension's own reasons (a per-chat choice, one server), where a `switch` view's
space setting doesn't fit.

- `pressed` is on (absent counts as off), `label` names it for screen readers, and `hint` is its tooltip.
- A click (or Space) sends `action`, after `confirm` if given. Draw the panel again with the new `pressed`.
- Only the switch toggles. Put it at the end of a row or in a section's `buttons`, and let a click on the row itself do
  something else, such as opening the thing's options or folding the section. The switch's clicks never reach the row.
- `icon`, `variant`, `pick` and `popup` are ignored.

```ts
import type { ExtensionView } from '@kothar/extension-api'

const on = true
export const learned: ExtensionView = {
  type: 'section',
  title: 'Learned',
  buttons: [
    { type: 'button', label: 'Learned', switch: true, pressed: on, hint: 'Send Learned to this chat', action: { name: 'learned-switch', value: !on } },
  ],
  // Past 240 px, the rules scroll inside the section.
  children: [{ type: 'stack', maxHeight: 240, children: [{ type: 'text', text: 'Always run the tests' }] }],
}
```

### List rows

A `list` with `reorder` (an action name) lets the user move its rows. Each row gets a grip at its start to drag it
by, and the other rows slide out of the way; ⌥↑ / ⌥↓ (Alt elsewhere) move the focused row. When a row lands somewhere
new, the panel gets that action with `value` the rows' keys in their new order, top first. Save it and draw the list
in that order, as the Bookmarks extension does.

A `list` with `rename` (an action name) lets the user rename the rows that have a `rename` field. A pencil over the
row's end (shown on hover or keyboard focus in place of its `detail`; a row without one keeps room for it), Rename on a right-click,
or F2 on the row turns its label into a text field in place, starting with `rename.value` (the name the user gave it,
`''` for none), with `rename.placeholder` greyed in it while it's empty. Enter, or clicking away, sends the action with
`value` `{ key, text }`, `text` trimmed (`''` when the user cleared it: go back to the row's own words); Esc puts the
row back unchanged. An unchanged name sends nothing. Keys typed in the field never move or open the row. Lists without
`rename` never offer it. It's the same field Kothar renames spaces and groups with.

A `list` with `grouped: true` is drawn as a Settings group, for a list of named switches (rows whose `button` has
`switch`): thin lines between the rows, inset to where the text starts; one hover wash that spans each whole row, name
to switch, and glides from row to row; and at most 480 px wide, so a switch never sits far from its name on a wide
panel. A row's `description` reads as its subtitle. As anywhere, only the switch toggles; the row's name doesn't. The
Notes extension draws a note's "Shared with" list this way.

### Renaming a heading

A `heading` with `rename` (an action name) is the name of what the panel shows, such as the note or artifact open in a
popup, and the user renames it in place, as in Finder, with no form. F2 on the heading (it takes keyboard focus), a
double-click on it, or a menu or Actions entry `{ label: 'Rename', rename }` naming the same action turns the heading
into a text field where it stood, as big and bold, with the name selected. Enter, or clicking away, sends the action
with `value` the new name, trimmed. Esc, an unchanged name or an empty one sends nothing. Enter or Esc puts focus back
on the heading. Save the name and draw the heading again; if it can't be saved, show why in a line under it. Give
`rename` only to a heading whose click does nothing else. It's the same field list rows, spaces and groups rename with.

```ts
import type { ExtensionView } from '@kothar/extension-api'

const name = 'Launch plan'
// onAction gets { name: 'rename-open', value: 'the new name' }.
export const header: ExtensionView = {
  type: 'row',
  justify: 'between',
  children: [
    { type: 'heading', text: name, rename: 'rename-open' },
    { type: 'menu', label: `More for ${name}`, items: [{ label: 'Rename', rename: 'rename-open' }] },
  ],
}
```

### An Actions entry that opens a popup

An Actions (or `menu`) entry with `popup` sends its action, then opens your popup panel with that id, as a button's
`popup` does. Give it `keys` and they open the popup too, while focus is in the popup or dock the Actions are in. When
an icon button does the same thing, give it the same `keys`: it shows them on hover, so the user learns them. The
Artifacts extension's **Expand** works this way, on ⌘⇧F (Ctrl+Shift+F off macOS).

```ts
import type { ExtensionView } from '@kothar/extension-api'

const at = { slug: 'lesson', version: 2 }
// onAction gets { name: 'expand', value: at }, then the 'page' popup (size: 'full') opens and draws it.
export const header: ExtensionView = {
  type: 'row',
  children: [
    { type: 'button', label: 'Expand', icon: 'maximize', action: { name: 'expand', value: at }, popup: 'page', keys: 'Mod+Shift+F' },
    {
      type: 'actions',
      label: 'Actions for Lesson',
      items: [{ label: 'Expand', action: { name: 'expand', value: at }, popup: 'page', keys: 'Mod+Shift+F' }],
    },
  ],
}
```

Each item in a `list` has:

| Field | What it is |
|---|---|
| `key` | Unique within the list. |
| `label` | The row's main text. It's cut to one line when the row is short of room, whole on hover. |
| `wrap` | The label wraps onto as many lines as it needs instead, for rows that are prose, such as a plan's steps. |
| `oneLine` | One line, for a short list of places such as bookmarks: the label is cut with … after the last whole word that fits (whole on hover), and `detail` stays whole beside it at any width. |
| `detail` | A second, quieter column, for something short such as a count. The label wins: the detail takes at most about a third of the row, and in a row under about 360 px it goes under the label instead. |
| `since` | A live time since this moment (epoch ms), shown in place of `detail`, such as `5s`, `2m 5s` or `1h 2m`. |
| `mono` | Show the label in a monospace font. |
| `badges` | `{ text, tone?, hint? }[]` |
| `dot` | A status dot before the label, in a tone. |
| `link` | `{ text, url }`: a link at the end of the row, apart from its action. |
| `button` | `{ label, action, hint?, icon?, pressed?, switch? }`: a small button at the end of the row, apart from its action. `icon`, `pressed` and `switch` work as on a `button` view: an icon alone, a toggle that's faint when off and accent when on, or the standard on/off switch. |
| `rename` | `{ value, placeholder? }`: the row can be renamed in place, in a list with `rename` (see above). `value` is the name the user gave it (`''` for none), `placeholder` what the row says without one. |
| `selected` | Show the row as the open one: raised, with an accent edge on its left. Hovered rows only get a lighter wash. |
| `action` | Clicking the row sends this action. |
| `url` | Clicking the row opens this `kothar:` link instead, as a [`link`](#views)'s does, such as `kothar:marketplace/skill/<id>` for a row that stands for one skill. Its `button` (a switch, say) stays apart. |
| `hint` | Shown on hover. When the row's label, detail or description is cut short, its tooltip starts with them, whole, with or without a hint. |

```ts
import type { ExtensionView } from '@kothar/extension-api'

const startedAt = Date.now()

const processes: ExtensionView = {
  type: 'list',
  label: 'Processes',
  empty: 'Nothing running',
  items: [
    {
      key: 'web',
      label: 'npm run dev',
      mono: true,
      dot: 'success',
      since: startedAt,
      badges: [{ text: ':5173', tone: 'accent' }],
      link: { text: 'Open', url: 'http://localhost:5173' },
      action: { name: 'open', value: 'web' },
    },
  ],
}

const steps: ExtensionView = {
  type: 'list',
  label: 'Steps',
  items: [{ key: '1', label: 'Move the settings page into its own file, and keep its tests passing', wrap: true }],
}
```

## A header button

`placement: 'header'` puts a panel behind one icon-only button in the chat's header. A click opens
the panel in a small popover under the button (about 380 px wide), and Esc or a click outside closes it. Use it for a
short list about the open chat that the user reaches for now and then, such as the Bookmarks extension.

- Give it an `icon`: the button is only the icon, and its `title` is its name for screen readers and on hover.
- It has no tab, launcher or keys of its own (`shortcut` and `launcher` are ignored), and no command in ⌘K.
- It asks for the view each time it opens, and redraws on `host.refresh` while open, as a tab does.
- A row that jumps to a message (its action calls [`host.openChat(chatId, { entry })`](host.md), or a `message` view
  is clicked) closes the popover, so the message shows.
- [`host.showPanel`](host.md) and `host.closePanel` leave it alone: only the user opens it.

```ts
panels: [
  {
    id: 'list',
    title: 'Bookmarks',
    icon: 'bookmark',
    placement: 'header',
    render: () => ({ type: 'list', label: 'Bookmarks', items: [] }),
  },
],
```

## Opening file links

A path an agent or the user writes in a chat (`src/cart.ts:42`, or a Markdown link to a file) becomes a link once
Kothar finds it in the chat's folders, checkouts or work folder. A click opens it in the user's editor, unless an
extension that's on for the chat shows files itself: give it a `fileOpener`, and a plain click (or Enter) sends the file
to it and opens one of its popup panels. The link's hint and menu say your `label`; the menu still offers the editor,
and ⌘-click shows the file in Finder. Git uses this to open a file in Changes: its diff if it changed, else the file.

| Field | What it's for |
|---|---|
| `label` | What a click does, for the link's hint and menu, such as `'Open in Changes'`. |
| `panel` | The popup panel (`placement: 'popup'`) the file shows in. |
| `shown?(chat, context)` | Whether this chat's links open here; without it, every chat's do. Keep it quick. |
| `open(file, chat, context)` | Sets what the panel shows for `file` (`{ path, line?, col? }`, the path absolute and inside the chat's places), before the popup opens, or draws again if it's open. Return `false` to leave the file to the editor, such as one outside any repo; an error does the same and shows. |

The first extension in load order whose `fileOpener` and panel are both offered for the chat takes the clicks.

```ts
import type { Extension } from '@kothar/extension-api'
import { readFileSync } from 'node:fs'

const shown = new Map<string, { path: string; line?: number; n: number }>()
let opened = 0

const extension: Extension = {
  id: 'peek',
  name: 'Peek',
  description: 'Opens linked files in a popup, at their line.',
  enabledByDefault: false,
  panels: [
    {
      id: 'file',
      title: 'File',
      placement: 'popup',
      render(chat) {
        const file = shown.get(chat.id)
        if (!file) return { type: 'empty', text: 'No file open' }
        const goTo = file.line ? { key: String(file.n), line: file.line } : undefined
        return { type: 'code', text: readFileSync(file.path, 'utf8'), lineNumbers: true, fill: true, ...(goTo && { goTo }) }
      },
    },
  ],
  fileOpener: {
    label: 'Open in Peek',
    panel: 'file',
    open(file, chat) {
      if (!file.path.endsWith('.md')) return false
      shown.set(chat.id, { path: file.path, ...(file.line && { line: file.line }), n: ++opened })
      return true
    },
  },
}
```

## A Marketplace tab

The Marketplace sorts what can be added into Extensions, MCP servers, Themes and Skills. Kothar installs extensions and
themes itself. The MCP servers and Skills tabs come from extensions: `marketplace` fills one of those tabs (`kind:
'tool'` is the MCP servers tab). MCP servers fills its tab from its catalog, and Skills fills Skills from your library and a small catalog of its own. These tabs open even while
the Marketplace's switch is off; then `items` gets no Marketplace listings (`listed` is empty), so list what comes with your extension
and what the user has. The tab lists rows, and the picked row's pane is a
[view](#views) the extension draws, so it can add the row however it needs to. That could be a form for a key, a
sign-in, or a file to read first.

```ts
import type { Extension } from '@kothar/extension-api'

const added = new Set<string>()

export default {
  marketplace: {
    kind: 'tool',
    empty: 'Nothing to add yet.',
    items: (listed) => [
      { id: 'weather', name: 'Weather', description: 'Forecasts', installed: added.has('weather') },
      // Added, but it can't run: the row says why, and Uninstall still removes it.
      { id: 'tides', name: 'Tides', installed: true, error: 'Its config has no address. Add one, or uninstall it.' },
      ...listed.map((entry) => ({ id: entry.id, name: entry.name, author: entry.author, installed: added.has(entry.id) })),
    ],
    render: (item) =>
      added.has(item)
        ? { type: 'text', text: 'Added. Chats get it from their next message.' }
        : { type: 'button', label: 'Add', variant: 'primary', action: { name: 'add' } },
    onAction(action, item) {
      if (action.name === 'add') added.add(item)
    },
    uninstall(item) {
      added.delete(item)
    },
  },
} satisfies Partial<Extension>
```

- `kind` is `'tool'` or `'skill'`: the tab it fills.
- `items(listed, context)` returns the rows (`ExtensionMarketItem`): `id`, `name`, and optionally `description`,
  `author`, `installed`, `off` (installed but switched off: the composer's `/` picker leaves such a skill out),
  `error` (installed but unusable, and why, such as a skill whose `SKILL.md` doesn't parse: the row shows it in red in
  place of its description, the pane shows it above your view, and `/` leaves it out), `removable: false` (installed,
  but not yours to remove, such as a skill read from a folder the user linked: the pane shows no **Uninstall**, so
  offer what you can do instead in your view) and a `badge`. It's synchronous, so keep it quick. `listed` is what the Marketplace's own
  catalog lists of this kind (`ExtensionMarketListing`: `id`, `name`, `author`, `description`, `repo`, and a skill's
  `path` in the repo or a tool's `server`), so a catalog entry can be offered without a release of its own.
- `render(item, context)` draws the picked row's pane, below the name, its state and Uninstall, which Kothar draws. It
  may be async, for something read over the network first.
- `onAction(action, item, context)` gets the pane's actions. Kothar draws the pane and the rows again afterwards, and
  whenever you call `host.refresh()` without a chat.
- `uninstall(item, context)` backs the Marketplace's own **Uninstall** button, shown on installed rows that aren't
  `removable: false`. Kothar asks the user first. Leave it out if the pane has its own way to remove the row.
- `empty` is what the tab says when `items` returns nothing, such as where else to add some.
- `add` (`{ label, item, hint? }`) puts a primary button, such as **+ Add skill**, at the top of the tab's list, for
  adding something that isn't a row: writing one, or importing from a folder or a link. Pressing it shows
  `render(item)` in the pane, and the pane's actions reach `onAction` with that `item`, as a row's do. Pick an `item`
  no row can have (Skills uses `+add`); while a row has it, the button doesn't show. When an action there leaves a new
  row `installed`, the Marketplace picks that row, so the user sees what they added. `hint` is the button's tooltip.
- The tab lists installed rows first, under **Installed**, then the rest under **Available**.
- While the extension is off, its tab says so and offers to turn it on. Kothar asks for the rows each time the
  Marketplace opens.

`marketplace` needs `panels` listed in the manifest's `uses`.

## Commands

`commands` adds actions for the open chat to the command palette (⌘K). A command is an entry with a label. It runs your code and shows
nothing of its own.

```ts
import type { Extension } from '@kothar/extension-api'

const summarize: Extension = {
  id: 'summarize',
  name: 'Summarize',
  description: 'A command that asks the agent for a summary.',
  enabledByDefault: false,
  commands: [
    {
      id: 'summarize',
      label: 'Summarize this chat',
      hint: 'Sends a message asking the agent to summarize the chat so far.',
      shown: (chat) => !chat.worker, // leads, not subagents
      run(chat, { host }) {
        host.send(chat.id, 'Summarize this chat so far in five bullet points.')
      },
    },
  ],
}

export default summarize
```

| Field | What it is |
|---|---|
| `id` | Unique within the extension. |
| `label` | Its name in the command palette. |
| `hint` | Optional. Shown on hover. |
| `shown(chat, context)` | Optional. Whether this chat gets the command. Asked again on [`host.refresh`](host.md#refresh). |
| `run(chat, context)` | Runs when the user picks it. A throw or rejection shows as an error. |

List `commands` in the manifest's `uses`. This example also calls `host.send`, so it lists `sendMessages` too.

## Status line

`statusLine` returns one short line about what your extension does for a chat. Memory uses it to say which mode a
chat's memory is in and how many older messages are summarized. Kothar doesn't show it anywhere at the moment: it was
shown in the chat's Context tab, which is gone. Returning one still works.

```ts
import type { Extension } from '@kothar/extension-api'

const counter: Extension = {
  id: 'counter',
  name: 'Counter',
  description: 'Says how long the chat is.',
  enabledByDefault: false,
  statusLine(chat, { host }) {
    const count = host.messages(chat.id).length
    if (!count) return undefined
    return { text: `${count} messages so far`, hint: 'Counted from the chat’s log.' }
  },
  onTurnCompleted({ chat }, { host }) {
    host.refresh(chat.id)
  },
}

export default counter
```

`statusLine(chat, context)` returns an `ExtensionStatusLine`, or nothing for no line:

| Field | What it is |
|---|---|
| `text` | The line, after your extension's name. Keep it to a few words. |
| `tone` | Optional. The text's tone (`normal`, `muted`, `faint`, `accent`, `success`, `warning` or `error`): `muted` by default. |
| `hint` | Optional. Shown on hover. |

It's asked whenever the chat's commands are: when the chat opens, when your extension is turned on or off, and on
[`host.refresh`](host.md#refresh). Call `host.refresh(chatId)` when what it says changes. Keep it quick and
synchronous. A throw shows as an error and leaves no line. Each extension has at most one line per chat.

List `commands` in the manifest's `uses`. This example also reads the chat and listens for turns, so it lists
`readChats` and `events` too.

## Message actions

`messageActions` adds a small button to each message in the transcript, beside **Copy**: the user's messages,
subagents' reports and the agent's replies. It shows on hover or keyboard focus. A message the action marks keeps the
button in view, filled, as a mark (a pin, say), and the button then reads `activeLabel`.

```ts
import type { Extension } from '@kothar/extension-api'

const pins = new Set<number>()

const pinMessages: Extension = {
  id: 'pin-messages',
  name: 'Pin messages',
  description: 'Pin messages to find them again.',
  enabledByDefault: false,
  messageActions: [
    {
      id: 'pin',
      label: 'Pin',
      activeLabel: 'Unpin',
      icon: 'pin',
      marked: () => [...pins],
      run(message) {
        if (!pins.delete(message.entry)) pins.add(message.entry)
      },
    },
  ],
}
```

| Field | What it is |
|---|---|
| `id` | Unique within the extension. |
| `label`, `activeLabel?` | The button's name, and its name on a marked message (defaults to `label`). |
| `icon` | Any [icon](#icons). One of Kothar's is drawn filled on a marked message; an extension's own is drawn as it is, in the accent colour. |
| `hint?`, `activeHint?` | Shown on hover, unmarked and marked. |
| `kinds?` | Which messages get it: `user`, `work` (a subagent's report), `talk` (a reply). All three without it. |
| `shown(chat, context)` | Optional. Whether this chat gets the action. |
| `marked(chat, context)` | Optional. The entries of the chat's messages to mark. Asked when the chat's extensions draw: on opening it, after a run and on [`host.refresh`](host.md#refresh). Keep it quick. |
| `run(message, chat, context)` | Runs on a click, with the message as an `ExtensionMessage`. Then the chat's marks and open panels draw again. |
| `naming?` | `{ label, placeholder?(message, chat, context), save(message, text, chat, context) }`: an optional name for what `run` just marked, such as a bookmark's. When a run leaves the message marked, a small field opens beside the button, focused, with `placeholder`'s words greyed in it. Enter with words in it calls `save` with them, trimmed; Enter with nothing typed, Esc or clicking away close it and call nothing. `label` names the field for screen readers. |

An `ExtensionMessage` is `{ entry, kind, at, text }`. `entry` is where the message is in the chat's log (its index in
[`host.read`](host.md#reading-chats)), which never changes, since the log only grows (a message the user deletes
stays as an `entry.removed` entry, so no index is used twice), so it's the key to keep. Read a
message again with [`host.message`](host.md#reading-chats), and quote one in a panel with a `message` view, which
scrolls the chat to it when clicked.

List `commands` in the manifest's `uses` for `messageActions`.

## Message details

`messageDetails` adds a folded row under messages in the transcript, such as the Inspector's **What was sent**. Folded,
it shows only its label, and the extension isn't asked for anything. When the user unfolds it, `render` draws what's
inside as a [view](#views), the same kinds a panel uses; it's drawn again each time it's unfolded, and while it's
open, on [`host.refresh`](host.md#refresh). It stays folded whatever the user's steps setting is, so a long chat
doesn't draw them all.

```ts
import type { Extension } from '@kothar/extension-api'

const wordCount: Extension = {
  id: 'word-count',
  name: 'Word count',
  description: 'Counts the words in each reply.',
  enabledByDefault: false,
  messageDetails: [
    {
      id: 'words',
      label: 'Word count',
      kinds: ['talk'],
      render: (message) => ({ type: 'text', text: `${message.text.split(/\s+/).filter(Boolean).length} words` }),
    },
  ],
}
```

| Field | What it is |
|---|---|
| `id` | Unique within the extension. |
| `label` | Short; shown on the folded row. |
| `hint?` | Shown on hover. |
| `kinds?` | Which messages get it: `user`, `work`, `talk`. All three without it. |
| `shown(chat, context)` | Optional. Whether this chat gets the row. |
| `entries(chat, context)` | Optional. The entries of the messages that get it; every message of its `kinds` without it. Asked when the chat's extensions draw, as `marked` is. Keep it quick. |
| `render(message, chat, context)` | Draws what's inside, when the user unfolds it. A throw shows as an error in the row. |

Views in a message detail can't send actions back (it has no `onAction`); links, Copy and folding cards work.

List `panels` in the manifest's `uses` for `messageDetails`.

## Live cards

`noteViews` adds live cards to the transcript, drawn by the extension, such as Research's card for each run: its
plan, its progress with Stop, then a link to the report. Put one in a chat with
[`host.note`](host.md#notes) and `{ view: { id, key } }`: `id` names one of your `noteViews`, and `key` is what this card
shows (a run's id, say), 1 to 200 characters.

```ts
import type { Extension } from '@kothar/extension-api'

const jobs = new Map<string, { done: number; total: number }>()

const batch: Extension = {
  id: 'batch',
  name: 'Batch',
  description: 'Runs a batch and shows its progress in the chat.',
  enabledByDefault: false,
  noteViews: [
    {
      id: 'job',
      render(key) {
        const job = jobs.get(key)
        if (!job) return { type: 'text', text: 'Gone', tone: 'muted' }
        return {
          type: 'row',
          justify: 'between',
          children: [
            { type: 'badge', text: `${job.done} of ${job.total}`, tone: 'accent' },
            { type: 'button', label: 'Stop', variant: 'ghost', action: { name: 'stop' } },
          ],
        }
      },
      onAction(action, key) {
        if (action.name === 'stop') jobs.delete(key)
      },
    },
  ],
}

// Starting one: host.note(chatId, 'Batch job', { view: { id: 'job', key: jobId } }), then host.refresh(chatId) as it moves.
```

| Field | What it is |
|---|---|
| `id` | Unique within the extension. |
| `render(key, chat, context)` | Draws the card for that key, as a [view](#views). Called when it shows, and again whenever the chat's extensions draw ([`host.refresh(chatId)`](host.md#refresh)), so call `refresh` as your work moves on and the card follows live. Every card of the view in the open chat draws each time, so keep it quick. |
| `onAction(action, key, chat, context)` | Optional. A button in the card was clicked; the card draws again after. |
| `waiting(key, chat, context)` | Optional. Return `true` while the card waits for the user's answer, such as a plan to approve: it's drawn as an approval is, with an amber edge, and as a plain card once it returns `false`. Asked each time the card draws; it can't be async. |
| `searchText(key, chat, context)` | Optional. The card's words, one block per line, so Search (⌘O) finds the card and jumps to it; `undefined` when there's nothing to find. Without it, Search passes the card over. Called for each of its cards on every search, so keep it quick; it can't be async. |

- A card stays in view when its turn's steps fold, as a note's card does.
- The note's `text` shows instead while your extension is off or left out of the chat, so make it say what the card
  was ("Research: …"). Agents don't see notes.
- A note with `view` takes no `card` or `panel`.
- To open something bigger from a card, such as a document, use a dock panel with `tab: false` and
  [`host.showPanel`](host.md) from `onAction`.

List `panels` in the manifest's `uses` for `noteViews`.


## Composer modes

`composerToggles` adds modes to the message box's **+** menu, under Attach files…, such as **Deep
research** or **Plan first**. Every extension uses this same field, core or installed: Kothar has no list of its
own, and the menu shows whatever modes the extensions that are on offer in the chat. (The field is called
`composerToggles` for historical reasons; each entry is one mode.)

How modes behave:

- **One at a time.** Picking a mode turns any other mode off, including another extension's, and each `onChange`
  hears about it. The picked one shows beside the + as a chip with its name; its ×, or picking it again, clears it.
- **One-shot.** The next message the user sends takes the mode, and the box goes back to no mode. If the message
  is queued behind a running turn, the mode waits with it. If it can't be sent, the mode stays picked.
- **On for that message's turn.** `host.toggled(chatId, id)` is true while the mode is picked and throughout the turn
  its message starts, including in your tools, `turnOptions` and `instructions`. When that turn ends, it's off. Sent
  while a turn runs, the message goes into that turn only if the turn started in the same mode; otherwise it waits and
  starts its own.
- **On again for what carries that message on.** `host.continue`, `host.retry`, and the user's **Try again** or **Edit**
  start a turn in the modes the message was sent with, also after Kothar restarts. So does a turn that only takes in
  reports, such as its subagents'. If your extension is done with the mode for that message (Plan, once the user
  approves the plan), turn it off with `host.setToggle` first.
- **Subagents don't get the mode themselves.** To follow it in them too, as Plan does, ask about the chat at the top
  (up through `chat.parentId`) with `host.toggled(chatId, id, { lastMessage: true })`: true from when the message is
  sent until the mode is ended or a new message replaces it, also between turns.
- **Namespaced by extension.** A mode is identified by your extension's id plus its own id, so two extensions can
  both have a mode called `go` without clashing.

A mode can change its message in two ways, and you can use both:

- **`prefix`**: declarative text that Kothar puts before the message, followed by a blank line. Use this for a simple
  mode; it needs nothing else in `uses`.
- **Your own hooks**, reading `host.toggled`: `transformMessage` to rewrite the message, `turnOptions` to make the turn
  read only or run it on another model list, `instructions`, or a tool. Plan first works this way.

```ts
import type { Extension } from '@kothar/extension-api'

const shout: Extension = {
  id: 'shout',
  name: 'Shout',
  description: 'A mode that asks for the reply in capitals.',
  enabledByDefault: false,
  composerToggles: [{ id: 'shout', label: 'Shout', icon: 'bolt', hint: 'The reply comes in capitals', prefix: 'Reply in capital letters.' }],
}

// The same with a hook instead of prefix, when it needs to decide per message:
const terse: Extension = {
  id: 'terse',
  name: 'Terse',
  description: 'A mode for one-line answers.',
  enabledByDefault: false,
  composerToggles: [{ id: 'terse', label: 'One line', icon: 'sparkle', hint: 'Answer in one line' }],
  transformMessage: (text, chat, { host }) =>
    host.toggled(chat.id, 'terse') && !text.includes('```') ? `${text}\n\n(Answer in one line.)` : text,
}
```

| Field | What it is |
|---|---|
| `id` | Unique within the extension. Another extension may use the same id. |
| `label` | Short; shown in the menu, and on the chip while picked. |
| `icon?` | Any [icon](#icons). Without one, the label shows alone. |
| `hint?` | One line under the label in the menu, saying what the mode does. |
| `activeHint?` | Shown on hover over the chip while the mode is picked. Defaults to `hint`, then `label`. |
| `command?` | What picks the mode by typing: `plan` for `/plan`. It's listed as soon as `/` is typed, and with words after it, sends them in the mode. Lowercase letters, digits and dashes. A skill of the same name wins. |
| `prefix?` | Text put before the message the mode is sent with. The log keeps what the user typed. |
| `default?` | Picked in a chat that has never set it, until its first message takes it. |
| `shown(chat, context)` | Optional. Whether this chat lists the mode. `chat.extension` is set in an extension's own chat: to leave out subagents, check `chat.worker`, not `chat.extension`. |
| `onChange(on, chat, context)` | Optional. Runs after the user picks or clears it, and when picking another mode turns it off. It doesn't run when a message takes it. A throw shows as an error; the new state stays. |

`host.setToggle(chatId, id, on)` picks or clears it from the extension, also turning any other mode off, without
calling `onChange`. Clearing it also ends it for the running turn and for anything that carries that turn on. While the extension is off, the mode isn't
listed, and a picked one waits for it to come back: messages sent in the meantime don't take it.

List `commands` in the manifest's `uses` for `composerToggles`, `host.toggled` and `host.setToggle`. A hook such as
`transformMessage` needs its own `uses` entry as usual.

## Icons

Every icon field (a panel's, a message action's, a composer mode's, a list row's button, a header action) takes the
same names: one of Kothar's own, or one of the extension's own. A composer mode or message action whose icon is neither
stops loading, naming it; a panel's tab shows its title's first letter instead.

| Kind | Names |
|---|---|
| Kothar's own | `sliders`, `book`, `pulse`, `checklist`, `diff`, `layers`, `search`, `terminal`, `plug`, `pin`, `bookmark`, `note`, `globe`, `sparkle`, `bolt`, `folder`, `file`, `chat`, `clock`, `star`, `gauge`, `tree`, `brain`, `refresh`, `check`, `collapse`, `expand`, `eye`, `grip`, `pencil`, `maximize` (arrows out to two corners, for **Expand**) and `external` (an arrow leaving a box, for **Open in browser**) |
| The extension's own | Any name in its `icons` |

`icons` (on the extension) adds icons of its own, by name, like Obsidian's `addIcon`:

```ts
import type { Extension } from '@kothar/extension-api'

export default {
  id: 'rockets',
  name: 'Rockets',
  description: 'Launches things.',
  enabledByDefault: false,
  icons: {
    rocket:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5c2 1.5 3 3.5 3 6l-1.5 2h-3L5 8.5c0-2.5 1-4.5 3-6zM6.5 10.5L5 13.5M9.5 10.5l1.5 3"/></svg>',
  },
  panels: [{ id: 'launch', title: 'Launch', icon: 'rocket', render: () => ({ type: 'text', text: 'Ready.' }) }],
} satisfies Extension
```

- **SVG markup only:** it starts with `<svg`, ends with `</svg>`, has a `viewBox`, and is at most 16 KB. A name is
  lowercase letters, digits and dashes. A bad one stops the extension loading, with the reason in Settings.
- **It takes the theme's colours.** Kothar draws your SVG's outline filled with the text's colour, whatever colours
  the SVG has, so it matches light, dark and Glass and turns the accent colour where Kothar's own do. Nothing in it
  runs. Kothar sizes it to fit beside its neighbours.
- **Your name wins in your extension.** An own icon named like one of Kothar's replaces it, in your extension only,
  so a later Kothar adding a name never changes your icons.
- **Make it look like Kothar's.** Nothing checks the style, so draw it as Kothar draws its own: thin lines (1.4 on a
  16 × 16 grid) with round ends, nothing filled, centred with about 2 of space around it. Kothar trusts you to match,
  as Obsidian trusts plugins to match Lucide. Your extension's code already runs with full access, so an icon adds no
  risk of its own.
