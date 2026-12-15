---
title: Notes
description: Your Markdown notes, shared with every space, some or none, with search, pins, tags and links.
---

**Notes** is your notes, as in Obsidian or Apple Notes. It's a community extension with
[its own repo](https://github.com/billwang7599/kothar-notes), MIT licensed: install it from the Marketplace (⌘⇧X), then
**Turn on…** and restart Kothar.

## Using them

- Open Notes with ⌘⇧N or **Notes** in the left sidebar. It opens over the chat, on the note you last changed.
- The list on the left is every note you have, with no folders. Each row says where the note shows: **All spaces**,
  the names of the spaces it's shared with (such as **kothar · glory**), or **Not shared**.
- **Sort by**, beside the search box, orders the list by **Name**, **Created** or **Last changed** (the default,
  newest first). The arrow beside it flips the order. Notes remembers the order you pick.
- The search box narrows the list. Words find notes by name, text, tags and the spaces they show in. Type `#` for a
  list of your tags, or `in:` for a list of places (**All spaces**, each space, **Not shared**), each with how many
  notes it has. ↑ and ↓ move through the list, and Enter or Tab picks one. A picked filter sits in the box as a small
  chip; Backspace at the start of the box takes the last one off. Filters and words combine: `#ops in:kothar deploy`
  finds notes tagged ops that show in kothar and mention deploy. `in:kothar` includes notes shared with all spaces.
  Esc clears the search. Clicking a `#tag` in a note puts it in the search.
- Pinned notes stay on top while nothing is typed in the search. `path:` narrows by folder too.
- Notes are Markdown files. Each one shows in the spaces you share it with. The button beside a note's name says where
  it shows: **All spaces**, **This space**, a space's name, **Shared with 3 spaces** or **Not shared**. Click it for a
  list of switches, one for **All spaces** (new spaces too) and one per space. Switch them, then click **Done**. It's
  still one note, so an edit shows in every space it's shared with.
- A new note made in a space starts in that space alone. One made in Home shows in all spaces.
- **Home sees every note**, shared or not.
- Deleting a space keeps its notes. A note that was shared only with that space ends up in **Not shared**.
- Pin, tag and link notes with `[[links]]`. A link points to a note that the spaces seeing it can see. The editor
  previews as you type.
- Spelling is checked as you type: a misspelled word gets a red underline. Right-click it for suggestions and **Add
  to Dictionary**. Code, links' addresses, tags and `[[link]]` targets aren't checked. On a Mac the app uses the
  system's spelling and dictionary.
- **Import folder…**, under the **⋯** menu, brings in a folder of Markdown notes.
- **Text width** and **Text size**, in Notes' settings, set how a note reads: a Narrow, Medium (the default) or Full
  column of text, and Small, Default or Large text. A change shows at once in an open note.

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
