# Effects audit

Every `useEffect` and `useLayoutEffect` in `packages/ui/src` when the "avoid effects" rule landed (DESIGN.md, Effects),
with a verdict for each. Read-only: no effect is changed here. Line numbers are as of `ux/no-effect-lint` (on #779).

| Verdict | Count | Meaning |
|---|---|---|
| **Remove** | 75 | Not needed: derive it during render, do it in the event handler (or where the core's message lands in the store), or use a `key` |
| **Replace** | 35 | Still syncing, but with a better tool: a ref callback (React 19 runs its cleanup), `useSyncExternalStore`, or one shared hook |
| **Keep** | 41 | A real sync with something outside React: DOM measure or scroll before paint, focus, window listeners, the socket, desktop IPC, CodeMirror, iframes, unmount cleanup |
| Total | 151 | 118 `useEffect`, 33 `useLayoutEffect`, in 50 files (2 of them tests) |

**Where it stands (2026-12-22):** 118 are left, 104 `useEffect` and 14 `useLayoutEffect`, in 46 files (1 of them a
test, `recent-chats.test.tsx`), so 117 in app code. 33 are gone since this audit:

- Files with none left: `markdown-editor.tsx` (9; its last 4 moved to `markdown-editor-view.tsx` when it was split),
  `smooth.ts` (2, fix 1 below), `get-started.tsx`, `ssh-hosts.tsx`, `settings/extension-tabs.tsx` and
  `extension-dock.test.tsx` (1 each).
- Files with fewer: `main.tsx` 18 → 14, `chat.tsx` 10 → 7, `chat/composer.tsx` 4 → 2, `context-panel.tsx` 4 → 2 (its
  panel fetch moved to `right-sidebar.tsx`), `panel-tabs.tsx` 4 → 2, `extension-view.tsx` 8 → 6, and one fewer each
  in `chat/tool-frame.tsx`, `controls.tsx`, `html-frame.tsx`, `import-projects.tsx`, `settings.tsx`,
  `settings/extensions.tsx`, `settings/profiles.tsx` and `shortcuts.ts`.

The verdict counts above and the rows below are as the audit found them; a row whose line no longer holds an effect
has been done. `effects-baseline.test.ts` holds the live count per file.

When one is fixed, lower its file's count in `effects-baseline.test.ts`; at 0, drop the file there and from the rule's
list in `.oxlintrc.json`.

## Fixes, by payoff

Hot paths first: what runs on every streamed token, every scroll frame or every keystroke.

1. **Streaming text reveal** (`smooth.ts:95`, with `:86`). Each streaming message tears down and restarts its own
   `requestAnimationFrame` loop on every text delta, and each tick sets state. One module-level rAF loop that advances
   every live reveal, read with `useSyncExternalStore`, starts once and stops when nothing is revealing. 2 effects.
2. **Edge fades on code blocks and tables** (`controls.tsx:411`, `useEdgeFade`). Every code block and table in every
   message gets a scroll listener, a ResizeObserver and a subtree `MutationObserver` with `characterData`, so while a
   reply streams each token re-measures every block in it. Set up and clean up in the ref callback, and drop the
   MutationObserver (the ResizeObserver on the content, plus the scroll listener, covers a widening line). 1 effect,
   but one per block on screen.
3. **Transcript follow** (`chat.tsx:371`, `:389`, `:417`). A layout effect assigns `latest` on every render, another
   calls `follow` whenever items, status or the draft change, and a ResizeObserver also calls `follow`. Make the
   observer, started from a ref callback on the content, the one follower, and assign `latest` during render. Check
   that a status change with no size change (Stop) doesn't need its own follow. 3 effects.
4. **Composer per keystroke** (`chat/composer.tsx:129`, `:120`). A layout effect with no deps rewrites `quoteRef`
   on every render, which is every keystroke; another runs on every text change to restore a caret that's set only
   by quoting. Assign `quoteRef` once, and set value and caret in the quote handler with `flushSync`. 2 effects.
5. **Latest-value refs** (18 effects: `chat.tsx:371`, `chat/tool-frame.tsx:85`, `html-frame.tsx:191`,
   `markdown-editor.tsx:757 766 781 803 822`, `panel-tabs.tsx:141`, `extension-view.tsx:819`, `main.tsx:119 274 354
   410`, `shortcuts.ts:351`, `settings/profiles.tsx:197`, `ssh-hosts.tsx:41`, `extension-dock.test.tsx:181`). Each is a
   layout effect or effect with no deps that copies a value into a ref after every render. Assign the ref during
   render, as `context-panel.tsx` and `controls.tsx` already do (with the `react/refs` disable), or `useEffectEvent`
   where only an effect calls it. Mechanical, low risk, and it removes a commit-phase pass from the busiest
   components (`main.tsx`, the editor).

After those:

6. **One request hook** (16 effects: `chat.tsx:430`, `context-panel.tsx:1395 1473`, `extension-dock.tsx:66`,
   `extension-popups.tsx:141`, `chat/message-details.tsx:37`, `chat/note-view.tsx:30`, `chat/tool-frame.tsx:89`,
   `marketplace.tsx:652 657 993 1052`, `settings/extensions.tsx:193`, `settings/tool-cost.tsx:31`, `file-links.tsx:92`,
   `import-projects.tsx:52`). Each sends a `*.get` to the core when shown, again on reconnect. A `useCoreRequest(message)`
   built on `useSyncExternalStore` sends on first subscribe and on reconnect, and drops duplicates when two components
   ask at once.
7. **Move work into `select` and the store** (`main.tsx:185 186 200 207 251 325 366 390`, `sidebar.tsx:331 1048`,
   `chat.tsx:170 193`, `extension-popups.tsx:77 131`, `marketplace.tsx:215 236`, `inbox-list.tsx:85`,
   `import-projects.tsx:310`, `chat/use-attachments.ts:130`, `get-started.tsx:66` (gone)). These react, after a render, to a
   chat being picked or a core message arriving. Doing the work where the pick or message is handled saves a render
   and makes the order obvious.
8. **Handlers for timers, debounces and focus** (`chat/reply-actions.tsx:100 105`, `chat/worker-review.tsx:44`,
   `context-panel.tsx:365`, `extension-view.tsx:822`, `search.tsx:136`, plus the 9 "focus or scroll in the key
   handler" rows). Start the timer, debounce or focus in the handler that causes it.
9. **Ref callbacks for observers** (`chat.tsx:151`, `extension-dock.tsx:47`, `html-frame.tsx:307`, `chat/quote.tsx:193`,
   `extension-view.tsx:945`, `panel-tabs.tsx:144`, `extension-popups.tsx:147`, `import-projects.tsx:344`,
   `settings/extension-tabs.tsx:32`, `settings/profiles.tsx:200`, `chat/composer.tsx:128`).
10. **Small ones**: `useDeferredValue` for the diff's late colours (`diff-view.tsx:498`), CSS `animation-delay` for
    Loading (`extension-view.tsx:1381`), `onTransitionEnd` for the dock (`extension-dock.tsx:80`), localStorage saves in
    their toggles (`main.tsx:227 229`), shared clocks (`inbox.ts:143`, `controls.tsx:784`).

Worth a look while there, though its verdict is Keep: `chat/question.tsx:90` adds and removes a window key listener on
every render (no deps). Give it deps and read the rest from a ref.

## Every effect, by file

### carryover.tsx (1: 1 remove)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 64 | Untick everything when a new carry-over answer arrives | Remove | key the picker by `result` |

### chat-image.tsx (1: 1 remove)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 209 | Remember what had focus when the image viewer opens | Remove | read `document.activeElement` in the open handler |

### chat.tsx (10: 4 remove, 4 replace, 2 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 151 | `useHeight`: ResizeObserver on the asks/waits bar | Replace | ref callback that starts and stops the observer |
| 170 | Announce new permission asks to screen readers | Remove | announce in the store when the request arrives |
| 193 | Put an undone message back in the composer | Remove | do it where the undo's `restored` lands (store), not after render |
| 371 | Keep `latest` (loadOlder, entries) current, every render | Remove | assign the ref during render or `useEffectEvent` |
| 380 | Hold scroll position when an older page lands above | Keep | DOM measure before paint |
| 389 | `follow` the bottom when items, status, draft or asks change | Remove | let the content ResizeObserver (`:417`) be the one follower |
| 396 | Subscribe to reveal requests | Replace | `useSyncExternalStore` on the reveal queue |
| 397 | Scroll a revealed message into view | Keep | DOM scroll after the page is drawn |
| 417 | ResizeObserver on list and content: follow, load older | Replace | ref callback on the content node |
| 430 | Ask the core for the chat's context | Replace | shared request hook (see fix 5) |

### chat/attachments.tsx (1: 1 remove)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 91 | Fetch a file's preview text when opened | Remove | start the fetch in the open handler |

### chat/composer.tsx (4: 2 remove, 1 replace, 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 115 | Flush drafts on unmount | Keep | unmount cleanup |
| 120 | Put the caret back after a quote changes the text, every text change | Remove | set value and caret in the handler (`flushSync`) |
| 128 | Take focus after a chat switch | Replace | ref callback (the composer is keyed by chat) |
| 129 | Rewrite `quoteRef.current`, every render (every keystroke) | Remove | assign once; the function already reads refs |

### chat/message-details.tsx (1: 1 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 37 | Ask for an extension detail when its row opens | Replace | shared request hook |

### chat/note-view.tsx (1: 1 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 30 | Ask for an extension note view | Replace | shared request hook |

### chat/question.tsx (1: 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 90 | Arrow/Enter keys for a live question card; re-added every render | Keep | window listener; give it deps and a latest ref |

### chat/quote.tsx (2: 1 replace, 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 132 | Selection and scroll listeners for the quote button | Keep | document listeners |
| 193 | Measure the quote button | Replace | ref callback |

### chat/reply-actions.tsx (2: 2 remove)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 100 | Clear the action's outcome after a moment | Remove | start the timer in the handler that sets it |
| 105 | Clear the tick's outcome after a moment | Remove | start the timer in the handler that sets it |

### chat/slash-skills.tsx (2: 2 remove)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 16 | Publish the skills list to a module store | Remove | React context, or write the store where the list changes |
| 79 | Scroll the active `/` row into view | Remove | scroll in the key handler that moves it |

### chat/tool-frame.tsx (5: 2 remove, 1 replace, 2 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 85 | Keep `live` current, every render | Remove | assign during render |
| 89 | Load an MCP app's page | Replace | shared request hook (or `use()` on a cached promise) |
| 121 | Tell the frame the theme or size changed | Keep | posts to an iframe |
| 125 | The frame's message channel | Keep | window `message` listener |
| 198 | Esc and focus for the enlarged frame | Remove | a Radix Dialog does both |

### chat/use-attachments.ts (2: 1 remove, 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 96 | Drop a new chat's uploads on unmount | Keep | unmount cleanup |
| 130 | Resume cut-off uploads after a reload | Remove | resume in the upload store when it loads |

### chat/worker-review.tsx (1: 1 remove)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 44 | Clear "busy" after a while | Remove | start the timer in the handler that sets it |

### command-palette.tsx (1: 1 remove)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 152 | Scroll the active row into view | Remove | scroll in the key handler |

### connection.ts (1: 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 129 | The WebSocket to the core | Keep | socket |

### context-panel.tsx (4: 1 remove, 2 replace, 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 365 | Debounce-save AGENTS.md | Remove | debounce in `onChange` |
| 374 | Flush AGENTS.md on pagehide and unmount | Keep | window listener, unmount flush |
| 1395 | Ask for an extension panel | Replace | shared request hook |
| 1473 | Ask for the extension tab's panel | Replace | shared request hook |

### controls.tsx (7: 1 remove, 2 replace, 4 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 73 | `useSettled`: mark settled after first commit | Remove | Motion `initial={false}` |
| 191 | Tooltip glide: measure and animate | Keep | DOM measure before paint |
| 342 | Clear a timer on unmount | Keep | unmount cleanup |
| 411 | `useEdgeFade`: scroll, resize and Mutation observers on every code block and table | Replace | set up and clean up in the ref callback; drop the MutationObserver |
| 741 | Toast auto-dismiss, paused on hover/focus | Keep | timer |
| 784 | `useAboveComposer`: place toasts above the composer | Replace | `useSyncExternalStore` on one shared composer-box observer |
| 952 | Register an Esc claim while active | Keep | external registry |

### diff-view.tsx (7: 4 remove, 3 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 326 | Focus the comment box | Remove | `autoFocus` |
| 498 | Paint diff colours a frame later | Remove | `useDeferredValue` |
| 550 | Focus a row the keyboard moved to, every render | Remove | focus in the key handler (`flushSync`) |
| 556 | Scroll to a go-to row | Keep | DOM scroll |
| 569 | Focus a problem the keyboard moved to, every render | Remove | focus in the key handler (`flushSync`) |
| 581 | Jump to the first/last problem when a new diff arrives | Keep | DOM focus after the new diff draws |
| 623 | Mark Esc before Radix's dialog sees it | Keep | window capture listener |

### engine-state.tsx (1: 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 61 | Clear a timer on unmount | Keep | unmount cleanup |

### extension-breadcrumb.tsx (1: 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 28 | Keys that go up a level | Keep | window listener |

### extension-dock.test.tsx (1: 1 remove)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 181 | Test harness: expose handlers | Remove | assign during render |

### extension-dock.tsx (4: 1 remove, 2 replace, 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 47 | ResizeObserver on the dock's parent | Replace | ref callback |
| 66 | Ask for the dock's panel | Replace | shared request hook |
| 70 | Esc narrows a widened dock | Keep | window listener |
| 80 | Mark the fill settled 250 ms after it changes | Remove | `onTransitionEnd` |

### extension-popups.tsx (5: 3 remove, 2 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 77 | Register panel shortcuts | Remove | register in the store when panels arrive |
| 131 | Remember extension and panel icons | Remove | remember in the store when panels arrive |
| 141 | Ask for the popup's panel | Replace | shared request hook |
| 147 | Focus the view's autofocus field | Replace | ref callback on the view |
| 207 | Remember what had focus when a popup opens | Remove | read it in the open handler |

### extension-view.tsx (8: 3 remove, 1 replace, 4 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 241 | Keep a followed log at its end | Keep | DOM scroll before paint |
| 245 | Scroll a log to its go-to line | Keep | DOM scroll |
| 722 | Give focus back when a form closes | Keep | focus restore on unmount |
| 819 | Keep `latest` (act) current, every render | Remove | assign during render |
| 822 | Debounce a search view's action | Remove | debounce in `onChange` |
| 945 | `useKeptScroll`: restore and save a view's scroll | Replace | ref callback on the scroller |
| 1064 | Clear a timer on unmount | Keep | unmount cleanup |
| 1381 | Show "Loading" only after a delay | Remove | CSS `animation-delay`, no state |

### file-links.tsx (1: 1 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 92 | Ask where a file link points | Replace | send on subscribe in its existing store |

### folder-copies.tsx (1: 1 remove)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 72 | Ask for a copy's changes when opened | Remove | send in the open handler |

### get-started.tsx (1: 1 remove; done: the file went with the Get started dialog in 0.5.1)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 66 | Close Get started once setup finishes | Remove | close where `done` flips (store or handler) |

### html-frame.tsx (4: 2 remove, 1 replace, 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 191 | Keep `report` current, every render | Remove | assign during render |
| 204 | The frame's message channel | Keep | window `message` listener |
| 222 | Reset the load count for a new page | Remove | key the frame by page |
| 307 | Whether a text block scrolls | Replace | ref callback (ResizeObserver) |

### import-projects.tsx (3: 1 remove, 2 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 52 | Ask for suggested folders | Replace | send on subscribe in its existing store |
| 310 | Add an old agent's projects once per answer | Remove | add them where the answer arrives |
| 344 | Scroll to and focus the carry-over section | Replace | ref callback on the section |

### inbox-list.tsx (4: 3 remove, 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 85 | Fold answered entries for a moment | Remove | fold in the store when entries leave |
| 97 | Clear fold timers on unmount | Keep | unmount cleanup |
| 101 | Reset folds when the Inbox closes | Remove (gone) | in the open/close handler |
| 195 | Announce the waiting count | Remove | derive the words during render from the previous count in state |

### inbox.ts (1: 1 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 143 | `useNow`: a 30 s clock | Replace | `useSyncExternalStore` on one shared clock |

### main.tsx (18: 15 remove, 3 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 119 | Keep `seenRef` current, every render | Remove | assign during render |
| 179 | Point the toast sink at dispatch | Remove | set once where the store is made |
| 185 | Save the selected chat to localStorage | Remove | save in `select` |
| 186 | Prune drafts and uploads of deleted chats | Remove | prune in the store when chats change |
| 200 | Hand installed themes to the theme module | Remove | in the store when themes arrive |
| 207 | Try the default work folder on first run | Remove | send when the connection opens |
| 227 | Save Context-open to localStorage | Remove | save in the toggle handler |
| 229 | Save sidebar-open to localStorage | Remove | save in the toggle handler |
| 251 | Tell the dock which chat is selected | Remove | call in `select` |
| 274 | Set the notification opener | Remove | assign during render |
| 280 | Desktop "open chat" bridge | Keep | desktop IPC subscription |
| 325 | Rename the Marketplace action | Remove | rename where the switch changes |
| 354 | Keep `selectedIdRef` current | Remove | assign during render |
| 366 | Open a space that was just made | Remove | open it where the create answer arrives |
| 390 | Record the visit for Ctrl+Tab | Remove | record in `select` |
| 410 | Hand the side opener to the module, every render | Remove | hand over a stable function once |
| 446 | Dock badge and waiting count | Keep | desktop IPC |
| 451 | Desktop "quitting" bridge | Keep | desktop IPC subscription |

### markdown-editor.tsx (9: 5 remove, 4 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 757 | Keep `handlers` current, every render | Remove | assign during render |
| 766 | Keep `conflictRef`/`suggestRef` current, every render | Remove | assign during render |
| 781 | Keep `flushRef` current, every render | Remove | assign during render |
| 803 | Keep `refreshRef` current, every render | Remove | assign during render |
| 822 | Keep `completeRef` current, every render | Remove | assign during render |
| 849 | Make the CodeMirror editor per key | Keep | third-party editor lifecycle |
| 1022 | Esc in the editor | Keep | window capture listener |
| 1039 | Push outside text changes into CodeMirror | Keep | syncs a third-party editor |
| 1060 | Jump to a line in CodeMirror | Keep | third-party editor |

### marketplace.tsx (6: 2 remove, 4 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 215 | Drop installs the core has answered | Remove | drop them in the store when the answer arrives |
| 236 | Apply a theme once its install lands | Remove | apply where the install answer arrives |
| 652 | Ask extensions for their Marketplace sections | Replace | shared request hook |
| 657 | Ask for the catalog on open | Replace | shared request hook |
| 993 | Ask for an item's view | Replace | shared request hook |
| 1052 | Ask for an item's view | Replace | shared request hook |

### panel-tabs.tsx (4: 2 remove, 1 replace, 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 112 | Measure tabs before paint for overflow | Keep | DOM measure before paint |
| 141 | Keep `live` current, every render | Remove | assign during render |
| 144 | Register the tab row for drags | Replace | ref callback |
| 164 | Refocus a moved icon, every render | Remove | focus in the key handler (`flushSync`) |

### recent-chats.test.tsx (1: 1 remove)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 120 | Test harness: record visits | Remove | record in the test's select |

### search.tsx (2: 2 remove)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 136 | Debounce the search request | Remove | debounce in `onChange` |
| 200 | Scroll the active row into view | Remove | scroll in the key handler |

### settings.tsx (2: 1 remove, 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 163 | Reveal a linked setting | Keep | DOM scroll after the page draws |
| 167 | Focus the next field a frame later | Remove | focus in the handler (`flushSync`) |

### settings/extension-tabs.tsx (1: 1 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 32 | Listen for reveal events | Replace | ref callback |

### settings/extensions.tsx (2: 1 remove, 1 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 193 | Ask for an extension's settings view | Replace | shared request hook |
| 237 | Remember which tab the extension is on | Remove | remember in the click that opens it |

### settings/full-disk-access.tsx (1: 1 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 27 | Check Full Disk Access on focus | Replace | `useSyncExternalStore` on window focus |

### settings/profiles.tsx (2: 1 remove, 1 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 197 | Keep `latest` current, every render | Remove | assign during render |
| 200 | Listen for reveal events | Replace | ref callback |

### settings/tool-cost.tsx (1: 1 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 31 | Ask for tool token costs | Replace | send on subscribe in its existing store |

### sheet.ts (2: 2 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 43 | Sheet focus and inert stack | Keep | focus management before paint |
| 68 | Esc closes a sheet | Keep | window listeners |

### shortcuts.ts (3: 1 remove, 2 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 351 | Keep `latest` handlers current, every render | Remove | assign during render |
| 354 | Global key listener and menu runner | Keep | window listener |
| 381 | Send shortcuts to the desktop menu | Keep | desktop IPC |

### sidebar.tsx (4: 3 remove, 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 331 | Unfold the open chat's group | Remove | unfold in `select` |
| 352 | Refocus a moved row | Remove | focus in the handler (`flushSync`) |
| 801 | `useAlive`: mounted flag for async replies | Keep | unmount flag |
| 1048 | Close New space once it's made | Remove | close where the create answer arrives |

### smooth.ts (2: 2 replace)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 86 | Count mounted readers of a reveal | Replace | part of the shared reveal store (fix 1) |
| 95 | Reveal streamed text: a rAF loop restarted on every delta | Replace | one shared rAF loop + `useSyncExternalStore` |

### ssh-hosts.tsx (1: 1 remove)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 41 | Keep `latest` current, every render | Remove | assign during render |

### unread.ts (1: 1 keep)

| Line | What it does | Verdict | Instead |
|---|---|---|---|
| 36 | Mark a seen chat read | Keep | tells the core what the user saw |
