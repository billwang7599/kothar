---
title: Bookmarks
description: Places in a chat to jump back to. Agents never see them.
---

**Bookmarks** is a community extension with [its own repo](https://github.com/billwang7599/kothar-bookmarks), MIT
licensed: places in a chat you want to find again. Install it from the Marketplace (⌘⇧X), then **Turn on…** and restart
Kothar. Bookmarks you made when it came with Kothar are all there once it's installed.

## Bookmark a message

- Hover any message, yours, the agent's or a subagent's report, and click the bookmark beside **Copy**. It stays
  filled on a bookmarked message. Click it again to remove the bookmark.
- A small field opens beside it, ready to type in, for an optional name. Type one and press Enter, or just keep
  reading: Esc, Enter with nothing typed, or clicking elsewhere keeps the words the bookmark shows by itself. The
  bookmark is saved either way.
- A reply that's still being written gets its bookmark once it's done.
- Deleting a message removes its bookmark.

## Jump back to one

Open the **Bookmarks** tab in the right sidebar, or press ⌘⇧B (Ctrl+Shift+B off macOS), to see the chat's bookmarks:
a new one goes at the end, and you can put them in any order. The tab stays beside the chat while you read. Each bookmark is one line with the
time beside it. A bookmarked reply shows the message of yours it answered, so you can see what you asked; when a row
above already shows that question, the reply shows its own first words instead. A message of yours shows itself.
Click one, or move to it with the arrow keys and press Enter, to jump there: the message
scrolls into view and lights up for a moment, even when it's far back and wasn't loaded yet. The filled bookmark at the
end of a row removes it. You can change the keys in Settings → Shortcuts.

To reorder, drag a row by the grip at its start; the other rows slide out of the way. From the keyboard, focus a row
and press ⌥↑ or ⌥↓ (Alt+↑ or Alt+↓ off macOS). The order is kept for each chat.

To rename one, point at it and click the pencil that takes the place of its time, or right-click it and choose
Rename, or focus it and press F2. Its name becomes a text field in place, the time still beside it: Enter or clicking away saves, Esc leaves it as it was. Clear the name to go back to the words it showed
before. A name you give always shows, in place of what was asked.

Each chat, and each subagent's chat, has its own bookmarks.

## Agents and bookmarks

Bookmarks are only for you. Nothing about them goes into an agent's prompt, instructions or context, and agents have
no tools for them.

## Where they're kept

Each chat keeps its bookmarks in `bookmarks.json` in its folder, a plain list, in your order, of where each message is in
the chat's log, when you bookmarked it, and the name you gave it, if any. Messages you pinned before Bookmarks became bookmarks the first time a chat opened;
the old `pinned.md` and `pins.json` files are left as they were.
