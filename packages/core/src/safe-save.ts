// Safe saves of whole files: to a file beside it first, flushed to disk, then renamed over it, so a crash, power cut or
// full disk leaves the old file or the new one, never half of one.
//
// writeFileAtomic does all of it before it returns. The flush makes the whole process wait for the disk (4–8 ms each,
// and one after another when many agents end their turns at once), so a save made that often, whose loss in a crash a
// moment later costs nothing, uses writeFileLater: only the flush and the rename happen after it returns.
import { closeSync, fchmodSync, fsync, fsyncSync, lstatSync, openSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'

/**
 * Writes a whole file safely, and returns once it's on disk. The temp file is removed if the write fails. The file
 * keeps its permission bits, so a file kept private (0600) stays private.
 *
 * followLink: when the path is a symlink (a dotfiles setup), write the file it points to and leave the link alone,
 * rather than replacing the link with a plain file. A link to a missing file creates that file when its folder exists.
 */
export function writeFileAtomic(file: string, text: string, options: { followLink?: boolean } = {}) {
  const target = options.followLink ? linkTarget(file) : file
  const { fd, temp } = writeTemp(target, text)
  try {
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, target)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
  // An older save still waiting for the disk never lands over this one.
  dropSaves(target)
}

/**
 * A big file written as safely as writeFileAtomic, a piece at a time, so its writer can let other work run in between:
 * add each piece, flush (on another thread), then land puts it in the file's place, flushing again only what was added
 * since. Nobody sees the new file before that. After an error, or to give up, drop removes it; not while it's flushing.
 */
export function openPieces(file: string) {
  const { fd, temp } = writeTemp(file, '')
  let open = true
  let flushed = false
  const close = () => {
    if (!open) return
    open = false
    closeSync(fd)
  }
  return {
    add(text: string) {
      flushed = false
      writeFileSync(fd, text)
    },
    flush: () =>
      new Promise<void>((resolve, reject) => {
        flushed = true
        fsync(fd, (error) => (error ? reject(error) : resolve()))
      }),
    land() {
      if (!flushed) fsyncSync(fd)
      close()
      renameSync(temp, file)
    },
    drop() {
      close()
      removeTemp(temp)
    },
  }
}

// The text in a file beside target, still open and not flushed yet; removed again if it can't be written whole.
function writeTemp(target: string, text: string) {
  const mode = modeOf(target)
  const temp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  let fd: number | undefined
  try {
    fd = openSync(temp, 'w', mode ?? 0o666)
    if (mode !== undefined) fchmodSync(fd, mode)
    writeFileSync(fd, text)
    return { fd, temp }
  } catch (error) {
    if (fd !== undefined) closeSync(fd)
    rmSync(temp, { force: true })
    throw error
  }
}

// ── Saves whose flush doesn't hold the main thread ───────────────────────────────────────────────────────────────

type Save = {
  file: string
  temp: string
  fd: number
  // Its flush is running on another thread, which has the fd until it's done.
  flushing?: true
  // Renamed into place, failed, or replaced by a newer save: nothing more to do.
  over?: true
  landed?: () => void
  failed?: (error: unknown) => void
}

// Saves not in place yet, oldest first: per file at most one being flushed and one waiting, which a newer one replaces.
let saves: Save[] = []
// Flushes at once. They run on the threads all of Node's file and DNS work shares (4), so some stay free.
const MAX_FLUSHES = 2
let flushes = 0
let landsAtExit = false

/**
 * Writes a whole file as safely as writeFileAtomic without waiting for the disk. The text is written beside the file
 * before this returns, so a full disk or a missing permission still throws here; the flush runs on another thread and
 * the rename follows it. Until then, savedFile says where the newest text is, for whoever reads the file.
 *
 * Saves of one file land in the order they were made, and one still waiting is skipped for a newer one. A crash before
 * the rename leaves the file as it was: only for what can be lost that way. landed runs once it's in place; failed if
 * the flush or rename fails, unless a newer save took its place.
 */
export function writeFileLater(file: string, text: string, on: { landed?: () => void; failed?: (error: unknown) => void } = {}) {
  if (!landsAtExit) {
    landsAtExit = true
    process.on('exit', () => landSaves())
  }
  const { fd, temp } = writeTemp(file, text)
  for (const save of saves.filter((s) => s.file === file && !s.flushing)) drop(save)
  saves.push({ file, temp, fd, ...on })
  flushNext()
}

function flushNext() {
  while (flushes < MAX_FLUSHES) {
    const save = saves.find((s) => !s.flushing && !saves.some((other) => other.flushing && other.file === s.file))
    if (!save) return
    save.flushing = true
    flushes++
    fsync(save.fd, (error) => {
      flushes--
      closeSync(save.fd)
      if (!save.over) finish(save, error ?? undefined)
      flushNext()
    })
  }
}

// The flush is done, or failed: the save takes the file's place, or leaves the file as it was.
function finish(save: Save, flushError?: unknown) {
  save.over = true
  saves = saves.filter((s) => s !== save)
  try {
    if (flushError) throw flushError
    renameSync(save.temp, save.file)
  } catch (error) {
    removeTemp(save.temp)
    // A newer save of the file is on its way, and says itself how it went.
    if (!saves.some((s) => s.file === save.file)) save.failed?.(error)
    return
  }
  save.landed?.()
}

function drop(save: Save) {
  save.over = true
  saves = saves.filter((s) => s !== save)
  if (!save.flushing) closeSync(save.fd)
  removeTemp(save.temp)
}

// Best effort: a folder made read-only meanwhile keeps the temp file, and a throw here, with nobody to catch it, would
// stop Kothar.
function removeTemp(temp: string) {
  try {
    rmSync(temp, { force: true })
  } catch {
    // Left behind.
  }
}

/** Where a file's newest saved text is now: the file itself, or the one waiting to take its place. */
export const savedFile = (file: string) => saves.findLast((save) => save.file === file)?.temp ?? file

/** Forgets the saves of a file that aren't in place yet, for a file that's being deleted or written again. */
export function dropSaves(file: string) {
  for (const save of saves.filter((s) => s.file === file)) drop(save)
}

/** Puts every save under a folder (or of one file) in place now, waiting for the disk; all of them with none named. */
export function landSaves(path?: string) {
  for (const save of saves.filter((s) => path === undefined || s.file === path || s.file.startsWith(path + sep))) {
    if (save.over) continue
    let failure: unknown
    try {
      fsyncSync(save.fd)
    } catch (error) {
      failure = error
    }
    // One being flushed is closed by its flush.
    if (!save.flushing) closeSync(save.fd)
    finish(save, failure)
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
