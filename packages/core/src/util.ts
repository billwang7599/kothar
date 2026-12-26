// Small helpers the core's modules share, kept in one place.
import { readFileSync } from 'node:fs'
import { sep } from 'node:path'
import { DISK_FULL_WORDS, isRecord, saysDiskFull } from './shared.ts'

/** Whether inner is outer or inside it. Both are absolute paths. */
export const within = (inner: string, outer: string) => inner === outer || inner.startsWith(outer.replace(/\/?$/, sep))

// A plain object: not null and not an array (kept in shared.ts, which the window loads too).
export { isRecord }
export { writeFileAtomic } from './safe-save.ts'

/** Text with every regex special character escaped, so it matches itself. */
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** An engine's epoch time (seconds, or milliseconds when that large) as an ISO date; undefined when it isn't one. */
export const isoOf = (epoch: unknown) => {
  const seconds = Number(epoch)
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined
  return new Date(seconds < 1e12 ? seconds * 1000 : seconds).toISOString()
}

/** An error's message, or the thrown value as text. A full disk is said in plain words: Node's name no path to go by. */
export const messageOf = (error: unknown) => {
  if (!(error instanceof Error)) return String(error)
  return 'code' in error && saysDiskFull(error.message) ? DISK_FULL_WORDS : error.message
}

/** A file's bytes, or none if it can't be read. */
export const readBytes = (file: string) => {
  try {
    return readFileSync(file)
  } catch {
    return Buffer.alloc(0)
  }
}

/** A saved JSON file's contents; a file that won't parse throws an error naming it. Absent, it reads as {}. */
export function readJsonFile(file: string): any {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new Error(`Kothar couldn't read ${file}: ${messageOf(error)}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`${file} is damaged (${messageOf(error)})`)
  }
}

/**
 * A saved settings or accounts file that must be read for Kothar to start. One that won't parse throws an error naming
 * it and saying it was left as it is; without is what moving it out of the folder starts Kothar with.
 */
export function readSaved(file: string, without: string): Record<string, any> {
  let saved: unknown
  try {
    saved = readJsonFile(file)
    if (!isRecord(saved)) throw new Error(`${file} is damaged (it doesn't hold an object)`)
  } catch (error) {
    throw new Error(`${messageOf(error)}. Kothar left it as it is: fix it, or move it out of that folder to start ${without}.`)
  }
  return saved
}
