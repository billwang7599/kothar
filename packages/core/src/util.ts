// Small helpers the core's modules share, kept in one place.
import { closeSync, fchmodSync, fsyncSync, lstatSync, openSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'

/** Whether inner is outer or inside it. Both are absolute paths. */
export const within = (inner: string, outer: string) => inner === outer || inner.startsWith(outer.replace(/\/?$/, sep))

// A plain object: not null and not an array (kept in shared.ts, which the window loads too).
export { isRecord } from './shared.ts'

/** Text with every regex special character escaped, so it matches itself. */
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** An engine's epoch time (seconds, or milliseconds when that large) as an ISO date; undefined when it isn't one. */
export const isoOf = (epoch: unknown) => {
  const seconds = Number(epoch)
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined
  return new Date(seconds < 1e12 ? seconds * 1000 : seconds).toISOString()
}

/** An error's message, or the thrown value as text. */
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A file's bytes, or none if it can't be read. */
export const readBytes = (file: string) => {
  try {
    return readFileSync(file)
  } catch {
    return Buffer.alloc(0)
  }
}

/**
 * Writes a whole file safely: to a file beside it first, flushed to disk, then renamed over it. A crash, power cut or
 * full disk leaves the old file or the new one, never half of one. The temp file is removed if the write fails. The
 * file keeps its permission bits, so a file kept private (0600) stays private.
 *
 * followLink: when the path is a symlink (a dotfiles setup), write the file it points to and leave the link alone,
 * rather than replacing the link with a plain file. A link to a missing file creates that file when its folder exists.
 */
export function writeFileAtomic(file: string, text: string, options: { followLink?: boolean } = {}) {
  const target = options.followLink ? linkTarget(file) : file
  const mode = modeOf(target)
  const temp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    const fd = openSync(temp, 'w', mode ?? 0o666)
    try {
      if (mode !== undefined) fchmodSync(fd, mode)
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

// A file's permission bits, or none when it isn't there yet.
const modeOf = (file: string) => {
  try {
    return statSync(file).mode & 0o7777
  } catch {
    return undefined
  }
}

// The file a path finally points to, following symlinks (including ones to a file not made yet).
function linkTarget(file: string) {
  let path = file
  for (let hops = 0; hops < 40; hops++) {
    let stat
    try {
      stat = lstatSync(path)
    } catch {
      if (path !== file && !statSync(dirname(path), { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(`${file} links to ${path}, whose folder isn't there`)
      }
      return path
    }
    if (!stat.isSymbolicLink()) return path
    path = resolve(dirname(path), readlinkSync(path))
  }
  throw new Error(`${file} is a symlink that loops`)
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
