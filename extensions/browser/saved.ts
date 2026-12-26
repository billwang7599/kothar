// How Browser keeps its set-up (the pairing with Chrome, the route to it), so a damaged file never costs the user theirs:
// a save is whole on disk before it takes the old file's place, a damaged file is moved aside before anything is
// written in its place, and one that can't be read just now is never written over. Why a file didn't parse is never
// passed on: the parser's message quotes the file, which holds the pairing token.
import { chmodSync, closeSync, existsSync, fchmodSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export type Saved<T> = { is: 'read'; value: T } | { is: 'missing' } | { is: 'damaged' } | { is: 'unreadable' }

/** What a JSON file holds. whole: whether a value has the shape Kothar wrote; one without it is damaged. */
export function readSaved<T>(file: string, whole: (value: Record<string, unknown>) => boolean): Saved<T> {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    return { is: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable' }
  }
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && whole(value as Record<string, unknown>)) return { is: 'read', value: value as T }
  } catch {}
  return { is: 'damaged' }
}

/**
 * Writes a file beside its place and moves it in, so a crash or a full disk leaves the old one. flush: on disk before the
 * move, so losing power does too; for what's written once in a while and can't be had again.
 */
export function writeWhole(file: string, text: string | Buffer, { mode = 0o600, flush = false } = {}) {
  mkdirSync(dirname(file), { recursive: true })
  const fresh = `${file}.${process.pid}.tmp`
  try {
    const fd = openSync(fresh, 'w', mode)
    try {
      // Before anything is in it: one left by a crash keeps the mode it had.
      fchmodSync(fd, mode)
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

/** Saves over a file only if it can be read now, a damaged one moved aside first (never over another). Throws if not. */
export function save(file: string, value: object, whole: (value: Record<string, unknown>) => boolean, options?: { flush: boolean }) {
  const { is } = readSaved(file, whole)
  if (is === 'unreadable') throw new Error(`Kothar can't read ${file} just now, so it left it as it is. Try again in a moment.`)
  if (is === 'damaged') {
    const base = `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`
    let aside = base
    for (let n = 2; existsSync(aside); n++) aside = `${base}-${n}`
    chmodSync(file, 0o600)
    renameSync(file, aside)
  }
  writeWhole(file, `${JSON.stringify(value)}\n`, options)
}
