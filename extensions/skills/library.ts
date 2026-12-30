import { randomUUID } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { ExtensionStorage } from '@kothar/extension-api'
import { editedSkillText, parseSkill, skillId, skillText } from './skill-md.ts'
import type { ZipEntry } from './zip.ts'

// The user's skills: one folder each in <garage>/extensions/skills/skills/<id>/, holding its SKILL.md and whatever it
// bundles, plain files the user can edit. state.json beside them keeps which are off and where each came from. A folder
// the user puts there by hand is a skill like any other, on, from "Added by hand".
//
// Linked folders: folders elsewhere on the disk (an engine's ~/.claude/skills, any folder the user picks) whose skills
// are used where they are, with no copy, read again every time the list is asked for, so a change made outside Kothar
// (an automation updating ~/.claude/skills) reaches the next message. Only folders the user linked are read: sessions
// still start clean. A name in more than one place: Kothar's own library wins, then linked folders in the order they
// were linked; the others are shadowed, listed but not used.

export type Skill = {
  id: string
  name: string
  // What the user sees it called: the name it was installed under from a catalog, else its SKILL.md's name.
  title: string
  description: string
  dir: string
  on: boolean
  source: string
  // The linked folder it's read from, live; undefined for a skill in Kothar's own library.
  linked?: string
}

// A linked skill not used because one with the same id comes first (Kothar's own, or an earlier linked folder's).
export type ShadowedSkill = Skill & { by: Skill }

// A folder in the library that isn't a skill agents can use, and why. linked: the linked folder it's in.
export type InvalidSkill = { id: string; dir: string; error: string; linked?: string }

// A linked folder as read just now: why it can't be read, or its skills (all of them, shadowed ones too) and its
// skill folders whose SKILL.md doesn't parse.
export type LinkedFolder = { dir: string; error?: string; skills: Skill[]; invalid: InvalidSkill[] }

// What an engine's skills folder holds: whether it's there, its skills the library doesn't have, and how many it has
// that the library does.
export type FolderScan = { exists: boolean; fresh: string[]; have: number }

export type ImportResult = { source: string; imported: string[]; skipped: { name: string; why: string }[] }

// links: linked folders, in the order they were linked. linkOff: per linked folder, the ids of its skills turned off.
type State = {
  off: string[]
  sources: Record<string, { from: string; at: string; title?: string }>
  links: string[]
  linkOff: Record<string, string[]>
}

const SKILLS_DIR = 'skills'
const STATE = 'state.json'
// Kept while the user hasn't dismissed the news that state.json was damaged and set aside.
export const DAMAGED_NOTE = 'state-damaged.json'
// What one skill may bring in, so an import can't fill the disk.
export const MAX_SKILL_BYTES = 25 * 1024 * 1024
export const MAX_SKILL_FILES = 1000
const MAX_DEPTH = 12
// How deep under an import's folder skills are looked for (a repo's skills/<name>/ is 2).
const FIND_DEPTH = 4
const LEFT_OUT = new Set(['.git', 'node_modules', '.DS_Store', '__pycache__', '.venv'])

// Writes a whole file safely: to a file beside it, flushed, then renamed over it, so a full disk or a cut-off write
// leaves the old file whole. Through a symlink it writes the file the link points to and keeps the link, and the file
// keeps its permission bits. (The core's writeFileAtomic does the same; extensions don't import the core.)
export function writeWhole(file: string, text: string) {
  let target = file
  for (let hops = 0; ; hops++) {
    if (hops === 40) throw new Error(`${file} is a symlink that loops`)
    const stat = lstatSync(target, { throwIfNoEntry: false })
    if (!stat?.isSymbolicLink()) break
    target = resolve(dirname(target), readlinkSync(target))
  }
  const mode = statSync(target, { throwIfNoEntry: false })?.mode
  const temp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  try {
    const fd = openSync(temp, 'w')
    try {
      if (mode !== undefined) fchmodSync(fd, mode & 0o7777)
      writeFileSync(fd, text)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, target)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

const isEmptyDir = (path: string) => {
  try {
    return readdirSync(path).length === 0
  } catch {
    return false
  }
}

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export function createLibrary(storage: ExtensionStorage) {
  const root = join(storage.dir, SKILLS_DIR)

  const state = (): State => {
    const text = storage.read(STATE)
    try {
      const saved = JSON.parse(text ?? '{}') as Partial<State>
      return {
        off: Array.isArray(saved.off) ? saved.off : [],
        sources: saved.sources ?? {},
        links: Array.isArray(saved.links) ? saved.links.filter((dir) => typeof dir === 'string') : [],
        linkOff: saved.linkOff && typeof saved.linkOff === 'object' ? saved.linkOff : {},
      }
    } catch {
      setAside()
      return { off: [], sources: {}, links: [], linkOff: {} }
    }
  }
  // A state.json that won't parse is moved aside (never over one kept earlier), so the next save can't write over what
  // was there, and a note for the user is kept (DAMAGED_NOTE) until they dismiss it: this usually happens while Kothar
  // starts, before any window could show a message. The next read finds no file, so it neither moves nor notes again.
  const setAside = () => {
    const file = join(storage.dir, STATE)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    let aside = `${file}.damaged-${stamp}`
    for (let n = 2; existsSync(aside); n++) aside = `${file}.damaged-${stamp}-${n}`
    try {
      renameSync(file, aside)
    } catch {
      return
    }
    const text = `Your skills settings couldn't be read, so skills you'd turned off are on again and linked folders are unlinked. Turn those off and link again in Settings → Skills. The old file is kept as ${aside.slice(storage.dir.length + 1)}.`
    storage.write(DAMAGED_NOTE, `${JSON.stringify({ text })}\n`)
  }
  const damagedNote = (): { text: string; told?: boolean } | undefined => {
    try {
      const note = JSON.parse(storage.read(DAMAGED_NOTE) ?? 'null') as { text?: unknown; told?: unknown } | null
      return typeof note?.text === 'string' ? { text: note.text, ...(note.told === true && { told: true }) } : undefined
    } catch {
      return undefined
    }
  }
  const save = (next: State) => storage.write(STATE, `${JSON.stringify(next, null, 2)}\n`)

  const folders = () =>
    existsSync(root)
      ? readdirSync(root, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
          .map((entry) => entry.name)
          .sort((a, b) => a.localeCompare(b))
      : []

  const read = (id: string) => {
    const file = join(root, id, 'SKILL.md')
    if (!existsSync(file)) return { error: 'it has no SKILL.md' }
    try {
      return parseSkill(readFileSync(file, 'utf8'))
    } catch {
      return { error: "its SKILL.md can't be read" }
    }
  }

  // Every skill in Kothar's own library whose SKILL.md reads, by name.
  const own = (saved = state()): Skill[] => {
    const { off, sources } = saved
    return folders().flatMap((id) => {
      const parsed = read(id)
      if ('error' in parsed) return []
      const title = sources[id]?.title || parsed.name
      return [{ id, name: parsed.name, title, description: parsed.description, dir: join(root, id), on: !off.includes(id), source: sources[id]?.from ?? 'Added by hand' }]
    })
  }

  // One linked folder, read now: its skills, its invalid skill folders, or why it can't be read.
  const readLinked = (dir: string, saved: State): LinkedFolder => {
    const folder: LinkedFolder = { dir, skills: [], invalid: [] }
    let stat
    try {
      stat = statSync(dir)
    } catch {
      return { ...folder, error: 'The folder is gone: it was moved or deleted' }
    }
    if (!stat.isDirectory()) return { ...folder, error: "It isn't a folder any more" }
    try {
      readdirSync(dir)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      return { ...folder, error: code === 'EACCES' || code === 'EPERM' ? "Kothar isn't allowed to read it" : "It can't be read" }
    }
    const off = saved.linkOff[dir] ?? []
    for (const path of findSkills(dir, true)) {
      const base = path.split(sep).at(-1)!
      let parsed
      try {
        parsed = parseSkill(readFileSync(join(path, 'SKILL.md'), 'utf8'))
      } catch {
        parsed = { error: "its SKILL.md can't be read" }
      }
      if ('error' in parsed) {
        folder.invalid.push({ id: skillId(base) || base, dir: path, error: parsed.error, linked: dir })
        continue
      }
      const id = skillId(parsed.name) || skillId(base)
      if (!id) {
        folder.invalid.push({ id: base, dir: path, error: 'its name has no letters or digits', linked: dir })
        continue
      }
      folder.skills.push({ id, name: parsed.name, title: parsed.name, description: parsed.description, dir: path, on: !off.includes(id), source: `Linked folder ${dir}`, linked: dir })
    }
    return folder
  }

  // Every linked folder, in link order, as read now.
  const linkedFolders = (saved = state()) => saved.links.map((dir) => readLinked(dir, saved))

  // What agents can use and what's shadowed: Kothar's own skills first, then each linked folder's, in link order, a
  // name already taken shadowed.
  const resolveAll = () => {
    const saved = state()
    const used = own(saved)
    const taken = new Map(used.map((skill) => [skill.id, skill]))
    const shadowed: ShadowedSkill[] = []
    for (const folder of linkedFolders(saved)) {
      for (const skill of folder.skills) {
        const by = taken.get(skill.id)
        if (by) shadowed.push({ ...skill, by })
        else {
          taken.set(skill.id, skill)
          used.push(skill)
        }
      }
    }
    return { used, shadowed }
  }

  // Every skill agents can use (on or off): the library's own, then linked folders' not shadowed.
  const list = (): Skill[] => resolveAll().used

  // Linked skills not used because a skill with the same name comes first.
  const shadowed = (): ShadowedSkill[] => resolveAll().shadowed

  // The library's folders agents never see because their SKILL.md is missing or doesn't read. Linked folders' own
  // invalid skills are in linkedFolders().
  const invalid = (): InvalidSkill[] =>
    folders().flatMap((id) => {
      const parsed = read(id)
      return 'error' in parsed ? [{ id, dir: join(root, id), error: parsed.error }] : []
    })

  const get = (id: string) => list().find((skill) => skill.id === skillId(id) || skill.name === id)

  // On or off: a linked skill's is kept per linked folder, so a Kothar skill of the same name keeps its own.
  const setOn = (id: string, on: boolean) => {
    const skill = get(id)
    const next = state()
    if (skill?.linked) {
      const off = (next.linkOff[skill.linked] ?? []).filter((other) => other !== skill.id)
      if (!on) off.push(skill.id)
      next.linkOff[skill.linked] = off
    } else {
      next.off = next.off.filter((other) => other !== id)
      if (!on) next.off.push(id)
    }
    save(next)
  }

  // Links a folder: its skills are used where they are, read again each time. Nothing is copied.
  const link = (dir: string) => {
    const path = resolve(dir)
    if (!isDir(path)) throw new Error(`${path} isn't a folder`)
    if (path === root || path.startsWith(root + sep) || root.startsWith(path + sep)) {
      throw new Error("That's Kothar's own skills folder, or holds it; its skills are already used")
    }
    const next = state()
    if (next.links.includes(path)) throw new Error(`${path} is already linked`)
    next.links.push(path)
    save(next)
    return path
  }

  // Stops using a linked folder's skills; the folder and its files stay as they are.
  const unlink = (dir: string) => {
    const next = state()
    if (!next.links.includes(dir)) throw new Error(`${dir} isn't linked`)
    next.links = next.links.filter((other) => other !== dir)
    delete next.linkOff[dir]
    save(next)
  }

  const links = () => state().links

  // Keeps the name a catalog listed a skill under, for a skill whose SKILL.md names it only by its id.
  const setTitle = (id: string, title: string) => {
    const next = state()
    const source = next.sources[id]
    if (!source || !title.trim()) return
    source.title = title.trim()
    save(next)
  }

  const remove = (id: string) => {
    const dir = join(root, id)
    if (!folders().includes(id)) {
      const linked = get(id)?.linked
      if (linked) throw new Error(`${id} is in a linked folder, ${linked}; Kothar doesn't delete it. Turn it off, or unlink the folder.`)
      throw new Error(`There is no skill named ${id}`)
    }
    rmSync(dir, { recursive: true, force: true })
    const next = state()
    next.off = next.off.filter((other) => other !== id)
    delete next.sources[id]
    save(next)
  }

  // A folder of the library's own for unpacking into, removed by the caller.
  const scratch = () => {
    const dir = join(storage.dir, `.incoming-${randomUUID()}`)
    mkdirSync(dir, { recursive: true })
    return dir
  }

  // Copies a skill folder into dest: files and folders only. Symlinks are left out, so a skill can't bring in a link to
  // something else on the disk, and so are .git, node_modules and the like.
  const copyTree = (from: string, dest: string) => {
    let bytes = 0
    let files = 0
    const walk = (dir: string, to: string, depth: number) => {
      if (depth > MAX_DEPTH) throw new Error('its folders nest too deep')
      mkdirSync(to, { recursive: true })
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (LEFT_OUT.has(entry.name)) continue
        const path = join(dir, entry.name)
        const stat = lstatSync(path)
        if (stat.isSymbolicLink()) continue
        if (stat.isDirectory()) walk(path, join(to, entry.name), depth + 1)
        else if (stat.isFile()) {
          bytes += stat.size
          files += 1
          if (bytes > MAX_SKILL_BYTES) throw new Error(`it's over ${MAX_SKILL_BYTES / 1024 / 1024} MB`)
          if (files > MAX_SKILL_FILES) throw new Error(`it has over ${MAX_SKILL_FILES} files`)
          copyFileSync(path, join(to, entry.name))
        }
      }
    }
    walk(from, dest, 0)
  }

  // Skill folders (with a SKILL.md) in or under dir, not looking inside one once found. follow: dir is the user's own
  // (a folder they picked, ~/.claude/skills), so a linked skill folder there counts; never in unpacked archives.
  const findSkills = (dir: string, follow: boolean): string[] => {
    const found: string[] = []
    const walk = (path: string, depth: number) => {
      if (existsSync(join(path, 'SKILL.md'))) return void found.push(path)
      if (depth >= FIND_DEPTH) return
      let entries
      try {
        entries = readdirSync(path, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.') || LEFT_OUT.has(entry.name)) continue
        const child = join(path, entry.name)
        if (entry.isDirectory() || (follow && entry.isSymbolicLink() && isDir(child))) walk(follow ? realpathSync(child) : child, depth + 1)
      }
    }
    walk(dir, 0)
    return found
  }

  const scan = (dir: string): FolderScan => {
    if (!isDir(dir)) return { exists: false, fresh: [], have: 0 }
    const have = new Set(list().map((skill) => skill.id))
    const result: FolderScan = { exists: true, fresh: [], have: 0 }
    for (const path of findSkills(dir, true)) {
      try {
        const parsed = parseSkill(readFileSync(join(path, 'SKILL.md'), 'utf8'))
        if ('error' in parsed) continue
        if (have.has(skillId(parsed.name))) result.have++
        else result.fresh.push(skillId(parsed.name))
      } catch {
        // Unreadable: neither new nor had.
      }
    }
    return result
  }

  // What a folder holds that the library doesn't have yet: the ids of its skills not in the library.
  const newIn = (dir: string) => scan(dir).fresh

  // Copies every skill found in dir into the library, under its name's id. One already there (or twice in the import)
  // is skipped with a reason, as is one that isn't valid; the rest still come in. on: whether they start on.
  const importDir = (dir: string, source: string, options: { on: boolean; follow: boolean }): ImportResult => {
    const result: ImportResult = { source, imported: [], skipped: [] }
    if (!isDir(dir)) throw new Error(`${dir} isn't a folder`)
    const found = findSkills(dir, options.follow)
    if (!found.length) throw new Error(`No skills found in ${source}: a skill is a folder with a SKILL.md`)
    mkdirSync(root, { recursive: true })
    const next = state()
    const label = (path: string) => relative(dir, path) || path.split(sep).at(-1)!
    for (const path of found) {
      let parsed
      try {
        parsed = parseSkill(readFileSync(join(path, 'SKILL.md'), 'utf8'))
      } catch {
        parsed = { error: "its SKILL.md can't be read" }
      }
      if ('error' in parsed) {
        result.skipped.push({ name: label(path), why: parsed.error })
        continue
      }
      const id = skillId(parsed.name)
      if (!id) {
        result.skipped.push({ name: parsed.name, why: 'its name has no letters or digits' })
        continue
      }
      if (existsSync(join(root, id))) {
        const why = result.imported.includes(id)
          ? 'another skill in this import has the same name'
          : 'a skill with this name is already in Kothar; delete that one first to replace it'
        result.skipped.push({ name: id, why })
        continue
      }
      const incoming = join(root, `.incoming-${randomUUID()}`)
      try {
        copyTree(path, incoming)
        renameSync(incoming, join(root, id))
      } catch (error) {
        rmSync(incoming, { recursive: true, force: true })
        result.skipped.push({ name: id, why: error instanceof Error ? error.message : String(error) })
        continue
      }
      result.imported.push(id)
      next.sources[id] = { from: source, at: new Date().toISOString() }
      next.off = next.off.filter((other) => other !== id)
      if (!options.on) next.off.push(id)
    }
    save(next)
    return result
  }

  // Writes an archive's files into a scratch folder, refusing any path that would land outside it, then imports from
  // there. strip: drop the first part of every path (a GitHub archive's <owner>-<repo>-<sha>/). under: only files below
  // this folder of the archive.
  const importEntries = (entries: ZipEntry[], source: string, options: { on: boolean; strip?: boolean; under?: string }) => {
    const dir = scratch()
    try {
      const under = (options.under ?? '').replace(/^\/+|\/+$/g, '')
      let written = 0
      for (const entry of entries) {
        let path = entry.path.replaceAll('\\', '/')
        if (options.strip) path = path.split('/').slice(1).join('/')
        if (under) {
          if (!path.startsWith(`${under}/`)) continue
          path = path.slice(under.length + 1)
        }
        const parts = path.split('/')
        if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path) || parts.some((part) => part === '..' || part === '')) continue
        if (parts.some((part) => LEFT_OUT.has(part) || part === '__MACOSX')) continue
        const to = resolve(dir, ...parts)
        if (!to.startsWith(dir + sep)) continue
        mkdirSync(dirname(to), { recursive: true })
        writeFileSync(to, entry.data)
        written++
      }
      if (!written) throw new Error(under ? `Nothing found at ${under}` : 'The archive is empty')
      return importDir(dir, source, { on: options.on, follow: false })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  /** Whether a new skill can't have this id: one in the library does, readable or not, or a linked one it would shadow. */
  const has = (id: string) => (existsSync(join(root, id)) && !isEmptyDir(join(root, id))) || !!get(id)

  // A new skill, on: the user's own, or an agent's they said yes to (new-skill.ts).
  const create = (name: string, description: string, body: string, source: string) => {
    const id = skillId(name)
    if (!id) throw new Error('A skill needs a name with letters or digits')
    const text = skillText(id, description, body)
    const parsed = parseSkill(text)
    if ('error' in parsed) throw new Error(`The skill can't be saved: ${parsed.error}`)
    // An empty folder is what a failed save from an earlier version left; it holds no skill, so it's made over.
    if (existsSync(join(root, id)) && !isEmptyDir(join(root, id))) throw new Error(`A skill named ${id} already exists`)
    // Made in a hidden folder and renamed into place, so a write that fails leaves nothing behind to block trying again.
    const incoming = join(root, `.incoming-${randomUUID()}`)
    try {
      mkdirSync(incoming, { recursive: true })
      writeFileSync(join(incoming, 'SKILL.md'), text)
      renameSync(incoming, join(root, id))
    } catch (error) {
      rmSync(incoming, { recursive: true, force: true })
      throw error
    }
    const next = state()
    next.sources[id] = { from: source, at: new Date().toISOString() }
    save(next)
    return id
  }

  // Copies a linked skill into Kothar's own library, to edit there; the copy then comes first and the linked one is
  // shadowed. The copy no longer follows changes to the linked folder.
  const copyLinked = (id: string, source: string) => {
    const skill = get(id)
    if (!skill?.linked) throw new Error(`${id} isn't a linked skill`)
    const result = importDir(skill.dir, source, { on: skill.on, follow: true })
    if (!result.imported.length) throw new Error(`Couldn't copy ${id}: ${result.skipped[0]?.why ?? 'nothing to copy'}`)
    return result.imported[0]!
  }

  // A new description and instructions for a skill, written into its SKILL.md; the rest of its front matter stays.
  const edit = (id: string, description: string, body: string) => {
    const skill = get(id)
    if (!skill) throw new Error(`There is no skill named ${id}`)
    if (skill.linked) throw new Error(`${id} is in a linked folder; make a Kothar copy to edit it`)
    const file = join(skill.dir, 'SKILL.md')
    const text = editedSkillText(readFileSync(file, 'utf8'), description, body)
    const parsed = parseSkill(text)
    if ('error' in parsed) throw new Error(`The skill can't be saved: ${parsed.error.replace(/^its SKILL.md has /, 'it has ')}`)
    writeWhole(file, text)
  }

  // A skill's files below its folder, as relative paths, SKILL.md first.
  const filesOf = (skill: Skill, max = 200) => {
    const files: string[] = []
    const walk = (dir: string, depth: number) => {
      if (depth > MAX_DEPTH || files.length >= max) return
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (files.length >= max) return
        const path = join(dir, entry.name)
        if (entry.isDirectory()) walk(path, depth + 1)
        else if (entry.isFile()) files.push(relative(skill.dir, path).split(sep).join('/'))
      }
    }
    walk(skill.dir, 0)
    return ['SKILL.md', ...files.filter((file) => file !== 'SKILL.md')]
  }

  // A file of the skill's, if the path stays inside its folder (after links are followed).
  const fileOf = (skill: Skill, file: string) => {
    const path = resolve(skill.dir, file)
    const base = realpathSync(skill.dir)
    if (!existsSync(path)) throw new Error(`${skill.id} has no file ${file}`)
    const real = realpathSync(path)
    if (real !== base && !real.startsWith(base + sep)) throw new Error(`${file} isn't in the skill's folder`)
    if (!statSync(real).isFile()) throw new Error(`${file} is a folder`)
    return real
  }

  return {
    root,
    /** Why skills went back to their defaults (a damaged state.json), until the user dismisses it; told: a message said so. */
    damagedNote,
    /** Marks the damaged note as told in a message, so a restart doesn't say it again. */
    damagedTold() {
      const note = damagedNote()
      if (note && !note.told) storage.write(DAMAGED_NOTE, `${JSON.stringify({ ...note, told: true })}\n`)
    },
    dismissDamaged: () => storage.remove(DAMAGED_NOTE),
    list,
    invalid,
    shadowed,
    get,
    has,
    setOn,
    setTitle,
    remove,
    newIn,
    scan,
    importDir,
    importEntries,
    create,
    edit,
    filesOf,
    fileOf,
    scratch,
    link,
    unlink,
    links,
    linkedFolders: () => linkedFolders(),
    copyLinked,
  }
}

export type Library = ReturnType<typeof createLibrary>
