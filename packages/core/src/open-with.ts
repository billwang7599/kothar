// What a file that isn't code or text opens with (Settings → General → Open files with): a row each for PDFs, pictures
// and everything else, plus rows the user adds for one file type (.md → Obsidian) that beat every other row, code and
// text included. Each row is the system's default app or one app the user picked. Code and text files and folders keep
// the editor choice (editors.ts). Also lists the apps macOS says can open each row's type, asked of LaunchServices on
// this Mac only, kept for a while, and never anything over the network.
import { basename, extname } from 'node:path'
import type { OpenWith, OpenWithApp } from './shared.ts'

export const OPEN_WITH_ROWS = ['pdf', 'image', 'other'] as const
export type OpenWithRow = (typeof OPEN_WITH_ROWS)[number]
// A row's value: the system's default app.
export const DEFAULT_APP = 'system'

// Files the Pictures row opens, by extension (lowercase, with the dot). SVG is a picture here, though it's text.
export const PICTURE_EXTENSIONS = new Set(
  ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'heic', 'heif', 'tif', 'tiff', 'ico', 'icns', 'psd', 'raw', 'dng'].map(
    (ext) => `.${ext}`,
  ),
)

// The longest file type a row may be added for, without its dot.
const EXT_MAX = 16

/** A file type as typed (md, .MD, *.md) as its row's key, '.md'; throws unless it's one plain extension. */
export function fileType(raw: unknown): string {
  const typed = String(raw ?? '').trim().toLowerCase().replace(/^\*?\./, '')
  if (!typed) throw new Error('Type a file type, like .md')
  if (typed.length > EXT_MAX || !/^[a-z0-9][a-z0-9_+-]*$/.test(typed)) {
    throw new Error(`"${String(raw).trim()}" isn't a file type: type one like .md or .csv`)
  }
  return `.${typed}`
}

/** An app's name as people know it: its bundle's name without .app. */
export const appName = (path: string) => basename(path.replace(/\/+$/, '')).replace(/\.app$/i, '')

/** An app the user picked: an absolute path to an .app bundle (a trailing slash dropped). */
export function appPath(raw: unknown): string {
  const path = String(raw ?? '').trim().replace(/\/+$/, '')
  if (!path.startsWith('/') || !/\.app$/i.test(path) || path.includes('\0')) throw new Error(`Not an app: ${String(raw)}`)
  return path
}

/**
 * What a file opens with, in this order: a row added for its type; for code and text files, the editor choice
 * ('code'); else its kind's row (PDFs, Pictures, Everything else). app is an .app's path, absent for the default app.
 */
export function openWithFor(
  file: string,
  { openWith, isCode }: { openWith?: OpenWith; isCode: (file: string) => boolean },
): { code: true } | { code?: undefined; app?: string } {
  const ext = extname(file).toLowerCase()
  const app = (choice?: string) => (choice && choice !== DEFAULT_APP ? { app: choice } : {})
  const added = ext ? openWith?.types?.[ext] : undefined
  if (added !== undefined) return app(added)
  if (isCode(file)) return { code: true }
  if (ext === '.pdf') return app(openWith?.pdf)
  if (PICTURE_EXTENSIONS.has(ext)) return app(openWith?.image)
  return app(openWith?.other)
}

// The types LaunchServices is asked about for each row: Pictures lists the apps for any of the common kinds, so an
// app that opens PNGs but says nothing of "images" is there. Everything else asks for apps that open any data.
const ROW_TYPES: Record<OpenWithRow, string[]> = {
  pdf: ['com.adobe.pdf'],
  image: ['public.png', 'public.jpeg', 'public.heic'],
  other: ['public.data'],
}

// Asks LaunchServices which apps open each type, through AppKit from JavaScript for Automation: each argument a UTI or
// '.ext', the answer { [arg]: app paths }. UTType is found by name, as JXA has no bridge file for its framework.
const LIST_APPS_SCRIPT = `
ObjC.import('AppKit')
function run(argv) {
  const UT = $.NSClassFromString('UTType')
  const ws = $.NSWorkspace.sharedWorkspace
  const out = {}
  for (const spec of argv) {
    const type = spec.startsWith('.') ? UT.typeWithFilenameExtension(spec.slice(1)) : UT.typeWithIdentifier(spec)
    const apps = []
    if (type && !type.isNil()) {
      const urls = ws.URLsForApplicationsToOpenContentType(type)
      for (let i = 0; i < urls.count; i++) apps.push(urls.objectAtIndex(i).path.js)
    }
    out[spec] = apps
  }
  return JSON.stringify(out)
}`

// Asks the user for an app in macOS's own chooser; its answer is the app's POSIX path, or exit code 1 on Cancel.
const CHOOSE_APP_SCRIPT = 'on run argv\nreturn POSIX path of (choose application with prompt (item 1 of argv) as alias)\nend run'

// How long a list of apps is kept before it's asked again (apps come and go rarely), and how long asking may take.
export const APPS_TTL_MS = 10 * 60_000
const LIST_TIMEOUT_MS = 10_000
const CHOOSE_TIMEOUT_MS = 10 * 60_000
// The most apps one row lists.
const MAX_APPS = 40

type Run = (command: string, args: string[], timeoutMs: number) => Promise<{ code: number | null; stdout: string }>

/**
 * The apps each row can pick, by row key ('pdf', 'image', 'other', or an added '.md'). get answers from what's kept and
 * asks LaunchServices again, in one call, for the keys it has no fresh answer for; when that's back, changed() runs
 * so the window gets the lists. Never off macOS: there every list is empty.
 */
export function openAppLists({ platform, run, now, changed }: { platform: NodeJS.Platform; run: Run; now: () => number; changed: () => void }) {
  const kept = new Map<string, { apps: OpenWithApp[]; at: number }>()
  const asking = new Set<string>()

  const ask = async (keys: string[]) => {
    for (const key of keys) asking.add(key)
    const types = [...new Set(keys.flatMap((key) => ROW_TYPES[key as OpenWithRow] ?? [key]))]
    let found: Record<string, string[]> = {}
    try {
      const { code, stdout } = await run('osascript', ['-l', 'JavaScript', '-e', LIST_APPS_SCRIPT, ...types], LIST_TIMEOUT_MS)
      if (code === 0) found = JSON.parse(stdout) as Record<string, string[]>
    } catch (error) {
      console.warn('[open with] listing apps:', error)
    }
    const at = now()
    for (const key of keys) {
      asking.delete(key)
      const paths = (ROW_TYPES[key as OpenWithRow] ?? [key]).flatMap((type) => (Array.isArray(found[type]) ? found[type] : []))
      kept.set(key, { apps: appsOf(paths), at })
    }
    changed()
  }

  const get = (keys: string[]): Record<string, OpenWithApp[]> => {
    if (platform !== 'darwin') return {}
    const t = now()
    const stale = keys.filter((key) => !asking.has(key) && !(t - (kept.get(key)?.at ?? -Infinity) < APPS_TTL_MS))
    if (stale.length) void ask(stale)
    return Object.fromEntries(keys.flatMap((key) => (kept.has(key) ? [[key, kept.get(key)!.apps]] : [])))
  }

  // macOS's app chooser, titled for the row; null when the user cancels.
  const choose = async (title: string): Promise<string | null> => {
    if (platform !== 'darwin') throw new Error('Choosing an app works on macOS only')
    const { code, stdout } = await run('osascript', ['-e', CHOOSE_APP_SCRIPT, title], CHOOSE_TIMEOUT_MS)
    return code === 0 && stdout.trim() ? appPath(stdout.trim()) : null
  }

  return { get, choose }
}

// Paths as a row's apps: one per name (the first found, as LaunchServices puts the preferred copy first), by name.
export function appsOf(paths: string[]): OpenWithApp[] {
  const byName = new Map<string, OpenWithApp>()
  for (const raw of paths) {
    if (typeof raw !== 'string' || !/\.app\/?$/i.test(raw)) continue
    const path = raw.replace(/\/+$/, '')
    const name = appName(path)
    if (!byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), { path, name })
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_APPS)
}
