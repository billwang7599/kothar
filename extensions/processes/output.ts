// What a process prints: its last lines in memory, and its log file, which has the rest.
import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readSync, renameSync, statSync } from 'node:fs'
import { addressOf, plain } from './address.ts'
import { remove } from './files.ts'
import type { Proc } from './proc.ts'

// Kept in memory per process for read_output; the log file has the rest.
export const TAIL_LINES = 1000
// A longer line is wrapped into lines this long in memory and the tab (the log file keeps it as it was), so the tail
// stays TAIL_LINES short of this each, even for a minified bundle or output that never ends a line.
export const LINE_MAX_CHARS = 2000
// A log past this size moves to <id>.log.1 (replacing the one before), so each process keeps at most twice this.
export const LOG_MAX_BYTES = 1024 * 1024
// How much of a log's end is read back into a listed process's output after a restart.
const READ_BACK_BYTES = 256 * 1024

const notice = (proc: Proc, line: string) => {
  if (proc.exact) return
  const found = addressOf(line)
  if (found && (proc.port === undefined || found.exact)) Object.assign(proc, found)
}

export const addLines = (proc: Proc, chunk: string) => {
  // \r\n split across two chunks: the \r already ended the line.
  const text = proc.afterCr && chunk.startsWith('\n') ? chunk.slice(1) : chunk
  if (chunk) proc.afterCr = chunk.endsWith('\r')
  const parts = plain(proc.partial + text).split('\n')
  proc.partial = parts.pop() ?? ''
  // Output with no newline for too long is a line of its own.
  while (proc.partial.length > LINE_MAX_CHARS) {
    parts.push(proc.partial.slice(0, LINE_MAX_CHARS))
    proc.partial = proc.partial.slice(LINE_MAX_CHARS)
  }
  for (const line of parts) {
    notice(proc, line)
    for (let at = 0; at < line.length; at += LINE_MAX_CHARS) proc.lines.push(line.slice(at, at + LINE_MAX_CHARS))
    if (!line) proc.lines.push(line)
  }
  if (proc.partial) notice(proc, proc.partial)
  if (proc.lines.length > TAIL_LINES) proc.lines.splice(0, proc.lines.length - TAIL_LINES)
}

export const tail = (proc: Proc, lines: number) => {
  const all = proc.partial ? [...proc.lines, proc.partial] : proc.lines
  return lines > 0 ? all.slice(-lines).join('\n') : ''
}

// Adds to a process's log file, moving it aside past logMaxBytes.
export const logWriter = (logMaxBytes: number) => (proc: Proc, chunk: string) => {
  try {
    // A burst bigger than a whole log fills it, moves it aside and goes on in a new one, so its start isn't lost;
    // only what's past both files is.
    let bytes = Buffer.from(chunk)
    if (bytes.length > 2 * logMaxBytes) bytes = bytes.subarray(bytes.length - 2 * logMaxBytes)
    while (bytes.length) {
      const size = existsSync(proc.log) ? statSync(proc.log).size : 0
      if (size > 0 && size + bytes.length > logMaxBytes) renameSync(proc.log, `${proc.log}.1`)
      const piece = bytes.subarray(0, logMaxBytes)
      appendFileSync(proc.log, piece)
      bytes = bytes.subarray(piece.length)
    }
  } catch {
    // A log that can't be written (the space went) leaves the tail in memory.
  }
}

// The last lines of a log file, as a running process keeps them in memory.
export const logTail = (path: string) => {
  try {
    const fd = openSync(path, 'r')
    try {
      const size = fstatSync(fd).size
      const from = Math.max(0, size - READ_BACK_BYTES)
      const bytes = Buffer.alloc(size - from)
      readSync(fd, bytes, 0, bytes.length, from)
      const lines = plain(bytes.toString('utf8')).split('\n')
      if (from > 0) lines.shift()
      if (lines.at(-1) === '') lines.pop()
      const cut = lines.flatMap((line) =>
        line.length <= LINE_MAX_CHARS ? [line] : Array.from({ length: Math.ceil(line.length / LINE_MAX_CHARS) }, (_, i) => line.slice(i * LINE_MAX_CHARS, (i + 1) * LINE_MAX_CHARS)),
      )
      return cut.slice(-TAIL_LINES)
    } finally {
      closeSync(fd)
    }
  } catch {
    return []
  }
}

export const removeLogs = (proc: Proc) => {
  remove(proc.log)
  remove(`${proc.log}.1`)
}
