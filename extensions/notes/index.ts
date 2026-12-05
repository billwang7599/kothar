import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ChatDetail, Extension, ExtensionAction, ExtensionHost, ExtensionListItem, ExtensionValues, ExtensionView } from '@kothar/extension-api'
import {
  allNotes,
  backlinksOf,
  bodyOf,
  DAILY_DIR,
  editedBody,
  dayName,
  fillTemplate,
  parseQuery,
  passesFilters,
  templatesIn,
  chainOf,
  filesIn,
  find,
  freeName,
  frontMatterTags,
  globalDir,
  hasSpaceNotes,
  fuzzyRanges,
  headingsIn,
  hitsIn,
  linkMention,
  mentionsOf,
  PASTED_PICTURE,
  importFolder,
  MAX_DESCRIPTION,
  MAX_NAME,
  type Note,
  type NoteScope,
  type NoteSort,
  type NoteSpaces,
  migrateSpaceNotes,
  notesFor,
  noteToDelete,
  oneLine,
  parsedAt,
  relink,
  relinkEverywhere,
  removeNote,
  resolveLink,
  safeBody,
  saveNote,
  searchNotes,
  setSpaces,
  shortTime,
  slugOf,
  snippetOf,
  SORTS,
  sortNotes,
  showsIn,
  spacesWithNotes,
  tagsIn,
  tagsOf,
  unshareSpace,
  wordCount,
  wordRanges,
} from './store.ts'
import { byCount, byDate, byName as byNameSort, orderOf, saveOrder, sortRows, sortView, type Order } from './list-sort.ts'

export * from './store.ts'

// Notes for the user, as in Obsidian or Apple Notes: Markdown files, each shared with every space, some or none. They
// open in a popup over the chat (⌘⇧N, or Notes in the sidebar) with a list and search on the left and a live-preview
// editor on the right. Agents get no notes in their prompts; they search, read and write them with the note tools when
// the user asks, reaching the notes shared with their space (Home: every note).
//
// Every note lives in the extension's own folder, <garage>/extensions/notes/: a plain folder of .md files (sub-folders
// too), so it can be opened as an Obsidian vault, and files edited there show up here. Which spaces a note shows in is
// a line in its front matter (store.ts).

// How many matching lines search_notes gives per note, and how many notes at most.
const MAX_HIT_NOTES = 20
// How many versions of a note's text count as known (shown in the editor or saved from it), to tell a change made
// outside Kothar from one the editor already has.
const KNOWN_VERSIONS = 8
const PREFS = '.prefs.json'
// The orders the popup's side list can be in: the folders at All, and a folder's notes. Today's is the default.
const FOLDER_SORTS = [byDate('activity', 'Last activity'), byNameSort(), byCount('count', 'Notes'), byDate('created', 'Created')]
const NOTE_SORTS = [byDate('edited', 'Last edited'), byDate('created', 'Created'), byNameSort('title', 'Title')]
// A new note's name while it has none of its own; its first line names it as the user types.
const UNTITLED = 'Untitled'
const MAX_TITLE = 60
// How many tags show above the list before the rest fold behind "+N more".
const MAX_TAGS = 6
// Actions that work on the open note: once the user takes one, the note is no longer one the popup opened by itself.
const NOTE_ACTIONS = ['today', 'template', 'write', 'keep', 'jump', 'picture', 'link-mention', 'rename', 'cancel', 'renamed', 'pin', 'sharing', 'share', 'shared', 'context', 'reveal']
// Actions the editor sends by itself, such as a save as it closes, which aren't the user moving on.
const EDITOR_SENT = ['write', 'keep', 'picture']
// Actions that only change what the list shows, which leave the Undo line and the notice in place.
const LOOKING = ['search', 'tag', 'tags', 'sort-folders', 'sort-notes', 'rows', 'place']
// How many notes a list section draws before a Show all button, so a big folder opens at once; search reaches the rest.
export const MAX_LISTED = 200
// A note with this many headings gets an outline to jump by.
const OUTLINE_MIN_HEADINGS = 3
// How many templates the list's Actions offer.
const MAX_TEMPLATES = 10
// The template a daily note starts from, when there's one with this name.
const DAILY_TEMPLATE = 'daily'
// A pasted picture's bytes, base64 (the editor sends at most 10 MB).
const MAX_PICTURE_BASE64 = Math.ceil((10 * 1024 * 1024 * 4) / 3) + 4

// Watches the note folders the popup has shown, so a note added, edited or deleted outside Kothar (in an editor, in
// Obsidian, by git, by an agent's own file tools) shows in an open popup without reopening it. owner is 'global' or a
// space id. It polls each folder's file names, sizes and times rather than using fs.watch, whose events don't arrive
// everywhere (they didn't under a sandboxed parent on macOS); a few stats every couple of seconds is cheap.
export function noteWatcher(onChange: (owner: string) => void, intervalMs = 2000) {
  const watched = new Map<string, { owner: string; seen: string }>()
  let timer: ReturnType<typeof setInterval> | undefined
  const signature = (dir: string) => {
    try {
      return filesIn(dir)
        .map((file) => {
          const stat = statSync(join(dir, file))
          return `${file}:${stat.size}:${stat.mtimeMs}`
        })
        .sort()
        .join('\n')
    } catch {
      return ''
    }
  }
  const check = () => {
    const owners = new Set<string>()
    for (const [dir, entry] of watched) {
      const now = signature(dir)
      if (now === entry.seen) continue
      entry.seen = now
      owners.add(entry.owner)
    }
    for (const owner of owners) onChange(owner)
  }
  const stopIfIdle = () => {
    if (watched.size || !timer) return
    clearInterval(timer)
    timer = undefined
  }
  return {
    add(dir: string, owner: string) {
      if (watched.has(dir)) return
      watched.set(dir, { owner, seen: signature(dir) })
      if (timer) return
      timer = setInterval(check, intervalMs)
      timer.unref?.()
    },
    // Takes in a change Kothar made itself, so it isn't reported back as one from outside.
    seen() {
      for (const [dir, entry] of watched) entry.seen = signature(dir)
    },
    // Stops watching what belongs to the owner: a space that was deleted.
    forget(owner: string) {
      for (const [dir, entry] of watched) if (entry.owner === owner) watched.delete(dir)
      stopIfIdle()
    },
    closeAll() {
      watched.clear()
      stopIfIdle()
    },
  }
}

// What the popup shows per chat.
type PopupState = {
  // Not drawn yet: its first look opens the note last edited, as a notes app opens where you were.
  fresh?: boolean
  // The open note's key, and the editor's key for it: kept through a rename or move, so the editor (its cursor, its
  // undo) stays as it is.
  open?: string
  doc?: string
  query: string
  tag?: string
  renaming?: { error?: string }
  // The open note was made here and is still named Untitled: its first line names it.
  auto?: string
  // The last note deleted here, to bring back, and the notes still linking to it.
  deleted?: { name: string; scope: NoteScope; file: string; text: string; linkedFrom: string[] }
  // A line about the last thing done that's worth saying (an import, a conflict, an undo), with its tone.
  notice?: { text: string; tone: 'muted' | 'warning' | 'error' }
  importing?: boolean
  // The note was opened for the user (the popup's first look), so the editor doesn't take the keyboard.
  quiet?: boolean
  // A heading picked in the outline, for the editor to jump to: a new key per pick.
  jump?: { key: string; line: number }
  // Every tag shows, not just the most used.
  allTags?: boolean
  // Each list section draws every note, not just the first MAX_LISTED.
  allRows?: boolean
  // How many times the popup was opened from its launcher or keys, so each opening's search box starts empty.
  opens?: number
  // Which folder the list shows: 'all' (every folder), 'global' (notes for all spaces), 'unshared' (notes shared with
  // no space), or a space's id. Unset: the
  // chat's own space (All in Home). Each opening from the launcher or keys starts there again.
  place?: string
  // The open note's "Shared with" list shows in place of its text, by the note's key.
  sharing?: string
  // Opened again from the launcher or keys, back on the chat's own folder: the open note is checked against it on the
  // next look (followPlace).
  moved?: boolean
}

// Where the popup works: the chat whose notes it reaches (the chat itself, or another space browsed from All), whether
// new notes go into a space there, and which notes the list shows.
type Work = { place: string; as: string; spaceNotes: boolean; name: string; shows: (note: Note) => boolean }

// The folders: 'global' or a space's id, by a note.
// The editor's width and size from Notes' settings; anything unknown reads as the default (Medium, Default).
const lineWidthOf = (values: ExtensionValues) => (values.lineWidth === 'narrow' || values.lineWidth === 'full' ? values.lineWidth : 'medium')
const textSizeOf = (values: ExtensionValues) => (values.textSize === 'small' || values.textSize === 'large' ? values.textSize : 'normal')

// The folder a note opens in: All spaces, the chat's own space when it's shared there, else the first space it's shared
// with, or Not shared.
const placeOfNote = (host: ExtensionHost, note: Note, own: string | undefined) => {
  if (note.spaces === 'all') return 'global'
  if (own && note.spaces.includes(own)) return own
  return note.spaces.find((id) => hasSpaceNotes(host.chat(id)) && !host.chat(id)!.archived) ?? 'unshared'
}

// Shared with no space that's still there: in the Not shared folder.
const unshared = (host: ExtensionHost, note: Note) => note.spaces !== 'all' && !note.spaces.some((id) => hasSpaceNotes(host.chat(id)))

// Where a note shows, as the popup says it: All spaces, This space (the chat's own), the one space's name, Shared with
// N spaces, or Not shared (no space it's shared with is still there).
export function sharedLabel(host: ExtensionHost, note: Note, own?: string): string {
  if (note.spaces === 'all') return 'All spaces'
  const live = note.spaces.filter((id) => hasSpaceNotes(host.chat(id)))
  if (!live.length) return 'Not shared'
  if (live.length > 1) return `Shared with ${live.length} spaces`
  return live[0] === own ? 'This space' : (host.chat(live[0]!)?.name ?? 'Not shared')
}

const listedNote = (note: Note) => ({ name: note.name, description: note.description, scope: note.scope, path: note.path, tags: tagsOf(note) })

// The notes a list_notes or search_notes call asked for: with every tag given, and in the folder given.
const filteredBy = (notes: Note[], input: { tag?: unknown; folder?: unknown }, query = parseQuery('')) => {
  const tags = [...query.tags, ...(typeof input.tag === 'string' && input.tag.trim() ? [input.tag.trim().replace(/^#/, '').toLowerCase()] : [])]
  const folder = typeof input.folder === 'string' ? input.folder.trim().replace(/^\/+|\/+$/g, '').toLowerCase() : ''
  return notes.filter((note) => {
    const inFolder = !folder || (note.folder ?? '').toLowerCase() === folder || (note.folder ?? '').toLowerCase().startsWith(`${folder}/`)
    return inFolder && passesFilters(note, tagsOf(note), { ...query, tags })
  })
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

// The Undo line's text: the note deleted, and up to two notes whose [[links]] to it now lead nowhere.
export function deletedLine(name: string, linkedFrom: string[]) {
  const quoted = linkedFrom.map((n) => `“${n}”`)
  if (!quoted.length) return `Deleted “${name}”`
  const who = quoted.length <= 2 ? quoted.join(' and ') : `${quoted.slice(0, 2).join(', ')} and ${quoted.length - 2} more`
  return `Deleted “${name}”. ${who} still ${quoted.length === 1 ? 'links' : 'link'} to it`
}

// The tags shown above the list: all of them when there are few, else the most used (and the one picked), A to Z.
export function shownTags(counts: Map<string, number>, picked: string | undefined, all: boolean): string[] {
  const tags = [...counts.keys()].sort((a, b) => a.localeCompare(b))
  if (all || tags.length <= MAX_TAGS + 1) return tags
  const top = [...tags].sort((a, b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b)).slice(0, MAX_TAGS)
  if (picked && counts.has(picked) && !top.includes(picked)) top.push(picked)
  return top.sort((a, b) => a.localeCompare(b))
}

// A note's title from its first line, as Apple Notes and Bear name a note: its text without Markdown marks.
export function titleFrom(body: string): string {
  const first = body.split('\n').find((line) => line.trim()) ?? ''
  const plain = first
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]+/g, '')
    .replace(/[\\/:]/g, ' ')
  const line = oneLine(plain)
  if (line.length <= MAX_TITLE) return line
  const cut = line.slice(0, MAX_TITLE)
  return cut.slice(0, cut.lastIndexOf(' ') > 20 ? cut.lastIndexOf(' ') : MAX_TITLE).trim()
}

// pollMs: how often an open popup looks for notes changed outside Kothar (tests shorten it).
export function createNotesExtension({ pollMs = 2000, now = () => Date.now() }: { pollMs?: number; now?: () => number } = {}): Extension {
  const states = new Map<string, PopupState>()
  const stateOf = (chatId: string) => {
    let state = states.get(chatId)
    if (!state) states.set(chatId, (state = { query: '', fresh: true }))
    return state
  }
  // Each note's texts the editor has had or sent, by path: a text on disk that isn't one of them was written outside
  // Kothar since the editor last looked.
  const known = new Map<string, string[]>()
  const know = (path: string, text: string) => {
    const list = (known.get(path) ?? []).filter((t) => t !== text)
    list.push(text)
    known.set(path, list.slice(-KNOWN_VERSIONS))
  }
  let hostOf: ExtensionHost | undefined
  // One folder holds every note: a change in it redraws every chat's popup.
  const watcher = noteWatcher((owner) => {
    const host = hostOf
    if (!host) return
    if (owner === 'global') return host.refresh()
    for (const chat of host.chats()) {
      if (chainOf(host, chat.id)[0]?.id !== owner) continue
      try {
        host.refresh(chat.id)
      } catch {
        // Removed meanwhile.
      }
    }
  }, pollMs)
  // One folder holds every note, so one watch covers them all.
  const watchFor = (host: ExtensionHost) => {
    hostOf = host
    watcher.add(globalDir(host), 'global')
  }

  // The order picked before the sort control, in the ⋯ menu: edited or created newest first, or title A to Z.
  const sortOf = (host: ExtensionHost): NoteSort => {
    try {
      const sort = JSON.parse(host.storage.read(PREFS) ?? '{}').sort
      return SORTS.includes(sort) ? sort : 'edited'
    } catch {
      return 'edited'
    }
  }

  const folderOrder = (host: ExtensionHost): Order => orderOf(host, 'folders', FOLDER_SORTS, { by: 'activity', direction: 'desc' })
  const noteOrder = (host: ExtensionHost): Order => {
    const before = sortOf(host)
    return orderOf(host, 'notes', NOTE_SORTS, { by: before, direction: before === 'title' ? 'asc' : 'desc' })
  }
  // Notes in the order picked, by name where it ties.
  const ordered = (notes: Note[], order: Order) =>
    sortRows(sortNotes(notes, 'title'), order, { edited: (n) => n.edited || undefined, created: (n) => n.created || undefined, title: (n) => n.name })

  // The spaces that keep notes, as folders at All.
  const spacesOf = (host: ExtensionHost) => spacesWithNotes(host).filter((space) => !space.archived)

  // Where the popup is for a chat: the folder picked, or the chat's own space (All in Home, which keeps none).
  const workOf = (host: ExtensionHost, chat: ChatDetail, state: PopupState): Work => {
    const own = chainOf(host, chat.id)[0]
    const ownNotes = hasSpaceNotes(own)
    // A space that went, or never kept notes, is left for the default.
    if (state.place && !['all', 'global', 'unshared'].includes(state.place) && !hasSpaceNotes(host.chat(state.place))) delete state.place
    const place = state.place ?? (ownNotes ? own!.id : 'all')
    if (place === 'all') return { place, as: chat.id, spaceNotes: ownNotes, name: 'All', shows: () => true }
    if (place === 'global') return { place, as: chat.id, spaceNotes: false, name: 'All spaces', shows: (note) => note.scope === 'global' }
    if (place === 'unshared') return { place, as: chat.id, spaceNotes: false, name: 'Not shared', shows: (note) => unshared(host, note) }
    const name = place === own?.id ? own.name : (host.chat(place)?.name ?? 'Space')
    return { place, as: place === own?.id ? chat.id : place, spaceNotes: true, name, shows: (note) => note.scope === 'space' && showsIn(note, place) }
  }

  // Every note, for a search at All and to open any of them.
  const everyNote = (host: ExtensionHost): Note[] => allNotes(host)
  // The notes the popup works with where it is: the ones the chat there reaches, or every note in Not shared.
  const notesOf = (host: ExtensionHost, work: Work): Note[] => (work.place === 'unshared' ? allNotes(host) : notesFor(host, work.as))

  // All, with nothing searched: All spaces, then each space as a folder (this one first, then the one edited last), with
  // how many notes it holds and when one last changed, then Not shared when any note is.
  const foldersOf = (host: ExtensionHost, chat: ChatDetail): ExtensionListItem[] => {
    const own = chainOf(host, chat.id)[0]
    const every = allNotes(host)
    const folder = (id: string, name: string, notes: Note[]) => {
      const at = notes.reduce((last, note) => Math.max(last, note.edited ?? 0), 0)
      return { id, name, count: notes.length, at }
    }
    // All spaces leads, then this space, whatever the order.
    const spaces = sortRows(
      spacesOf(host).map((space) => folder(space.id, space.name, every.filter((note) => note.scope === 'space' && showsIn(note, space.id)))),
      folderOrder(host),
      { activity: (f) => f.at || undefined, name: (f) => f.name, count: (f) => f.count, created: (f) => host.chat(f.id)?.createdAt },
      (f) => f.id === own?.id,
    )
    const none = every.filter((note) => unshared(host, note))
    return [folder('global', 'All spaces', every.filter((note) => note.scope === 'global')), ...spaces, ...(none.length ? [folder('unshared', 'Not shared', none)] : [])].map(({ id, name, count, at }) => ({
      key: id,
      label: name,
      detail: [`${count.toLocaleString('en-US')} ${count === 1 ? 'note' : 'notes'}`, at && shortTime(at, now())].filter(Boolean).join(' · '),
      ...(id === own?.id && { badges: [{ text: 'This space', tone: 'muted' as const }] }),
      action: { name: 'place', value: id },
      hint: id === 'global' ? 'Notes every space sees' : id === 'unshared' ? 'Notes no space sees; Home sees every note' : `Open ${name}’s notes`,
    }))
  }

  // query: what a search typed, to highlight in the name, and in snippet (the line of text it matched), shown under it.
  const row = (note: Note, open: string | undefined, sort: NoteSort, snippet?: string, query = ''): ExtensionListItem => {
    const time = sort === 'created' ? note.created : note.edited
    // Just a short time on the row; the folder a note sits in shows on hover, with its description.
    const detail = sort !== 'title' && time ? shortTime(time, now()) : undefined
    const hint = [note.description, note.folder && `In ${note.folder}`].filter(Boolean).join('\n')
    const words = wordRanges(note.name, query)
    // A name that holds the words gets them marked; one found by its letters in order, those letters.
    const marks = query.trim() ? (words.length ? words : fuzzyRanges(note.name, query)) : []
    return {
      key: note.key,
      label: note.name,
      selected: note.key === open,
      action: { name: 'open', value: note.key },
      ...(detail && { detail }),
      ...(hint && { hint }),
      ...(marks.length && { marks }),
      ...(snippet && { excerpt: { text: snippet, marks: wordRanges(snippet, query) } }),
    }
  }

  // reach: the notes the popup works with where it is (the ones for all spaces and that space's, or every note).
  const side = (chat: ChatDetail, host: ExtensionHost, reach: Note[], state: PopupState, work: Work): ExtensionView => {
    const { spaceNotes } = work
    const atAll = work.place === 'all'
    // At All the list is the folders, and a search there looks in every one; in a folder, its own notes.
    const notes = atAll ? (parseQuery(state.query).text ? everyNote(host) : []) : reach.filter(work.shows)
    const order = noteOrder(host)
    const sort = order.by as NoteSort
    const bodies = new Map(notes.map((note) => [note.key, safeBody(note)]))
    const tagged = new Map(
      notes.map((note) => {
        let extra: string[] | undefined
        try {
          extra = parsedAt(note.path, note.file).extra
        } catch {
          // Gone meanwhile.
        }
        return [note.key, [...new Set([...frontMatterTags(extra), ...tagsIn(bodies.get(note.key)!)])]]
      }),
    )
    const counts = new Map<string, number>()
    for (const tags of tagged.values()) for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    const tags = [...counts.keys()].sort((a, b) => a.localeCompare(b))
    // A tag no note has any more stops filtering.
    if (state.tag && !counts.has(state.tag)) delete state.tag
    const visibleTags = shownTags(counts, state.tag, !!state.allTags)
    const folded = tags.length - visibleTags.length
    const parsed = parseQuery(state.query)
    const searching = !!parsed.text
    const matched = searchNotes(notes, parsed.text, (note) => bodies.get(note.key)!, true).filter(
      (note) => (!state.tag || tagged.get(note.key)!.includes(state.tag)) && passesFilters(note, tagged.get(note.key)!, parsed),
    )
    // While searching, best matches first; otherwise the order picked.
    const shown = searching ? matched : ordered(matched, order)
    // The line of text a search matched, for a note whose name doesn't hold every word.
    const snippet = (note: Note) => {
      if (!searching) return undefined
      const words = parsed.text.toLowerCase().split(/\s+/).filter(Boolean)
      if (words.every((w) => note.name.toLowerCase().includes(w))) return undefined
      return snippetOf(bodies.get(note.key)!, parsed.text)
    }
    const filtered = searching || !!state.tag || !!parsed.tags.length || !!parsed.paths.length
    // Pinned notes for all spaces stay on top in a space's folder too, as a shortcut; All spaces is a folder of its own
    // otherwise.
    const inSpace = !atAll && work.place !== 'global' && work.place !== 'unshared'
    const own = chainOf(host, chat.id)[0]
    const ownId = hasSpaceNotes(own) ? own!.id : undefined
    const pinnedGlobal = filtered || !inSpace ? [] : ordered(reach.filter((note) => note.pinned && note.scope === 'global'), order)
    const pinned = filtered ? [] : [...pinnedGlobal, ...shown.filter((note) => note.pinned)]
    // Where a note shows, before its time: on every row at All; in a space's folder only for one shared beyond it.
    const whereOf = (note: Note) => {
      if (atAll) return sharedLabel(host, note, ownId)
      if (!inSpace || note.spaces === 'all' || (note.spaces.length === 1 && note.spaces[0] === work.place)) return undefined
      return sharedLabel(host, note, ownId)
    }
    // An empty folder draws an empty list: the one empty state, with New note, is in the main pane.
    const section = (title: string, hint: string | undefined): ExtensionView[] => {
      const listed = shown.filter((note) => !pinned.includes(note))
      const drawn = state.allRows ? listed : listed.slice(0, MAX_LISTED)
      const rowOf = (note: Note) => {
        const item = row(note, state.open, sort, snippet(note), parsed.text)
        const where = whereOf(note)
        return where ? { ...item, detail: [where, item.detail].filter(Boolean).join(' · ') } : item
      }
      return [
        ...(hint ? [{ type: 'heading' as const, text: title, hint }] : []),
        { type: 'list', label: title, items: drawn.map(rowOf), ...(filtered && { empty: 'Nothing matches' }) },
        ...(drawn.length < listed.length
          ? [
              {
                type: 'row' as const,
                children: [{ type: 'button' as const, label: `Show all ${listed.length.toLocaleString('en-US')}`, variant: 'ghost' as const, action: { name: 'rows', value: true }, hint: 'Or search to find one' }],
              },
            ]
          : []),
      ]
    }
    const up: ExtensionAction = { name: 'place', value: 'all' }
    const crumbs: ExtensionView = {
      type: 'breadcrumb',
      label: 'Note folders',
      items: atAll
        ? [{ label: 'All' }]
        : [
            { label: 'All', action: up, hint: 'Every folder' },
            { label: work.name },
          ],
      ...(!atAll && { up }),
    }
    const listing: ExtensionView[] =
      atAll && !searching
        ? [{ type: 'list', label: 'Folders', items: foldersOf(host, chat) }]
        : atAll
          ? section('Every folder', undefined)
          : section(inSpace && work.as === chat.id ? 'This space' : work.name, undefined)
    const query = oneLine(state.query)
    // Typing a name no note has offers to make it, as a quick switcher does; a search with filters only finds.
    const offerNew =
      query && query === oneLine(parsed.text) && query.length <= MAX_NAME && !notes.some((note) => note.name.toLowerCase() === query.toLowerCase())
    // Templates from notes for all spaces too, wherever the popup is.
    const templates = templatesIn(atAll ? notesFor(host, work.as) : reach)
    const scopeFor: NoteScope = spaceNotes ? 'space' : 'global'
    const into = spaceNotes ? (work.as === chat.id ? 'this space' : work.name) : work.place === 'unshared' ? 'Not shared' : 'all spaces'
    // The list's rarer actions, in its Actions list (⌘K) until asked for.
    const more: ExtensionView = {
      type: 'actions',
      label: 'Note actions',
      items: [
        ...(spaceNotes ? [{ label: 'New note for all spaces', action: { name: 'new', value: 'global' } }, { type: 'divider' as const }] : []),
        ...templates.slice(0, MAX_TEMPLATES).map((t) => ({
          label: `New from “${t.name}”`,
          action: { name: 'template', value: t.key },
          hint: `From ${t.folder}/`,
        })),
        ...(templates.length ? [{ type: 'divider' as const }] : []),
        {
          label: 'Import folder…',
          action: { name: 'import' },
          pick: { kind: 'folder' as const, title: `Import a folder of Markdown notes into ${into}` },
          hint: 'An Obsidian vault or a Bear export',
        },
        { label: 'Import from path…', action: { name: 'importing' } },
        { label: 'Show folder', action: { name: 'folder' } },
      ],
    }
    return {
      type: 'stack',
      gap: 'normal',
      children: [
        crumbs,
        {
          type: 'row',
          justify: 'between',
          children: [
            {
              type: 'row',
              children: [
                {
                  type: 'button',
                  label: 'New note',
                  variant: offerNew ? 'normal' : 'primary',
                  action: { name: 'new', value: scopeFor },
                  hint: spaceNotes ? `In ${into}` : work.place === 'unshared' ? 'Shared with no space' : 'For every space',
                },
                { type: 'button', label: 'Today', variant: 'ghost', action: { name: 'today' }, hint: `Today’s note, in ${DAILY_DIR}/ in ${into}` },
              ],
            },
            more,
          ],
        },
        {
          type: 'row',
          children: [
            {
              type: 'search',
              key: `${chat.id}:${state.opens ?? 0}:${work.place}`,
              value: state.query,
              placeholder: atAll ? 'Search every folder, tag:x, path:x' : `Search ${work.name}, tag:x, path:x, or make a note`,
              action: 'search',
              submit: 'go',
              // Opening the popup goes to the search box, unless a note was opened for typing (a link, a new note).
              autofocus: !state.open || !!state.quiet,
            },
            // While searching, the best matches lead, so there's no order to pick.
            ...(searching ? [] : [atAll ? sortView(FOLDER_SORTS, folderOrder(host), 'sort-folders') : sortView(NOTE_SORTS, order, 'sort-notes')]),
          ],
        },
        ...importForm(state, into),
        ...(offerNew
          ? [
              {
                type: 'button' as const,
                label: `New note “${query}”`,
                variant: 'primary' as const,
                action: { name: 'create', value: { name: query, scope: scopeFor } },
              },
            ]
          : []),
        ...(state.deleted
          ? [
              {
                type: 'row' as const,
                justify: 'between' as const,
                children: [
                  { type: 'text' as const, text: deletedLine(state.deleted.name, state.deleted.linkedFrom), tone: 'muted' as const, small: true },
                  { type: 'button' as const, label: 'Undo', variant: 'ghost' as const, action: { name: 'undo' }, hint: `Brings “${state.deleted.name}” back` },
                ],
              },
            ]
          : []),
        ...(state.notice ? [{ type: 'text' as const, text: state.notice.text, tone: state.notice.tone, small: true }] : []),
        ...(tags.length
          ? [
              {
                type: 'segmented' as const,
                label: 'Show notes tagged',
                value: state.tag ?? '',
                action: 'tag',
                options: [
                  { value: '', label: 'All' },
                  ...visibleTags.map((tag) => ({ value: tag, label: `#${tag}`, hint: `${counts.get(tag)} ${counts.get(tag) === 1 ? 'note' : 'notes'}` })),
                ],
              },
              ...(folded || state.allTags
                ? [
                    {
                      type: 'row' as const,
                      children: [
                        state.allTags
                          ? { type: 'button' as const, label: 'Fewer tags', variant: 'ghost' as const, action: { name: 'tags', value: false }, hint: 'Show only the most used tags' }
                          : { type: 'button' as const, label: `+${folded} more`, variant: 'ghost' as const, action: { name: 'tags', value: true }, hint: `Show all ${tags.length} tags` },
                      ],
                    },
                  ]
                : []),
            ]
          : []),
        ...(pinned.length
          ? [
              { type: 'heading' as const, text: 'Pinned', hint: inSpace ? 'Pinned notes stay on top, ones for all spaces too' : 'Pinned notes stay on top' },
              {
                type: 'list' as const,
                label: 'Pinned',
                items: pinned.map((note) => {
                  const item = row(note, state.open, sort)
                  return pinnedGlobal.includes(note) ? { ...item, detail: ['All spaces', item.detail].filter(Boolean).join(' · ') } : item
                }),
              },
            ]
          : []),
        ...listing,
      ],
    }
  }

  // Import from a typed path (Actions → Import from path…); the menu's Import folder… uses the system's picker,
  // which only the desktop app has.
  const importForm = (state: PopupState, into: string): ExtensionView[] =>
    state.importing
      ? [
          {
            type: 'form',
            key: 'import',
            fields: [{ name: 'path', label: `Folder to import into ${into}`, placeholder: '~/Notes', mono: true }],
            submit: { label: 'Import', action: 'import' },
            cancel: { label: 'Cancel', action: { name: 'cancel-import' } },
          },
        ]
      : []

  // Whether the note is one of the space's context files already, or undefined where there's no context to add it to
  // (Home keeps no files).
  const inContext = (host: ExtensionHost, chat: ChatDetail, note: Note) => {
    const space = chainOf(host, chat.id)[0]
    if (!hasSpaceNotes(space)) return undefined
    const real = (path: string) => {
      try {
        return realpathSync(path)
      } catch {
        return path
      }
    }
    return space!.files.map(real).includes(real(note.path))
  }

  // The open note's spaces, each with a switch, in place of its text: All spaces (new ones too), then every space, this
  // one marked. Home isn't one: it sees every note. It stays open across switches until Done.
  const sharingList = (host: ExtensionHost, note: Note, ownId: string | undefined): ExtensionView => {
    const all = note.spaces === 'all'
    return {
      type: 'stack',
      gap: 'normal',
      children: [
        {
          type: 'row',
          justify: 'between',
          children: [
            { type: 'heading', text: 'Shared with' },
            { type: 'button', label: 'Done', variant: 'primary', action: { name: 'shared' } },
          ],
        },
        { type: 'text', text: 'Agents in these spaces can read it. Home sees every note.', tone: 'muted', small: true },
        {
          type: 'list',
          label: 'Shared with',
          items: [
            {
              key: 'all',
              label: 'All spaces',
              description: 'New spaces too',
              button: { label: 'All spaces', switch: true, pressed: all, action: { name: 'share', value: 'all' } },
            },
            ...spacesOf(host).map((space) => ({
              key: space.id,
              label: space.name,
              ...(space.id === ownId && { badges: [{ text: 'This space', tone: 'muted' as const }] }),
              button: { label: space.name, switch: true, pressed: all || (note.spaces as string[]).includes(space.id), action: { name: 'share', value: space.id } },
            })),
          ],
        },
      ],
    }
  }

  const main = (host: ExtensionHost, chat: ChatDetail, note: Note | undefined, state: PopupState, notes: Note[], work: Work, values: ExtensionValues): ExtensionView => {
    if (!note) {
      // The popup's one empty state: what's here, and New note for a folder with none.
      const here = work.place === 'all' ? notes : notes.filter(work.shows)
      if (here.length) return { type: 'empty', title: 'Pick a note', text: 'Or make a new one with New note.' }
      return {
        type: 'empty',
        title: work.place === 'global' ? 'No notes for all spaces yet' : 'No notes here yet',
        text: 'Write one, or import a folder of Markdown notes from Actions.',
        action: { type: 'button', label: 'New note', action: { name: 'new', value: work.spaceNotes ? 'space' : 'global' } },
      }
    }
    const context = inContext(host, chat, note)
    const own = chainOf(host, chat.id)[0]
    const ownId = hasSpaceNotes(own) ? own!.id : undefined
    const shared = sharedLabel(host, note, ownId)
    const body = bodyOf(note)
    know(note.path, body)
    const words = wordCount(body)
    const edited = note.edited ? `Edited ${shortTime(note.edited, now())}${/^\d/.test(shortTime(note.edited, now())) ? ' ago' : ''}` : ''
    const meta = [edited, `${words} ${words === 1 ? 'word' : 'words'}`].filter(Boolean).join(' · ')
    // Only the name and one ⋯ menu stay in view; where the note is kept, when it was edited and how long it is show on
    // hovering the name.
    const about = [
      note.description,
      [note.folder, note.pinned && 'Pinned'].filter(Boolean).join(' · '),
      meta,
    ]
      .filter(Boolean)
      .join('\n')
    const header: ExtensionView = {
      type: 'row',
      justify: 'between',
      children: [
        { type: 'heading', text: note.name, ...(about && { hint: about }) },
        {
          type: 'row',
          children: [
            // Where the note shows; it opens the list of spaces to share it with.
            { type: 'button', label: shared, variant: 'ghost', action: { name: 'sharing', value: note.key } },
            {
              type: 'menu',
              label: `More for ${note.name}`,
              items: [
                ...(context === undefined
                  ? []
                  : [
                      {
                        label: context ? 'In context' : 'Add to context',
                        disabled: context,
                        action: { name: 'context', value: note.key },
                        hint: 'Its agents get it in full',
                      },
                    ]),
                { label: note.pinned ? 'Unpin' : 'Pin', action: { name: 'pin', value: note.key } },
                { label: 'Rename…', action: { name: 'rename' } },
                { label: 'Show in Finder', action: { name: 'reveal', value: note.key }, hint: note.path },
                { type: 'divider' as const },
                { label: 'Delete', action: { name: 'delete', value: note.key }, danger: true },
              ],
            },
          ],
        },
      ],
    }
    if (state.sharing === note.key) return { type: 'stack', gap: 'normal', children: [header, sharingList(host, note, ownId)] }
    const rename: ExtensionView[] = state.renaming
      ? [
          ...(state.renaming.error ? [{ type: 'text' as const, text: state.renaming.error, tone: 'error' as const }] : []),
          {
            type: 'form',
            key: `rename:${note.key}`,
            fields: [
              { name: 'name', label: 'Name', value: note.name },
              { name: 'description', label: 'Description', value: note.description, placeholder: 'One line, optional' },
            ],
            submit: { label: 'Rename', action: 'renamed' },
            cancel: { label: 'Cancel', action: { name: 'cancel' } },
          },
        ]
      : []
    const backlinks = backlinksOf(notes, note, safeBody)
    const mentions = mentionsOf(notes, note, safeBody)
    const headings = headingsIn(body)
    const outline: ExtensionView[] =
      headings.length >= OUTLINE_MIN_HEADINGS
        ? [
            {
              type: 'card',
              title: 'Outline',
              // Folded, so the note's text comes first; one click shows its headings.
              open: false,
              children: [
                {
                  type: 'list',
                  label: 'Outline',
                  items: headings.map((h, i) => ({
                    key: `${i}:${h.line}`,
                    // Deeper headings sit further in.
                    label: `${'\u2003'.repeat(Math.max(0, h.level - headings.reduce((min, x) => Math.min(min, x.level), 6)))}${h.text}`,
                    action: { name: 'jump', value: h.line },
                  })),
                },
              ],
            },
          ]
        : []
    return {
      type: 'stack',
      gap: 'normal',
      children: [
        header,
        ...rename,
        ...outline,
        {
          type: 'editor',
          key: state.doc ?? note.key,
          text: body,
          change: 'write',
          links: 'link',
          tags: 'tag',
          label: note.name,
          placeholder: 'Start typing. The first line names the note. [[Another note]] links, #tag tags',
          autofocus: !state.renaming && !state.quiet,
          completions: [...new Set(notes.filter((n) => n.key !== note.key).map((n) => n.name))].sort((a, b) => a.localeCompare(b)),
          keep: 'keep',
          // Pictures sit beside the note, in attachments/; pasted ones are saved there.
          files: dirname(note.path),
          paste: 'picture',
          width: lineWidthOf(values),
          size: textSizeOf(values),
          ...(state.jump && { jump: state.jump }),
        },
        // Links to the note, folded under the text so it comes first, and only when there are any.
        ...(backlinks.length
          ? [
              {
                type: 'card' as const,
                title: 'Linked from',
                open: false,
                badges: [{ text: String(backlinks.length), tone: 'muted' as const, hint: 'Notes with a [[link]] to this one' }],
                children: [{ type: 'list' as const, label: 'Linked from', items: backlinks.map((n) => row(n, undefined, 'title')) }],
              },
            ]
          : []),
        ...(mentions.length
          ? [
              {
                type: 'card' as const,
                title: 'Mentioned in',
                open: false,
                badges: [{ text: String(mentions.length), tone: 'muted' as const, hint: `Notes that name “${note.name}” without a [[link]]` }],
                children: [
                  {
                    type: 'list' as const,
                    label: 'Mentioned in',
                    items: mentions.map((n) => ({
                      ...row(n, undefined, 'title', snippetOf(safeBody(n), note.name), note.name),
                      button: { label: 'Link', action: { name: 'link-mention', value: n.key }, hint: `Make its first mention a [[link]] to “${note.name}”` },
                    })),
                  },
                ],
              },
            ]
          : []),
      ],
    }
  }

  // Keeps a version of the note that's about to be replaced (changed outside Kothar while the user typed) as a note of
  // its own beside it, "<name> (changed outside)", so neither is lost, and says so.
  const keepCopy = (chatId: string, host: ExtensionHost, notes: Note[], note: Note, body: string, state: PopupState) => {
    const copy = saveNote(
      host,
      chatId,
      { name: freeName(notes, note.scope, `${note.name} (changed outside)`.slice(0, MAX_NAME)), description: note.description, body, scope: note.scope },
      undefined,
      'refuse',
      true,
    )
    state.notice = { text: `“${note.name}” changed outside Kothar while you typed. That version is kept as “${copy.name}”.`, tone: 'warning' }
  }

  // Opens a note, as the editor's own (a new editor key) unless it's the same note under a new name.
  const openNote = (state: PopupState, key: string) => {
    state.open = key
    state.doc = key
    delete state.jump
    delete state.renaming
    delete state.auto
    delete state.quiet
    delete state.sharing
  }

  // After the list moves to another folder: a note open from the folder before, which isn't in this one's list (or no
  // note), gives way to the note last edited here, opened quietly, so the editor and the highlighted row are the same
  // note. A folder with no notes of its own closes it, for its empty state. All keeps it: its list is folders.
  const followPlace = (host: ExtensionHost, chat: ChatDetail, state: PopupState) => {
    const work = workOf(host, chat, state)
    if (work.place === 'all') return
    const notes = notesOf(host, work)
    // A folder's list: its own notes, plus pinned ones for all spaces on top in a space's folder.
    const listed = (note: Note) => work.shows(note) || (!['global', 'unshared'].includes(work.place) && note.scope === 'global' && !!note.pinned)
    const open = notes.find((note) => note.key === state.open)
    if (open && listed(open)) return
    const recent = sortNotes(notes.filter(work.shows), 'edited')[0]
    if (recent) {
      openNote(state, recent.key)
      state.quiet = true
      return
    }
    delete state.open
    delete state.doc
    delete state.renaming
    delete state.auto
    delete state.jump
  }

  return {
    id: 'notes',
    name: 'Notes',
    summary: 'Your own notes, in a popup over the chat',
    docs: 'https://kothar.sh/docs/extensions/notes/',
    description:
      'Your notes, as in Obsidian or Apple Notes: Markdown files, each shared with every space, some or none, in a popup over the chat (⌘⇧N) ' +
      'with search, pins, tags, [[links]] and a live-preview editor. Agents read and write them with tools when you ' +
      'ask; nothing goes into their prompts.',
    enabledByDefault: true,
    // How an open note reads, as Obsidian's readable line length and font size. A change shows at once in an open popup.
    settings: [
      {
        key: 'lineWidth',
        label: 'Text width',
        description: 'How wide a note’s text runs: a narrow or medium column in the middle, or the full width.',
        type: 'select',
        options: [
          { value: 'narrow', label: 'Narrow' },
          { value: 'medium', label: 'Medium' },
          { value: 'full', label: 'Full' },
        ],
        default: 'medium',
      },
      {
        key: 'textSize',
        label: 'Text size',
        description: 'How large a note’s text is.',
        type: 'select',
        options: [
          { value: 'small', label: 'Small' },
          { value: 'normal', label: 'Default' },
          { value: 'large', label: 'Large' },
        ],
        default: 'normal',
      },
    ],
    onSettingsChanged(_changed, { host }) {
      host.refresh()
    },
    tools: [
      {
        name: 'list_notes',
        description:
          'Lists the user’s notes this chat can reach: the ones shared with all spaces and with its space (in Home, every ' +
          'note), with each one’s description, scope (global: all spaces), ' +
          'file and tags. tag and folder narrow it. Use when the user mentions their notes.',
        inputSchema: {
          type: 'object',
          properties: {
            tag: { type: 'string', description: 'Only notes with this tag (or one under it, as ops covers ops/oncall)' },
            folder: { type: 'string', description: 'Only notes in this sub-folder of the notes folder, such as Daily' },
          },
        },
        offered: () => true,
        run: (input, { caller, host }) => filteredBy(notesFor(host, caller.id), input).map(listedNote),
      },
      {
        name: 'search_notes',
        description:
          'Searches the user’s notes this chat can reach (shared with all spaces or this space) for words, in names, descriptions and text, and gives ' +
          'the matching notes with a few matching lines each. tag:x (or #x) and path:x in the query filter, as in ' +
          'Obsidian. read_note reads one in full.',
        inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 1 } }, required: ['query'] },
        offered: () => true,
        run({ query }, { caller, host }) {
          const parsed = parseQuery(oneLine(query))
          return searchNotes(filteredBy(notesFor(host, caller.id), {}, parsed), parsed.text)
            .slice(0, MAX_HIT_NOTES)
            .map((note) => ({ ...listedNote(note), lines: parsed.text ? hitsIn(note, parsed.text) : [] }))
        },
      },
      {
        name: 'read_note',
        description: 'Reads one of the user’s notes in full, by name.',
        inputSchema: { type: 'object', properties: { name: { type: 'string', minLength: 1 } }, required: ['name'] },
        offered: () => true,
        run({ name }, { caller, host }) {
          const note = find(notesFor(host, caller.id), name)
          if (!note) throw new Error(`No note named "${oneLine(name)}"; list_notes lists them`)
          return `${note.name}${note.description ? `: ${note.description}` : ''}\n${note.path}\n\n${bodyOf(note)}`
        },
      },
      {
        name: 'write_note',
        description:
          'Saves one of the user’s notes, only when the user asks. Replaces a note of the same name; a name that would ' +
          'share another note’s file is refused. A new note: scope "space" (the default) shares it with this space alone; ' +
          '"global" (or "all") with every space. Home has no space: its new notes are for every space. A note that\'s ' +
          'there keeps the spaces it\'s shared with (the user changes those in the Notes popup). description is one ' +
          'optional line about it. To add to a note or change ' +
          'part of it, use edit_note instead.',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: MAX_NAME },
            description: { type: 'string', maxLength: MAX_DESCRIPTION },
            body: { type: 'string' },
            scope: { type: 'string', enum: ['space', 'global', 'all'] },
            folder: { type: 'string', description: 'A sub-folder for a new note, such as Daily; a note already there stays put' },
          },
          required: ['name', 'body'],
        },
        offered: () => true,
        run(input, { caller, host }) {
          const before = notesFor(host, caller.id)
          const saved = saveNote(host, caller.id, input)
          host.refresh()
          return { saved: listedNote(saved), replaced: !!before.find((note) => note.key === saved.key) }
        },
      },
      {
        name: 'edit_note',
        description:
          'Changes part of one of the user’s notes, only when the user asks, without rewriting the rest: old (a ' +
          'passage copied exactly from read_note, found once) is replaced by new, and/or append is added at the end, ' +
          'as for "add this to my log". The name must be the note’s exact name (letter case aside); scope picks one ' +
          'when both have a note of that name.',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1 },
            old: { type: 'string', minLength: 1 },
            new: { type: 'string' },
            append: { type: 'string', minLength: 1 },
            scope: { type: 'string', enum: ['space', 'global', 'all'] },
          },
          required: ['name'],
        },
        offered: () => true,
        run(input, { caller, host }) {
          if (input.old === undefined && input.append === undefined) throw new Error('Give old and new, or append')
          if (input.old !== undefined && input.new === undefined) throw new Error('Give new: the text that replaces old')
          const note = noteToDelete(notesFor(host, caller.id), input.name, input.scope)
          const body = editedBody(bodyOf(note), input)
          const saved = saveNote(host, caller.id, { name: note.name, description: note.description, body, scope: note.scope }, note, 'replace', true)
          host.refresh()
          return { saved: listedNote(saved) }
        },
      },
      {
        name: 'delete_note',
        description:
          'Deletes one of the user’s notes, by name, only when the user asks. Reaches the notes shared with this space (a ' +
          'subagent: its space’s) and with all spaces; a deleted note goes from every space it was shared with. The ' +
          'name must be the note’s exact name (letter case aside). scope ("space", or "global" for all spaces) picks ' +
          'one when both have a note of that name.',
        inputSchema: {
          type: 'object',
          properties: { name: { type: 'string', minLength: 1 }, scope: { type: 'string', enum: ['space', 'global', 'all'] } },
          required: ['name'],
        },
        offered: () => true,
        run({ name, scope }, { caller, host }) {
          const note = noteToDelete(notesFor(host, caller.id), name, scope)
          removeNote(host, note)
          host.refresh()
          return { deleted: listedNote(note) }
        },
      },
    ],
    panels: [
      {
        id: 'notes',
        title: 'Notes',
        icon: 'note',
        placement: 'popup',
        shortcut: 'Mod+Shift+N',
        launcher: true,
        render(chat, { host, values }) {
          watchFor(host)
          const state = stateOf(chat.id)
          const work = workOf(host, chat, state)
          const notes = notesOf(host, work)
          if (state.moved) {
            delete state.moved
            if (!state.fresh) followPlace(host, chat, state)
          }
          if (state.fresh) {
            delete state.fresh
            const here = notes.filter(work.shows)
            const recent = sortNotes(here.length ? here : notes, 'edited')[0]
            if (recent) {
              openNote(state, recent.key)
              state.quiet = true
            }
          }
          // A note being shared stays open while its switches take it out of this folder's reach.
          const open = notes.find((note) => note.key === state.open) ?? (state.sharing === state.open ? everyNote(host).find((note) => note.key === state.open) : undefined)
          // A note deleted elsewhere closes.
          if (state.open && !open) {
            delete state.open
            delete state.doc
            delete state.renaming
            delete state.auto
          }
          return {
            type: 'split',
            side: side(chat, host, notes, state, work),
            main: main(host, chat, open, state, notes, work, values),
            // A note the popup reopened by itself (quiet) leaves the list first when narrow.
            open: !!open && !state.quiet,
          }
        },
        // Opened from its launcher or keys: the search starts empty and the last note shows quietly, as on a first look.
        onOpen(chat) {
          const state = stateOf(chat.id)
          state.query = ''
          state.opens = (state.opens ?? 0) + 1
          delete state.deleted
          delete state.notice
          delete state.renaming
          delete state.importing
          delete state.allTags
          delete state.allRows
          delete state.sharing
          if (state.place) state.moved = true
          delete state.place
          if (state.open) state.quiet = true
        },
        async onAction(action: ExtensionAction, chat, { host }) {
          const state = stateOf(chat.id)
          const work = workOf(host, chat, state)
          // as: the chat whose notes the popup works with where it is, so a note made, saved or moved in another space's
          // folder goes to that space.
          const { as, spaceNotes } = work
          const notes = notesOf(host, work)
          // A note made in Not shared is shared with no space.
          const fresh: { spaces?: NoteSpaces } = work.place === 'unshared' ? { spaces: [] } : {}
          const noteOf = (key: unknown) => {
            const note = notes.find((n) => n.key === key)
            if (!note) throw new Error('That note is gone')
            return note
          }
          // An action before the first look picks what's open itself.
          delete state.fresh
          // Most actions leave the notice and the Undo line from before behind.
          if (!['write', ...LOOKING].includes(action.name)) delete state.notice
          if (![...LOOKING, ...EDITOR_SENT, 'undo'].includes(action.name)) delete state.deleted
          if (NOTE_ACTIONS.includes(action.name)) delete state.quiet
          switch (action.name) {
            case 'search':
              state.query = String(action.value ?? '')
              return
            case 'open': {
              // A note from another folder (found at All, or a link list) opens in its own folder.
              const note = notes.find((n) => n.key === action.value) ?? everyNote(host).find((n) => n.key === action.value)
              if (!note) throw new Error('That note is gone')
              if (work.place === 'all' || !notes.some((n) => n.key === note.key)) {
                const own = chainOf(host, chat.id)[0]
                const to = placeOfNote(host, note, hasSpaceNotes(own) ? own!.id : undefined)
                // Notes for all spaces are in reach from the chat's own space too; the list follows to All spaces from All
                // only.
                state.place = to
                if (to === own?.id) delete state.place
                state.query = ''
                delete state.tag
                delete state.allRows
              }
              openNote(state, note.key)
              return
            }
            // A folder picked at All, or All itself from the path.
            case 'place': {
              const to = String(action.value ?? 'all')
              if (!['all', 'global', 'unshared'].includes(to) && !hasSpaceNotes(host.chat(to))) throw new Error('That space is gone')
              state.place = to
              state.query = ''
              delete state.tag
              delete state.allRows
              followPlace(host, chat, state)
              return
            }
            // Enter in the search box: the best match opens, or a note named as typed is made, as a quick switcher does.
            case 'go': {
              const query = oneLine(action.value)
              state.query = String(action.value ?? '')
              if (!query) return
              const parsed = parseQuery(query)
              const best = searchNotes(notes, parsed.text, safeBody, true).find(
                (note) => (!state.tag || tagsOf(note).includes(state.tag)) && passesFilters(note, tagsOf(note), parsed),
              )
              if (best) {
                openNote(state, best.key)
                return
              }
              if (query !== oneLine(parsed.text)) return
              const made = saveNote(host, as, { name: query, body: '', scope: spaceNotes ? 'space' : 'global', ...fresh }, undefined, 'refuse', true)
              openNote(state, made.key)
              state.query = ''
              break
            }
            // Today's note: opened if it's there, else made in Daily/, from Templates/Daily when there's one.
            case 'today': {
              const scope: NoteScope = spaceNotes ? 'space' : 'global'
              const day = dayName(now())
              const found = notes.find((n) => (fresh.spaces ? work.shows(n) : n.scope === scope) && n.folder === DAILY_DIR && n.name === day)
              if (found) {
                openNote(state, found.key)
                return
              }
              const template = templatesIn(notes).find((t) => t.name.toLowerCase() === DAILY_TEMPLATE)
              const body = template ? fillTemplate(safeBody(template), day, now()) : `# ${day}\n\n`
              const made = saveNote(host, as, { name: day, body, scope, folder: DAILY_DIR, ...fresh }, undefined, 'refuse', true)
              openNote(state, made.key)
              state.query = ''
              break
            }
            // A new note from a template, named after it and the day, with its {{title}} and {{date}} filled in.
            case 'template': {
              const template = noteOf(action.value)
              const scope: NoteScope = spaceNotes ? 'space' : 'global'
              const name = freeName(notes, scope, `${template.name} ${dayName(now())}`.slice(0, MAX_NAME))
              const made = saveNote(host, as, { name, body: fillTemplate(safeBody(template), name, now()), scope, ...fresh }, undefined, 'refuse', true)
              openNote(state, made.key)
              state.query = ''
              delete state.tag
              break
            }
            case 'new':
            case 'create': {
              const asked = (action.value ?? {}) as { name?: unknown; scope?: unknown }
              const scope: NoteScope = (action.name === 'new' ? action.value : asked.scope) === 'global' || !spaceNotes ? 'global' : 'space'
              const name = action.name === 'create' ? oneLine(asked.name) : freeName(notes, scope, UNTITLED)
              const made = saveNote(host, as, { name, body: '', scope, ...fresh }, undefined, 'refuse', true)
              openNote(state, made.key)
              // An Untitled note takes its name from its first line.
              if (action.name === 'new') state.auto = made.key
              state.query = ''
              delete state.tag
              break
            }
            case 'write': {
              const note = state.open ? notes.find((n) => n.key === state.open) : undefined
              if (!note) return
              const text = String(action.value ?? '')
              const onDisk = safeBody(note)
              // The file changed outside Kothar since the editor last had it, and the editor's text isn't that change:
              // the editor's text is saved, and the other one kept beside it as a note of its own, so neither is lost.
              const seen = known.get(note.path) ?? []
              let conflict = false
              if (onDisk !== text && seen.length && !seen.includes(onDisk)) {
                keepCopy(as, host, notes, note, onDisk, state)
                conflict = true
              }
              let saved = saveNote(host, as, { name: note.name, description: note.description, body: text, scope: note.scope }, note, 'refuse', true)
              know(saved.path, text)
              if (state.auto === note.key) {
                const title = titleFrom(text)
                if (title && title !== note.name) {
                  try {
                    saved = saveNote(host, as, { name: title, description: note.description, body: text, scope: note.scope }, saved, 'refuse', true)
                    know(saved.path, text)
                    state.open = saved.key
                    state.auto = saved.key
                  } catch {
                    // Another note has that name: it keeps the one it has until the line names a free one.
                  }
                }
              }
              // Other chats with the popup open see it when the watcher next looks; this editor already has the text.
              if (saved.key === note.key && !conflict) return
              break
            }
            // "Keep mine" in the editor over a version changed elsewhere: that version is kept as a note of its own
            // first; the editor's text follows as a write.
            case 'keep': {
              const note = state.open ? notes.find((n) => n.key === state.open) : undefined
              const theirs = String(action.value ?? '')
              if (!note || !theirs.trim()) return
              keepCopy(as, host, notes, note, theirs, state)
              break
            }
            case 'jump': {
              const line = Number(action.value)
              if (!Number.isInteger(line) || line < 1) return
              state.jump = { key: `${now()}:${line}`, line }
              return
            }
            // A picture pasted or dropped into the editor: saved beside the open note, in attachments/.
            case 'picture': {
              const note = state.open ? notes.find((n) => n.key === state.open) : undefined
              const { path, data } = (action.value ?? {}) as { path?: unknown; data?: unknown }
              if (!note) throw new Error('No note is open to save the picture with')
              if (typeof path !== 'string' || !PASTED_PICTURE.test(path)) throw new Error('A pasted picture goes in attachments/, named by letters, digits and dashes')
              if (typeof data !== 'string' || data.length > MAX_PICTURE_BASE64) throw new Error('That picture is too big (10 MB at most)')
              const file = join(dirname(note.path), ...path.split('/'))
              mkdirSync(dirname(file), { recursive: true })
              try {
                // Never over another picture that has the name.
                writeFileSync(file, Buffer.from(data, 'base64'), { flag: 'wx' })
              } catch (error) {
                state.notice = { text: (error as NodeJS.ErrnoException).code === 'EEXIST' ? `A picture named ${path} is already there; it shows instead` : errorText(error), tone: 'error' }
                break
              }
              return
            }
            // One click on a mention of the open note in another note: its first mention becomes a [[link]].
            case 'link-mention': {
              const open = noteOf(state.open)
              const other = noteOf(action.value)
              const text = readFileSync(other.path, 'utf8')
              const head = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[0] ?? ''
              const body = text.slice(head.length)
              const linked = linkMention(body, open.name)
              if (linked === body) return
              writeFileSync(other.path, head + linked)
              state.notice = { text: `Linked “${other.name}” to “${open.name}”`, tone: 'muted' }
              break
            }
            case 'rename':
              state.renaming = {}
              return
            case 'pin': {
              const note = noteOf(action.value)
              saveNote(host, as, { name: note.name, description: note.description, body: bodyOf(note), scope: note.scope, pinned: !note.pinned }, note, 'refuse', true)
              break
            }
            case 'sharing':
              noteOf(action.value)
              state.sharing = String(action.value)
              return
            // A switch in the open note's Shared with list. All spaces off leaves the space the popup is in (none in
            // Home); a space switched off while All spaces is on leaves every other space.
            case 'share': {
              const note = everyNote(host).find((n) => n.key === state.sharing)
              if (!note) throw new Error('That note is gone')
              const own = chainOf(host, chat.id)[0]
              const here = spaceNotes ? chainOf(host, as)[0]!.id : hasSpaceNotes(own) ? own!.id : undefined
              const spaces = spacesOf(host).map((space) => space.id)
              let next: NoteSpaces
              if (action.value === 'all') next = note.spaces === 'all' ? (here ? [here] : []) : 'all'
              else {
                const id = String(action.value)
                if (!spaces.includes(id)) throw new Error('That space is gone')
                const now = note.spaces === 'all' ? spaces : note.spaces
                next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id]
              }
              setSpaces(note, next)
              break
            }
            // Done: the list closes; a note no longer in this folder takes the list to where it is now.
            case 'shared': {
              delete state.sharing
              const note = everyNote(host).find((n) => n.key === state.open)
              if (note && work.place !== 'all' && !work.shows(note) && !notesOf(host, work).some((n) => n.key === note.key && n.pinned)) {
                const own = chainOf(host, chat.id)[0]
                const to = placeOfNote(host, note, hasSpaceNotes(own) ? own!.id : undefined)
                state.place = to
                if (to === own?.id) delete state.place
                state.query = ''
                delete state.tag
              }
              break
            }
            case 'reveal':
              await host.reveal(noteOf(action.value).path)
              return
            case 'folder': {
              const dir = globalDir(host)
              // A folder that has no notes yet is made, so there's something to show.
              mkdirSync(dir, { recursive: true })
              await host.reveal(dir)
              return
            }
            // The note joins the space's context files, as the user adding it in Context does; a subagent's space too.
            case 'context':
              host.addContextFile(chat.id, noteOf(action.value).path)
              return
            case 'tag':
              if (action.value) state.tag = String(action.value).replace(/^#/, '')
              else delete state.tag
              return
            case 'tags':
              if (action.value) state.allTags = true
              else delete state.allTags
              return
            case 'rows':
              state.allRows = !!action.value
              return
            case 'sort-folders':
              saveOrder(host, 'folders', FOLDER_SORTS, action.value)
              break
            case 'sort-notes':
              saveOrder(host, 'notes', NOTE_SORTS, action.value)
              break
            // A [[link]] clicked in the editor: its note opens, made first if there's none, in this space (all spaces
            // for Home), as Obsidian does.
            case 'link': {
              const target = oneLine(action.value)
              if (!target) return
              const found = resolveLink(notes, target)
              if (found) {
                openNote(state, found.key)
                return
              }
              const made = saveNote(host, as, { name: target, body: '', ...fresh }, undefined, 'refuse', true)
              openNote(state, made.key)
              break
            }
            case 'cancel':
              delete state.renaming
              return
            case 'renamed': {
              const note = noteOf(state.open)
              const fields = (action.value ?? {}) as Record<string, unknown>
              const name = oneLine(fields.name)
              try {
                // The note's own links to itself follow the new name too.
                const own = relink(bodyOf(note), (target) => resolveLink(notes, target)?.key === note.key, name)
                const saved = saveNote(host, as, { ...fields, body: own, scope: note.scope }, note, 'refuse', true)
                state.open = saved.key
                delete state.renaming
                delete state.auto
                if (saved.name !== note.name) {
                  const changed = relinkEverywhere(host, note, saved.name, saved.key)
                  if (changed) state.notice = { text: `Updated links in ${changed} ${changed === 1 ? 'note' : 'notes'}`, tone: 'muted' }
                }
                // The editor gets the relinked text as a new note's would.
                if (own !== bodyOf(saved)) state.doc = saved.key
              } catch (error) {
                // Shown above the form, which keeps what the user typed (same key, same starting values).
                state.renaming = { error: errorText(error) }
                return
              }
              break
            }
            case 'delete': {
              const note = noteOf(action.value)
              const linkedFrom = backlinksOf(notes, note, safeBody).map((n) => n.name)
              state.deleted = { name: note.name, scope: note.scope, file: note.file, text: readFileSync(note.path, 'utf8'), linkedFrom }
              removeNote(host, note)
              if (state.open === action.value) {
                delete state.open
                delete state.doc
              }
              delete state.renaming
              break
            }
            case 'undo': {
              const gone = state.deleted
              if (!gone) return
              delete state.deleted
              // Another note took its file meanwhile: it comes back under a free name. Its front matter brings back the
              // spaces it showed in.
              let file = gone.file
              if (host.storage.read(file) !== undefined) {
                const free = freeName(allNotes(host), gone.scope, gone.name)
                file = `${slugOf(free)}.md`
              }
              host.storage.write(file, gone.text)
              const back = allNotes(host).find((n) => n.file === file)
              if (back) openNote(state, back.key)
              break
            }
            case 'importing':
              state.importing = true
              return
            case 'cancel-import':
              delete state.importing
              return
            case 'import': {
              const raw = typeof action.value === 'string' ? action.value : String((action.value as { path?: unknown })?.path ?? '')
              const path = raw.trim().replace(/^~(?=$|\/)/, process.env.HOME ?? '~')
              if (!path) return
              try {
                const result = importFolder(path, globalDir(host))
                // Imported into a space: the notes show there alone, as a new note made there would; into Not shared,
                // nowhere.
                const stamp = spaceNotes ? [chainOf(host, as)[0]!.id] : fresh.spaces
                if (stamp) {
                  for (const file of result.written) {
                    try {
                      setSpaces({ path: file, file } as Note, stamp)
                    } catch {
                      // Gone meanwhile.
                    }
                  }
                }
                delete state.importing
                const parts = [`${result.notes} ${result.notes === 1 ? 'note' : 'notes'}`]
                if (result.attachments) parts.push(`${result.attachments} ${result.attachments === 1 ? 'picture or file' : 'pictures and files'}`)
                const skipped = result.skipped ? `; ${result.skipped} already here` : ''
                state.notice = { text: `Imported ${parts.join(' and ')}${skipped}`, tone: 'muted' }
              } catch (error) {
                state.notice = { text: errorText(error), tone: 'error' }
              }
              break
            }
            default:
              throw new Error(`Unknown action "${action.name}"`)
          }
          // Other chats showing the same notes draw them again; this one draws after its action anyway.
          watcher.seen()
          host.refresh()
        },
      },
    ],
    // onStop is only called for an extension that started.
    // Space notes from before sharing move into the one folder (it's checked again whenever notes are read).
    onStart({ host }) {
      migrateSpaceNotes(host)
    },
    onStop() {
      watcher.closeAll()
    },
    // A deleted space's notes stay: a note shared with it no longer is, and one shared with it alone is left shared
    // with no space (Home still sees it). Notes it still kept from before sharing move over first.
    onChatRemoved(chat: ChatDetail, { host }) {
      states.delete(chat.id)
      if (chat.parentId !== undefined) return
      try {
        migrateSpaceNotes(host)
      } catch {
        // Its folder went first.
      }
      if (unshareSpace(host, chat.id)) host.refresh()
    },
  }
}

export default createNotesExtension()
