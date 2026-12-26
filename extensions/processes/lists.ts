// Every space's processes: kept in memory, saved to the space's list file, and read back after a restart.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ExtensionHost } from '@kothar/extension-api'
import { namesIn, remove } from './files.ts'
import { DAMAGED_PREFIX, fromSaved, highestLog, isRecord, LIST_FILE, moveAside, readList, type SavedList, SPACE_DIR, wasRunning } from './list-file.ts'
import { PANEL } from './panel-ids.ts'
import type { Proc } from './proc.ts'
import { moveToSpaceFolders } from './space-folders.ts'

export type Lists = ReturnType<typeof openLists>

export function openLists() {
  // Per space, in the order they started.
  const spaces = new Map<string, Proc[]>()
  const counters = new Map<string, number>()

  const listOf = (spaceId: string) => spaces.get(spaceId) ?? []
  const logDir = (host: ExtensionHost, spaceId: string) => join(host.chatStorage(spaceId).dir, SPACE_DIR)

  // Spaces whose list file has been read this run, deleted spaces whose files are going, and per space the names of
  // the processes Kothar's quitting stopped, for the one note onStart adds.
  const loaded = new Set<string>()
  const gone = new Set<string>()
  const toNote = new Map<string, string[]>()
  // Per space whose list was found damaged, the folder it's kept in with the logs, for the same.
  const damaged = new Map<string, string>()
  // Per space, the entries of its list that couldn't be made out, saved back as they were so nothing of them is lost.
  const unread = new Map<string, Record<string, unknown>[]>()
  // Per space, its list as last read or saved: one that says the same isn't written again.
  const onDisk = new Map<string, string>()
  let started = false

  // Saves the space's list, without output or handles. The old one stays whole until the new one is on disk
  // (ExtensionStorage.write), and one that couldn't be saved is saved at the next change.
  const persist = (host: ExtensionHost, spaceId: string) => {
    if (!loaded.has(spaceId) || gone.has(spaceId)) return
    const processes = listOf(spaceId).map((p) => ({
      id: p.id,
      name: p.name,
      command: p.command,
      cwd: p.cwd,
      startedBy: p.startedBy,
      status: p.status,
      code: p.code,
      startedAt: p.startedAt,
      endedAt: p.endedAt,
      port: p.port,
      url: p.url,
      exact: p.exact,
      halted: p.halted,
      quit: p.quit,
    }))
    try {
      if (!processes.length && !existsSync(logDir(host, spaceId))) return
      const text = JSON.stringify({ next: counters.get(spaceId) ?? 0, processes: [...processes, ...(unread.get(spaceId) ?? [])] })
      if (text === onDisk.get(spaceId)) return
      host.chatStorage(spaceId).write(join(SPACE_DIR, LIST_FILE), text)
      onDisk.set(spaceId, text)
    } catch {
      // The list on disk stays as it was (a full disk, or the space went).
    }
  }

  // Reads the space's list from its file, once a run. A process listed as running (or still running when Processes
  // stopped) was stopped by Kothar quitting: it's listed as stopped, to run again only when someone asks. Logs with no
  // list beside them are left from a run before lists were kept, and go. A damaged list is moved aside and its logs
  // stay. false: the list can't be read just now, so nothing was touched and the next call tries again.
  const load = (host: ExtensionHost, spaceId: string): boolean => {
    if (loaded.has(spaceId) || gone.has(spaceId)) return true
    // A host with no chat storage (a test's) keeps lists in memory only.
    if (typeof host.chatStorage !== 'function') return true
    const dir = logDir(host, spaceId)
    let files: string[]
    let saved: SavedList
    try {
      files = namesIn(dir)
      saved = readList(host.chatStorage(spaceId))
      if (saved.is === 'damaged') moveAside(dir)
      // Not when a list was moved aside here before and the new one could never be saved: those logs were kept.
      if (saved.is === 'missing' && files.length && !spaces.has(spaceId) && !files.some((name) => name.startsWith(DAMAGED_PREFIX))) {
        remove(dir)
        files = namesIn(dir)
      }
    } catch {
      return false
    }
    loaded.add(spaceId)
    const entries = saved.is === 'read' ? saved.entries.filter(isRecord) : []
    const list: Proc[] = []
    const quit: string[] = []
    const leftOver: Record<string, unknown>[] = []
    for (const entry of entries) {
      const proc = fromSaved(entry, spaceId, dir)
      if (!proc) leftOver.push(entry)
      if (!proc || list.some((p) => p.id === proc.id)) continue
      list.push(proc)
      if (wasRunning(entry)) quit.push(proc.name)
    }
    const numbers = entries.map(({ id }) => (typeof id === 'string' && /^p\d+$/.test(id) ? Number(id.slice(1)) : 0))
    counters.set(spaceId, Math.max(counters.get(spaceId) ?? 0, saved.is === 'read' ? saved.next : 0, highestLog(files), ...numbers))
    if (saved.is === 'missing') return true
    if (saved.is === 'read') onDisk.set(spaceId, saved.text)
    // An empty file with no logs beside it held nothing anyone would miss.
    else if (saved.text.trim() || highestLog(files)) damaged.set(spaceId, dir)
    if (leftOver.length) unread.set(spaceId, leftOver)
    spaces.set(spaceId, [...list, ...listOf(spaceId)])
    if (quit.length) toNote.set(spaceId, quit)
    persist(host, spaceId)
    if (started) flushNotes(host)
    return true
  }

  // One note per space that had processes running when Kothar quit, linking to its Processes tab, and one per space
  // whose list was damaged, archived or not, since it's only said once.
  const flushNotes = (host: ExtensionHost) => {
    for (const [spaceId, dir] of damaged) {
      damaged.delete(spaceId)
      if (host.chat(spaceId)) host.note(spaceId, `This space’s list of processes was damaged, so it starts empty. The old list and the logs are kept in ${dir}`)
    }
    for (const [spaceId, names] of toNote) {
      toNote.delete(spaceId)
      const chat = host.chat(spaceId)
      if (!chat || chat.archived) continue
      const text =
        names.length === 1
          ? `${names[0]} stopped when Kothar quit`
          : `${names.length} processes stopped when Kothar quit: ${names.join(', ')}`
      host.note(spaceId, text, { panel: PANEL })
    }
  }

  // Reads each space's list and notes in each space whose processes Kothar's quitting stopped. Processes stopped by
  // turning the extension off and on again are just stopped.
  const start = (host: ExtensionHost) => {
    started = true
    for (const [spaceId, list] of spaces) {
      if (!list.some((p) => p.halted)) continue
      for (const proc of list) delete proc.halted
      persist(host, spaceId)
    }
    moveToSpaceFolders(host)
    for (const chat of host.chats()) if (chat.parentId === undefined) load(host, chat.id)
    flushNotes(host)
  }

  // Marks what still runs as halted on disk first, in case Kothar is gone before the processes' exits are heard.
  const stop = (host: ExtensionHost) => {
    started = false
    for (const [spaceId, list] of spaces) {
      const running = list.filter((p) => p.status === 'running')
      for (const proc of running) proc.halted = true
      if (running.length) persist(host, spaceId)
    }
  }

  // Another host's spaces: nothing of the last one's is kept.
  const clear = () => {
    for (const state of [spaces, counters, loaded, gone, toNote, damaged, unread, onDisk]) state.clear()
  }

  // A deleted space's list is neither read nor saved again.
  const forgetSpace = (spaceId: string) => {
    gone.add(spaceId)
    for (const state of [toNote, damaged, unread, onDisk]) state.delete(spaceId)
  }

  return { spaces, counters, listOf, logDir, persist, load, start, stop, clear, forgetSpace }
}
