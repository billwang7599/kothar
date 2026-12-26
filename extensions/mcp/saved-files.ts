// How the servers and keys files are read and written, so what the user saved is never lost: a damaged file is moved
// aside before anything can be written in its place, one that can't be read just now is left alone, and a save is on
// disk whole before it takes the old file's place. (Skills keeps its state.json the same way.)
import { chmodSync, closeSync, existsSync, fchmodSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isRecord, readJson } from './util.ts'

type Saved = { is: 'read'; value: Record<string, unknown> } | { is: 'missing' } | { is: 'damaged' } | { is: 'unreadable' }

// Why a file didn't parse is never passed on: the parser's message quotes the file, which may hold keys.
function readSaved(file: string, whole: (value: Record<string, unknown>) => boolean): Saved {
  let text: string
  try {
    // Most people have no MCP servers, and this runs on every message: a look is cheaper than a read that fails.
    if (!statSync(file, { throwIfNoEntry: false })) return { is: 'missing' }
    text = readFileSync(file, 'utf8')
  } catch (error) {
    return { is: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable' }
  }
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) && whole(value) ? { is: 'read', value } : { is: 'damaged' }
  } catch {
    return { is: 'damaged' }
  }
}

/**
 * Writes a whole file to one beside it, then renames that into place, so a crash or a full disk leaves the old file
 * rather than half a new one. flush: on disk before the rename, for what can't be had again. mode: its permissions,
 * set before anything is in it.
 */
export function writeWhole(file: string, text: string, { mode, flush }: { mode?: number; flush: boolean }) {
  mkdirSync(dirname(file), { recursive: true })
  const fresh = `${file}.${process.pid}.tmp`
  try {
    const fd = openSync(fresh, 'w', mode ?? 0o666)
    try {
      if (mode !== undefined) fchmodSync(fd, mode)
      writeFileSync(fd, text)
      if (flush) fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(fresh, file)
  } catch (error) {
    rmSync(fresh, { force: true })
    throw error
  }
}

/** Moves a file out of the way, never over one moved earlier, readable by the user only. Where it went, or undefined. */
export function moveAside(file: string): string | undefined {
  const base = `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`
  let aside = base
  for (let n = 2; existsSync(aside); n++) aside = `${base}-${n}`
  try {
    chmodSync(file, 0o600)
    renameSync(file, aside)
    return aside
  } catch {
    return undefined
  }
}

/**
 * A saved file. read: what it holds, or what it last held while it can't be read. change: the same for a caller about
 * to write it back, so it throws when the file can't be read. damaged: moves a damaged file aside; false if it couldn't.
 */
export function savedFile(file: string, name: string, whole: (value: Record<string, unknown>) => boolean, damaged: () => boolean) {
  let last: Record<string, unknown> = {}
  let readable = true
  const load = () => {
    const saved = readSaved(file, whole)
    readable = saved.is !== 'unreadable' && (saved.is !== 'damaged' || damaged())
    if (readable) last = saved.is === 'read' ? saved.value : {}
    return last
  }
  return {
    read: load,
    change() {
      const value = load()
      if (!readable) throw new Error(`Kothar can't read ${name} just now (${file}), so nothing was changed. Try again in a moment.`)
      return value
    },
    /** What it held when it was last read, without reading it again. */
    held: () => last,
    unreadable: () => (load(), !readable),
  }
}

export type DamagedNote = { text: string; told?: boolean }

/** What the user is told about files moved aside, kept across restarts until they dismiss it. */
export function openDamagedNotes(dir: string) {
  const file = join(dir, 'damaged.json')
  let notes: DamagedNote[] | undefined
  const all = () => {
    if (notes) return notes
    const saved = readJson(file)
    const list: unknown[] = isRecord(saved) && Array.isArray(saved.notes) ? saved.notes : []
    return (notes = list.flatMap((note) => (isRecord(note) && typeof note.text === 'string' ? [{ text: note.text, ...(note.told === true && { told: true }) }] : [])))
  }
  const save = (next: DamagedNote[]) => {
    notes = next
    try {
      if (next.length) writeWhole(file, `${JSON.stringify({ notes: next }, null, 2)}\n`, { flush: false })
      else rmSync(file, { force: true })
    } catch {
      // Still shown until Kothar quits.
    }
  }
  return {
    all,
    add: (text: string) => save([...all(), { text }]),
    /** The ones no chat has said yet, which count as told from now on. */
    tell() {
      const untold = all().filter((note) => !note.told)
      if (untold.length) save(all().map((note) => ({ ...note, told: true })))
      return untold.map((note) => note.text)
    },
    dismiss: () => save([]),
  }
}
