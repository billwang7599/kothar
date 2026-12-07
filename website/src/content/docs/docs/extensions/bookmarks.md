---
title: Bookmarks
description: Places in a chat to jump back to. Agents never see them.
---

**Bookmarks** is a built-in extension, on by default: places in a chat you want to find again.

## Bookmark a message

- Hover any message, yours, the agent's or a subagent's report, and click the bookmark beside **Copy**. It stays
  filled on a bookmarked message. Click it again to remove the bookmark.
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

Each chat, and each subagent's chat, has its own bookmarks.

## Agents and bookmarks

Bookmarks are only for you. Nothing about them goes into an agent's prompt, instructions or context, and agents have
no tools for them.

## Where they're kept

Each chat keeps its bookmarks in `bookmarks.json` in its folder, a plain list, in your order, of where each message is in
the chat's log and when you bookmarked it. Messages you pinned before Bookmarks became bookmarks the first time a chat opened;
the old `pinned.md` and `pins.json` files are left as they were.
