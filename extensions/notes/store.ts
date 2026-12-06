import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'
import type { ChatDetail, ExtensionHost } from '@kothar/extension-api'

// The notes on disk: one plain folder of Markdown files, the extension's own (<garage>/extensions/notes/), shared by
// every space. Each note says which spaces it shows in with a `spaces` line in its front matter: `spaces: all` (or no
// line, as a file written elsewhere has) for every space, `spaces: [<space id>, …]` for some, `spaces: []` for none.
// Home sees every note. Files written elsewhere (an editor, Obsidian, git, an agent's file tools) are read as they are,
// sub-folders included, and saved back without losing what Kothar doesn't use: front matter it doesn't know, a file
// with no front matter at all, the file's name. Space notes from before sharing (a space's chat folder's notes/) move
// into the one folder by themselves (migrateSpaceNotes).

// Which spaces a note shows in: every one (new spaces too), or the ones listed (none: it's not shared, and only Home
// sees it).
export type NoteSpaces = 'all' | string[]
// How a note reads where it's seen: 'global' when it shows in every space, 'space' when it's shared with some (or
// none). A note for this space alone wins over an all-spaces one of the same name, as the closest note does.
export type NoteScope = 'global' | 'space'
export type Note = {
  // global:<file>: every note lives in the one folder.
  key: string
  name: string
  description: string
  scope: NoteScope
  spaces: NoteSpaces
  // Relative to the notes folder, with / between folders: deploys.md, Projects/plan.md.
  file: string
  path: string
  // The sub-folder it's in ('' or left out at the top).
  folder?: string
  pinned?: boolean
  // When the file was last changed and made (epoch ms; made falls back to changed where the disk doesn't keep it).
  edited?: number
  created?: number
}

export const NOTES_DIR = 'notes'
export const MAX_NAME = 80
export const MAX_DESCRIPTION = 200
// How deep sub-folders are read, and how many files at most, so a huge folder dropped in can't stall the popup.
const MAX_DEPTH = 6
const MAX_FILES = 5000
// Folders never read as notes: Obsidian's settings and trash, and anything hidden.
const SKIPPED_DIRS = new Set(['.obsidian', '.trash', 'node_modules'])
// What an import copies besides notes: pictures and PDFs a note may show or link.
const ATTACHMENT = /\.(png|jpe?g|gif|webp|svg|avif|bmp|pdf)$/i

export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)

export const oneLine = (text: unknown) => String(text ?? '').replace(/\s+/g, ' ').trim()

const baseOf = (file: string) => file.split('/').at(-1)!.replace(/\.md$/i, '')
const folderOf = (file: string) => file.split('/').slice(0, -1).join('/')

export type ParsedNote = {
  name: string
  description: string
  body: string
  // Front matter lines Kothar doesn't use, kept as they were (tags, aliases, dates…).
  extra?: string[]
  pinned?: boolean
  // Left out: every space (no spaces line, or `spaces: all`).
  spaces?: string[]
  // What the file had, so saving it changes no more than it must: no front matter at all, no name or description
  // line, no blank line after the front matter.
  frontMatter?: false
  noName?: true
  noDescription?: true
  tight?: true
}

// The name of a note whose front matter gives none: its first heading when the file is named like a slug
// (meeting-notes.md) and the heading isn't a template's {{placeholder}}, else the file's name as it is.
export function nameFromFile(file: string, body: string): string {
  const base = baseOf(file)
  if (!/^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/.test(base)) return base
  const heading = oneLine(headingsIn(body)[0]?.text)
  return heading && heading.length <= MAX_NAME && slugOf(heading) && !heading.includes('{{') ? heading : base
}

// The front matter's name, description and pin, the lines it has besides, and the body after it (and after the blank
// line noteText puts there). A file without front matter, or without a name in it, is named by nameFromFile.
export function parseNote(text: string, file: string): ParsedNote {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!match) return { name: nameFromFile(file, text), description: '', body: text, frontMatter: false }
  const fields: Record<string, string> = {}
  const extra: string[] = []
  // The spaces line's "- id" items, when it's written as a YAML block list.
  const listed: string[] = []
  // A line that starts with a space or "- " continues the key above it (a YAML list or block); it goes where its key
  // went.
  let keep = true
  let key = ''
  for (const line of match[1]!.split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (/^\s|^-\s/.test(line) || colon <= 0) {
      if (keep) extra.push(line)
      else if (key === 'spaces' && /^\s*-\s+\S/.test(line)) listed.push(line.replace(/^\s*-\s+/, ''))
      continue
    }
    key = line.slice(0, colon).trim().toLowerCase()
    keep = !['name', 'description', 'pinned', 'spaces'].includes(key)
    if (keep) extra.push(line)
    else fields[key] = line.slice(colon + 1).trim()
  }
  const spaces = fields.spaces === undefined ? undefined : spacesOf(fields.spaces, listed)
  const rest = text.slice(match[0].length)
  const gap = /^\r?\n/.exec(rest)
  const body = gap ? rest.slice(gap[0].length) : rest
  return {
    name: fields.name || nameFromFile(file, body),
    description: fields.description ?? '',
    body,
    ...(extra.length && { extra }),
    ...(fields.pinned === 'true' && { pinned: true }),
    ...(spaces && { spaces }),
    ...(fields.name === undefined && { noName: true }),
    ...(fields.description === undefined && { noDescription: true }),
    ...(!gap && rest && { tight: true }),
  }
}

// A spaces line's value: all, or a list of space ids ([a, b], a bare id, or a block list below it). Empty: none.
function spacesOf(value: string, listed: string[]): string[] | undefined {
  const clean = (id: string) => id.trim().replace(/^["']|["']$/g, '').trim()
  if (clean(value).toLowerCase() === 'all') return undefined
  const ids = [...value.replace(/^\[|\]$/g, '').split(','), ...listed].map(clean).filter(Boolean)
  return [...new Set(ids)]
}

export type NoteShape = {
  extra?: string[]
  pinned?: boolean
  // Which spaces it shows in: every one (the default) writes no line.
  spaces?: NoteSpaces
  // Leave out the name line (the file names the note) or an empty description line, as the file had them.
  noName?: boolean
  noDescription?: boolean
  // No blank line after the front matter.
  tight?: boolean
}

// A note's file. exact: the body as the editor has it, byte for byte, so what's typed comes back the same; otherwise
// (an agent's write_note) its leading blank lines go and it ends in one newline. With nothing to put in front matter
// (shape says to leave the name and description out, and there's nothing else), the file is the body alone.
export function noteText(name: string, description: string, body: string, exact = false, shape: NoteShape = {}) {
  const text = exact ? body : body.replace(/^\n+/, '').replace(/\s*$/, '\n')
  const lines = [
    ...(shape.noName ? [] : [`name: ${oneLine(name)}`]),
    ...(shape.noDescription && !oneLine(description) ? [] : [`description: ${oneLine(description)}`]),
    ...(shape.pinned ? ['pinned: true'] : []),
    ...(shape.spaces && shape.spaces !== 'all' ? [`spaces: [${shape.spaces.join(', ')}]`] : []),
    ...(shape.extra ?? []),
  ]
  if (!lines.length) return text
  return `---\n${lines.join('\n')}\n---\n${shape.tight ? '' : '\n'}${text}`
}

// A chat and every chat above it, top first. A note's space is the top: workers share their space's notes.
export function chainOf(host: ExtensionHost, chatId: string): ChatDetail[] {
  const chain: ChatDetail[] = []
  for (let chat = host.chat(chatId); chat; chat = chat.parentId === undefined ? undefined : host.chat(chat.parentId)) {
    chain.unshift(chat)
    if (chain.length > 32) break
  }
  return chain
}

// Whether a chat's top is a space, with notes shared with it. A chat that keeps no context of its own (Home) has no
// space: it sees every note instead.
export const hasSpaceNotes = (space: ChatDetail | undefined) => !!space?.keepsContext

// Whether a note shows in a space (undefined: Home, which sees every note).
export const showsIn = (note: { spaces: NoteSpaces }, spaceId: string | undefined) =>
  spaceId === undefined || note.spaces === 'all' || note.spaces.includes(spaceId)

const scopeOf = (spaces: NoteSpaces): NoteScope => (spaces === 'all' ? 'global' : 'space')

/** Every note file under dir, as paths relative to it with / between folders, sub-folders included. */
export function filesIn(dir: string): string[] {
  const found: string[] = []
  const walk = (at: string, prefix: string, depth: number) => {
    let entries
    try {
      entries = readdirSync(at, { withFileTypes: true })
    } catch {
      return
    }
    // A folder's own notes come before its sub-folders', so a big sub-folder can't push them past MAX_FILES.
    for (const entry of entries) {
      if (found.length >= MAX_FILES) return
      if (!entry.name.startsWith('.') && entry.isFile() && /\.md$/i.test(entry.name)) found.push(prefix + entry.name)
    }
    for (const entry of entries) {
      if (found.length >= MAX_FILES) return
      if (!entry.name.startsWith('.') && entry.isDirectory() && depth < MAX_DEPTH && !SKIPPED_DIRS.has(entry.name)) {
        walk(join(at, entry.name), `${prefix}${entry.name}/`, depth + 1)
      }
    }
  }
  if (existsSync(dir)) walk(dir, '', 0)
  return found
}

// Each note file read lately, by path, with the stat it was read at: a file whose stat hasn't changed isn't read or
// parsed again, so drawing thousands of notes reads only the ones that changed. Writes change the stat.
const reads = new Map<string, { stamp: string; parsed: ParsedNote; file: string }>()
const MAX_READS = 20_000

/** A note file's parsed text, read again only when its size, times or inode changed since the last read. */
export function parsedAt(path: string, file: string, stat = statSync(path)): ParsedNote {
  const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`
  const cached = reads.get(path)
  if (cached && cached.stamp === stamp && cached.file === file) return cached.parsed
  const parsed = parseNote(readFileSync(path, 'utf8'), file)
  if (reads.size >= MAX_READS) reads.clear()
  reads.set(path, { stamp, parsed, file })
  return parsed
}

/** Every note in a notes folder, each with the spaces it shows in. */
export function notesIn(dir: string): Note[] {
  return filesIn(dir).flatMap((file) => {
    const path = join(dir, ...file.split('/'))
    try {
      const stat = statSync(path)
      const { name, description, pinned, spaces = 'all' } = parsedAt(path, file, stat)
      const folder = folderOf(file)
      return [
        {
          key: `global:${file}`,
          name,
          description,
          scope: scopeOf(spaces),
          spaces,
          file,
          path,
          ...(folder && { folder }),
          ...(pinned && { pinned }),
          edited: stat.mtimeMs,
          created: stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs,
        },
      ]
    } catch {
      return []
    }
  })
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
// By name, numbers in order (Note 2 before Note 10).
export const byName = (a: Note, b: Note) => collator.compare(a.name, b.name) || collator.compare(a.file, b.file)

export type NoteSort = 'edited' | 'created' | 'title'
export const SORTS: NoteSort[] = ['edited', 'created', 'title']
export function sortNotes(notes: Note[], sort: NoteSort): Note[] {
  const time = (note: Note) => (sort === 'created' ? note.created : note.edited) ?? 0
  return [...notes].sort(sort === 'title' ? byName : (a, b) => time(b) - time(a) || byName(a, b))
}

// The one notes folder every note lives in.
export const globalDir = (host: ExtensionHost) => host.storage.dir
// Where a space kept its notes before sharing: read only to move them into the one folder.
export const spaceDir = (host: ExtensionHost, spaceId: string) => join(host.chatStorage(spaceId).dir, NOTES_DIR)

// Every note, as Home sees them: the ones for all spaces, then the rest, each by name. Space notes left from before
// sharing move in first.
export function allNotes(host: ExtensionHost): Note[] {
  migrateSpaceNotes(host)
  const notes = notesIn(globalDir(host)).sort(byName)
  return [...notes.filter((note) => note.scope === 'global'), ...notes.filter((note) => note.scope === 'space')]
}

// The notes a chat reaches: the ones for all spaces, then the ones shared with its space, each by name. Home, which
// has no space, reaches every note.
export function notesFor(host: ExtensionHost, chatId: string): Note[] {
  const space = chainOf(host, chatId)[0]
  const notes = allNotes(host)
  if (!hasSpaceNotes(space)) return notes
  return notes.filter((note) => showsIn(note, space!.id))
}

// Space notes from before sharing, by space: each space's notes/ folder moves into the one folder, every note in it
// shared with that space alone. Lossless and safe to run again: a file goes to a free name (plan 2.md) when another
// one has its name, keeping the note's name, and a picture that moves to a free name has the links to it follow; a
// file already moved (the same bytes at its place) isn't copied twice. The space's folder stays, renamed, as a backup:
// that it's gone is the marker. Returns how many notes moved.
export const LEGACY_BACKUP = 'notes (before sharing)'
export function migrateSpaceNotes(host: ExtensionHost): number {
  let moved = 0
  for (const { chatId, storage } of host.everyChatStorage()) {
    const from = join(storage.dir, NOTES_DIR)
    if (!existsSync(from)) continue
    try {
      moved += moveIntoPool(from, globalDir(host), chatId)
      renameSync(from, freeDir(join(storage.dir, LEGACY_BACKUP)))
    } catch {
      // Left as it is, to try again on the next look; nothing was removed.
    }
  }
  return moved
}

function freeDir(path: string) {
  if (!existsSync(path)) return path
  for (let i = 2; ; i++) if (!existsSync(`${path} ${i}`)) return `${path} ${i}`
}

// Puts the bytes made for each place at the first free place (path, then path 2, path 3…), or nowhere when one of
// them already holds exactly those bytes (moved before). Returns where they are.
// gap: what goes before the number (a note's file takes a space, as an import does; a picture a dash, so a link to it
// needs no escaping).
function placeAt(path: string, bytes: (at: string) => Buffer, gap = ' '): string {
  const dot = path.lastIndexOf('.') > path.lastIndexOf(sep) ? path.lastIndexOf('.') : path.length
  for (let i = 1; ; i++) {
    const at = i === 1 ? path : `${path.slice(0, dot)}${gap}${i}${path.slice(dot)}`
    const wanted = bytes(at)
    if (!existsSync(at)) {
      mkdirSync(dirname(at), { recursive: true })
      writeFileSync(at, wanted)
      return at
    }
    if (readFileSync(at).equals(wanted)) return at
  }
}

// Every file under a folder (relative, with /), hidden ones and Obsidian's own aside.
function everyFileIn(dir: string): string[] {
  const found: string[] = []
  const walk = (at: string, prefix: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || SKIPPED_DIRS.has(entry.name)) continue
      if (entry.isDirectory()) walk(join(at, entry.name), `${prefix}${entry.name}/`)
      else if (entry.isFile()) found.push(prefix + entry.name)
    }
  }
  walk(dir, '')
  return found
}

function moveIntoPool(from: string, pool: string, spaceId: string): number {
  const files = everyFileIn(from)
  // Pictures and other files first, so a note can follow one that went to a free name.
  const renamed = new Map<string, string>()
  for (const file of files.filter((f) => !/\.md$/i.test(f))) {
    const bytes = readFileSync(join(from, ...file.split('/')))
    const at = placeAt(join(pool, ...file.split('/')), () => bytes, '-')
    const now = relative(pool, at).split(sep).join('/')
    if (now !== file) renamed.set(file, now)
  }
  let moved = 0
  for (const file of files.filter((f) => /\.md$/i.test(f))) {
    const parsed = parseNote(readFileSync(join(from, ...file.split('/')), 'utf8'), file)
    let body = parsed.body
    const dir = posix.dirname(file) === '.' ? '' : posix.dirname(file)
    for (const picture of attachmentsIn(body)) {
      const to = renamed.get(posix.join(dir, picture))
      if (!to) continue
      const next = posix.relative(dir || '.', to)
      body = body.split(`(${picture})`).join(`(${next})`).split(`(<${picture}>)`).join(`(<${next}>)`).split(`(${encodeURI(picture)})`).join(`(${encodeURI(next)})`)
    }
    const text = (at: string) => {
      const kept = parsed.frontMatter === false ? { noName: true, noDescription: true } : { extra: parsed.extra, noName: parsed.noName, noDescription: parsed.noDescription, tight: parsed.tight }
      // A note named by its file keeps its name when the file takes another one.
      const sameFile = relative(pool, at).split(sep).join('/') === file
      const shape: NoteShape = { ...kept, pinned: parsed.pinned, spaces: [spaceId], noName: kept.noName && sameFile }
      return Buffer.from(noteText(parsed.name, parsed.description, body, true, shape))
    }
    placeAt(join(pool, ...file.split('/')), text)
    moved++
  }
  return moved
}

/** Rewrites a note's spaces line, leaving the rest of the file as it was. */
export function setSpaces(note: Note, spaces: NoteSpaces) {
  const parsed = parseNote(readFileSync(note.path, 'utf8'), note.file)
  const kept = parsed.frontMatter === false ? { noName: true, noDescription: true } : { extra: parsed.extra, noName: parsed.noName, noDescription: parsed.noDescription, tight: parsed.tight }
  writeFileSync(note.path, noteText(parsed.name, parsed.description, parsed.body, true, { ...kept, pinned: parsed.pinned, spaces }))
}

/** A space that was deleted: every note shared with it no longer is. A note it was the only space of is left shared
 * with none, for Home and the Not shared folder. Returns how many notes changed. */
export function unshareSpace(host: ExtensionHost, spaceId: string): number {
  let changed = 0
  for (const note of notesIn(globalDir(host))) {
    if (note.spaces === 'all' || !note.spaces.includes(spaceId)) continue
    try {
      setSpaces(note, note.spaces.filter((id) => id !== spaceId))
      changed++
    } catch {
      // Gone meanwhile.
    }
  }
  return changed
}

// Every space that keeps notes, for a change to global notes that reaches them all.
export const spacesWithNotes = (host: ExtensionHost) => host.chats().filter((chat) => chat.parentId === undefined && hasSpaceNotes(chat))

export const bodyOf = (note: Note) => parsedAt(note.path, note.file).body

// A note's body, or nothing if it went meanwhile.
export const safeBody = (note: Note) => {
  try {
    return bodyOf(note)
  } catch {
    return ''
  }
}

export function find(notes: Note[], name: unknown) {
  const wanted = oneLine(name).toLowerCase()
  return (
    notes.find((note) => note.name.toLowerCase() === wanted) ??
    notes.find((note) => note.file.toLowerCase() === `${slugOf(wanted)}.md`) ??
    notes.find((note) => baseOf(note.file).toLowerCase() === wanted)
  )
}

// Saves a note. replacing: the note being edited, removed if its file changed. scope (or spaces) says where a new note
// shows: 'space' in the chat's space alone, 'global' in every space; a note being replaced keeps the spaces it has. A
// note keeps its file (and folder) while its name stays; a new name makes a new file from the name, in the same folder.
// Another note the chat reaches, with the same reach, already in the file the name makes is never overwritten: it's
// refused when that note has another name (names that differ only in punctuation, such as "C++ tests" and "C tests",
// share a file), and when it has the same name unless sameName is 'replace' (write_note's rule; the popup asks for a
// new name instead). Any other note in that file (one this chat doesn't reach, or one for all spaces beside a space
// note) leaves the new one a free file: plan-2.md. exact: keep the body byte for byte (the editor). The replaced file's
// front matter that Kothar doesn't use is kept; pinned changes the pin.
export function saveNote(
  host: ExtensionHost,
  chatId: string,
  input: { name?: unknown; description?: unknown; body?: unknown; scope?: unknown; spaces?: NoteSpaces; pinned?: boolean; folder?: string },
  replacing?: Note,
  sameName: 'replace' | 'refuse' = 'replace',
  exact = false,
): Note {
  const name = oneLine(input.name)
  if (!name) throw new Error('A note needs a name')
  if (name.length > MAX_NAME) throw new Error(`A note's name is at most ${MAX_NAME} characters`)
  const description = oneLine(input.description)
  if (description.length > MAX_DESCRIPTION) throw new Error(`A note's description is one line of at most ${MAX_DESCRIPTION} characters`)
  const slug = slugOf(name)
  if (!slug) throw new Error('A note\'s name needs a letter or digit')
  const space = chainOf(host, chatId)[0]
  if (!space) throw new Error(`Unknown chat "${chatId}"`)
  const asked: NoteScope = input.scope === 'global' || input.scope === 'all' ? 'global' : input.scope === 'space' ? 'space' : hasSpaceNotes(space) ? 'space' : 'global'
  const scope: NoteScope = input.spaces ? scopeOf(input.spaces) : replacing ? replacing.scope : asked
  if (!input.spaces && !replacing && scope === 'space' && !hasSpaceNotes(space)) {
    throw new Error(`${space.name} has no space of its own; save the note for all spaces`)
  }
  const notes = notesFor(host, chatId)
  const pool = notesIn(globalDir(host))
  // write_note naming a note that's already there replaces that one, in its own file.
  const target = replacing ?? (sameName === 'replace' ? notes.find((n) => n.scope === scope && n.name.toLowerCase() === name.toLowerCase()) : undefined)
  const spaces: NoteSpaces = input.spaces ?? target?.spaces ?? (scope === 'global' ? 'all' : [space.id])
  const keepsFile = !!target && target.name === name
  const folder = target ? (target.folder ?? '') : folderName(input.folder)
  let file = keepsFile ? target!.file : `${folder ? `${folder}/` : ''}${slug}.md`
  const existing = pool.find((note) => note.key === `global:${file}`)
  if (existing && existing.key !== target?.key) {
    const reached = notes.some((note) => note.key === existing.key) && existing.scope === scope
    if (reached) {
      const where = scope === 'global' ? 'for all spaces' : 'in this space'
      if (existing.name.toLowerCase() !== name.toLowerCase()) {
        throw new Error(`"${name}" would share the file ${file} with the note "${existing.name}" ${where}: pick another name`)
      }
      if (sameName === 'refuse') throw new Error(`A note named "${existing.name}" already exists ${where}: pick another name`)
    } else file = freeFile(pool, file)
  }
  const key = `global:${file}`
  const before = target ? readShape(target) : undefined
  const shape: NoteShape = {
    ...before,
    spaces,
    pinned: input.pinned ?? target?.pinned ?? false,
    // The name line stays left out only while the file (or its heading) still names the note.
    noName: !!before?.noName && (baseOf(file) === name || (keepsFile && target!.name === name)),
  }
  const text = noteText(name, description, String(input.body ?? ''), exact, shape)
  host.storage.write(file, text)
  if (replacing && replacing.key !== key) removeNote(host, replacing)
  const saved = notesIn(globalDir(host)).find((note) => note.key === key)
  if (!saved) throw new Error('The note was saved but can\'t be read back')
  return saved
}

// plan.md → plan-2.md, plan-3.md…: the first file no note has.
function freeFile(pool: Note[], file: string) {
  const taken = new Set(pool.map((note) => note.file.toLowerCase()))
  const stem = file.replace(/\.md$/i, '')
  for (let i = 2; ; i++) if (!taken.has(`${stem}-${i}.md`.toLowerCase())) return `${stem}-${i}.md`
}

// A sub-folder a new note may be made in: plain names joined by /, nothing hidden or climbing out.
function folderName(folder: string | undefined): string {
  const parts = (folder ?? '').split('/').map((part) => part.trim()).filter(Boolean)
  if (parts.some((part) => part.startsWith('.') || /[\\:]/.test(part))) throw new Error(`"${folder}" isn't a folder a note can be made in`)
  return parts.join('/')
}

// How a note's file is laid out, to keep when it's saved again.
function readShape(note: Note): NoteShape {
  try {
    const parsed = parseNote(readFileSync(note.path, 'utf8'), note.file)
    if (parsed.frontMatter === false) return { noName: true, noDescription: true }
    return { extra: parsed.extra, noName: parsed.noName, noDescription: parsed.noDescription, tight: parsed.tight }
  } catch {
    return {}
  }
}

export function removeNote(host: ExtensionHost, note: Note) {
  host.storage.remove(note.file)
}

// A name no note in the scope has yet: Untitled, then Untitled 2, 3…
export function freeName(notes: Note[], scope: NoteScope, base = 'Untitled') {
  const taken = new Set(notes.filter((n) => n.scope === scope).flatMap((n) => [n.file.toLowerCase(), n.name.toLowerCase()]))
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base} ${i}`
    if (!taken.has(`${slugOf(name)}.md`) && !taken.has(name.toLowerCase())) return name
  }
}

// The note whose name is closest to a name no note has, for an error: one sharing its file (names that differ only in
// punctuation, such as "C++ tests" and "C tests"), else one whose name contains it or is contained in it.
const closestTo = (notes: Note[], label: string) => {
  const wanted = label.toLowerCase()
  const slug = slugOf(label)
  return (
    notes.find((note) => slug && note.file.toLowerCase() === `${slug}.md`) ??
    notes.find((note) => wanted && (note.name.toLowerCase().includes(wanted) || wanted.includes(note.name.toLowerCase())))
  )
}

// Finds the note delete_note names, among the notes the caller can see, by exact name only (letter case aside): a
// deletion never falls back to a note that merely shares the name's file. scope picks between a note for all spaces
// ('global', or 'all') and one shared with this space ('space') of the same name; without it, that case is refused
// rather than guessed.
export function noteToDelete(notes: Note[], name: unknown, scope?: unknown): Note {
  const wantedScope = scope === 'all' ? 'global' : scope
  const scoped = wantedScope === 'global' || wantedScope === 'space'
  const wanted = scoped ? notes.filter((note) => note.scope === wantedScope) : notes
  const label = oneLine(name)
  const exact = wanted.filter((note) => note.name.toLowerCase() === label.toLowerCase())
  if (exact.length > 1) throw new Error(`More than one note is named "${label}" (one for all spaces, one for this space): say which with scope`)
  if (exact[0]) return exact[0]
  const closest = closestTo(notes, label)
  const hint = closest ? `; the closest is "${closest.name}" (${closest.scope === 'global' ? 'all spaces' : 'space'})` : ''
  throw new Error(`No note named "${label}"${scoped ? ` in ${wantedScope === 'global' ? 'notes for all spaces' : 'this space’s notes'}` : ''}${hint}; list_notes lists them`)
}

// Whether every letter of query appears in text in order (letter case aside), as a quick switcher matches "grcs" to
// Groceries.
export function fuzzyMatches(text: string, query: string) {
  const q = query.toLowerCase().replace(/\s+/g, '')
  if (!q) return false
  const t = text.toLowerCase()
  let at = 0
  for (const ch of q) {
    at = t.indexOf(ch, at)
    if (at < 0) return false
    at++
  }
  return true
}

// The notes whose name, description or text holds every word of the query (letter case aside): names first (ones
// starting with the query before the rest), then text. fuzzy: then notes whose name has the query's letters in order.
export function searchNotes(notes: Note[], query: string, body: (note: Note) => string = bodyOf, fuzzy = false): Note[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return notes
  const whole = words.join(' ')
  const starts: Note[] = []
  const named: Note[] = []
  const inText: Note[] = []
  const loose: Note[] = []
  for (const note of notes) {
    const head = `${note.name}\n${note.description}`.toLowerCase()
    if (words.every((w) => head.includes(w))) (note.name.toLowerCase().startsWith(whole) ? starts : named).push(note)
    else {
      let text = ''
      try {
        text = body(note).toLowerCase()
      } catch {
        // Gone meanwhile.
      }
      if (words.every((w) => head.includes(w) || text.includes(w))) inText.push(note)
      else if (fuzzy && fuzzyMatches(note.name, whole)) loose.push(note)
    }
  }
  return [...starts, ...named, ...inText, ...loose]
}

// The first line of a note's text holding a word of the query, trimmed around it, for a search result.
export function snippetOf(text: string, query: string, max = 90): string | undefined {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return undefined
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const lower = line.toLowerCase()
    const at = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0))
    if (!Number.isFinite(at)) continue
    const start = Math.max(0, at - 30)
    const cut = line.slice(start, start + max)
    return `${start > 0 ? '…' : ''}${cut}${start + max < line.length ? '…' : ''}`
  }
  return undefined
}

// [[wikilinks]]: the target is what's before any | (alias) or # (heading), as Obsidian reads it. The editor draws the
// same syntax (its own parser), and its clicks send the target.
export const linkTarget = (inner: string) => inner.split('|')[0]!.split('#')[0]!.trim()

// Fenced code blocks and inline code spans, which hold no links or tags.
const CODE = /^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))|`[^`\n]*`/gm
const withoutCode = (text: string) => text.replace(CODE, '')
// Runs edit on the text outside code, keeping code as it is.
function outsideCode(text: string, edit: (part: string) => string) {
  let out = ''
  let last = 0
  for (const match of text.matchAll(CODE)) {
    out += edit(text.slice(last, match.index)) + match[0]
    last = match.index + match[0].length
  }
  return out + edit(text.slice(last))
}

/** Every [[wikilink]] target in a note's text, in order, without repeats. */
export function linksIn(text: string): string[] {
  const found: string[] = []
  for (const match of withoutCode(text).matchAll(/\[\[([^[\]\n]+)\]\]/g)) {
    const target = linkTarget(match[1]!)
    if (target && !found.includes(target)) found.push(target)
  }
  return found
}

/**
 * Every #tag in a note's text, without its #, in order, without repeats: # after a space, a bracket or the line's start,
 * then letters, digits, _, - or /, not all digits (so #12 and headings aren't tags).
 */
export function tagsIn(text: string): string[] {
  const found: string[] = []
  for (const match of withoutCode(text).matchAll(/(?:^|[\s(])#([\p{L}\p{N}_\-/]+)/gmu)) {
    const tag = match[1]!
    if (!/^\d+$/.test(tag) && !found.includes(tag)) found.push(tag)
  }
  return found
}

/** The tags a file's front matter lists (tags: [a, b], tags: a b, or a "- a" list below it), as Obsidian keeps them. */
export function frontMatterTags(extra: string[] | undefined): string[] {
  const found: string[] = []
  const add = (tag: string) => {
    const clean = tag.trim().replace(/^["']|["']$/g, '').replace(/^#/, '')
    if (clean && !found.includes(clean)) found.push(clean)
  }
  let inTags = false
  for (const line of extra ?? []) {
    const field = /^(tags?)\s*:\s*(.*)$/i.exec(line)
    if (field) {
      inTags = true
      for (const tag of field[2]!.replace(/^\[|\]$/g, '').split(/[,\s]+/)) add(tag)
      continue
    }
    const item = /^\s*-\s+(.*)$/.exec(line)
    if (inTags && item) add(item[1]!)
    else if (!/^\s/.test(line)) inTags = false
  }
  return found
}

type LinkIndex = { byName: Map<string, number[]>; byFile: Map<string, number[]>; byBase: Map<string, number[]> }
// The lookup tables resolveLink builds once per list of notes, so resolving every link in a list stays linear.
const indexes = new WeakMap<Note[], LinkIndex>()

function linkIndexOf(notes: Note[]): LinkIndex {
  let index = indexes.get(notes)
  if (index) return index
  index = { byName: new Map(), byFile: new Map(), byBase: new Map() }
  const add = (map: Map<string, number[]>, key: string, i: number) => {
    const list = map.get(key)
    if (list) list.push(i)
    else map.set(key, [i])
  }
  notes.forEach((note, i) => {
    const own = note.file.toLowerCase()
    add(index!.byName, note.name.toLowerCase(), i)
    add(index!.byFile, own, i)
    add(index!.byBase, baseOf(own), i)
  })
  indexes.set(notes, index)
  return index
}

// The note a link names, among the notes a chat reaches: by name or file (letter case aside), this space's first, as
// the closest note wins in Obsidian. A link may name a file in a sub-folder by its path or by its name alone. The list
// is indexed on first use, so it mustn't change after.
export function resolveLink(notes: Note[], target: string): Note | undefined {
  const wanted = target.trim().toLowerCase()
  const { byName, byFile, byBase } = linkIndexOf(notes)
  const hits = [...(byName.get(wanted) ?? []), ...(byFile.get(`${wanted}.md`) ?? []), ...(byFile.get(`${slugOf(target)}.md`) ?? []), ...(byBase.get(wanted) ?? [])]
  if (!hits.length) return undefined
  hits.sort((a, b) => a - b)
  return notes[hits.find((i) => notes[i]!.scope === 'space') ?? hits[0]!]
}

// The notes that link to a note, by name.
export function backlinksOf(notes: Note[], to: Note, body: (note: Note) => string = bodyOf): Note[] {
  return notes.filter((note) => {
    if (note.key === to.key) return false
    try {
      return linksIn(body(note)).some((target) => resolveLink(notes, target)?.key === to.key)
    } catch {
      return false
    }
  })
}

/**
 * The text with every [[link]] whose target `points` says names the renamed note pointed at its new name instead,
 * keeping any #heading and |alias; links in code stay as they are.
 */
export function relink(text: string, points: (target: string) => boolean, to: string): string {
  return outsideCode(text, (part) =>
    part.replace(/\[\[([^[\]\n]+)\]\]/g, (whole, inner: string) => {
      if (!points(linkTarget(inner))) return whole
      const cut = inner.search(/[|#]/)
      return `[[${to}${cut < 0 ? '' : inner.slice(cut)}]]`
    }),
  )
}

/**
 * Points every link to `from` at its new name, in the notes that can see it: in each space it shows in, the notes
 * there (a note for that space alone of the same name still wins, so links to it stay), then in Home's view the notes
 * no space reaches (not shared). Each note's links are read as one place resolves them, the first that has it. Returns
 * how many notes changed. Front matter is kept as it was.
 */
export function relinkEverywhere(host: ExtensionHost, from: Note, to: string, savedKey?: string): number {
  // Called once the note is saved under its new name: links are read as they pointed before.
  const others = notesIn(globalDir(host)).filter((n) => n.key !== savedKey && n.key !== from.key)
  const view = (spaceId: string | undefined) => {
    const seen = [...others.filter((n) => showsIn(n, spaceId)), from]
    const global = seen.filter((n) => n.scope === 'global').sort(byName)
    return [...global, ...seen.filter((n) => n.scope === 'space').sort(byName)]
  }
  const groups: Note[][] = spacesWithNotes(host)
    .filter((space) => showsIn(from, space.id))
    .map((space) => view(space.id))
  // Home: the notes no space reaches.
  const spaceIds = new Set(spacesWithNotes(host).map((space) => space.id))
  const reachedBySpace = (n: Note) => n.spaces === 'all' || n.spaces.some((id) => spaceIds.has(id))
  groups.push(view(undefined).filter((n) => n.key === from.key || !reachedBySpace(n)))
  const handled = new Set<string>()
  const changed = new Set<string>()
  for (const notes of groups) {
    for (const note of notes) {
      if (note.key === from.key || note.key === savedKey || handled.has(note.path)) continue
      handled.add(note.path)
      let text: string
      try {
        text = readFileSync(note.path, 'utf8')
      } catch {
        continue
      }
      const head = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[0] ?? ''
      const body = text.slice(head.length)
      const next = relink(body, (target) => resolveLink(notes, target)?.key === from.key, to)
      if (next === body) continue
      writeFileSync(note.path, head + next)
      changed.add(note.path)
    }
  }
  return changed.size
}

/**
 * The notes that name a note in their text without a [[link]] to it (Obsidian's unlinked mentions): its whole name, as
 * words, outside code and links. Names under 3 letters are too common to count.
 */
export function mentionsOf(notes: Note[], to: Note, body: (note: Note) => string = bodyOf): Note[] {
  if (to.name.trim().length < 3) return []
  const escaped = to.name.trim().replace(/[.*+?^$()|[\]\\{}]/g, '\\$&')
  const name = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu')
  return notes.filter((note) => {
    if (note.key === to.key) return false
    try {
      const text = body(note)
      if (linksIn(text).some((target) => resolveLink(notes, target)?.key === to.key)) return false
      return name.test(withoutCode(text).replace(/\[\[[^\]\n]*\]\]/g, ' '))
    } catch {
      return false
    }
  })
}

export type NoteQuery = { text: string; tags: string[]; paths: string[]; spaces: string[] }

/** A space's name as an in: filter writes it: lower case, its spaces as dashes ("My site" is in:my-site). */
export const spaceSlug = (name: string) => name.trim().toLowerCase().replace(/\s+/g, '-')

/**
 * A search split into its words and its filters: #x (or tag:x) for a tag, in:x for a space (in:all for the notes
 * shared with every space, in:none for those shared with none), and path:x, as Obsidian's search reads them.
 */
export function parseQuery(query: string): NoteQuery {
  const parsed: NoteQuery = { text: '', tags: [], paths: [], spaces: [] }
  const words: string[] = []
  for (const word of query.split(/\s+/).filter(Boolean)) {
    const filter = /^(tag|path|in):(.+)$/i.exec(word)
    const kind = filter?.[1]!.toLowerCase()
    if (filter) (kind === 'tag' ? parsed.tags : kind === 'in' ? parsed.spaces : parsed.paths).push(filter[2]!.replace(/^#/, '').toLowerCase())
    else if (/^#[\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*$/u.test(word)) parsed.tags.push(word.slice(1).toLowerCase())
    else words.push(word)
  }
  parsed.text = words.join(' ')
  return parsed
}

/** Whether a note passes a query's filters: every tag (or a tag under it, as #a covers #a/b) and every path part. */
export function passesFilters(note: Note, tags: string[], query: NoteQuery): boolean {
  const own = tags.map((t) => t.toLowerCase())
  const file = note.file.toLowerCase()
  return (
    query.tags.every((tag) => own.some((t) => t === tag || t.startsWith(`${tag}/`))) &&
    query.paths.every((path) => file.includes(path))
  )
}

/** A note's tags: its front matter's and its text's #tags, without repeats. */
export function tagsOf(note: Note): string[] {
  try {
    const parsed = parsedAt(note.path, note.file)
    return [...new Set([...frontMatterTags(parsed.extra), ...tagsIn(parsed.body)])]
  } catch {
    return []
  }
}

// Where daily notes and templates live in a notes folder, as Obsidian's defaults name them.
export const DAILY_DIR = 'Daily'
export const TEMPLATES_DIR = 'Templates'

/** A day as a daily note names it: 2026-11-29, in local time. */
export const dayName = (at: number) => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The notes kept in a Templates/ folder, by name. */
export const templatesIn = (notes: Note[]) => notes.filter((note) => note.folder === TEMPLATES_DIR || note.folder?.startsWith(`${TEMPLATES_DIR}/`)).sort(byName)

/** A template's text for a new note: {{title}}, {{date}} and {{time}} filled in, as Obsidian's templates do. */
export function fillTemplate(text: string, title: string, at: number): string {
  const d = new Date(at)
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return text.replace(/\{\{\s*(title|date|time)\s*\}\}/gi, (_, key: string) => ({ title, date: dayName(at), time })[key.toLowerCase() as 'title'])
}

/** A note's text after edit_note: `old` swapped for `new` where it occurs exactly once, then `append` added on a new line. */
export function editedBody(body: string, edit: { append?: unknown; old?: unknown; new?: unknown }): string {
  let text = body
  if (edit.old !== undefined) {
    const old = String(edit.old)
    if (!old) throw new Error('old must be some text from the note')
    const at = text.indexOf(old)
    if (at < 0) throw new Error('old isn’t in the note: read_note it and copy the passage exactly')
    if (text.indexOf(old, at + 1) >= 0) throw new Error('old is in the note more than once: include more of the lines around it')
    text = text.slice(0, at) + String(edit.new ?? '') + text.slice(at + old.length)
  }
  if (edit.append !== undefined && String(edit.append)) {
    text = `${text.replace(/\n*$/, '')}${text.trim() ? '\n' : ''}${String(edit.append).replace(/\n*$/, '')}\n`
  }
  return text
}

// The lines of a note that hold a word of the query, for search_notes.
export function hitsIn(note: Note, query: string, maxHits = 3, maxChars = 200) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return bodyOf(note)
    .split('\n')
    .filter((line) => words.some((w) => line.toLowerCase().includes(w)))
    .slice(0, maxHits)
    .map((line) => (line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line))
}

/** Words in a note's text, as a notes app counts them: runs of letters or digits, Markdown marks aside. */
export const wordCount = (text: string) => text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu)?.length ?? 0

/** A time as a notes list shows it: just now, 5m, 3h, yesterday, a weekday this week, then the date. */
export function shortTime(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const day = new Date(at)
  const days = Math.floor(hours / 24)
  if (days < 2) return 'yesterday'
  if (days < 7) return day.toLocaleDateString(undefined, { weekday: 'short' })
  const thisYear = day.getFullYear() === new Date(now).getFullYear()
  return day.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(!thisYear && { year: 'numeric' }) })
}

// written: the notes it copied, by path.
export type ImportResult = { notes: number; attachments: number; skipped: number; written: string[] }

/**
 * Copies a folder of Markdown files (an Obsidian vault, a Bear or Notes export) into a notes folder, sub-folders kept,
 * with the pictures and PDFs beside them. Obsidian's settings, hidden files and anything else stay behind. A file
 * already there with the same text is skipped; one with other text gets a free name (plan 2.md). Files are copied as
 * they are, so their front matter, if any, stays.
 */
export function importFolder(from: string, to: string): ImportResult {
  const source = realOf(resolve(from))
  if (!existsSync(source) || !statSync(source).isDirectory()) throw new Error(`No folder at ${from}`)
  const target = resolve(to)
  const realTarget = realOf(target)
  const inside = (a: string, b: string) => a === b || a.startsWith(b + sep)
  if (inside(realTarget, source) || inside(source, realTarget)) throw new Error('Pick a folder outside the notes folder')
  const result: ImportResult = { notes: 0, attachments: 0, skipped: 0, written: [] }
  let seen = 0
  const walk = (at: string, depth: number) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (seen >= MAX_FILES) return
      if (entry.name.startsWith('.') || SKIPPED_DIRS.has(entry.name)) continue
      const path = join(at, entry.name)
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH) walk(path, depth + 1)
        continue
      }
      const note = /\.md$/i.test(entry.name)
      if (!entry.isFile() || (!note && !ATTACHMENT.test(entry.name))) continue
      seen++
      const rel = relative(source, path)
      let dest = join(target, rel)
      if (existsSync(dest)) {
        if (readFileSync(dest).equals(readFileSync(path))) {
          result.skipped++
          continue
        }
        dest = freePath(dest)
      }
      mkdirSync(dirname(dest), { recursive: true })
      copyFileSync(path, dest)
      if (note) {
        result.notes++
        result.written.push(dest)
      } else result.attachments++
    }
  }
  walk(source, 0)
  return result
}

function realOf(path: string) {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

// plan.md → plan 2.md, plan 3.md… whichever is free.
function freePath(path: string) {
  const dot = path.lastIndexOf('.')
  for (let i = 2; ; i++) {
    const next = `${path.slice(0, dot)} ${i}${path.slice(dot)}`
    if (!existsSync(next)) return next
  }
}

/** The headings of a note's text, outside code: each one's level, text (marks dropped) and line (from 1). */
export function headingsIn(text: string): { level: number; text: string; line: number }[] {
  const found: { level: number; text: string; line: number }[] = []
  let fence: string | undefined
  text.split('\n').forEach((raw, i) => {
    const open = /^\s{0,3}(```|~~~)/.exec(raw)?.[1]
    if (open) {
      if (!fence) fence = open
      else if (open === fence) fence = undefined
      return
    }
    if (fence) return
    const match = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(raw)
    if (!match || !match[2]!.trim()) return
    found.push({ level: match[1]!.length, text: match[2]!.replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').replace(/[*_`~]+/g, '').trim(), line: i + 1 })
  })
  return found
}

/** Where each word of the query appears in text (letter case aside), every time, as [start, end) ranges. */
export function wordRanges(text: string, query: string): [number, number][] {
  const lower = text.toLowerCase()
  const ranges: [number, number][] = []
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + word.length)) ranges.push([at, at + word.length])
  }
  return ranges.sort((a, b) => a[0] - b[0])
}

/** The letters of a fuzzy match in text, in order (as fuzzyMatches finds them), as one-letter ranges; [] if none. */
export function fuzzyRanges(text: string, query: string): [number, number][] {
  const q = query.toLowerCase().replace(/\s+/g, '')
  const t = text.toLowerCase()
  const ranges: [number, number][] = []
  let at = 0
  for (const ch of q) {
    at = t.indexOf(ch, at)
    if (at < 0) return []
    ranges.push([at, at + 1])
    at++
  }
  return ranges
}

/**
 * The text with the first mention of a note's name (as mentionsOf finds it: whole words, outside code, links and URLs)
 * made a [[link]]: [[Name]] when it's written as the name is, else [[Name|as written]]. Unchanged if there's none.
 */
export function linkMention(text: string, name: string): string {
  const escaped = name.trim().replace(/[.*+?^$()|[\]\\{}]/g, '\\$&')
  if (name.trim().length < 3) return text
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu')
  let done = false
  return outsideCode(text, (part) => {
    if (done) return part
    // Links ([[…]], [text](url)) and bare URLs stay as they are; the name is looked for between them.
    const skip = /\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+/g
    let out = ''
    let last = 0
    const scan = (piece: string) => {
      if (done) return piece
      const match = pattern.exec(piece)
      if (!match) return piece
      done = true
      const link = match[0] === name.trim() ? `[[${name.trim()}]]` : `[[${name.trim()}|${match[0]}]]`
      return piece.slice(0, match.index) + link + piece.slice(match.index + match[0].length)
    }
    for (const m of part.matchAll(skip)) {
      out += scan(part.slice(last, m.index)) + m[0]
      last = m.index + m[0].length
    }
    return out + scan(part.slice(last))
  })
}

// Where a pasted picture goes, relative to its note's folder: attachments/<letters, digits, dashes>.<picture type>.
export const PASTED_PICTURE = /^attachments\/[A-Za-z0-9-]{1,80}\.(png|jpg|jpeg|gif|webp)$/

/** The pictures a note's text shows from its own attachments/ folder: ![…](attachments/x.png), without repeats. */
export function attachmentsIn(text: string): string[] {
  const found: string[] = []
  for (const match of withoutCode(text).matchAll(/!\[[^\]\n]*\]\(<?(attachments\/[^)\s>]+)>?\)/g)) {
    let path: string
    try {
      path = decodeURI(match[1]!)
    } catch {
      continue
    }
    if (!path.split('/').includes('..') && !found.includes(path)) found.push(path)
  }
  return found
}
