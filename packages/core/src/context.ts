// A chat's context items: the global AGENTS.md (and instruction files linked from other apps), then each chat's
// folders (with their AGENTS.md, CLAUDE.md and other rule files) and files from its space down. Every item is always on: a
// space keeps no instructions of its own (its memory keeps what the user said there), and nothing is switched off per
// chat. The core passes in the chats' tree and how to save them.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { frontMatterOf } from './adapters/setup.ts'
import type { Chat } from './chat.ts'
import { hasNoCommits } from './checkouts.ts'
import { checkNotUnread, readSavedText } from './damaged-file.ts'
import { withTokens } from './instructions.ts'
import type { Settings } from './settings-type.ts'
import type { openFolderCopies } from './folder-copies.ts'
import { saysMissing } from './fs-errors.ts'
import { blockedWhy, checkGitMode, checkMode, gitModeOf, modeOf } from './folder-modes.ts'
import {
  CURSOR_RULES_DIR,
  FOLDER_INSTRUCTION_FILES,
  GLOBAL_CONTEXT,
  looksBinary,
  type ChatInfo,
  type ContextItem,
  type ContextRestore,
  type CoreMessage,
  type FolderInstruction,
} from './shared.ts'
import { readBytes, writeFileAtomic } from './util.ts'

export type ContextDeps = {
  garage: string
  /** The user's home folder, for ~ in a picked path. */
  home: string
  settings: Settings
  saveSettings: () => void
  broadcast: (message: CoreMessage) => void
  chainOf: (chat: Chat) => Chat[]
  familyOf: (chat: Chat) => Chat[]
  checkActive: (chat: Chat) => void
  updateChat: (chat: Chat, change: Partial<ChatInfo>) => void
  /** The chat's panels and commands, sent again with its context: a setup or item can change them. */
  extensionsOf: (chat: Chat) => CoreMessage
  /** The copies of folders set to Work on a copy, kept per space (folder-copies.ts). */
  copies: Pick<ReturnType<typeof openFolderCopies<Chat>>, 'savedCopy' | 'changesOf' | 'copyBack'>
}

/** A global AGENTS.md save refused because the file changed since the edit began; current is what it says now. */
export class AgentsChanged extends Error {
  readonly current: string
  constructor(current: string) {
    super('Changed outside Kothar')
    this.current = current
  }
}

/**
 * Whether a chat works in copies of its own of the space's git folders: a subagent started with its own checkouts, in
 * a space (not an extension's chat). Edited in place or not, its work then waits for review.
 */
const ownsCopies = (chat: Pick<Chat, 'info'>, space?: Pick<Chat, 'info'>) =>
  !!chat.info.worker && chat.info.checkout === 'own' && !space?.info.extension

export function openContext(deps: ContextDeps) {
  const { garage, home, settings, saveSettings, broadcast, chainOf, familyOf, checkActive, updateChat, extensionsOf, copies } = deps
  const globalAgentsFile = join(garage, 'AGENTS.md')

  // Chats a folder or file was last seen missing in, or a file (an instructions one too) unreadable, for refreshMissing.
  const sawMissing = new WeakSet<Chat>()

  const contextItems = (chat: Chat): ContextItem[] => {
    const owned = chainOf(chat).flatMap(({ info }) =>
      info.extension
        ? []
        : [
            ...info.folders.map((path) => ({ section: 'folders' as const, path, from: info.id })),
            ...info.files.map((path) => ({ section: 'files' as const, path, from: info.id })),
          ],
    )
    const seen = new Set<string>()
    const linked = (settings.linkedInstructions ?? []).map((path) => ({ section: 'agents' as const, path, from: GLOBAL_CONTEXT, linked: true as const }))
    const global = [{ section: 'agents' as const, path: globalAgentsFile, from: GLOBAL_CONTEXT }, ...linked]
    return [...global, ...owned].flatMap((item): ContextItem[] => {
      if (seen.has(item.path)) return []
      seen.add(item.path)
      // Another app's instruction file, read live and read-only; gone from disk, agents don't get it.
      if ('linked' in item) {
        const linked = { section: 'agents' as const, path: item.path, from: GLOBAL_CONTEXT, linked: true as const }
        return [onDisk(item.path, 'files') ? { ...linked, ...instructionsIn(item.path) } : { ...linked, text: '', missing: true as const }]
      }
      if (item.section === 'agents') {
        const read = instructionsIn(item.path)
        if (read.unreadable) sawMissing.add(chat)
        return [{ ...item, ...read }]
      }
      if (!onDisk(item.path, item.section)) {
        sawMissing.add(chat)
        const worktree = item.section === 'folders' ? chainOf(chat)[0]!.info.worktrees?.[item.path]?.path : undefined
        return [{ ...item, text: '', missing: true, ...(item.section === 'folders' && { was: withTilde(item.path, home) }), ...(worktree && { worktree }) }]
      }
      if (item.section === 'folders') {
        const text = readBytes(join(item.path, 'AGENTS.md')).toString('utf8')
        const instructions = instructionsOf(item)
        if (instructions.some((file) => file.unreadable)) sawMissing.add(chat)
        return [{ ...item, text, ...folderOf(chat, item.path), instructions }]
      }
      const bytes = bytesOf(item.path)
      if (!bytes) {
        sawMissing.add(chat)
        return [{ ...item, text: '', unreadable: true }]
      }
      const binary = looksBinary(bytes)
      return [{ ...item, text: binary ? '' : bytes.toString('utf8'), ...(binary && { binary }) }]
    })
  }

  // A folder's instruction files (AGENTS.md, CLAUDE.md, CLAUDE.local.md, GEMINI.md, .cursorrules at its root, then
  // Cursor's rules that apply always): the project's own, read silently into every session, so someone coming from
  // another agent keeps its rules. A link to, or a copy of, an earlier one is listed with sameAs and not read twice.
  // A Cursor rule that applies only to some files or when asked for isn't read: Kothar can't tell when it would.
  // One that can't be read is never a copy: what it holds isn't known.
  const instructionsOf = (folder: Pick<ContextItem, 'path'>): FolderInstruction[] => {
    const read: { name: string; real: string; bytes?: Buffer }[] = []
    const one = (name: string, textOf = (bytes: Buffer): string | undefined => bytes.toString('utf8')): FolderInstruction[] => {
      const path = join(folder.path, name)
      const real = realOf(path)
      if (!real) return []
      const bytes = bytesOf(path)
      const text = bytes && textOf(bytes)
      if (bytes && text === undefined) return []
      const same = read.find((r) => r.real === real || (bytes && r.bytes?.equals(bytes)))
      if (same) return [{ name, path, text: '', sameAs: same.name }]
      read.push({ name, real, ...(bytes && { bytes }) })
      return [text !== undefined ? { name, path, text } : { name, path, text: '', unreadable: true }]
    }
    return [...FOLDER_INSTRUCTION_FILES.flatMap((name) => one(name)), ...cursorRulesIn(folder.path).flatMap((name) => one(name, alwaysApplied))]
  }

  // A folder's place: a git repo checked out (worktree), or its mode and why Kothar refuses it, if it does. A git repo
  // edited in place is a folder with mode 'edit', except for a subagent with copies of its own: it gets a checkout of
  // its own of it (core.ts checkoutOf), so its work comes back for review. A repo with no commits yet has nothing to
  // check out, so it's a plain folder with its mode until its first commit.
  const folderOf = (chat: Chat, path: string) => {
    const repo = existsSync(join(path, '.git'))
    const unborn = repo && hasNoCommits(path)
    const nearestFirst = chainOf(chat).map((c) => c.info).reverse()
    const gitMode = repo && !unborn ? gitModeOf(nearestFirst, path, settings.gitMode) : undefined
    if (gitMode === 'worktree') return { git: true as const, gitMode }
    const blocked = blockedWhy(path, garage, home)
    if (gitMode && !blocked && ownsCopies(chat, chainOf(chat)[0])) return { git: true as const, gitMode }
    if (gitMode) return { gitMode, mode: blocked ? ('readOnly' as const) : ('edit' as const), ...(blocked && { blocked }) }
    const mode = modeOf(nearestFirst, path)
    const copy = mode === 'copy' ? copies.savedCopy(chainOf(chat)[0]!, path)?.path : undefined
    return { mode, ...(blocked && { blocked }), ...(copy && { copy }), ...(unborn && { unborn: true as const }) }
  }

  // The folder, if it's one of the chat's folders set to Work on a copy.
  const copiedFolder = (chat: Chat, path: unknown) => {
    const item = contextItems(chat).find((i) => i.section === 'folders' && i.path === path)
    if (item?.mode !== 'copy' || item.blocked) throw new Error(`${path} isn't one of this chat's folders set to Work on a copy`)
    return item.path
  }

  const copyChanges = async (chat: Chat, path: unknown) =>
    (await copies.changesOf(chainOf(chat)[0]!, copiedFolder(chat, path))).changes

  const copyBack = async (chat: Chat, path: unknown, files: unknown, overwrite: boolean) => {
    checkActive(chat)
    return copies.copyBack(chainOf(chat)[0]!, copiedFolder(chat, path), files, overwrite)
  }

  // The mode is the chat's own, so its workers take it too; a chat below can pick another.
  const setFolderMode = (chat: Chat, path: unknown, mode: unknown) => {
    checkActive(chat)
    const item = contextItems(chat).find((i) => i.section === 'folders' && i.path === path)
    if (!item) throw new Error(`This chat has no folder "${path}"`)
    if (item.gitMode) throw new Error(`${item.path} is a git folder: pick where agents edit it instead`)
    updateChat(chat, { folderModes: { ...chat.info.folderModes, [item.path]: checkMode(mode) } })
    broadcastContext(chat)
  }

  // Where agents edit a git folder, for this chat and the subagents it starts; undefined takes the inherited one.
  const setChatGitMode = (chat: Chat, path: unknown, mode: unknown) => {
    checkActive(chat)
    const item = contextItems(chat).find((i) => i.section === 'folders' && i.path === path)
    if (!item) throw new Error(`This chat has no folder "${path}"`)
    if (!item.gitMode) throw new Error(`${item.path} isn't a git folder with commits`)
    const { [item.path]: _, ...rest } = chat.info.gitModes ?? {}
    const gitModes = mode === undefined || mode === null ? rest : { ...rest, [item.path]: checkGitMode(mode) }
    updateChat(chat, { gitModes: Object.keys(gitModes).length ? gitModes : undefined })
    broadcastContext(chat)
  }

  const broadcastContext = (chat: Chat) =>
    familyOf(chat).forEach((c) => {
      broadcast({ type: 'chat.context', chatId: c.info.id, items: withTokens(contextItems(c)) })
      broadcast(extensionsOf(c))
    })

  // A turn starts, its items just read: with a folder or file gone (or unread) or just back, the windows hear it, since
  // nothing watches the disk. Costs nothing for a chat with none.
  const refreshMissing = (chat: Chat) => {
    if (!sawMissing.has(chat)) return
    const items = contextItems(chat)
    if (!items.some(isAway)) sawMissing.delete(chat)
    broadcast({ type: 'chat.context', chatId: chat.info.id, items: withTokens(items) })
  }

  const checkOwnsContext = (chat: Chat) => {
    if (chat.info.extension) throw new Error(`${chat.info.name} keeps no folders or files of its own`)
  }

  // restore: a removed item coming back at its place in the list, with the mode it had.
  const addContext = (chat: Chat, section: 'folders' | 'files', rawPath: unknown, restore?: ContextRestore) => {
    checkActive(chat)
    checkOwnsContext(chat)
    const path = checkPath(rawPath, section, home)
    if (contextItems(chat).some((item) => item.path === path)) {
      throw new Error(`${path} is already in this chat's context`)
    }
    const list = [...chat.info[section]]
    const at = typeof restore?.index === 'number' && Number.isInteger(restore.index) ? restore.index : list.length
    list.splice(Math.max(0, Math.min(at, list.length)), 0, path)
    const mode = section === 'folders' && restore?.mode !== undefined ? checkMode(restore.mode) : undefined
    const nearestFirst = chainOf(chat).map((c) => c.info).reverse()
    const ownMode = mode !== undefined && mode !== modeOf(nearestFirst.slice(1), path)
    updateChat(chat, {
      [section]: list,
      ...(ownMode && { folderModes: { ...chat.info.folderModes, [path]: mode } }),
    })
    broadcastContext(chat)
  }

  const removeContext = (chat: Chat, section: 'folders' | 'files', path: unknown) => {
    checkActive(chat)
    if (!chat.info[section].includes(String(path))) throw new Error(`${path} is not one of this chat's ${section}`)
    const { [String(path)]: _, ...folderModes } = chat.info.folderModes ?? {}
    const { [String(path)]: __, ...gitModes } = chat.info.gitModes ?? {}
    updateChat(chat, {
      [section]: chat.info[section].filter((p) => p !== path),
      ...(chat.info.folderModes && { folderModes }),
      ...(chat.info.gitModes && { gitModes: Object.keys(gitModes).length ? gitModes : undefined }),
    })
    broadcastContext(chat)
  }

  // base: the text the edit started from; a file that no longer says it was changed elsewhere and isn't written over.
  // One that's there but can't be read is never written over: it may hold all the user's instructions.
  const writeAgentsFile = (change: (current: string) => string, base?: string) => {
    const path = globalAgentsFile
    const saved = readSavedText(path)
    checkNotUnread(path)
    const current = saved.is === 'read' ? saved.text : ''
    if (base !== undefined && current !== base) throw new AgentsChanged(current)
    const text = change(current)
    mkdirSync(dirname(path), { recursive: true })
    // Safely, through a symlink to the real file (dotfiles), keeping its permissions: a full disk leaves the old text.
    writeFileAtomic(path, text, { followLink: true })
    broadcast({ type: 'context.file', path, text })
  }

  // One line at the end of the global AGENTS.md (an extension's host.addInstruction, at the user's click). A space keeps
  // no instructions of its own, so there's no other file to add it to.
  const addInstruction = (rawText: unknown) => {
    const text = String(rawText ?? '').replace(/\s+/g, ' ').trim()
    if (!text) throw new Error('There is nothing to add')
    const line = text.startsWith('- ') ? text : `- ${text}`
    writeAgentsFile((current) => `${current}${current && !current.endsWith('\n') ? '\n' : ''}${line}\n`)
  }

  // Import from your setup: other apps' global instruction files, linked for every chat (read live, never written).
  // unlink: drops one. Every chat's context is sent again.
  const linkInstructions = (rawPaths: unknown[]) => {
    const paths = rawPaths.map((p) => checkPath(p, 'files', home)).filter((p) => p !== globalAgentsFile && !(settings.linkedInstructions ?? []).includes(p))
    if (!paths.length) return []
    settings.linkedInstructions = [...(settings.linkedInstructions ?? []), ...new Set(paths)]
    saveSettings()
    return paths
  }
  const unlinkInstructions = (path: unknown) => {
    const list = settings.linkedInstructions ?? []
    if (!list.includes(String(path))) throw new Error(`${path} isn't a linked instruction file`)
    settings.linkedInstructions = list.filter((p) => p !== path)
    saveSettings()
  }

  return {
    contextItems,
    refreshMissing,
    addContext,
    removeContext,
    setFolderMode,
    setChatGitMode,
    copyChanges,
    copyBack,
    broadcastContext,
    addInstruction,
    linkInstructions,
    unlinkInstructions,
    writeInstructions: (text: string, base?: string) => writeAgentsFile(() => text, base),
    // The global AGENTS.md (Settings → Agents → About you), for the snapshot: Settings edits it with no chat open.
    // Undefined while it can't be read, never '': an empty box would invite saving over it.
    globalInstructions: () => {
      const { text, unreadable } = instructionsIn(globalAgentsFile)
      return unreadable ? undefined : { path: globalAgentsFile, text }
    },
    // Import → Bring what your old agent knows: a block at the end of the global AGENTS.md, after a blank line; what
    // was there stays.
    appendInstructions: (block: string) =>
      writeAgentsFile((current) => {
        const gap = !current ? '' : current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n'
        return `${current}${gap}${block.trimEnd()}\n`
      }),
  }
}

// Whether an item, or an instruction file of a folder's, is gone or can't be read just now, so windows are told once it's
// back. A linked file isn't watched for.
const isAway = (item: ContextItem) =>
  !item.linked && (item.missing || item.unreadable || item.instructions?.some((file) => file.unreadable))

// An instructions file's text; unreadable when it's there but can't be read just now, which agents and Settings are told.
const instructionsIn = (path: string): { text: string; unreadable?: true } => {
  const saved = readSavedText(path)
  if (saved.is === 'unreadable') return { text: '', unreadable: true }
  return { text: saved.is === 'read' ? saved.text : '' }
}

// A file's bytes, none when it isn't there; undefined when it is but can't be read just now.
const bytesOf = (path: string) => {
  try {
    return readFileSync(path)
  } catch (error) {
    return saysMissing(error) ? Buffer.alloc(0) : undefined
  }
}

// A file's real path, or none when there's no file. A link Kothar can't follow (into a folder it can't look in) is its own.
const realOf = (path: string) => {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ? realpathSync(path) : undefined
  } catch {
    return isLink(path) ? path : undefined
  }
}

const isLink = (path: string) => {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

const withTilde = (path: string, home: string) => (path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path)

// Whether a context folder or file is still there, as the kind it was added as.
const onDisk = (path: string, section: 'folders' | 'files') => {
  try {
    const stat = statSync(path, { throwIfNoEntry: false })
    return section === 'folders' ? stat?.isDirectory() === true : stat?.isFile() === true
  } catch {
    // Kothar can't look (no permission on a folder above): it may be there.
    return true
  }
}

// A folder or file the user picked, resolved; ~ is their home folder.
export const checkPath = (rawPath: unknown, section: 'folders' | 'files', home: string) => {
  const path = String(rawPath).trim().replace(/^~(?=$|\/)/, home)
  if (!isAbsolute(path)) throw new Error(`Use the ${section === 'folders' ? 'folder' : 'file'}'s full path, like ~/Documents/garden${section === 'folders' ? '' : '.md'}`)
  const stat = existsSync(path) ? statSync(path) : undefined
  if (!stat) throw new Error(`${rawPath} doesn't exist.`)
  if (section === 'folders' && !stat.isDirectory()) throw new Error(`${rawPath} is a file, not a folder.`)
  if (section === 'files' && !stat.isFile()) throw new Error(`${rawPath} is a folder, not a file.`)
  return realpathSync(path)
}

/** The .mdc files in a folder's Cursor rules folder, as paths in the folder, in name order; none without one. */
function cursorRulesIn(folder: string): string[] {
  const rules = join(folder, CURSOR_RULES_DIR)
  try {
    // Most folders have none, and this runs for every message: look before listing.
    if (!statSync(rules, { throwIfNoEntry: false })?.isDirectory()) return []
    return readdirSync(rules, { withFileTypes: true })
      .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.mdc'))
      .map((entry) => `${CURSOR_RULES_DIR}/${entry.name}`)
      .sort()
  } catch {
    return []
  }
}

/** A Cursor rule's text without its front matter, when that says it applies always; else undefined. */
function alwaysApplied(bytes: Buffer): string | undefined {
  const { fields, body } = frontMatterOf(bytes.toString('utf8'))
  return /^true\b/i.test(fields.alwaysapply ?? '') ? body.trim() : undefined
}
