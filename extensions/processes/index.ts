import { dirname } from 'node:path'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { openCleared, UNDO_MS } from './cleared.ts'
import { remove } from './files.ts'
import { openLists } from './lists.ts'
import { LOG_MAX_BYTES } from './output.ts'
import { processPanels } from './panels.ts'
import { openRunner } from './runner.ts'
import { processTools, SETTLE_MS, STOP_WAIT_MS } from './tools.ts'
import type { Looking } from './views.ts'

export { addressOf, plain, portOf } from './address.ts'
export { UNDO_MS } from './cleared.ts'
export { DAMAGED_PREFIX, LIST_FILE, SPACE_DIR } from './list-file.ts'
export { LINE_MAX_CHARS, LOG_MAX_BYTES, TAIL_LINES } from './output.ts'
export { OUTPUT, PANEL } from './panel-ids.ts'
export { duration, endNote, exitMessage, NOTIFY_LINES, type Proc, type Status } from './proc.ts'
export { KEEP_ENDED, MAX_RUNNING } from './runner.ts'
export { MOVED_BACKUP, moveToSpaceFolders } from './space-folders.ts'
export { READ_DEFAULT_LINES, READ_MAX_LINES, SETTLE_MS, STOP_WAIT_MS } from './tools.ts'
export { PANEL_LINES } from './views.ts'

// Long-running commands (dev servers, watchers) that a space's agents start with start_process. An engine's own
// background shell dies with its session, which ends with every turn; these belong to the space instead, so they keep
// running between messages, outlive the worker that started them, and stop when someone stops them, the space goes,
// the extension is turned off or Kothar quits. Each one runs through the Machine (host.spawn), sandboxed as the space's
// own commands are, with its output in a plain log file in the space's own folder (<garage>/chats/<space id>/processes/,
// host.chatStorage) and the space's list beside it, so they go with the space, and
// after a restart the ones Kothar's quitting stopped are listed with Run again. Nothing starts again on its own. The
// Processes tab shows them to the user, once a space has one.

// What every session with Kothar's tools is told (the prompt "instructions"): the rules, which some engines (Claude
// Code) need before they load a tool's description. What each tool does and returns is in its description.
export const PROCESSES_INSTRUCTIONS =
  'Start anything long-running (a dev server, a watcher, anything that doesn’t exit on its own) with the ' +
  'start_process tool, never in your shell’s background (`&`, nohup, run_in_background): your session ends ' +
  'with your turn and takes those with it. Processes belong to the space, shared by its lead, subagents and the ' +
  'user, so call list_processes first and use what is already running; stop_process what you no longer need.'

// One of this extension's prompts as the user left it in Settings (host.prompt), else its default, as with a host
// that has no prompts (a test's).
const promptOf = (host: { prompt?: (id: string) => string } | undefined, id: string, fallback: string) =>
  typeof host?.prompt === 'function' ? host.prompt(id) : fallback

// A tab that's open is drawn again at most this often while output streams in; starts and ends draw it at once.
export const REFRESH_MS = 500

export function createProcessesExtension(
  options: {
    now?: () => number
    settleMs?: number
    stopWaitMs?: number
    logMaxBytes?: number
    refreshMs?: number
    undoMs?: number
  } = {},
) {
  const now = options.now ?? Date.now
  const settleMs = options.settleMs ?? SETTLE_MS
  const stopWaitMs = options.stopWaitMs ?? STOP_WAIT_MS
  const refreshMs = options.refreshMs ?? REFRESH_MS
  const undoMs = options.undoMs ?? UNDO_MS
  const logMaxBytes = options.logMaxBytes ?? LOG_MAX_BYTES
  const lists = openLists()
  const { spaces, listOf, persist } = lists

  // The space's tab and its workers' show the same processes, so all of them are drawn again.
  const pending = new Map<string, ReturnType<typeof setTimeout>>()
  const redraw = (host: ExtensionHost, spaceId: string) => {
    clearTimeout(pending.get(spaceId))
    pending.delete(spaceId)
    for (const chat of host.chats()) if (chat.id === spaceId || chat.parentId === spaceId) host.refresh(chat.id)
  }
  const changed = (host: ExtensionHost, spaceId: string, now = true) => {
    if (now) {
      persist(host, spaceId)
      return redraw(host, spaceId)
    }
    if (!pending.has(spaceId)) pending.set(spaceId, setTimeout(() => redraw(host, spaceId), refreshMs))
  }

  // The host the lists were read for: another (a second core in the same process, as a test's) starts afresh.
  let lastHost: ExtensionHost | undefined
  const looking: Looking = { selected: new Map(), actionErrors: new Map() }
  const { selected, actionErrors } = looking
  const runner = openRunner(lists, changed, { now, stopWaitMs, logMaxBytes })
  const { stopSpace } = runner
  const held = openCleared(lists, changed, undoMs)
  const { cleared, forget } = held

  const extension: Extension = {
    id: 'processes',
    name: 'Processes',
    summary: 'Dev servers and other long-running commands',
    docs: 'https://kothar.sh/docs/extensions/processes/',
    description:
      'Lets agents run dev servers, watchers and other long-running commands that keep going between messages. ' +
      'They belong to the space, not the chat that started them, and stop when you or an agent stops them, the ' +
      'space is deleted or archived, or Kothar quits. After a restart, the ones Kothar stopped are listed with Run again.',
    enabledByDefault: true,
    // Part of Kothar: always on, with no switch.
    alwaysOn: true,
    // Engines' own background shells (Claude Code's Monitor) die with the session; start_process with notify stands in.
    replaces: ['background-shell'],
    prompts: [{ id: 'instructions', label: 'When to start a process', text: PROCESSES_INSTRUCTIONS, where: 'instructions' }],
    instructions: ({ tools }, { host }) => (tools ? promptOf(host, 'instructions', PROCESSES_INSTRUCTIONS) : undefined),
    tools: processTools(lists, runner, { now, settleMs, stopWaitMs }),
    panels: processPanels(lists, runner, held, looking, changed, now),
    // The rows another extension lists here changed; the tab may need to appear too.
    onProcessesChanged(spaceId, { host }) {
      changed(host, spaceId)
    },
    // onStop is only called for an extension that started.
    onStart({ host }) {
      runner.setEnding(false)
      if (lastHost !== undefined && lastHost !== host) {
        lists.clear()
        for (const state of [selected, actionErrors]) state.clear()
      }
      lastHost = host
      lists.start(host)
      for (const spaceId of spaces.keys()) if (listOf(spaceId).length) redraw(host, spaceId)
    },
    onStop({ host }) {
      runner.setEnding(true)
      for (const spaceId of [...cleared.keys()]) forget(spaceId)
      lists.stop(host)
    },
    onChatArchived(chat, archived) {
      if (archived && chat.parentId === undefined) stopSpace(chat.id)
    },
    onChatRemoved(chat) {
      selected.delete(chat.id)
      actionErrors.delete(chat.id)
      if (chat.parentId !== undefined) return
      lists.forgetSpace(chat.id)
      clearTimeout(pending.get(chat.id))
      pending.delete(chat.id)
      forget(chat.id)
      stopSpace(chat.id)
      // Its logs went with the space's folder; anything a process wrote there since goes once everything in it ended.
      const list = listOf(chat.id)
      const dirs = new Set(list.map((p) => dirname(p.log)))
      void Promise.all(list.map((p) => p.ended)).then(() => {
        for (const dir of dirs) remove(dir)
        spaces.delete(chat.id)
      })
    },
  }

  return {
    extension,
    // For tests.
    processes: (spaceId: string) => [...listOf(spaceId)],
  }
}

export default createProcessesExtension().extension
