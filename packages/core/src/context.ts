// A chat's context items: the global AGENTS.md, then each chat's folders (with their AGENTS.md, CLAUDE.md and
// GEMINI.md), AGENTS.md and files from its space down, each switched on or off per chat (defaults in Settings).
// The core passes in the chats' tree and how to save them.
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import type { Chat } from './chat.ts'
import { hasNoCommits } from './checkouts.ts'
import { withTokens } from './instructions.ts'
import type { Settings } from './chat-store.ts'
import type { openFolderCopies } from './folder-copies.ts'
import { blockedWhy, checkGitMode, checkMode, gitModeOf, modeOf } from './folder-modes.ts'
import {
  FOLDER_INSTRUCTION_FILES,
  GLOBAL_CONTEXT,
  looksBinary,
  type ChatInfo,
  type ContextItem,
  type ContextRestore,
  type ContextSection,
  type CoreMessage,
  type FolderInstruction,
} from './shared.ts'
import { readBytes } from './util.ts'

export type ContextDeps = {
  garage: string
  /** The user's home folder, for ~ in a picked path. */
  home: string
  settings: Settings
  saveSettings: () => void
  broadcast: (message: CoreMessage) => void
  parentOf: (chat: Chat) => Chat | undefined
  chainOf: (chat: Chat) => Chat[]
  familyOf: (chat: Chat) => Chat[]
  checkActive: (chat: Chat) => void
  saveChat: (chat: Chat) => void
  updateChat: (chat: Chat, change: Partial<ChatInfo>) => void
  /** The chat's panels and commands, sent again with its context: a setup or item can change them. */
  extensionsOf: (chat: Chat) => CoreMessage
  /** The copies of folders set to Work on a copy, kept per space (folder-copies.ts). */
  copies: Pick<ReturnType<typeof openFolderCopies<Chat>>, 'savedCopy' | 'changesOf' | 'copyBack'>
}

/** An AGENTS.md save refused because the file changed since the edit began; current is what it says now. */
export class AgentsChanged extends Error {
  readonly current: string
  constructor(current: string) {
    super('Changed outside Kothar')
    this.current = current
  }
}

export function openContext(deps: ContextDeps) {
  const { garage, home, settings, saveSettings, broadcast, parentOf, chainOf, familyOf, checkActive, saveChat, updateChat, extensionsOf, copies } =
    deps
  const globalAgentsFile = join(garage, 'AGENTS.md')
  const contextDefaults = (): Record<ContextSection, boolean> => ({
    agents: settings.context?.agents ?? true,
    folders: settings.context?.folders ?? true,
    files: settings.context?.files ?? true,
  })

  const switchOf = (chat: Chat, item: Pick<ContextItem, 'section' | 'path' | 'from'>): boolean => {
    const pinned = chat.context[item.path]
    if (pinned !== undefined) return pinned
    if (item.from === chat.info.id) return true
    const parent = parentOf(chat)
    return chat.info.worker && parent ? switchOf(parent, item) : contextDefaults()[item.section]
  }

  const contextItems = (chat: Chat): ContextItem[] => {
    const owned = chainOf(chat).flatMap(({ info, dir }) =>
      info.extension
        ? []
        : [
            ...info.folders.map((path) => ({ section: 'folders' as const, path, from: info.id })),
            { section: 'agents' as const, path: join(dir, 'AGENTS.md'), from: info.id },
            ...info.files.map((path) => ({ section: 'files' as const, path, from: info.id })),
          ],
    )
    const seen = new Set<string>()
    const linked = (settings.linkedInstructions ?? []).map((path) => ({ section: 'agents' as const, path, from: GLOBAL_CONTEXT, linked: true as const }))
    const global = [{ section: 'agents' as const, path: globalAgentsFile, from: GLOBAL_CONTEXT }, ...linked]
    return [...global, ...owned].flatMap((item): ContextItem[] => {
      if (seen.has(item.path)) return []
      seen.add(item.path)
      const enabled = switchOf(chat, item)
      // Another app's instruction file, read live and read-only; gone from disk, agents don't get it.
      if ('linked' in item) {
        const linked = { section: 'agents' as const, path: item.path, from: GLOBAL_CONTEXT, linked: true as const, enabled }
        return [realOf(item.path) ? { ...linked, text: readBytes(item.path).toString('utf8') } : { ...linked, text: '', missing: true as const }]
      }
      if (item.section !== 'agents' && !onDisk(item.path, item.section)) return [{ ...item, enabled, text: '', missing: true }]
      const bytes = readBytes(item.section === 'folders' ? join(item.path, 'AGENTS.md') : item.path)
      const binary = item.section === 'files' && looksBinary(bytes)
      const text = binary ? '' : bytes.toString('utf8')
      const folder = item.section === 'folders' ? { ...folderOf(chat, item.path), instructions: instructionsOf(chat, item) } : {}
      return [{ ...item, enabled, text, ...(binary && { binary }), ...folder }]
    })
  }

  // A folder's instruction files (AGENTS.md, CLAUDE.md, GEMINI.md at its root), each switched by its own path and on
  // by default as its folder is. A link to, or a copy of, an earlier one is listed with sameAs and not read twice.
  const instructionsOf = (chat: Chat, folder: Pick<ContextItem, 'path' | 'from'>): FolderInstruction[] => {
    const read: { name: string; real: string; bytes: Buffer }[] = []
    return FOLDER_INSTRUCTION_FILES.flatMap((name): FolderInstruction[] => {
      const path = join(folder.path, name)
      const real = realOf(path)
      if (!real) return []
      const bytes = readBytes(path)
      const enabled = switchOf(chat, { section: 'folders', path, from: folder.from })
      const same = read.find((r) => r.real === real || r.bytes.equals(bytes))
      if (same) return [{ name, path, text: '', enabled, sameAs: same.name }]
      read.push({ name, real, bytes })
      return [{ name, path, text: bytes.toString('utf8'), enabled }]
    })
  }

  // Every path a chat can switch: its items, and each folder's instruction files.
  const switchable = (chat: Chat) =>
    contextItems(chat).flatMap((item) => [item.path, ...(item.instructions ?? []).map((file) => file.path)])

  // A folder's place: a git repo checked out (worktree), or its mode and why Kothar refuses it, if it does. A git repo
  // edited in place is a folder with mode 'edit'. A repo with no commits yet has nothing to check out, so it's a plain
  // folder with its mode until its first commit.
  const folderOf = (chat: Chat, path: string) => {
    const repo = existsSync(join(path, '.git'))
    const unborn = repo && hasNoCommits(path)
    const nearestFirst = chainOf(chat).map((c) => c.info).reverse()
    const gitMode = repo && !unborn ? gitModeOf(nearestFirst, path, settings.gitMode) : undefined
    if (gitMode === 'worktree') return { git: true as const, gitMode }
    const blocked = blockedWhy(path, garage, home)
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

  const setContext = (chat: Chat, path: unknown, enabled: boolean) => {
    checkActive(chat)
    if (!switchable(chat).includes(String(path))) {
      throw new Error(`This chat has no context item "${path}"`)
    }
    chat.context = { ...chat.context, [String(path)]: enabled }
    saveChat(chat)
    broadcastContext(chat)
  }

  const checkOwnsContext = (chat: Chat) => {
    if (chat.info.extension) throw new Error(`${chat.info.name} keeps no folders, files or AGENTS.md of its own`)
  }

  // restore: a removed item coming back at its place in the list, with the switch and mode it had.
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
    if (typeof restore?.enabled === 'boolean' && restore.enabled !== switchOf(chat, { section, path, from: chat.info.id })) {
      chat.context = { ...chat.context, [path]: restore.enabled }
      saveChat(chat)
    }
    broadcastContext(chat)
  }

  const removeContext = (chat: Chat, section: 'folders' | 'files', path: unknown) => {
    checkActive(chat)
    if (!chat.info[section].includes(String(path))) throw new Error(`${path} is not one of this chat's ${section}`)
    delete chat.context[String(path)]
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
  const writeAgentsFile = (path: string, text: string, base?: string) => {
    if (base !== undefined) {
      const current = readBytes(path).toString('utf8')
      if (current !== base) throw new AgentsChanged(current)
    }
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    broadcast({ type: 'context.file', path, text })
  }

  const writeContext = (chat: Chat, text: string, base?: string) => {
    checkActive(chat)
    checkOwnsContext(chat)
    writeAgentsFile(join(chat.dir, 'AGENTS.md'), text, base)
  }

  // One line at the end of an AGENTS.md (an extension's host.addInstruction, at the user's click): the chat's own, or
  // the global one without a chat.
  const addInstruction = (chat: Chat | undefined, rawText: unknown) => {
    const text = String(rawText ?? '').replace(/\s+/g, ' ').trim()
    if (!text) throw new Error('There is nothing to add')
    if (chat) {
      checkActive(chat)
      checkOwnsContext(chat)
    }
    const path = chat ? join(chat.dir, 'AGENTS.md') : globalAgentsFile
    const current = readBytes(path).toString('utf8')
    const line = text.startsWith('- ') ? text : `- ${text}`
    writeAgentsFile(path, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${line}\n`)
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

  const setContextDefault = (section: ContextSection, enabled: boolean) => {
    settings.context = { ...settings.context, [section]: enabled }
    saveSettings()
    broadcast({ type: 'context.defaults', defaults: contextDefaults() })
  }

  return {
    contextDefaults,
    contextItems,
    addContext,
    removeContext,
    setContext,
    setFolderMode,
    setChatGitMode,
    copyChanges,
    copyBack,
    broadcastContext,
    writeContext,
    addInstruction,
    setContextDefault,
    linkInstructions,
    unlinkInstructions,
    writeInstructions: (text: string, base?: string) => writeAgentsFile(globalAgentsFile, text, base),
    // Import → Bring what your old agent knows: a block at the end of the global AGENTS.md, after a blank line; what
    // was there stays.
    appendInstructions: (block: string) => {
      const current = readBytes(globalAgentsFile).toString('utf8')
      const gap = !current ? '' : current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n'
      writeAgentsFile(globalAgentsFile, `${current}${gap}${block.trimEnd()}\n`, current)
    },
  }
}

// A file's real path, or none when it isn't a file Kothar can read.
const realOf = (path: string) => {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ? realpathSync(path) : undefined
  } catch {
    return undefined
  }
}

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
  if (!isAbsolute(path)) throw new Error(`The path must be absolute: ${rawPath}`)
  const stat = existsSync(path) ? statSync(path) : undefined
  if (!stat) throw new Error(`${rawPath} doesn't exist.`)
  if (section === 'folders' && !stat.isDirectory()) throw new Error(`${rawPath} is a file, not a folder.`)
  if (section === 'files' && !stat.isFile()) throw new Error(`${rawPath} is a folder, not a file.`)
  return realpathSync(path)
}
