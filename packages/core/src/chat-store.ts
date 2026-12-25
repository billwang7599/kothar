// The garage's plain files for settings and chats (design rule 9): settings.json, and each chat's chat.json and
// log.jsonl, with the renames older installs need. Only reads and writes; the core keeps chats in memory and decides
// when to save.
import { appendFileSync, closeSync, existsSync, fstatSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, truncateSync, writeFileSync, writeSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { ModelSettings } from './models.ts'
import { EARLIER_GIT_MODE, withoutBidiControls, NEW_INSTALL_GIT_MODE, profileOf, type AcpAgent, type GitMode, type ChatEntry, type ChatInfo, type PermissionProfile, type OpenWith, type PermissionSwitches } from './shared.ts'
import type { SavedEngineTools } from './engine-tools.ts'
import { GIT_MODE_VERSION } from './git-mode-migration.ts'
import { moveBackIn, MOVED_OUT_VERSION, moveOut } from './moved-out.ts'
import { NEW_INSTALL_WORKER_LIMIT, type SavedWorkers } from './workers.ts'
import { writeFileLater } from './safe-save.ts'
import { isRecord, messageOf, readJsonFile, writeFileAtomic } from './util.ts'
import { doing } from './freeze-log.ts'

export type Settings = PermissionSwitches &
  ModelSettings & {
    // Other apps' global instruction files (~/.claude/CLAUDE.md, ~/.codex/AGENTS.md, ~/.gemini/GEMINI.md) linked by
    // Import from your setup: given to every chat after the global AGENTS.md, read live, never written (context.ts).
    linkedInstructions?: string[]
    extensions?: Record<string, Record<string, unknown>>
    // The version of each extension's saved settings (Extension.settingsVersion), once one has been migrated.
    extensionVersions?: Record<string, number>
    workFolder?: string
    // The master switch for community extensions; off unless the user turned it on.
    communityExtensions?: boolean
    // The Marketplace's switch: absent or true, the user can browse and install from it; false, it's closed.
    marketplace?: boolean
    // The terminal Open in Terminal uses: 'auto' or absent for the system's, else one of MAC_TERMINALS by id.
    terminal?: string
    // What code and text file links open with: absent for the system's default app, 'terminal' for a terminal at the
    // file's folder, 'custom' for editorCommand, else an EDITORS id. Other files open in the system's default app.
    editor?: string
    // The user's own command for files, with {file}, {line} and {col}.
    editorCommand?: string
    // What other files open with: PDFs, pictures, everything else and added file types (open-with.ts).
    openWith?: OpenWith
    // The largest attachment in bytes, 0 for no limit; absent, the default (shared.ts attachmentLimitOf).
    attachmentLimit?: number
    // The user's edits of extensions' prompts, by extension and prompt id (prompts.ts).
    prompts?: Record<string, Record<string, { text: string; base: string }>>
    // Settings → Agents › Subagents (workers.ts).
    workers?: SavedWorkers
    // The user's edits of Kothar's own prompts (core-prompts.ts), by id.
    corePrompts?: Record<string, { text: string; base: string }>
    // Settings → Engines → Tools: the master switches and each engine's tool choices (engine-tools.ts).
    engineTools?: SavedEngineTools
    // Settings → Engines → Add ACP agent (acp-agents.ts).
    acpAgents?: AcpAgent[]
    // Settings → Permissions → Profiles (profiles.ts): the user's own, and the one new spaces start on.
    permissionProfiles?: PermissionProfile[]
    defaultProfile?: string
    // Settings → General → Where agents edit git folders. Absent only before the first open (openSettings).
    gitMode?: GitMode
    // Where agents edit's migrations done (git-mode-migration.ts): 1 once older installs moved to In the folder.
    gitModeVersion?: number
    // The one-time notice of that move, until dismissed: how many spaces stayed on their copy to keep its work.
    gitModeNotice?: { kept: number }
    // Settings → Appearance → Show token counts: true to show ≈token counts, absent for hidden (the default). While
    // hidden, an extension's host.estimateTokens returns undefined, so its counts hide too.
    showTokens?: boolean
    // Settings → General → Advanced → Debug mode: true to show background errors that retry on their own
    // (debug-notice.ts); absent for off (the default), when they're only logged.
    debugMode?: boolean
    // Settings → Permissions → Spaces can see each other: false while off; absent for on (the default). On, a space's
    // agent can list, read, search and message the other spaces (reach.ts, space-messages.ts).
    spacesSeeEachOther?: boolean
    // First-run setup (setup.note): done once gone through to the end (it makes no space); extensions, what the user
    // did with community extensions there ('on', or 'installed', which stays), so Home's first welcome doesn't suggest
    // them again. Kept here, not in the window's storage, so an empty main folder is never set up.
    setup?: { done?: boolean; extensions?: 'on' | 'installed' }
    // Git and Notes leaving Kothar for the Marketplace (moved-out.ts): 1 once looked at, and which of them an older
    // install had on, offered in a notice until installed or dismissed.
    movedOutVersion?: number
    movedOut?: string[]
  }

/**
 * The garage's settings.json, read once; save writes the same object back. Older settings are moved and saved.
 * One that won't parse (cut off by a crash before saves were safe, or a hand edit) stops the core with an error naming
 * it, and is left as it is: starting on defaults would quietly change the user's permissions, engines and folders, and
 * the next save would write over what they could still recover.
 */
export function openSettings(garage: string) {
  const file = join(garage, 'settings.json')
  const existed = existsSync(file)
  // context: Settings' "Context from above" defaults, gone with the per-chat switches; dropped with the next save.
  const { context: _defaults, ...saved } = readSaved(file, 'with default settings')
  const settings: Settings = { engines: {}, ...saved }
  const save = () => writeFileAtomic(file, JSON.stringify(settings, null, 2) + '\n')
  // A garage from before Where agents edit was on worktrees. Written with the next save; until then the core reads an
  // absent one the same way. The core then moves it to In the folder once (git-mode-migration.ts).
  if (existed && settings.gitMode === undefined) settings.gitMode = EARLIER_GIT_MODE
  // Git and Notes left for the Marketplace: written with the next save, and worked out the same way until then.
  moveOut(settings, existed)
  // Home came back into Kothar: it's no longer offered from the Marketplace.
  moveBackIn(settings)
  return { settings, save }
}

/**
 * A new install (no settings.json yet) starts on a built-in permission profile, so the message box's shield reads its
 * name rather than Custom, at the new-install subagent limit (an older garage with none saved keeps running 4), and
 * edits git folders in place.
 * Its extensions' settings start at their current version (settingsVersion): a new garage has nothing saved to
 * migrate, so it gets each setting's default, where an existing one's migrateSettings can keep what it had (such as a
 * default that changed for new installs only). An existing garage keeps what it has.
 */
export function seedNewInstall(garage: string, profile: string, extensions: readonly { id: string; settingsVersion?: number }[] = []) {
  const file = join(garage, 'settings.json')
  const builtIn = profileOf(profile)
  if (existsSync(file) || !builtIn) return
  mkdirSync(garage, { recursive: true })
  const workers: SavedWorkers = { limit: NEW_INSTALL_WORKER_LIMIT }
  const versions = Object.fromEntries(extensions.flatMap(({ id, settingsVersion }) => (settingsVersion ? [[id, settingsVersion]] : [])))
  const extensionVersions = Object.keys(versions).length ? { extensionVersions: versions } : {}
  writeFileAtomic(file, JSON.stringify({ engines: {}, ...builtIn.switches, defaultProfile: profile, workers, gitMode: NEW_INSTALL_GIT_MODE, gitModeVersion: GIT_MODE_VERSION, movedOutVersion: MOVED_OUT_VERSION, ...extensionVersions }, null, 2) + '\n')
}

/**
 * Writes a chat's chat.json: its info, safely (safe-save.ts). later: without waiting for the disk, for what changes at
 * every turn and may be lost in a crash a moment later; it says how that went, as writeFileLater does.
 */
export const saveChatFile = (dir: string, info: ChatInfo, later?: { landed: () => void; failed: (error: unknown) => void }) => {
  const done = doing('saving a chat', info.id)
  try {
    const file = join(dir, 'chat.json')
    const text = JSON.stringify(info, null, 2) + '\n'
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

/** Adds one entry to a chat's log.jsonl (appendEntries). */
export const appendEntry = (dir: string, entry: ChatEntry) => appendEntries(dir, [entry])

/**
 * Writes a chat's whole log.jsonl again, as after the user deletes messages: to a file beside it first, then renamed
 * over it, so a crash leaves the old log or the new one, never half of one. Appends are synchronous too, so none lands
 * in between.
 */
export const rewriteLog = (dir: string, entries: ChatEntry[]) =>
  writeFileAtomic(join(dir, 'log.jsonl'), entries.map((entry) => JSON.stringify(entry) + '\n').join(''))

/** The ids of the chats stored under chatsDir: each folder with a chat.json. */
export const storedChatIds = (chatsDir: string) =>
  readdirSync(chatsDir).filter((id) => existsSync(join(chatsDir, id, 'chat.json')))

/**
 * A chat's saved files, made if missing. fallback fills what chat.json lacks; declared is an extension's own chat,
 * whose name and extension are its declaration's and which keeps no folders or files. resave says chat.json should be
 * written again: it's new, an extension's, or in an older form. away is the extension a chat.json says owns the chat
 * when no extension declares it now (uninstalled, or turned off and so not loaded): the chat is that extension's, and
 * waits for it.
 */
export const readChat = (dir: string, fallback: ChatInfo, declared?: { name: string; extension: string }) => {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'chat.json')
  const read: unknown = readJsonFile(file)
  if (!isRecord(read)) throw new Error(`${file} is damaged (it doesn't hold a chat's info)`)
  const raw: Record<string, any> = read
  // context: the per-chat on/off switches of the Context tab, gone with it; everything is on, and chat.json is written
  // again without them.
  const { context, title, parentId, extension, ...saved } = raw
  const info: ChatInfo = {
    ...fallback,
    ...(title !== undefined && { name: title }),
    ...saved,
    id: fallback.id,
    ...(saved.worker && parentId !== undefined && { parentId }),
    ...(declared && { name: declared.name, extension: declared.extension, folders: [], files: [] }),
  }
  // A name saved before Kothar took out text-direction controls shows as typed, not reversed (shared.ts).
  if (typeof info.name === 'string') info.name = withoutBidiControls(info.name)
  const entries = readLog(join(dir, 'log.jsonl'))
  const resave = !existsSync(file) || !!declared || (parentId !== undefined && !info.parentId) || context !== undefined
  const away = !declared && typeof extension === 'string' && extension ? extension : undefined
  return { info, entries, resave, ...(away && { away }) }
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
  const started = new Map<string, Fields>()
  for (const entry of entries as unknown as Fields[]) {
    const type = entry.type
    if (typeof type === 'string') {
      const kept = TYPES.get(type)
      if (kept !== undefined) entry.type = kept
      else if (TYPES.size < TYPES_KEPT) TYPES.set(type, type)
    }
    if (typeof entry.toolId !== 'string') continue
    if (type === 'tool.started') {
      started.set(entry.toolId, entry)
      shareLong(entry, [])
    } else if (type === 'permission.requested') {
      const step = started.get(entry.toolId)
      shareLong(entry, step ? longOf(step) : [])
    }
  }
  return entries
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
