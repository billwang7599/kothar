---
title: Notes
description: Your Markdown notes, shared with every space, some or none, with search, pins, tags and links.
---

**Notes** is a built-in extension, on by default: your notes, as in Obsidian or Apple Notes.

## Using them

- Open Notes with ⌘⇧N or **Notes** in the left sidebar. It opens over the chat, on this space's notes.
- Notes are Markdown files. Each one shows in the spaces you share it with. The button beside a note's name says where
  it shows: **All spaces**, **This space**, a space's name, **Shared with 3 spaces** or **Not shared**. Click it for a
  list of switches, one for **All spaces** (new spaces too) and one per space. Switch them, then click **Done**. It's
  still one note, so an edit shows in every space it's shared with.
- A new note made in a space starts in that space alone. One made in Home shows in all spaces.
- **Home sees every note**, shared or not. Notes shared with no space are in the **Not shared** folder, at **All**.
- Deleting a space keeps its notes. A note that was shared only with that space ends up in **Not shared**.
- Search, pin, tag and link notes with `[[links]]`. The editor previews as you type.
- **Import folder…**, under the **⋯** menu, brings in a folder of Markdown notes.
- **Text width** and **Text size**, in Notes' settings, set how a note reads: a Narrow, Medium (the default) or Full
  column of text, and Small, Default or Large text. A change shows at once in an open note.

See [Other spaces' notes, artifacts and research](/docs/extensions/#other-spaces-notes-artifacts-and-research) for
moving between spaces.

## Agents and notes

Nothing from your notes goes into an agent's prompt. Agents read and write them with tools when you ask:
`list_notes`, `search_notes`, `read_note`, `write_note`, `edit_note` and `delete_note`. An agent reaches the notes
shared with its space; Home's agent reaches every note.

## Where they're kept

Every note is a Markdown file in `<main folder>/extensions/notes/`, so you can open that folder as an Obsidian vault.
A `spaces:` line in a note's front matter says where it shows: no line (or `spaces: all`) for every space,
`spaces: [<space id>, …]` for some, `spaces: []` for none.

Before sharing, each space kept its own notes in its own folder. The first time Notes runs after the update, it moves
them into the one folder by itself, each shared with its space. If two notes have the same file name, the second
gets a free name such as `plan 2.md` and keeps its name in Kothar. The space's old folder stays as a backup, renamed
`notes (before sharing)`.
