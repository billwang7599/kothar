// The garage's plain files for chats (design rule 9): each chat's chat.json and log.jsonl, with the renames older
// installs need. Only reads and writes; the core keeps chats in memory and decides when to save. settings.json is
// settings-file.ts's.
import { appendFileSync, closeSync, existsSync, fstatSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, truncateSync, writeFileSync, writeSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isOldHome, withKept, withoutKept } from './home-to-space.ts'
import type { LogsAhead } from './logs-ahead.ts'
import { asLeft, takenOut } from './put-away.ts'
import { withoutBidiControls, type ChatEntry, type ChatInfo } from './shared.ts'
import { writeFileLater } from './safe-save.ts'
import { isRecord, messageOf, readJsonFile, writeFileAtomic } from './util.ts'
import { doing } from './freeze-log.ts'

/**
 * Writes a chat's chat.json: its info, safely (safe-save.ts). later: without waiting for the disk, for what changes at
 * every turn and may be lost in a crash a moment later; it says how that went, as writeFileLater does.
 */
export const saveChatFile = (dir: string, info: ChatInfo, later?: { landed: () => void; failed: (error: unknown) => void }) => {
  const done = doing('saving a chat', info.id)
  try {
    const file = join(dir, 'chat.json')
    const text = JSON.stringify(withKept(asLeft(info)), null, 2) + '\n'
    if (later) writeFileLater(file, text, later)
    else writeFileAtomic(file, text)
  } finally {
    done()
  }
}

/**
 * Adds entries to the end of a chat's log.jsonl, all or none: a write that fails part way (a full disk) is cut back to
 * where the log ended, so no half line is left for the next append to land after.
 */
export function appendEntries(dir: string, entries: readonly ChatEntry[]) {
  const done = doing('saving a chat', basename(dir))
  try {
    writeEntries(dir, entries)
  } finally {
    done()
  }
}

function writeEntries(dir: string, entries: readonly ChatEntry[]) {
  const bytes = Buffer.from(entries.map((entry) => JSON.stringify(entry) + '\n').join(''))
  const fd = openSync(join(dir, 'log.jsonl'), 'a')
  try {
    const size = fstatSync(fd).size
    try {
      for (let done = 0; done < bytes.length; ) done += writeSync(fd, bytes, done)
    } catch (error) {
      try {
        ftruncateSync(fd, size)
      } catch {
        // The log keeps the half line; readLog skips it.
      }
      throw error
    }
  } finally {
    closeSync(fd)
  }
}

/**
 * Writes a chat's whole log.jsonl again, as after the user deletes messages: to a file beside it first, then renamed
 * over it, so a crash leaves the old log or the new one, never half of one. Appends are synchronous too, so none lands
 * in between. changes: entries to write in place of the ones at those indexes; entries itself stays as it is, so a
 * write that fails changes nothing.
 */
export const rewriteLog = (dir: string, entries: readonly ChatEntry[], changes: ReadonlyMap<number, ChatEntry> = new Map()) =>
  writeFileAtomic(join(dir, 'log.jsonl'), entries.map((entry, i) => JSON.stringify(changes.get(i) ?? entry) + '\n').join(''))

export const logFileOf = (dir: string) => join(dir, 'log.jsonl')

/** The ids of the chats stored under chatsDir: each folder with a chat.json. */
export const storedChatIds = (chatsDir: string) =>
  readdirSync(chatsDir).filter((id) => existsSync(join(chatsDir, id, 'chat.json')))

/**
 * A chat's saved files, made if missing. fallback fills what chat.json lacks; declared is an extension's own chat,
 * whose name and extension are its declaration's and which keeps no folders or files. resave says chat.json should be
 * written again: it's new, an extension's, or in an older form. away is the extension a chat.json says owns the chat
 * when no extension declares it now (uninstalled, or turned off and so not loaded): the chat is that extension's, and
 * waits for it. logs: those read before the core opened; the log is read here when it isn't among them. asSpace: the
 * Home chat's chat.json as an ordinary space's (home-to-space.ts), used when no extension declares it.
 */
export const readChat = (dir: string, fallback: ChatInfo, declared?: { name: string; extension: string }, logs?: LogsAhead, asSpace?: (raw: Record<string, unknown>) => Record<string, unknown>) => {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'chat.json')
  const read: unknown = readJsonFile(file)
  if (!isRecord(read)) throw new Error(`${file} is damaged (it doesn't hold a chat's info)`)
  const oldHome = !declared && !!asSpace && isOldHome(dir, fallback.id, read)
  const raw: Record<string, any> = withoutKept(oldHome ? asSpace(read) : read)
  // context: the per-chat on/off switches of the Context tab, gone with it; everything is on, and chat.json is written
  // again without them.
  const { context, title, parentId, extension, mayMessage, ...saved } = raw
  const info: ChatInfo = {
    ...fallback,
    ...(title !== undefined && { name: title }),
    ...saved,
    id: fallback.id,
    // Anything but a list of ids allows nothing: the user is asked again.
    ...(Array.isArray(mayMessage) && mayMessage.every((to) => typeof to === 'string') && { mayMessage }),
    ...(saved.worker && parentId !== undefined && { parentId }),
    ...(declared && { name: declared.name, extension: declared.extension, folders: [], files: [] }),
  }
  // A name saved before Kothar took out text-direction controls shows as typed, not reversed (shared.ts).
  if (typeof info.name === 'string') info.name = withoutBidiControls(info.name)
  const entries = logs?.take(dir) ?? readLog(logFileOf(dir))
  const resave = !existsSync(file) || oldHome || !!declared || (parentId !== undefined && !info.parentId) || context !== undefined
  const away = !declared && typeof extension === 'string' && extension ? extension : undefined
  return { info: takenOut(info), entries, resave, ...(away && { away }) }
}

/**
 * A chat's log.jsonl, oldest entry first. Appends aren't atomic, so a crash, power cut or full disk can leave the last
 * line cut off: that line alone is skipped, its bytes kept beside the log as log.jsonl.torn-<time> and cut from the
 * log, so the next append starts on a line of its own. A last line that parses but lost its newline gets one back. A
 * cut-off write with a later entry glued on after it (gluedEntry) loses only the cut-off part, kept the same way. A
 * bad line anywhere else isn't a torn append: the chat doesn't load, with an error naming the file and line, and the
 * log is left as it is.
 */
export function readLog(file: string): ChatEntry[] {
  if (!existsSync(file)) return []
  let log = readFileSync(file, 'utf8')
  const lines = log.split('\n')
  // A log ending in a newline splits into its lines and a last ''; otherwise the last is the line the crash cut.
  const tail = lines.pop() ?? ''
  const entries: ChatEntry[] = []
  const torn: string[] = []
  let unglued = false
  lines.forEach((line, i) => {
    if (!line) return
    try {
      entries.push(renameEntry(JSON.parse(line)))
    } catch (error) {
      const glued = gluedEntry(line)
      if (!glued) throw new Error(`${file} is damaged at line ${i + 1} (${messageOf(error)})`)
      // A whole entry that only lost its newline keeps its place; a cut-off one is kept beside the log.
      const before = entryOf(glued.before)
      if (before) entries.push(renameEntry(before))
      else torn.push(glued.before)
      lines[i] = before ? `${glued.before}\n${glued.line}` : glued.line
      unglued = true
      entries.push(renameEntry(JSON.parse(glued.line)))
    }
  })
  // A write cut off part way that a later append landed after: the log is written again with each entry on a line of
  // its own and without the cut-off start.
  // Mending the file is best effort: a log that can't be written now (a full disk, a read-only drive) still opens, and
  // is mended the next time it's read.
  if (unglued) {
    mend(() => {
      if (torn.length) writeFileSync(`${file}.torn-${new Date().toISOString().replace(/[:.]/g, '-')}-mid`, torn.join('\n'))
      const mended = lines.map((line) => line + '\n').join('') + tail
      writeFileAtomic(file, mended)
      log = mended
    })
  }
  if (!tail) return shareStrings(entries)
  let whole: ChatEntry
  try {
    whole = renameEntry(JSON.parse(tail))
  } catch {
    mend(() => {
      writeFileSync(`${file}.torn-${new Date().toISOString().replace(/[:.]/g, '-')}`, tail)
      truncateSync(file, Buffer.byteLength(log) - Buffer.byteLength(tail))
    })
    return shareStrings(entries)
  }
  entries.push(whole)
  mend(() => appendFileSync(file, '\n'))
  return shareStrings(entries)
}

// Texts longer than this are shared between a tool step and its permission request; shorter ones aren't worth it.
const SHARED_CHARS = 64
// How far back a permission request added while Kothar runs looks for its tool step.
const STEP_LOOKBACK = 50
// Entry types, one string each for every chat's log: a handful in use, so there's a cap in case a log holds odd ones.
const TYPES = new Map<string, string>()
const TYPES_KEPT = 200

type Fields = Record<string, unknown>
const inputOf = (entry: Fields) => {
  const input = entry.input
  return input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Fields) : undefined
}

// A tool step's longer texts: its own and its input's, one level down.
const longOf = (entry: Fields) => {
  const out: string[] = []
  for (const holder of [entry, inputOf(entry) ?? {}]) {
    for (const key in holder) {
      const item = holder[key]
      if (typeof item === 'string' && item.length > SHARED_CHARS) out.push(item)
    }
  }
  return out
}

// Makes each longer text of the entry and its input the same string as an equal one in pool (or one before it in the
// entry), adding the rest to pool. Equal texts are found by length, then compared; nothing is hashed.
const shareLong = (entry: Fields, pool: string[]) => {
  for (const holder of [entry, inputOf(entry) ?? {}]) {
    for (const key in holder) {
      const item = holder[key]
      if (typeof item !== 'string' || item.length <= SHARED_CHARS) continue
      const kept = pool.find((text) => text.length === item.length && text === item)
      if (kept === undefined) pool.push(item)
      else holder[key] = kept
    }
  }
}

/**
 * Makes equal strings in freshly read entries one string, so a long log held in memory keeps each text once: each
 * entry's type, and the longer texts an entry repeats, such as a tool step's summary that is its command, or a
 * permission request's command and input that are its tool step's. Only which string object holds the text changes,
 * never the text, so the entries read and save exactly as before. Longer texts are compared only within those pairs,
 * never hashed, so reading a log stays about as fast.
 */
function shareStrings<T extends object>(entries: T[]): T[] {
  const share = stringSharer()
  entries.forEach(share)
  return entries
}

// shareStrings for one entry at a time, given in the log's order.
function stringSharer() {
  const started = new Map<string, Fields>()
  return (fresh: object) => {
    const entry = fresh as Fields
    const type = entry.type
    if (typeof type === 'string') {
      const kept = TYPES.get(type)
      if (kept !== undefined) entry.type = kept
      else if (TYPES.size < TYPES_KEPT) TYPES.set(type, type)
    }
    if (typeof entry.toolId !== 'string') return
    if (type === 'tool.started') {
      started.set(entry.toolId, entry)
      shareLong(entry, [])
    } else if (type === 'permission.requested') {
      const step = started.get(entry.toolId)
      shareLong(entry, step ? longOf(step) : [])
    }
  }
}

/** Reads a log line by line, as readLog does one with nothing wrong in it; add throws at a line that's damaged. */
export function logParser() {
  const entries: ChatEntry[] = []
  const share = stringSharer()
  return {
    entries,
    add(line: string) {
      if (!line) return
      const entry = renameEntry<ChatEntry>(JSON.parse(line))
      share(entry)
      entries.push(entry)
    },
  }
}

/**
 * The same for one entry about to be added to a chat's log while Kothar runs (entries, oldest first): a tool step's
 * summary and command, and a permission request's texts that its tool step, among the last few entries, already holds.
 */
export function shareWithStep(entries: readonly object[], entry: object) {
  const fields = entry as Fields
  if (typeof fields.toolId !== 'string') return
  if (fields.type === 'tool.started') return shareLong(fields, [])
  if (fields.type !== 'permission.requested') return
  for (let i = entries.length - 1; i >= 0 && i >= entries.length - STEP_LOOKBACK; i--) {
    const step = entries[i] as Fields
    if (step.type === 'tool.started' && step.toolId === fields.toolId) return shareLong(fields, longOf(step))
  }
}

const mend = (write: () => void) => {
  try {
    write()
  } catch {
    // Left as it is until the log can be written.
  }
}

/**
 * A line that is a cut-off write with a whole entry after it on the same line, as when an append failed part way (a
 * full disk) and the next one worked: the entry and the cut-off start before it. Undefined for any other bad line.
 */
function gluedEntry(line: string): { line: string; before: string } | undefined {
  for (let at = line.indexOf('{"', 1); at > 0; at = line.indexOf('{"', at + 1)) {
    const rest = line.slice(at)
    if (entryOf(rest)) return { line: rest, before: line.slice(0, at) }
  }
  return undefined
}

// The text as a log entry, or undefined when it isn't one.
const entryOf = (text: string): ChatEntry | undefined => {
  try {
    const entry: unknown = JSON.parse(text)
    return isRecord(entry) && typeof entry.type === 'string' && typeof entry.at === 'string' ? (entry as ChatEntry) : undefined
  } catch {
    return undefined
  }
}

/**
 * A logged entry under today's type. Logs are append-only history, so entries written before workers and extensions
 * got their names keep the old types: `subagent.report` is `worker.report`, and `mod.note` (with `mod`)
 * `extension.note`.
 */
function renameEntry<T extends { type: string }>(entry: T): T {
  if (entry.type === 'subagent.report') return { ...entry, type: 'worker.report' }
  if (entry.type !== 'mod.note') return entry
  const { mod, ...rest } = entry as T & { mod?: string }
  return { ...rest, type: 'extension.note', ...(mod !== undefined && { extension: mod }) } as unknown as T
}

/** Whether a chat's log ends inside a turn, as when Kothar quit while it ran. */
export const quitMidTurn = (entries: ChatEntry[]) => {
  const lastTurnEvent = entries.findLast((e) => ['turn.started', 'turn.completed', 'session.ended'].includes(e.type))
  const lastType = entries.at(-1)?.type
  const last = entries.at(-1)
  const lastReport = last?.type === 'worker.report' && last.quiet !== true
  return lastTurnEvent?.type === 'turn.started' || lastType === 'user.message' || lastReport
}

export const readJson = (file: string) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {})
