// File links in a chat: which paths a message mentions really exist where the chat works, and opening one in the
// user's editor or a terminal at its folder. Only paths inside the chat's own places count: its folders, checkouts,
// work folder and files, and its folder in the garage (attachments). Anything else is refused, checked through
// symlinks, so a link can't point the user's apps anywhere else. An absolute path a message names that exists outside
// them is answered as outside: its link only shows it in Finder, and opens in an app only once the user said yes (the
// window asks first), never silently.
import { existsSync, statSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Chat } from './chat.ts'
import { appLaunch, editorLaunch, isCodeFile, TERMINAL_EDITOR, type FileSpot } from './editors.ts'
import { realOr } from './folder-access.ts'
import { openWithFor } from './open-with.ts'
import type { Machine, OpenWith } from './shared.ts'
import { within } from './util.ts'
import { WORKERS_DIR } from './worker-checkouts.ts'

// How long a check's answer is kept: files come and go while agents work, but a transcript asks about the same paths
// every time it renders.
const CHECK_TTL_MS = 10_000
// The most paths one check answers, and the longest path it looks at.
export const MAX_CHECKED = 200
const MAX_PATH = 1024
const OPEN_TIMEOUT_MS = 15_000

// Pictures a reply may show inline (GET /chats/<id>/image?path=…, server.ts), by extension. SVG is served under a
// CSP that runs nothing, and the window only ever shows it through <img>, where scripts never run anyway.
export const CHAT_IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
}
export const MAX_CHAT_IMAGE_BYTES = 25 * 1024 * 1024

// Files an extension's file view shows (GET /chats/<id>/file?path=…, server.ts), by extension: today only PDFs, which
// the window draws in a frame. Served under a CSP sandbox, so nothing in them runs as Kothar.
export const CHAT_FILE_TYPES: Record<string, string> = { '.pdf': 'application/pdf' }
export const MAX_CHAT_FILE_BYTES = 500 * 1024 * 1024

/**
 * Why a chat's image wasn't served: each becomes its own HTTP status, which the window turns into a message.
 * cleaned-up: inside a subagent's own copy that has since been removed, which only links written before replies' pictures
 * were kept (chat-pictures.ts) still point at.
 */
export type ChatImageRefusal = 'not-found' | 'not-image' | 'too-big' | 'cleaned-up'
export type ChatImage = { path: string; mimeType: string; size: number } | { error: ChatImageRefusal }

export type FileLinkDeps = {
  home: string
  platform?: NodeJS.Platform
  machine: Pick<Machine, 'run'>
  now: () => Date
  chainOf: (chat: Chat) => Chat[]
  // A chat's folders, its space's work folder and the checkouts (folder-access.ts).
  terminalRoots: (chat: Chat) => string[]
  // The scratch folder an extension's own chat (Home) works in, <work>/home, where its relative links are looked for.
  extensionWorkDir?: () => string
  openTerminalAt: (dir: string) => Promise<void>
  // Shows a real path in Finder, unchecked (folder-access.ts show).
  show?: (path: string) => Promise<void>
  // settings.json's editor (what code and text files open with) and its custom command, read each time.
  editor: () => { choice?: string; command?: string }
  // settings.json's openWith (what other files and added file types open with), read each time.
  openWith?: () => OpenWith | undefined
  exists?: (path: string) => boolean
}

export function openFileLinks(deps: FileLinkDeps) {
  const { home, platform = process.platform, exists = existsSync } = deps
  const cache = new Map<string, { path: string | null; outside?: true; at: number }>()

  // An extension's own chat (Home) works in <work>/home, which no chat's info names.
  const scratch = (chat: Chat) => (deps.chainOf(chat)[0]?.info.extension && deps.extensionWorkDir ? [deps.extensionWorkDir()] : [])
  // Where a relative path may be, in the order it's looked for: checkouts first, where agents edit, then the work
  // folder, the folders themselves and the chat's own folder in the garage.
  const bases = (chat: Chat) => {
    const chain = deps.chainOf(chat)
    return [
      ...chain.flatMap(({ info }) => Object.values(info.worktrees ?? {}).map((w) => w.path)),
      ...chain.flatMap(({ info }) => (info.workDir ? [info.workDir] : [])),
      ...chain.flatMap(({ info }) => (info.extension ? [] : info.folders)),
      ...chain.map((c) => c.dir),
    ]
  }
  const roots = (chat: Chat) => [
    ...deps.terminalRoots(chat),
    ...deps.chainOf(chat).flatMap((c) => [c.dir, ...(c.info.extension ? [] : c.info.files)]),
  ]
  const inRoots = (chat: Chat, path: string) => {
    const real = realOr(path)
    return roots(chat).some((root) => within(real, realOr(root)))
  }

  const expand = (path: string) => path.replace(/^~(?=$|\/)/, home)

  // The absolute path a mention means in this chat, if it's there.
  const find = (chat: Chat, raw: string): string | null => {
    const path = expand(raw.trim())
    if (!path || path.length > MAX_PATH || path.includes('\0')) return null
    const candidates = isAbsolute(path) ? [resolve(path)] : [...new Set(bases(chat))].map((base) => join(base, path))
    return candidates.find((candidate) => exists(candidate) && inRoots(chat, candidate)) ?? null
  }
  // An absolute (or ~) path that exists outside the chat's places: only the one path named, never a listing.
  const findOutside = (raw: string): string | null => {
    const path = expand(raw.trim())
    if (!isAbsolute(path) || path.length > MAX_PATH || path.includes('\0')) return null
    return exists(path) ? resolve(path) : null
  }

  // Which of paths exist for this chat: each to its absolute path, or null; outside lists those found outside its
  // places, which the window links to Finder only.
  const check = (chat: Chat, rawPaths: unknown) => {
    const paths = Array.isArray(rawPaths) ? rawPaths.filter((p): p is string => typeof p === 'string') : []
    const now = deps.now().getTime()
    const found: Record<string, string | null> = {}
    const outside: string[] = []
    for (const path of paths.slice(0, MAX_CHECKED)) {
      const key = `${chat.info.id}\0${path}`
      let answer = cache.get(key)
      if (!answer || now - answer.at >= CHECK_TTL_MS) {
        const inside = find(chat, path)
        const elsewhere = inside ? null : findOutside(path)
        answer = elsewhere ? { path: elsewhere, outside: true, at: now } : { path: inside, at: now }
        cache.set(key, answer)
      }
      found[path] = answer.path
      if (answer.outside) outside.push(path)
    }
    if (cache.size > 5_000) for (const [key, { at }] of cache) if (now - at >= CHECK_TTL_MS) cache.delete(key)
    return { paths: found, outside }
  }
  const checkPaths = (chat: Chat, rawPaths: unknown) => check(chat, rawPaths).paths

  // A path the UI got from checkPaths, checked again: it must still be there and inside the chat's places, or anywhere
  // when the user confirmed opening a file outside them (outside).
  const checked = (chat: Chat, rawPath: unknown, outside?: boolean) => {
    const path = typeof rawPath === 'string' ? expand(rawPath) : ''
    if (!isAbsolute(path) || (!outside && !inRoots(chat, path))) {
      throw new Error(`${path || 'That'} isn't in this chat's folders, checkouts or work folder`)
    }
    if (!exists(path)) throw new Error(`${path} doesn't exist`)
    return realOr(path)
  }

  const lineOf = (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined

  // Opens a file as Settings → General → Open files with says, in this order: a row added for its type (.md →
  // Obsidian); for a code or text file (or a folder), the Code and text files choice, at its line where the editor can,
  // or a terminal at its folder; else its kind's row: PDFs, Pictures or Everything else. Each row is the system's
  // default app unless the user picked one. app: 'default' opens any file with the system's default app, whatever the
  // settings.
  // outside: the user confirmed opening a file outside the chat's places; without it, those are refused.
  const openFile = async (chat: Chat, rawPath: unknown, rawLine?: unknown, rawCol?: unknown, app?: 'default', outside?: boolean) => {
    const file = checked(chat, rawPath, outside)
    const line = lineOf(rawLine)
    const col = line === undefined ? undefined : lineOf(rawCol)
    const spot: FileSpot = { file, ...(line !== undefined && { line }), ...(col !== undefined && { col }) }
    const folder = statSync(file).isDirectory()
    const route = app === 'default' ? {} : folder ? { code: true as const } : openWithFor(file, { openWith: deps.openWith?.(), isCode: isCodeFile })
    const { choice, command } = route.code ? deps.editor() : { choice: undefined, command: undefined }
    if (choice === TERMINAL_EDITOR) return deps.openTerminalAt(folder ? file : dirname(file))
    const launch =
      !route.code && route.app ? appLaunch(spot, route.app, { platform, exists }) : editorLaunch(spot, { choice, command, platform, home, exists })
    const { code, stderr } = await deps.machine
      .run(launch.command, launch.args, { cwd: dirname(file), timeoutMs: OPEN_TIMEOUT_MS })
      .catch((error: NodeJS.ErrnoException) => {
        if (error?.code === 'ENOENT') throw new Error(`Couldn't find ${launch.command}`)
        throw error
      })
    if (code !== 0) throw new Error(stderr.trim() || `Couldn't open ${file}`)
  }

  // Opens the user's terminal at a file's folder (or at the folder itself).
  const openTerminalAtFile = async (chat: Chat, rawPath: unknown) => {
    const path = checked(chat, rawPath)
    await deps.openTerminalAt(statSync(path).isDirectory() ? path : dirname(path))
  }

  // Shows a linked path in Finder: inside the chat's places, or an absolute one outside them (showing runs nothing).
  const revealFile = async (chat: Chat, rawPath: unknown) => {
    const path = checked(chat, rawPath, true)
    if (!deps.show) throw new Error("Can't show files in Finder here")
    await deps.show(path)
  }

  // A file the window shows from the chat's places: an absolute path, ~/…, file://… or a path relative to the chat's
  // places, found as a file link is. Only inside the chat's places, through symlinks, and only the given types (by the
  // real file's name too, so a link named .png can't serve another kind of file). Outside the chat's places reads as
  // not found, so the answer doesn't tell what exists elsewhere.
  const served = (chat: Chat, rawPath: unknown, types: Record<string, string>, maxBytes: number): ChatImage => {
    let path = typeof rawPath === 'string' ? rawPath.trim() : ''
    if (/^file:\/\//i.test(path)) {
      try {
        path = fileURLToPath(path)
      } catch {
        return { error: 'not-found' }
      }
    }
    const mimeType = types[extname(path).toLowerCase()]
    if (!mimeType) return { error: 'not-image' }
    const found = find(chat, path)
    if (!found) return { error: missing(chat, path) }
    const real = realOr(found)
    if (types[extname(real).toLowerCase()] !== mimeType) return { error: 'not-image' }
    let stat
    try {
      stat = statSync(real)
    } catch {
      return { error: 'not-found' }
    }
    if (!stat.isFile()) return { error: 'not-found' }
    if (stat.size > maxBytes) return { error: 'too-big' }
    return { path: real, mimeType, size: stat.size }
  }
  // Why a path wasn't found: in a subagent's copy that's gone, or just not there (outside the chat's places too).
  const missing = (chat: Chat, raw: string): ChatImageRefusal => {
    const path = expand(raw)
    if (!isAbsolute(path) || path.length > MAX_PATH || path.includes('\0') || !inRoots(chat, path)) return 'not-found'
    for (const { info } of deps.chainOf(chat)) {
      if (!info.workDir) continue
      for (const workers of new Set([join(info.workDir, WORKERS_DIR), join(realOr(info.workDir), WORKERS_DIR)])) {
        const inside = relative(workers, resolve(path))
        const worker = inside.split(sep)[0]
        if (worker && worker !== '..' && !isAbsolute(inside) && inside !== worker && !exists(join(workers, worker))) return 'cleaned-up'
      }
    }
    return 'not-found'
  }

  // A picture a reply shows inline.
  const image = (chat: Chat, rawPath: unknown) => served(chat, rawPath, CHAT_IMAGE_TYPES, MAX_CHAT_IMAGE_BYTES)
  // A file an extension's file view shows (a PDF); 'not-image' then means not a kind it shows.
  const file = (chat: Chat, rawPath: unknown) => served(chat, rawPath, CHAT_FILE_TYPES, MAX_CHAT_FILE_BYTES)

  // Where a picture a reply links is right now, for keeping a copy of it (chat-pictures.ts): an absolute path (~/…,
  // file://…) wherever it is, since the copy, not the original, is what the window shows later; a relative one in the
  // chat's places, as a file link is, and Home's scratch folder.
  const locate = (chat: Chat, raw: string): string | undefined => {
    const path = expand(raw.trim())
    if (!path || path.length > MAX_PATH || path.includes('\0')) return undefined
    if (isAbsolute(path)) return exists(path) ? resolve(path) : undefined
    return [...new Set([...bases(chat), ...scratch(chat)])].map((base) => join(base, path)).find((candidate) => exists(candidate))
  }

  return { check, checkPaths, checked, openFile, openTerminalAtFile, revealFile, image, file, locate }
}
