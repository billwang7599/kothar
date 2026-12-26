// Small saved JSON files (a chat's queue, its folder copies…) whose damage mustn't stop Kothar or lose what they held.
// One that won't parse, or doesn't hold what it should, is moved aside before anything can be written in its place. One
// that can't be read just now (a permission, a disk error) may be whole: it's left alone, and never written over while
// Kothar runs. settings.json, accounts files, chats and devices.json have stricter rules of their own (util.ts readSaved,
// chat-store.ts, remote-access.ts).
import { chmodSync, constants, copyFileSync, existsSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { writeFileAtomic } from './safe-save.ts'

export type SavedText = { is: 'missing' } | { is: 'read'; text: string } | { is: 'unreadable' }
export type SavedJson<T> = { is: 'missing' } | { is: 'read'; value: T } | { is: 'damaged'; aside: string } | { is: 'unreadable' }

// Files that are there but couldn't be read, or moved aside.
const unread = new Set<string>()

/** Whether the file is there with something in it Kothar couldn't read, so it mustn't be written over or removed. */
export const isUnread = (file: string) => unread.has(file) && isThere(file)

// A file in a folder Kothar can't look in (a link into one) may be there, so it counts.
const isThere = (file: string) => {
  try {
    return statSync(file, { throwIfNoEntry: false }) !== undefined
  } catch {
    return true
  }
}

/** Throws, in words for the user, when the file mustn't be written over (isUnread). */
export function checkNotUnread(file: string) {
  if (isUnread(file)) throw new Error(`Kothar can't read ${file} just now, so it left it as it is.`)
}

/** Reads a text file, telling one that isn't there from one that can't be read just now (then isUnread). */
export function readSavedText(file: string): SavedText {
  try {
    const text = readFileSync(file, 'utf8')
    unread.delete(file)
    return { is: 'read', text }
  } catch (error) {
    // Only these say there's no file. Any other error, such as a folder that can't be looked in, says nothing about it.
    if (['ENOENT', 'ENOTDIR'].includes(String((error as NodeJS.ErrnoException).code))) {
      unread.delete(file)
      return { is: 'missing' }
    }
    unread.add(file)
    return { is: 'unreadable' }
  }
}

/** Reads a saved JSON file. whole: what it holds, or undefined when that isn't what it should be, which is damage too. */
export function readSavedJson<T>(file: string, whole: (value: unknown) => T | undefined): SavedJson<T> {
  const saved = readSavedText(file)
  if (saved.is !== 'read') return saved
  let value: T | undefined
  try {
    value = whole(JSON.parse(saved.text))
  } catch {
    // Damaged. Why is never passed on: the parser's message quotes the file.
  }
  if (value !== undefined) return { is: 'read', value }
  const aside = setAside(file)
  return aside === undefined ? { is: 'unreadable' } : { is: 'damaged', aside }
}

// A free name beside the file, saying why it's there and since when.
function asideName(file: string, now: Date, why: 'damaged' | 'unread') {
  const base = `${file}.${why}-${now.toISOString().replace(/[:.]/g, '-')}`
  let aside = base
  for (let n = 2; existsSync(aside); n++) aside = `${base}-${n}`
  return aside
}

/**
 * Moves a file out of the way, never over one moved earlier, readable by the user only. Where it went; undefined when it
 * couldn't be moved, and it's then left alone as an unread one is. why: 'unread' for one that may be whole.
 */
export function setAside(file: string, now = new Date(), why: 'damaged' | 'unread' = 'damaged'): string | undefined {
  const aside = asideName(file, now, why)
  try {
    chmodSync(file, 0o600)
    renameSync(file, aside)
    unread.delete(file)
    return aside
  } catch {
    unread.add(file)
    return undefined
  }
}

/** Keeps a copy of a partly damaged file as setAside would, before what's whole in it is saved again. Throws if it can't. */
export function copyAside(file: string, now = new Date()) {
  const aside = asideName(file, now, 'damaged')
  copyFileSync(file, aside, constants.COPYFILE_EXCL)
  chmodSync(aside, 0o600)
}

/** Writes the whole file safely (writeFileAtomic); throws rather than write over one that couldn't be read. */
export function saveJson(file: string, value: unknown) {
  checkNotUnread(file)
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`)
}

/** Removes the file, unless it couldn't be read. */
export function removeSaved(file: string) {
  if (!isUnread(file)) rmSync(file, { force: true })
}
