// The fonts installed on this machine, for Settings → Appearance → Font (GET /fonts in server.ts). Kothar installs
// nothing: CSS uses any installed font by its family name, so a family name is all the window needs, plus the weights
// it comes in so the Font weight menu offers only those. The core lists them because it runs on the user's machine and
// needs no permission prompt (Chromium's queryLocalFonts asks, and Safari and Firefox lack it).
//
// macOS: `system_profiler SPFontsDataType -json` (about 10 s, so it runs once and is kept). Linux: `fc-list`. Elsewhere,
// or where the command doesn't exist, the list is empty and the menu offers only the bundled fonts and Custom…. A command
// that fails (too slow on a busy machine, a garbled answer) is an error, and the next window that asks tries again.
import { execFile } from 'node:child_process'
import type { SystemFont } from './shared.ts'

/** A style name's weight, by the usual names ("Semibold Italic" → 600); undefined for one with no weight in it. */
export function styleWeight(style: string): number | undefined {
  const s = style.toLowerCase().replace(/[\s_-]+/g, '')
  const named: [RegExp, number][] = [
    [/hairline|thin/, 100],
    [/extralight|ultralight/, 200],
    [/semibold|demibold|demi/, 600],
    [/extrabold|ultrabold/, 800],
    [/black|heavy/, 900],
    [/light/, 300],
    [/medium/, 500],
    [/bold/, 700],
    [/regular|normal|book|roman|plain|italic|oblique|^$/, 400],
  ]
  return named.find(([pattern]) => pattern.test(s))?.[1]
}

function collect(pairs: Iterable<[family: string, style: string]>): SystemFont[] {
  const families = new Map<string, Set<number>>()
  for (const [rawFamily, style] of pairs) {
    const family = rawFamily.trim()
    // Hidden system families (".SF NS", ".Aqua Kana") can't be asked for by name.
    if (!family || family.startsWith('.')) continue
    const weights = families.get(family) ?? new Set()
    const weight = styleWeight(style)
    if (weight) weights.add(weight)
    families.set(family, weights)
  }
  return [...families]
    .map(([family, weights]) => ({ family, weights: [...weights].sort((a, b) => a - b) }))
    .sort((a, b) => a.family.localeCompare(b.family, undefined, { sensitivity: 'base' }))
}

type Profiled = { SPFontsDataType?: { enabled?: string; typefaces?: { family?: string; style?: string; enabled?: string }[] }[] }

/** Families and their weights from `system_profiler SPFontsDataType -json`. */
export function parseSystemProfiler(json: string): SystemFont[] {
  const files = (JSON.parse(json) as Profiled).SPFontsDataType ?? []
  const pairs: [string, string][] = []
  for (const file of files) {
    if (file.enabled === 'no') continue
    for (const face of file.typefaces ?? []) {
      if (face.enabled !== 'no' && face.family) pairs.push([face.family, face.style ?? ''])
    }
  }
  return collect(pairs)
}

/** Families and their weights from `fc-list --format '%{family[0]}\t%{style[0]}\n'`. */
export function parseFcList(text: string): SystemFont[] {
  const pairs: [string, string][] = []
  for (const line of text.split('\n')) {
    const [family = '', style = ''] = line.split('\t')
    if (family) pairs.push([family, style])
  }
  return collect(pairs)
}

type Run = (command: string, args: string[]) => Promise<string>

const run: Run = (command, args) =>
  new Promise((resolve, reject) =>
    execFile(command, args, { maxBuffer: 64 * 1024 * 1024, timeout: 60_000 }, (error, stdout) => (error ? reject(error) : resolve(stdout))),
  )

// No such command on this machine: it has no fonts to list. Any other failure is passed on.
const noneWithoutCommand = (error: NodeJS.ErrnoException): SystemFont[] => {
  if (error.code === 'ENOENT') return []
  throw error
}

/** Lists the installed fonts; rejects when the listing fails. `exec` is for tests. */
export function systemFonts(platform: NodeJS.Platform = process.platform, exec: Run = run): Promise<SystemFont[]> {
  if (platform === 'darwin') return exec('system_profiler', ['SPFontsDataType', '-json']).then(parseSystemProfiler, noneWithoutCommand)
  if (platform === 'linux') return exec('fc-list', ['--format', '%{family[0]}\t%{style[0]}\n']).then(parseFcList, noneWithoutCommand)
  return Promise.resolve([])
}

let listed: Promise<SystemFont[]> | undefined
/** The installed fonts, listed on the first call and kept for the life of the core; a failed listing isn't kept. */
export function cachedSystemFonts(list: () => Promise<SystemFont[]> = systemFonts): Promise<SystemFont[]> {
  return (listed ??= list().catch((error) => {
    listed = undefined
    throw error
  }))
}
